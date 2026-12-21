use std::io::{ErrorKind, Read};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use pulse_sim::gdb_rsp::{decode_hex, encode_hex};
use pulse_sim::wire_v2::{decode_wire_v2, TlvType};
use pulse_sim::McuArch;

use crate::state::lock_unpoisoned;
use crate::SimInner;

use super::{format_watchpoint_stop, parse_watchpoint_packet};

pub(super) fn run_continue(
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

pub(super) fn handle_command(cmd: &str, inner: &Arc<Mutex<SimInner>>) -> String {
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
