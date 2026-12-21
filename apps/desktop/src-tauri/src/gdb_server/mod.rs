mod target;

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use pulse_sim::gdb_rsp::{format_packet, verify_checksum};
use pulse_sim::{RuntimeEngine, WatchpointKind};
use serde::Serialize;

use crate::state::lock_unpoisoned;
use crate::SimInner;

use target::{handle_command, run_continue};

const MAX_RSP_PAYLOAD: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbServerStatusDto {
    pub running: bool,
    pub port: u16,
    pub address: String,
    pub arch: String,
    pub client_connected: bool,
}

pub struct GdbServerHandle {
    pub port: u16,
    pub arch: String,
    stop_flag: Arc<AtomicBool>,
    client_connected: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl GdbServerHandle {
    pub fn status(&self) -> GdbServerStatusDto {
        GdbServerStatusDto {
            running: !self.stop_flag.load(Ordering::Relaxed),
            port: self.port,
            address: format!("127.0.0.1:{}", self.port),
            arch: self.arch.clone(),
            client_connected: self.client_connected.load(Ordering::Relaxed),
        }
    }
}

pub fn stop_gdb_server(slot: &mut Option<GdbServerHandle>) {
    if let Some(mut handle) = slot.take() {
        handle.stop_flag.store(true, Ordering::Relaxed);
        if let Some(j) = handle.join.take() {
            let _ = j.join();
        }
    }
}

pub fn start_gdb_server(inner: Arc<Mutex<SimInner>>, port: u16) -> Result<GdbServerHandle, String> {
    let arch = {
        let guard = lock_unpoisoned(&inner);
        let prof = guard.sim.profile();
        if prof.runtime_engine == RuntimeEngine::Qemu {
            return Err(format!(
                "当前芯片 {} 由 QEMU 托管内部调试通道，本地 GDB RSP Server 仅支持纯 Rust 内核（8051 / STM32 / ESP32-C3）",
                prof.name
            ));
        }
        prof.arch.as_str().to_string()
    };

    let listener = TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| format!("无法绑定 127.0.0.1:{port}: {e}"))?;
    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("读取监听端口失败: {e}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("设置非阻塞监听失败: {e}"))?;

    let stop_flag = Arc::new(AtomicBool::new(false));
    let client_connected = Arc::new(AtomicBool::new(false));
    let stop_clone = Arc::clone(&stop_flag);
    let conn_clone = Arc::clone(&client_connected);

    let join = thread::Builder::new()
        .name("pulse-gdb-rsp".into())
        .spawn(move || {
            accept_loop(listener, inner, stop_clone, conn_clone);
        })
        .map_err(|e| format!("启动 GDB 服务线程失败: {e}"))?;

    Ok(GdbServerHandle {
        port: actual_port,
        arch,
        stop_flag,
        client_connected,
        join: Some(join),
    })
}

fn accept_loop(
    listener: TcpListener,
    inner: Arc<Mutex<SimInner>>,
    stop_flag: Arc<AtomicBool>,
    client_connected: Arc<AtomicBool>,
) {
    while !stop_flag.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _)) => {
                client_connected.store(true, Ordering::Relaxed);
                serve_client(stream, &inner, &stop_flag);
                client_connected.store(false, Ordering::Relaxed);
            }
            Err(e)
                if matches!(
                    e.kind(),
                    ErrorKind::WouldBlock
                        | ErrorKind::Interrupted
                        | ErrorKind::ConnectionAborted
                        | ErrorKind::ConnectionReset
                        | ErrorKind::TimedOut
                ) =>
            {
                thread::sleep(Duration::from_millis(50));
            }
            Err(_) => break,
        }
    }
    stop_flag.store(true, Ordering::Relaxed);
}

fn serve_client(mut stream: TcpStream, inner: &Arc<Mutex<SimInner>>, stop_flag: &Arc<AtomicBool>) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(50)));
    let mut no_ack = false;
    let mut pushback: Option<u8> = None;

    while !stop_flag.load(Ordering::Relaxed) {
        match read_rsp_packet(&mut stream, stop_flag, &mut pushback) {
            PacketRead::Closed => break,
            PacketRead::CtrlC => {
                let _ = send_rsp_packet(&mut stream, "S02", no_ack, &mut pushback);
            }
            PacketRead::BadChecksum => {
                if !no_ack {
                    let _ = stream.write_all(b"-");
                }
            }
            PacketRead::Packet(cmd) => {
                if !no_ack {
                    let _ = stream.write_all(b"+");
                }
                if cmd == "QStartNoAckMode" {
                    let _ = send_rsp_packet(&mut stream, "OK", no_ack, &mut pushback);
                    no_ack = true;
                    continue;
                }
                if cmd == "D" {
                    let _ = send_rsp_packet(&mut stream, "OK", no_ack, &mut pushback);
                    break;
                }
                if cmd == "k" {
                    break;
                }
                if cmd == "c"
                    || cmd == "vCont;c"
                    || cmd.starts_with("vCont;c:")
                    || cmd == "vCont;C"
                    || cmd.starts_with("vCont;C:")
                {
                    let Some(reply) = run_continue(&mut stream, inner, stop_flag, &mut pushback)
                    else {
                        break;
                    };
                    if send_rsp_packet(&mut stream, &reply, no_ack, &mut pushback).is_err() {
                        break;
                    }
                    continue;
                }
                let reply = handle_command(&cmd, inner);
                if send_rsp_packet(&mut stream, &reply, no_ack, &mut pushback).is_err() {
                    break;
                }
            }
        }
    }
}

enum PacketRead {
    Packet(String),
    CtrlC,
    BadChecksum,
    Closed,
}

fn read_byte(
    stream: &mut TcpStream,
    stop_flag: &Arc<AtomicBool>,
    pushback: &mut Option<u8>,
) -> Option<u8> {
    if let Some(b) = pushback.take() {
        return Some(b);
    }
    let mut b = [0u8; 1];
    while !stop_flag.load(Ordering::Relaxed) {
        match stream.read(&mut b) {
            Ok(0) => return None,
            Ok(_) => return Some(b[0]),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => continue,
            Err(_) => return None,
        }
    }
    None
}

fn read_rsp_packet(
    stream: &mut TcpStream,
    stop_flag: &Arc<AtomicBool>,
    pushback: &mut Option<u8>,
) -> PacketRead {
    loop {
        let Some(first) = read_byte(stream, stop_flag, pushback) else {
            return PacketRead::Closed;
        };
        if first == 0x03 {
            return PacketRead::CtrlC;
        }
        if first != b'$' {
            continue;
        }

        let mut payload = Vec::with_capacity(64);
        let mut overflow = false;
        loop {
            let Some(b) = read_byte(stream, stop_flag, pushback) else {
                return PacketRead::Closed;
            };
            if b == b'#' {
                break;
            }
            if payload.len() < MAX_RSP_PAYLOAD {
                payload.push(b);
            } else {
                overflow = true;
            }
        }

        let Some(c1) = read_byte(stream, stop_flag, pushback) else {
            return PacketRead::Closed;
        };
        let Some(c2) = read_byte(stream, stop_flag, pushback) else {
            return PacketRead::Closed;
        };
        if overflow || !verify_checksum(&payload, c1, c2) {
            return PacketRead::BadChecksum;
        }
        return PacketRead::Packet(String::from_utf8_lossy(&payload).into_owned());
    }
}

fn send_rsp_packet(
    stream: &mut TcpStream,
    payload: &str,
    no_ack: bool,
    pushback: &mut Option<u8>,
) -> std::io::Result<()> {
    let frame = format_packet(payload);
    let max_attempts = if no_ack { 1 } else { 3 };
    for attempt in 0..max_attempts {
        stream.write_all(frame.as_bytes())?;
        stream.flush()?;
        if no_ack {
            break;
        }
        // 等待 '+'/'-' ack；若收到 '-' 则重传（最多 3 次）；若客户端粘包发送下一条命令则回退至 pushback
        let mut ack = [0u8; 1];
        match stream.read(&mut ack) {
            Ok(1) if ack[0] == b'+' => break,
            Ok(1) if ack[0] == b'-' && attempt + 1 < max_attempts => continue,
            Ok(1) if ack[0] != b'-' => {
                *pushback = Some(ack[0]);
                break;
            }
            _ => break,
        }
    }
    Ok(())
}

pub(super) fn format_watchpoint_stop(hit: pulse_sim::machine::WatchpointHit) -> String {
    let tag = match hit.kind {
        WatchpointKind::Write => "watch",
        WatchpointKind::Read => "rwatch",
        WatchpointKind::Access => "awatch",
    };
    format!("T05{tag}:{:x};", hit.addr)
}

pub(super) fn parse_watchpoint_packet(cmd: &str) -> Option<(WatchpointKind, bool, &str)> {
    if let Some(r) = cmd.strip_prefix("Z2,") {
        Some((WatchpointKind::Write, true, r))
    } else if let Some(r) = cmd.strip_prefix("Z3,") {
        Some((WatchpointKind::Read, true, r))
    } else if let Some(r) = cmd.strip_prefix("Z4,") {
        Some((WatchpointKind::Access, true, r))
    } else if let Some(r) = cmd.strip_prefix("z2,") {
        Some((WatchpointKind::Write, false, r))
    } else if let Some(r) = cmd.strip_prefix("z3,") {
        Some((WatchpointKind::Read, false, r))
    } else if let Some(r) = cmd.strip_prefix("z4,") {
        Some((WatchpointKind::Access, false, r))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ActiveSession, SimInner};
    use pulse_sim::gdb_rsp::{decode_hex, encode_hex};
    use pulse_sim::{FirmwareImage, Simulator};
    use std::path::PathBuf;

    fn send_raw_and_read_rsp(stream: &mut TcpStream, cmd: &[u8]) -> String {
        let csum: u8 = cmd.iter().fold(0u8, |a, &b| a.wrapping_add(b));
        let mut pkt = Vec::with_capacity(cmd.len() + 4);
        pkt.push(b'$');
        pkt.extend_from_slice(cmd);
        pkt.extend_from_slice(format!("#{csum:02x}").as_bytes());
        stream.write_all(&pkt).unwrap();
        stream.flush().unwrap();

        let mut buf = [0u8; 1];
        // Consume '+' ack before '$'
        loop {
            stream.read_exact(&mut buf).unwrap();
            if buf[0] == b'$' {
                break;
            }
        }
        let mut body = Vec::new();
        loop {
            stream.read_exact(&mut buf).unwrap();
            if buf[0] == b'#' {
                break;
            }
            body.push(buf[0]);
        }
        let mut cs = [0u8; 2];
        stream.read_exact(&mut cs).unwrap();
        stream.write_all(b"+").unwrap();
        stream.flush().unwrap();
        String::from_utf8(body).unwrap()
    }

    fn send_and_read_rsp(stream: &mut TcpStream, cmd: &str) -> String {
        send_raw_and_read_rsp(stream, cmd.as_bytes())
    }

    fn make_inner(sim: Simulator) -> Arc<Mutex<SimInner>> {
        Arc::new(Mutex::new(SimInner {
            sim: ActiveSession::Native(Box::new(sim)),
            c_source: None,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        }))
    }

    #[test]
    fn gdb_rsp_arm_cm_registers_memory_breakpoint_and_continue() {
        let fw_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../examples/firmware/stm32f030_blink_uart.bin");
        let bin = std::fs::read(fw_path).unwrap();

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("stm32f030").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();
        let entry_pc = sim.pc();

        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let port = handle.as_ref().unwrap().port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        assert_eq!(send_and_read_rsp(&mut client, "?"), "S05");
        let regs_hex = send_and_read_rsp(&mut client, "g");
        assert_eq!(regs_hex.len(), 136); // 17 * 4B = 68B = 136 hex chars

        // Read first 4 bytes at Flash entry PC
        let mem_hex = send_and_read_rsp(&mut client, &format!("m{:x},4", entry_pc));
        assert_eq!(mem_hex.len(), 8);

        // Set breakpoint on next instruction, continue, and verify S05 hit
        let next_pc = entry_pc + 2;
        assert_eq!(
            send_and_read_rsp(&mut client, &format!("Z0,{next_pc:x},2")),
            "OK"
        );
        assert_eq!(send_and_read_rsp(&mut client, "c"), "S05");
        let pc_after = lock_unpoisoned(&inner).sim.pc();
        assert_eq!(pc_after, next_pc);

        // Step 1 instruction + monitor reset
        assert_eq!(send_and_read_rsp(&mut client, "s"), "S05");
        let rst_hex = send_and_read_rsp(&mut client, &format!("qRcmd,{}", encode_hex(b"reset")));
        let rst_msg = String::from_utf8(decode_hex(&rst_hex).unwrap()).unwrap();
        assert!(rst_msg.contains("Target reset"));
        assert_eq!(lock_unpoisoned(&inner).sim.pc(), entry_pc);

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }

    #[test]
    fn gdb_rsp_riscv32_registers_and_step() {
        let fw_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../examples/firmware/esp32c3_oled_rgb_adc.bin");
        let bin = std::fs::read(fw_path).unwrap();

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("esp32-c3").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();

        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let port = handle.as_ref().unwrap().port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        let regs_hex = send_and_read_rsp(&mut client, "g");
        assert_eq!(regs_hex.len(), 264); // 33 * 4B = 132B = 264 hex chars
        assert_eq!(send_and_read_rsp(&mut client, "s"), "S05");
        let mmio = send_and_read_rsp(&mut client, "m600c0008,4");
        assert_eq!(mmio.len(), 8);

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }

    #[test]
    fn gdb_rsp_arm_cm_write_watchpoint_reports_t05_watch() {
        // Thumb-2 program at 0x0800_0100:
        //   LDR R0, =0x20000020
        //   MOVS R1, #0x7A
        //   STR R1, [R0]
        //   B .
        let mut bin = vec![0xFFu8; 0x200];
        bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes()); // MSP
        bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes()); // Reset_Handler
        bin[0x100..0x102].copy_from_slice(&0x4801u16.to_le_bytes()); // LDR R0, [PC, #4] -> 0x0800_0108
        bin[0x102..0x104].copy_from_slice(&0x217Au16.to_le_bytes()); // MOVS R1, #0x7A
        bin[0x104..0x106].copy_from_slice(&0x6001u16.to_le_bytes()); // STR R1, [R0]
        bin[0x106..0x108].copy_from_slice(&0xE7FEu16.to_le_bytes()); // B .
        bin[0x108..0x10C].copy_from_slice(&0x2000_0020u32.to_le_bytes());

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("stm32f103c8t6").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();

        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let port = handle.as_ref().unwrap().port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        assert_eq!(send_and_read_rsp(&mut client, "Z2,20000020,4"), "OK");
        let rsp = send_and_read_rsp(&mut client, "c");
        assert_eq!(rsp, "T05watch:20000020;");
        assert_eq!(send_and_read_rsp(&mut client, "z2,20000020,4"), "OK");

        // Verify qSupported PacketSize=1000, target.xml xfer, and M length mismatch check
        let sup = send_and_read_rsp(&mut client, "qSupported");
        assert!(sup.contains("PacketSize=1000"));
        assert!(sup.contains("qXfer:features:read+"));
        let xml_chunk = send_and_read_rsp(&mut client, "qXfer:features:read:target.xml:0,400");
        assert!(xml_chunk.starts_with('m') || xml_chunk.starts_with('l'));
        assert!(xml_chunk.contains("org.gnu.gdb.arm.m-profile"));
        assert_eq!(send_and_read_rsp(&mut client, "M20000020,4:aa"), "E01");

        // Single-step watchpoint via vCont;S also reports T05watch
        assert_eq!(send_and_read_rsp(&mut client, "Z2,20000020,4"), "OK");
        assert_eq!(send_and_read_rsp(&mut client, "p15"), "00000000");
        let mut sim_guard = lock_unpoisoned(&inner);
        sim_guard.sim.write_register_or_mem(3, 0, 0x0800_0104); // STR R1, [R0]
        drop(sim_guard);
        assert_eq!(
            send_and_read_rsp(&mut client, "vCont;S"),
            "T05watch:20000020;"
        );

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }

    #[test]
    fn gdb_rsp_qsupported_and_target_xml_for_fpu_and_riscv() {
        // STM32F407 (with FPv4-SP FPU)
        let mut f4 = Simulator::new();
        f4.select_mcu("stm32f407zet6").unwrap();
        let f4_inner = make_inner(f4);
        let mut f4_handle = Some(start_gdb_server(Arc::clone(&f4_inner), 0).unwrap());
        let mut f4_client =
            TcpStream::connect(("127.0.0.1", f4_handle.as_ref().unwrap().port)).unwrap();
        f4_client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        let sup = send_and_read_rsp(&mut f4_client, "qSupported");
        assert!(sup.contains("PacketSize=1000"));
        assert!(sup.contains("qXfer:features:read+"));
        let xml_f4 = send_and_read_rsp(&mut f4_client, "qXfer:features:read:target.xml:0,fff");
        assert!(xml_f4.starts_with('l'));
        assert!(xml_f4.contains("org.gnu.gdb.arm.vfp"));
        assert_eq!(send_and_read_rsp(&mut f4_client, "D"), "OK");
        drop(f4_client);
        stop_gdb_server(&mut f4_handle);

        // ESP32-C3 (RISC-V RV32IMC)
        let mut rv = Simulator::new();
        rv.select_mcu("esp32-c3").unwrap();
        let rv_inner = make_inner(rv);
        let mut rv_handle = Some(start_gdb_server(Arc::clone(&rv_inner), 0).unwrap());
        let mut rv_client =
            TcpStream::connect(("127.0.0.1", rv_handle.as_ref().unwrap().port)).unwrap();
        rv_client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        let xml_rv = send_and_read_rsp(&mut rv_client, "qXfer:features:read:target.xml:0,fff");
        assert!(xml_rv.starts_with('l'));
        assert!(xml_rv.contains("org.gnu.gdb.riscv.cpu"));
        assert_eq!(send_and_read_rsp(&mut rv_client, "D"), "OK");
        drop(rv_client);
        stop_gdb_server(&mut rv_handle);
    }

    #[test]
    fn gdb_rsp_validates_write_lengths_and_naks_bad_checksum() {
        let mut sim = Simulator::new();
        sim.select_mcu("stm32f103c8t6").unwrap();
        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let mut client = TcpStream::connect(("127.0.0.1", handle.as_ref().unwrap().port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        // Corrupted checksum should yield '-' NAK
        client.write_all(b"$?#00").unwrap();
        client.flush().unwrap();
        let mut ack = [0u8; 1];
        client.read_exact(&mut ack).unwrap();
        assert_eq!(ack[0], b'-');

        // Short G register write and mismatched M length return E01
        assert_eq!(send_and_read_rsp(&mut client, "G00"), "E01");
        assert_eq!(send_and_read_rsp(&mut client, "M20000000,4:AA"), "E01");

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }

    #[test]
    fn gdb_rsp_vcont_and_escaped_binary_write_x() {
        // Minimal Cortex-M image: MSP + Reset_Handler pointing to `B .`
        let mut bin = vec![0xFFu8; 0x110];
        bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
        bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
        bin[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("stm32f103c8t6").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();

        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let mut client = TcpStream::connect(("127.0.0.1", handle.as_ref().unwrap().port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        assert_eq!(send_and_read_rsp(&mut client, "vCont?"), "vCont;c;C;s;S");

        // Write escaped binary bytes [0x23, 0x24, 0x2A, 0x7D] using '}' XOR 0x20 escaping
        let mut cmd = b"X20000040,4:".to_vec();
        for b in [0x23u8, 0x24, 0x2A, 0x7D] {
            cmd.push(b'}');
            cmd.push(b ^ 0x20);
        }
        assert_eq!(send_raw_and_read_rsp(&mut client, &cmd), "OK");
        assert_eq!(send_and_read_rsp(&mut client, "m20000040,4"), "23242a7d");
        assert_eq!(send_and_read_rsp(&mut client, "vCont;s"), "S05");

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }
}
