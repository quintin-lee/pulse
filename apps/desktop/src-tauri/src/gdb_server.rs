use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use pulse_sim::gdb_rsp::{decode_hex, encode_hex, format_packet, verify_checksum};
use pulse_sim::wire_v2::{decode_wire_v2, TlvType};
use pulse_sim::{McuArch, RuntimeEngine, WatchpointKind};
use serde::Serialize;

use crate::state::lock_unpoisoned;
use crate::SimInner;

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

fn format_watchpoint_stop(hit: pulse_sim::machine::WatchpointHit) -> String {
    let tag = match hit.kind {
        WatchpointKind::Write => "watch",
        WatchpointKind::Read => "rwatch",
        WatchpointKind::Access => "awatch",
    };
    format!("T05{tag}:{:x};", hit.addr)
}

fn run_continue(
    stream: &mut TcpStream,
    inner: &Arc<Mutex<SimInner>>,
    stop_flag: &Arc<AtomicBool>,
    pushback: &mut Option<u8>,
) -> Option<String> {
    let _ = stream.set_nonblocking(true);
    let mut ctrl_buf = [0u8; 1];
    let reason = loop {
        if stop_flag.load(Ordering::Relaxed) {
            break Some("S02".to_string());
        }
        match stream.read(&mut ctrl_buf) {
            Ok(0) => break None,
            Ok(n) if n > 0 && ctrl_buf[0] == 0x03 => {
                break Some("S02".to_string());
            }
            Ok(n) if n > 0 => {
                *pushback = Some(ctrl_buf[0]);
            }
            Err(e) if !matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                break None;
            }
            _ => {}
        }

        let (status, wp_hit) = {
            let mut guard = lock_unpoisoned(inner);
            let status = guard.sim.run_frame(50_000);
            let wp_hit = if status == 1 {
                guard.sim.take_watchpoint_hit()
            } else {
                None
            };
            (status, wp_hit)
        };
        match status {
            1 => {
                if let Some(hit) = wp_hit {
                    break Some(format_watchpoint_stop(hit));
                }
                break Some("S05".to_string());
            }
            3 => break Some("S05".to_string()),
            2 => break Some("S0B".to_string()),
            _ => thread::sleep(Duration::from_millis(1)),
        }
    };
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(50)));
    reason
}

fn build_target_xml(arch: McuArch, has_fpu: bool) -> String {
    match arch {
        McuArch::ArmCortexM => {
            let mut xml = String::from(
                r#"<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd"><target><architecture>arm</architecture><feature name="org.gnu.gdb.arm.m-profile">"#,
            );
            for i in 0..13 {
                xml.push_str(&format!(r#"<reg name="r{i}" bitsize="32" regnum="{i}"/>"#));
            }
            xml.push_str(
                r#"<reg name="sp" bitsize="32" type="data_ptr" regnum="13"/><reg name="lr" bitsize="32" regnum="14"/><reg name="pc" bitsize="32" type="code_ptr" regnum="15"/><reg name="xpsr" bitsize="32" regnum="16"/></feature>"#,
            );
            if has_fpu {
                xml.push_str(r#"<feature name="org.gnu.gdb.arm.vfp">"#);
                for i in 0..32 {
                    xml.push_str(&format!(
                        r#"<reg name="s{i}" bitsize="32" type="ieee_single" regnum="{}"/>"#,
                        17 + i
                    ));
                }
                xml.push_str(r#"<reg name="fpscr" bitsize="32" regnum="49"/></feature>"#);
            }
            xml.push_str("</target>");
            xml
        }
        McuArch::Riscv32 => {
            let mut xml = String::from(
                r#"<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd"><target><architecture>riscv:rv32</architecture><feature name="org.gnu.gdb.riscv.cpu">"#,
            );
            for i in 0..32 {
                xml.push_str(&format!(r#"<reg name="x{i}" bitsize="32" regnum="{i}"/>"#));
            }
            xml.push_str(
                r#"<reg name="pc" bitsize="32" type="code_ptr" regnum="32"/></feature></target>"#,
            );
            xml
        }
        McuArch::Mcs51 => {
            r#"<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd"><target><feature name="org.pulse.mcs51"><reg name="pc" bitsize="32" type="code_ptr" regnum="0"/><reg name="a" bitsize="8" regnum="1"/><reg name="b" bitsize="8" regnum="2"/><reg name="psw" bitsize="8" regnum="3"/><reg name="sp" bitsize="8" regnum="4"/><reg name="dpl" bitsize="8" regnum="5"/><reg name="dph" bitsize="8" regnum="6"/></feature></target>"#.to_string()
        }
        McuArch::Xtensa => {
            r#"<?xml version="1.0"?><target><architecture>xtensa</architecture></target>"#.to_string()
        }
    }
}

fn read_reg_bytes(inner: &mut SimInner) -> Vec<u8> {
    let arch = inner.sim.profile().arch;
    let frame = inner.sim.peek_frame();
    let Ok(dec) = decode_wire_v2(&frame) else {
        return vec![0; 4];
    };
    let mut core_regs: Option<Vec<u8>> = None;
    let mut fpu_regs: Option<&[u8]> = None;
    for tlv in &dec.tlvs {
        match (arch, TlvType::from_u8(tlv.raw_type)) {
            (McuArch::ArmCortexM, Some(TlvType::CoreRegsArmCm)) if tlv.payload.len() >= 68 => {
                // R0..R15 (64B) + xPSR (4B) = 68B
                core_regs = Some(tlv.payload[..68].to_vec());
            }
            (McuArch::ArmCortexM, Some(TlvType::FpuRegsArmCm)) if tlv.payload.len() >= 132 => {
                // S0..S31 (128B) + FPSCR (4B) = 132B
                fpu_regs = Some(&tlv.payload[..132]);
            }
            (McuArch::Riscv32, Some(TlvType::CoreRegsRiscv32)) if tlv.payload.len() >= 132 => {
                // x0..x31 (128B) + pc (4B) = 132B
                return tlv.payload[..132].to_vec();
            }
            (McuArch::Mcs51, Some(TlvType::CoreRegsMcs51)) if tlv.payload.len() >= 392 => {
                let sfr = &tlv.payload[264..392];
                let mut out = Vec::with_capacity(10);
                out.extend_from_slice(&dec.header.pc.to_le_bytes());
                out.push(sfr[0xE0 - 0x80]); // ACC
                out.push(sfr[0xF0 - 0x80]); // B
                out.push(sfr[0xD0 - 0x80]); // PSW
                out.push(sfr[0x81 - 0x80]); // SP
                out.push(sfr[0x82 - 0x80]); // DPL
                out.push(sfr[0x83 - 0x80]); // DPH
                return out;
            }
            _ => {}
        }
    }
    if let Some(mut out) = core_regs {
        if let Some(fpu) = fpu_regs {
            out.extend_from_slice(fpu);
        }
        return out;
    }
    dec.header.pc.to_le_bytes().to_vec()
}

fn handle_command(cmd: &str, inner: &Arc<Mutex<SimInner>>) -> String {
    if cmd == "?" {
        return "S05".into();
    }
    if cmd.starts_with("qSupported") {
        return "PacketSize=1000;swbreak+;hwbreak+;vContSupported+;QStartNoAckMode+;qXfer:features:read+".into();
    }
    if let Some(rest) = cmd.strip_prefix("qXfer:features:read:target.xml:") {
        let Some((off_hex, len_hex)) = rest.split_once(',') else {
            return "E01".into();
        };
        let (Ok(off), Ok(len)) = (
            usize::from_str_radix(off_hex, 16),
            usize::from_str_radix(len_hex, 16),
        ) else {
            return "E01".into();
        };
        let (arch, has_fpu) = {
            let guard = lock_unpoisoned(inner);
            let prof = guard.sim.profile();
            let fpu = matches!(
                prof.features,
                pulse_sim::ArchFeatures::ArmCm(f) if f.has_fpu
            );
            (prof.arch, fpu)
        };
        let xml = build_target_xml(arch, has_fpu);
        let bytes = xml.as_bytes();
        if off >= bytes.len() {
            return "l".into();
        }
        let end = off.saturating_add(len).min(bytes.len());
        let chunk = &xml[off..end];
        return if end >= bytes.len() {
            format!("l{chunk}")
        } else {
            format!("m{chunk}")
        };
    }
    if cmd == "qAttached" {
        return "1".into();
    }
    if cmd == "qC" {
        return "QC1".into();
    }
    if cmd == "qfThreadInfo" {
        return "m1".into();
    }
    if cmd == "qsThreadInfo" {
        return "l".into();
    }
    if cmd == "vCont?" {
        return "vCont;c;C;s;S".into();
    }
    if cmd.starts_with("Hg") || cmd.starts_with("Hc") {
        return "OK".into();
    }
    if cmd == "g" {
        let mut guard = lock_unpoisoned(inner);
        let regs = read_reg_bytes(&mut guard);
        return encode_hex(&regs);
    }
    if let Some(rest) = cmd.strip_prefix('p') {
        let Ok(reg_idx) = usize::from_str_radix(rest, 16) else {
            return "E01".into();
        };
        let mut guard = lock_unpoisoned(inner);
        let arch = guard.sim.profile().arch;
        let regs = read_reg_bytes(&mut guard);
        if arch == McuArch::Mcs51 {
            return match reg_idx {
                0 if regs.len() >= 4 => encode_hex(&regs[0..4]),
                1..=6 if 3 + reg_idx < regs.len() => encode_hex(&regs[3 + reg_idx..4 + reg_idx]),
                _ => "00".into(),
            };
        }
        let off = reg_idx * 4;
        if off + 4 <= regs.len() {
            return encode_hex(&regs[off..off + 4]);
        }
        return "00000000".into();
    }
    if let Some(rest) = cmd.strip_prefix('P') {
        let Some((idx_hex, val_hex)) = rest.split_once('=') else {
            return "E01".into();
        };
        let (Ok(idx), Some(val_bytes)) = (usize::from_str_radix(idx_hex, 16), decode_hex(val_hex))
        else {
            return "E01".into();
        };
        let mut guard = lock_unpoisoned(inner);
        let arch = guard.sim.profile().arch;
        if arch == McuArch::Mcs51 {
            if val_bytes.is_empty() {
                return "E01".into();
            }
            match idx {
                0 => {
                    if val_bytes.len() < 2 {
                        return "E01".into();
                    }
                    let mut buf = [0u8; 4];
                    let n = val_bytes.len().min(4);
                    buf[..n].copy_from_slice(&val_bytes[..n]);
                    guard
                        .sim
                        .write_register_or_mem(3, 0, u32::from_le_bytes(buf) & 0xFFFF);
                }
                1 => guard
                    .sim
                    .write_register_or_mem(1, 0xE0, val_bytes[0] as u32), // ACC
                2 => guard
                    .sim
                    .write_register_or_mem(1, 0xF0, val_bytes[0] as u32), // B
                3 => guard
                    .sim
                    .write_register_or_mem(1, 0xD0, val_bytes[0] as u32), // PSW
                4 => guard
                    .sim
                    .write_register_or_mem(1, 0x81, val_bytes[0] as u32), // SP
                5 => guard
                    .sim
                    .write_register_or_mem(1, 0x82, val_bytes[0] as u32), // DPL
                6 => guard
                    .sim
                    .write_register_or_mem(1, 0x83, val_bytes[0] as u32), // DPH
                _ => return "E01".into(),
            }
            return "OK".into();
        }
        if val_bytes.len() < 4 {
            return "E01".into();
        }
        let val = u32::from_le_bytes([val_bytes[0], val_bytes[1], val_bytes[2], val_bytes[3]]);
        match (arch, idx) {
            (McuArch::ArmCortexM, 15) | (McuArch::Riscv32, 32) => {
                guard.sim.write_register_or_mem(3, 0, val);
            }
            (McuArch::ArmCortexM, 0..=14) => {
                guard.sim.write_register_or_mem(0, idx as u32, val);
            }
            (McuArch::ArmCortexM, 16) => {
                guard.sim.write_register_or_mem(0, 16, val);
            }
            (McuArch::ArmCortexM, 17..=48) => {
                guard
                    .sim
                    .write_register_or_mem(0, 32 + (idx - 17) as u32, val);
            }
            (McuArch::ArmCortexM, 49) => {
                guard.sim.write_register_or_mem(0, 64, val);
            }
            (McuArch::Riscv32, 0..=31) => {
                guard.sim.write_register_or_mem(0, idx as u32, val);
            }
            _ => return "E01".into(),
        }
        return "OK".into();
    }
    if let Some(rest) = cmd.strip_prefix('m') {
        let Some((addr_hex, len_hex)) = rest.split_once(',') else {
            return "E01".into();
        };
        let (Ok(addr), Ok(len)) = (
            u32::from_str_radix(addr_hex, 16),
            u32::from_str_radix(len_hex, 16),
        ) else {
            return "E01".into();
        };
        let safe_len = len.min(2048);
        let guard = lock_unpoisoned(inner);
        let space = if guard.sim.profile().arch == McuArch::Mcs51 {
            0
        } else {
            2
        };
        let bytes = guard.sim.read_memory(space, addr, safe_len);
        return encode_hex(&bytes);
    }
    if let Some(rest) = cmd.strip_prefix('G') {
        let Some(bytes) = decode_hex(rest) else {
            return "E01".into();
        };
        let mut guard = lock_unpoisoned(inner);
        let arch = guard.sim.profile().arch;
        match arch {
            McuArch::Mcs51 => {
                if bytes.len() < 10 {
                    return "E01".into();
                }
                let pc = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) & 0xFFFF;
                guard.sim.write_register_or_mem(3, 0, pc);
                for (sfr, &b) in [0xE0u32, 0xF0, 0xD0, 0x81, 0x82, 0x83]
                    .iter()
                    .zip(bytes[4..10].iter())
                {
                    guard.sim.write_register_or_mem(1, *sfr, b as u32);
                }
            }
            McuArch::ArmCortexM => {
                let words = bytes.len() / 4;
                if words < 17 {
                    return "E01".into();
                }
                for i in 0..words {
                    let v = u32::from_le_bytes([
                        bytes[i * 4],
                        bytes[i * 4 + 1],
                        bytes[i * 4 + 2],
                        bytes[i * 4 + 3],
                    ]);
                    match i {
                        15 => guard.sim.write_register_or_mem(3, 0, v),
                        0..=14 | 16 => guard.sim.write_register_or_mem(0, i as u32, v),
                        17..=48 => guard.sim.write_register_or_mem(0, 32 + (i - 17) as u32, v),
                        49 => guard.sim.write_register_or_mem(0, 64, v),
                        _ => {}
                    }
                }
            }
            McuArch::Riscv32 => {
                let words = bytes.len() / 4;
                if words < 33 {
                    return "E01".into();
                }
                for i in 0..32 {
                    let v = u32::from_le_bytes([
                        bytes[i * 4],
                        bytes[i * 4 + 1],
                        bytes[i * 4 + 2],
                        bytes[i * 4 + 3],
                    ]);
                    guard.sim.write_register_or_mem(0, i as u32, v);
                }
                let pc = u32::from_le_bytes([bytes[128], bytes[129], bytes[130], bytes[131]]);
                guard.sim.write_register_or_mem(3, 0, pc);
            }
            _ => return "E01".into(),
        }
        return "OK".into();
    }
    if let Some(rest) = cmd.strip_prefix('M') {
        let Some((head, data_hex)) = rest.split_once(':') else {
            return "E01".into();
        };
        let Some((addr_hex, len_hex)) = head.split_once(',') else {
            return "E01".into();
        };
        let (Ok(addr), Ok(expected_len), Some(bytes)) = (
            u32::from_str_radix(addr_hex, 16),
            usize::from_str_radix(len_hex, 16),
            decode_hex(data_hex),
        ) else {
            return "E01".into();
        };
        if bytes.len() != expected_len {
            return "E01".into();
        }
        let mut guard = lock_unpoisoned(inner);
        for (i, &b) in bytes.iter().enumerate() {
            guard
                .sim
                .write_register_or_mem(2, addr.wrapping_add(i as u32), b as u32);
        }
        return "OK".into();
    }
    if let Some(rest) = cmd.strip_prefix('X') {
        let Some((head, raw_data)) = rest.split_once(':') else {
            return "E01".into();
        };
        let Some((addr_hex, len_hex)) = head.split_once(',') else {
            return "E01".into();
        };
        let (Ok(addr), Ok(expected_len)) = (
            u32::from_str_radix(addr_hex, 16),
            usize::from_str_radix(len_hex, 16),
        ) else {
            return "E01".into();
        };
        if expected_len == 0 {
            return "OK".into();
        }
        let bytes = pulse_sim::gdb_rsp::unescape_binary(raw_data.as_bytes());
        if bytes.len() != expected_len {
            return "E01".into();
        }
        let mut guard = lock_unpoisoned(inner);
        for (i, &b) in bytes.iter().enumerate() {
            guard
                .sim
                .write_register_or_mem(2, addr.wrapping_add(i as u32), b as u32);
        }
        return "OK".into();
    }
    if let Some(rest) = cmd.strip_prefix("Z0,").or_else(|| cmd.strip_prefix("Z1,")) {
        let Some((addr_hex, _)) = rest.split_once(',') else {
            return "E01".into();
        };
        let Ok(addr) = u32::from_str_radix(addr_hex, 16) else {
            return "E01".into();
        };
        lock_unpoisoned(inner).sim.set_breakpoint(addr, true);
        return "OK".into();
    }
    if let Some(rest) = cmd.strip_prefix("z0,").or_else(|| cmd.strip_prefix("z1,")) {
        let Some((addr_hex, _)) = rest.split_once(',') else {
            return "E01".into();
        };
        let Ok(addr) = u32::from_str_radix(addr_hex, 16) else {
            return "E01".into();
        };
        lock_unpoisoned(inner).sim.set_breakpoint(addr, false);
        return "OK".into();
    }
    if let Some((wp_kind, enabled, rest)) = parse_watchpoint_packet(cmd) {
        let Some((addr_hex, len_hex)) = rest.split_once(',') else {
            return "E01".into();
        };
        let (Ok(addr), Ok(len)) = (
            u32::from_str_radix(addr_hex, 16),
            u32::from_str_radix(len_hex, 16),
        ) else {
            return "E01".into();
        };
        let ok = lock_unpoisoned(inner)
            .sim
            .set_watchpoint(addr, len.max(1), wp_kind, enabled);
        return if ok { "OK".into() } else { String::new() };
    }
    if cmd == "s"
        || cmd == "vCont;s"
        || cmd.starts_with("vCont;s:")
        || cmd == "vCont;S"
        || cmd.starts_with("vCont;S:")
    {
        let mut guard = lock_unpoisoned(inner);
        guard.sim.step();
        if let Some(hit) = guard.sim.take_watchpoint_hit() {
            return format_watchpoint_stop(hit);
        }
        return "S05".into();
    }
    if let Some(hex_cmd) = cmd.strip_prefix("qRcmd,") {
        let Some(bytes) = decode_hex(hex_cmd) else {
            return "E01".into();
        };
        let text = String::from_utf8_lossy(&bytes).trim().to_ascii_lowercase();
        let mut guard = lock_unpoisoned(inner);
        let msg = if text == "reset" || text == "monitor reset" {
            guard.sim.reset();
            "Target reset.\n".to_string()
        } else {
            let prof = guard.sim.profile();
            format!(
                "Pulse Target: {} ({}) PC=0x{:08X} cycles={}\n",
                prof.name,
                prof.arch.as_str(),
                guard.sim.pc(),
                guard.sim.total_cycles()
            )
        };
        return encode_hex(msg.as_bytes());
    }
    String::new()
}

fn parse_watchpoint_packet(cmd: &str) -> Option<(WatchpointKind, bool, &str)> {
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
    use pulse_sim::{FirmwareImage, Simulator};
    use std::path::PathBuf;

    fn send_and_read_rsp(stream: &mut TcpStream, cmd: &str) -> String {
        let csum: u8 = cmd.as_bytes().iter().fold(0u8, |a, &b| a.wrapping_add(b));
        let pkt = format!("${cmd}#{csum:02x}");
        stream.write_all(pkt.as_bytes()).unwrap();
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

        let inner = Arc::new(Mutex::new(SimInner {
            sim: ActiveSession::Native(Box::new(sim)),
            c_source: None,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        }));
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

        let inner = Arc::new(Mutex::new(SimInner {
            sim: ActiveSession::Native(Box::new(sim)),
            c_source: None,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        }));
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

        let inner = Arc::new(Mutex::new(SimInner {
            sim: ActiveSession::Native(Box::new(sim)),
            c_source: None,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        }));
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
}
