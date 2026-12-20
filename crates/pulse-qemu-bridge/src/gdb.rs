use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use crate::error::QemuBridgeError;

const MAX_RETRIES: usize = 2;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct XtensaRegsSnapshot {
    pub a: [u32; 16],
    pub pc: u32,
    pub ps: u32,
    pub sar: u32,
}

impl XtensaRegsSnapshot {
    /// 编码为 76B `TlvType::CoreRegsXtensa` 负载（与 apps/web/src/backend/protocol.ts 对齐）
    pub fn encode_tlv(&self) -> [u8; 76] {
        let mut out = [0u8; 76];
        for (i, &val) in self.a.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&val.to_le_bytes());
        }
        out[64..68].copy_from_slice(&self.pc.to_le_bytes());
        out[68..72].copy_from_slice(&self.ps.to_le_bytes());
        out[72..76].copy_from_slice(&self.sar.to_le_bytes());
        out
    }

    pub fn from_gdb_g_bytes(bytes: &[u8]) -> Self {
        let mut snap = Self::default();
        let word_count = bytes.len() / 4;
        let read_word = |idx: usize| -> u32 {
            let off = idx * 4;
            if off + 4 <= bytes.len() {
                u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
            } else {
                0
            }
        };
        if word_count >= 74 {
            // Espressif QEMU Xtensa GDB `g` layout (esp32: 157 words / 628B, esp32s3: 236 words / 944B):
            // word[0]=pc, word[1..=64]=ar0..ar63, word[68]=sar, word[73]=ps.
            snap.pc = read_word(0);
            for (i, slot) in snap.a.iter_mut().enumerate() {
                *slot = read_word(1 + i);
            }
            snap.sar = read_word(68);
            snap.ps = read_word(73);
        } else if word_count >= 19 {
            for (i, slot) in snap.a.iter_mut().enumerate() {
                *slot = read_word(i);
            }
            snap.pc = read_word(16);
            snap.ps = read_word(17);
            snap.sar = read_word(18);
        } else {
            for (i, slot) in snap.a.iter_mut().take(word_count).enumerate() {
                *slot = read_word(i);
            }
        }
        snap
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Riscv32RegsSnapshot {
    pub x: [u32; 32],
    pub pc: u32,
    pub mstatus: u32,
    pub mcause: u32,
    pub mepc: u32,
}

impl Riscv32RegsSnapshot {
    /// 编码为 144B `TlvType::CoreRegsRiscv32` 负载（与 apps/web/src/backend/protocol.ts 对齐）
    pub fn encode_tlv(&self) -> [u8; 144] {
        let mut out = [0u8; 144];
        for (i, &val) in self.x.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&val.to_le_bytes());
        }
        out[128..132].copy_from_slice(&self.pc.to_le_bytes());
        out[132..136].copy_from_slice(&self.mstatus.to_le_bytes());
        out[136..140].copy_from_slice(&self.mcause.to_le_bytes());
        out[140..144].copy_from_slice(&self.mepc.to_le_bytes());
        out
    }

    /// 解析 RISC-V GDB `g` 包：前 32 字为 `x0..x31`，第 33 字为 `pc`，可选后续 CSR
    pub fn from_gdb_g_bytes(bytes: &[u8]) -> Self {
        let mut snap = Self::default();
        let word_count = bytes.len() / 4;
        let read_word = |idx: usize| -> u32 {
            let off = idx * 4;
            if off + 4 <= bytes.len() {
                u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
            } else {
                0
            }
        };
        for (i, slot) in snap.x.iter_mut().take(word_count).enumerate() {
            *slot = read_word(i);
        }
        if word_count > 32 {
            snap.pc = read_word(32);
        }
        if word_count > 33 {
            snap.mstatus = read_word(33);
        }
        if word_count > 34 {
            snap.mcause = read_word(34);
        }
        if word_count > 35 {
            snap.mepc = read_word(35);
        }
        snap
    }
}

pub struct GdbRspClient {
    stream: TcpStream,
}

impl GdbRspClient {
    pub fn connect_with_timeout(
        addr: SocketAddr,
        timeout: Duration,
    ) -> Result<Self, QemuBridgeError> {
        let deadline = Instant::now() + timeout;
        let stream = loop {
            match TcpStream::connect_timeout(&addr, Duration::from_millis(200)) {
                Ok(s) => break s,
                Err(e) => {
                    if Instant::now() >= deadline {
                        return Err(QemuBridgeError::BootTimeout {
                            timeout_ms: timeout.as_millis() as u64,
                            stderr_tail: format!("GDB RSP 连接失败 ({addr}): {e}"),
                        });
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
        };
        stream.set_read_timeout(Some(Duration::from_millis(1000)))?;
        stream.set_write_timeout(Some(Duration::from_millis(1000)))?;
        let mut client = Self { stream };
        let _ = client.stream.write_all(b"+");
        let _ = client.stream.flush();
        Ok(client)
    }

    pub fn exchange(&mut self, payload: &str) -> Result<String, QemuBridgeError> {
        let csum: u8 = payload.bytes().fold(0u8, |acc, b| acc.wrapping_add(b));
        let packet = format!("${payload}#{csum:02x}");

        for attempt in 0..=MAX_RETRIES {
            self.stream
                .write_all(packet.as_bytes())
                .map_err(|e| QemuBridgeError::GdbSyncError(format!("发送 RSP 失败: {e}")))?;
            self.stream
                .flush()
                .map_err(|e| QemuBridgeError::GdbSyncError(format!("刷新 RSP 失败: {e}")))?;

            match self.read_reply_packet() {
                Ok(reply) => return Ok(reply),
                Err(_) if attempt < MAX_RETRIES => continue,
                Err(e) => return Err(e),
            }
        }
        Err(QemuBridgeError::GdbSyncError(
            "GDB RSP 超过最大重传次数".to_string(),
        ))
    }

    fn read_reply_packet(&mut self) -> Result<String, QemuBridgeError> {
        let mut b = [0u8; 1];
        loop {
            self.stream
                .read_exact(&mut b)
                .map_err(|e| QemuBridgeError::GdbSyncError(format!("读取 RSP ACK 超时: {e}")))?;
            match b[0] {
                b'+' => break,
                b'-' => {
                    return Err(QemuBridgeError::GdbSyncError(
                        "收到对端 NAK (-)".to_string(),
                    ))
                }
                b'$' => {
                    return self.read_packet_body_after_dollar();
                }
                _ => continue,
            }
        }

        loop {
            self.stream
                .read_exact(&mut b)
                .map_err(|e| QemuBridgeError::GdbSyncError(format!("读取 RSP 包起始失败: {e}")))?;
            if b[0] == b'$' {
                return self.read_packet_body_after_dollar();
            }
        }
    }

    fn read_packet_body_after_dollar(&mut self) -> Result<String, QemuBridgeError> {
        let mut body = Vec::new();
        let mut b = [0u8; 1];
        let mut sum: u8 = 0;
        loop {
            self.stream
                .read_exact(&mut b)
                .map_err(|e| QemuBridgeError::GdbSyncError(format!("读取 RSP 包体失败: {e}")))?;
            if b[0] == b'#' {
                break;
            }
            sum = sum.wrapping_add(b[0]);
            body.push(b[0]);
        }
        let mut hex = [0u8; 2];
        self.stream
            .read_exact(&mut hex)
            .map_err(|e| QemuBridgeError::GdbSyncError(format!("读取 RSP 校验和失败: {e}")))?;
        let hex_str = std::str::from_utf8(&hex)
            .map_err(|_| QemuBridgeError::GdbSyncError("RSP 校验和非法字符".to_string()))?;
        let expected = u8::from_str_radix(hex_str, 16)
            .map_err(|_| QemuBridgeError::GdbSyncError("RSP 校验和十六进制无效".to_string()))?;
        if sum != expected {
            let _ = self.stream.write_all(b"-");
            let _ = self.stream.flush();
            return Err(QemuBridgeError::GdbSyncError(format!(
                "RSP 校验和不匹配: got={sum:02x} expected={expected:02x}"
            )));
        }
        let _ = self.stream.write_all(b"+");
        let _ = self.stream.flush();
        Ok(String::from_utf8_lossy(&body).into_owned())
    }

    pub fn read_registers_bytes(&mut self) -> Result<Vec<u8>, QemuBridgeError> {
        let hex = self.exchange("g")?;
        if hex.starts_with('E') {
            return Err(QemuBridgeError::GdbSyncError(format!("g 命令错误: {hex}")));
        }
        decode_hex_bytes(&hex)
    }

    pub fn read_xtensa_regs(&mut self) -> Result<XtensaRegsSnapshot, QemuBridgeError> {
        let bytes = self.read_registers_bytes()?;
        Ok(XtensaRegsSnapshot::from_gdb_g_bytes(&bytes))
    }

    pub fn read_riscv32_regs(&mut self) -> Result<Riscv32RegsSnapshot, QemuBridgeError> {
        let bytes = self.read_registers_bytes()?;
        Ok(Riscv32RegsSnapshot::from_gdb_g_bytes(&bytes))
    }

    pub fn read_memory(&mut self, addr: u32, len: u32) -> Result<Vec<u8>, QemuBridgeError> {
        if len == 0 {
            return Ok(Vec::new());
        }
        let hex = self.exchange(&format!("m{addr:x},{len:x}"))?;
        if hex.starts_with('E') {
            return Err(QemuBridgeError::GdbSyncError(format!("m 命令错误: {hex}")));
        }
        decode_hex_bytes(&hex)
    }

    pub fn write_memory(&mut self, addr: u32, data: &[u8]) -> Result<(), QemuBridgeError> {
        let mut hex = String::with_capacity(data.len() * 2);
        for &b in data {
            hex.push_str(&format!("{b:02x}"));
        }
        let reply = self.exchange(&format!("M{addr:x},{:x}:{hex}", data.len()))?;
        if reply == "OK" {
            Ok(())
        } else {
            Err(QemuBridgeError::GdbSyncError(format!(
                "M 命令错误: {reply}"
            )))
        }
    }

    pub fn set_sw_breakpoint(&mut self, addr: u32, enabled: bool) -> Result<(), QemuBridgeError> {
        let op = if enabled { "Z0" } else { "z0" };
        let reply = self.exchange(&format!("{op},{addr:x},1"))?;
        if reply == "OK" {
            Ok(())
        } else {
            Err(QemuBridgeError::GdbSyncError(format!(
                "{op} 断点命令错误: {reply}"
            )))
        }
    }

    pub fn step(&mut self) -> Result<String, QemuBridgeError> {
        self.exchange("s")
    }

    pub fn send_continue_nonblocking(&mut self) -> Result<(), QemuBridgeError> {
        let csum: u8 = b'c';
        let pkt = format!("$c#{csum:02x}");
        self.stream
            .write_all(pkt.as_bytes())
            .map_err(|e| QemuBridgeError::GdbSyncError(format!("发送 continue 失败: {e}")))?;
        self.stream.flush()?;
        Ok(())
    }

    pub fn interrupt(&mut self) -> Result<(), QemuBridgeError> {
        self.stream
            .write_all(&[0x03])
            .map_err(|e| QemuBridgeError::GdbSyncError(format!("发送 Ctrl-C 中断失败: {e}")))?;
        self.stream.flush()?;
        let _ = self.read_packet_after_async_break();
        Ok(())
    }

    fn read_packet_after_async_break(&mut self) -> Result<String, QemuBridgeError> {
        let mut b = [0u8; 1];
        loop {
            self.stream
                .read_exact(&mut b)
                .map_err(|e| QemuBridgeError::GdbSyncError(format!("等待中断停机包失败: {e}")))?;
            if b[0] == b'$' {
                return self.read_packet_body_after_dollar();
            }
        }
    }
}

fn decode_hex_bytes(hex: &str) -> Result<Vec<u8>, QemuBridgeError> {
    let bytes = hex.as_bytes();
    if !bytes.len().is_multiple_of(2) {
        return Err(QemuBridgeError::GdbSyncError(
            "RSP 十六进制长度非偶数".to_string(),
        ));
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.as_chunks::<2>().0 {
        let s = std::str::from_utf8(chunk)
            .map_err(|_| QemuBridgeError::GdbSyncError("RSP 非 UTF-8 字符".to_string()))?;
        let val = u8::from_str_radix(s, 16)
            .map_err(|_| QemuBridgeError::GdbSyncError("RSP 无效十六进制".to_string()))?;
        out.push(val);
    }
    Ok(out)
}
