//! MCP 工具定义与分派实现（9 个嵌入式仿真/调试工具）。

use std::cmp;
use std::collections::BTreeMap;

use pulse_gdb::parse_pin_name;
use pulse_sim::plugin::{escape_json, JsonValue};
use pulse_sim::wire_v2::{decode_wire_v2, TlvType};
use pulse_sim::{EventKind, McuArch, PinLevel, SimSession, SourceStepMode, MCU_PROFILES};

use crate::jsonrpc::{json_str, tool_error_result, tool_text_result};
use crate::session::{write_ppm_rgb, CreateSessionParams, SessionManager};

const DEFAULT_RUN_CYCLES: u64 = 1_000_000;
const MAX_RUN_CYCLES: u64 = 50_000_000;

pub fn tools_list_json() -> &'static str {
    r#"{"tools":[
{"name":"pulse_list_mcus","description":"List built-in Pulse MCU profiles with optional arch/engine filters.","inputSchema":{"type":"object","properties":{"arch":{"type":"string","description":"mcs51|arm-cm|riscv32|xtensa"},"engine":{"type":"string","description":"rust-native|qemu"}}}},
{"name":"pulse_create_session","description":"Create a persistent simulation session and load a firmware (.elf/.ihx/.hex/.bin).","inputSchema":{"type":"object","required":["mcu","firmware_path"],"properties":{"mcu":{"type":"string"},"firmware_path":{"type":"string"},"base_addr":{"type":["string","number"]},"semihosting":{"type":"boolean"},"rtt":{"type":"boolean"},"tft":{"type":"string","description":"st7789|ili9341|st7735|gc9a01"},"plugins":{"type":"array","items":{"type":"string"}}}}},
{"name":"pulse_close_session","description":"Close and release a simulation session.","inputSchema":{"type":"object","required":["session_id"],"properties":{"session_id":{"type":"string"}}}},
{"name":"pulse_run","description":"Execute simulation cycles up to max_cycles, stopping on halt, breakpoint, fault, or semihost exit.","inputSchema":{"type":"object","required":["session_id"],"properties":{"session_id":{"type":"string"},"max_cycles":{"type":"number"},"stop_on_halt":{"type":"boolean"}}}},
{"name":"pulse_debug_step","description":"Step instruction or C source line (ins|into|over|out).","inputSchema":{"type":"object","required":["session_id"],"properties":{"session_id":{"type":"string"},"mode":{"type":"string","enum":["ins","into","over","out"]},"count":{"type":"number"}}}},
{"name":"pulse_set_breakpoint","description":"Set or clear a breakpoint by address or source file:line.","inputSchema":{"type":"object","required":["session_id"],"properties":{"session_id":{"type":"string"},"addr":{"type":["string","number"]},"file":{"type":"string"},"line":{"type":"number"},"enabled":{"type":"boolean"}}}},
{"name":"pulse_inspect","description":"Inspect regs, mem, disasm, stack, locals, or globals in a session.","inputSchema":{"type":"object","required":["session_id","what"],"properties":{"session_id":{"type":"string"},"what":{"type":"string","enum":["regs","mem","disasm","stack","locals","globals"]},"space":{"type":"number"},"addr":{"type":["string","number"]},"len":{"type":"number"},"count":{"type":"number"},"frame":{"type":"number"}}}},
{"name":"pulse_inject","description":"Inject UART RX bytes, GPIO pin level/analog mV, or bus peripheral parameter.","inputSchema":{"type":"object","required":["session_id"],"properties":{"session_id":{"type":"string"},"uart_rx":{"type":"string"},"pin":{"type":"string"},"level":{"type":"number"},"analog_mv":{"type":"number"},"bus_index":{"type":"number"},"bus_key":{"type":"string"},"bus_value":{"type":"number"}}}},
{"name":"pulse_capture_tft","description":"Capture current TFT LCD framebuffer as a P6 PPM image inside the workspace.","inputSchema":{"type":"object","required":["session_id","out_path"],"properties":{"session_id":{"type":"string"},"out_path":{"type":"string"}}}}
]}"#
}

pub fn dispatch_tool(
    mgr: &mut SessionManager,
    name: &str,
    args: &BTreeMap<String, JsonValue>,
) -> String {
    let res = match name {
        "pulse_list_mcus" => tool_list_mcus(args),
        "pulse_create_session" => tool_create_session(mgr, args),
        "pulse_close_session" => tool_close_session(mgr, args),
        "pulse_run" => tool_run(mgr, args),
        "pulse_debug_step" => tool_debug_step(mgr, args),
        "pulse_set_breakpoint" => tool_set_breakpoint(mgr, args),
        "pulse_inspect" => tool_inspect(mgr, args),
        "pulse_inject" => tool_inject(mgr, args),
        "pulse_capture_tft" => tool_capture_tft(mgr, args),
        _ => Err(format!("Unknown tool: {name}")),
    };
    match res {
        Ok(text) => tool_text_result(&text),
        Err(err) => tool_error_result(&err),
    }
}

fn req_str<'a>(args: &'a BTreeMap<String, JsonValue>, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(JsonValue::as_str)
        .ok_or_else(|| format!("Missing required string argument '{key}'"))
}

fn opt_u32(args: &BTreeMap<String, JsonValue>, key: &str) -> Option<u32> {
    args.get(key)
        .and_then(JsonValue::as_u64_flexible)
        .map(|v| v as u32)
}

fn is_spin_loop(sim: &pulse_sim::Simulator, arch: McuArch) -> bool {
    let pc = sim.pc();
    match arch {
        McuArch::Mcs51 => pc <= 0xFFFE && sim.read_memory(0, pc, 2).as_slice() == [0x80, 0xFE],
        McuArch::ArmCortexM => sim.read_memory(2, pc & !1, 2).as_slice() == [0xFE, 0xE7],
        McuArch::Riscv32 => {
            let ins = sim.read_memory(2, pc, 4);
            (ins.len() >= 2 && ins[0..2] == [0x01, 0xA0])
                || (ins.len() >= 4 && ins[0..4] == [0x6F, 0x00, 0x00, 0x00])
        }
        _ => false,
    }
}

fn tool_list_mcus(args: &BTreeMap<String, JsonValue>) -> Result<String, String> {
    let arch_filter = args.get("arch").and_then(JsonValue::as_str);
    let engine_filter = args.get("engine").and_then(JsonValue::as_str);
    let mut items = Vec::new();
    for p in MCU_PROFILES {
        if let Some(a) = arch_filter {
            if !p.arch.as_str().eq_ignore_ascii_case(a) {
                continue;
            }
        }
        if let Some(e) = engine_filter {
            if !p.runtime_engine.as_str().eq_ignore_ascii_case(e) {
                continue;
            }
        }
        items.push(p.to_json());
    }
    Ok(format!("[{}]", items.join(",")))
}

fn tool_create_session(
    mgr: &mut SessionManager,
    args: &BTreeMap<String, JsonValue>,
) -> Result<String, String> {
    let mcu = req_str(args, "mcu")?;
    let fw_raw = req_str(args, "firmware_path")?;
    let fw_path = mgr.resolve_path(fw_raw, true)?;
    let base_addr = opt_u32(args, "base_addr");
    let semihosting = args
        .get("semihosting")
        .and_then(JsonValue::as_bool)
        .unwrap_or(false);
    let rtt = args
        .get("rtt")
        .and_then(JsonValue::as_bool)
        .unwrap_or(false);
    let tft = args.get("tft").and_then(JsonValue::as_str);
    let plugins: Vec<String> = args
        .get("plugins")
        .and_then(JsonValue::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(JsonValue::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let (id, loaded) = mgr.create_session(CreateSessionParams {
        mcu_id: mcu,
        fw_path: &fw_path,
        base_addr,
        semihosting,
        rtt,
        tft_spec: tft,
        plugins: &plugins,
    })?;
    let sess = mgr.get(&id)?;
    Ok(format!(
        "{{\"session_id\":{},\"mcu\":{},\"arch\":{},\"loaded_bytes\":{},\"pc\":\"0x{:08X}\"}}",
        json_str(&id),
        json_str(sess.profile.id),
        json_str(sess.profile.arch.as_str()),
        loaded,
        sess.sim.pc()
    ))
}

fn tool_close_session(
    mgr: &mut SessionManager,
    args: &BTreeMap<String, JsonValue>,
) -> Result<String, String> {
    let id = req_str(args, "session_id")?;
    let closed = mgr.close(id);
    Ok(format!(
        "{{\"session_id\":{},\"closed\":{closed}}}",
        json_str(id)
    ))
}

fn tool_run(
    mgr: &mut SessionManager,
    args: &BTreeMap<String, JsonValue>,
) -> Result<String, String> {
    let id = req_str(args, "session_id")?;
    let max_cycles = args
        .get("max_cycles")
        .and_then(JsonValue::as_u64_flexible)
        .unwrap_or(DEFAULT_RUN_CYCLES)
        .clamp(1, MAX_RUN_CYCLES);
    let stop_on_halt = args
        .get("stop_on_halt")
        .and_then(JsonValue::as_bool)
        .unwrap_or(true);

    let sess = mgr.get_mut(id)?;
    let mut executed = 0u64;
    let mut pin_changes = 0usize;
    let mut i2c_events = 0usize;
    let mut spi_events = 0usize;
    let mut fault_events = 0usize;
    let mut exit_reason = "budget_reached".to_string();

    while executed < max_cycles {
        let budget = cmp::min(100_000, max_cycles - executed);
        let status = sess.sim.run_frame(budget);
        let frame = sess.sim.take_frame();
        if let Ok(dec) = decode_wire_v2(&frame) {
            for ev in &dec.events {
                match ev.kind {
                    EventKind::UartTx => sess.uart_tx.push((ev.value & 0xFF) as u8),
                    EventKind::PinChange => pin_changes += 1,
                    EventKind::I2cTx => i2c_events += 1,
                    EventKind::SpiXfer => spi_events += 1,
                    EventKind::Fault => fault_events += 1,
                    _ => {}
                }
            }
        }
        let semi = sess.sim.take_semihost_output();
        if !semi.is_empty() {
            sess.semihost_out.extend_from_slice(&semi);
        }
        if let Some(mon) = sess.rtt_mon.as_mut() {
            let mut pending_writes: Vec<(u32, u32)> = Vec::new();
            let chunk = mon.poll_up0(
                &|addr, len| sess.sim.read_memory(2, addr, len),
                &mut |addr, val| pending_writes.push((addr, val)),
            );
            for (addr, val) in pending_writes {
                for (i, b) in val.to_le_bytes().into_iter().enumerate() {
                    sess.sim
                        .write_register_or_mem(2, addr.wrapping_add(i as u32), b as u32);
                }
            }
            if !chunk.is_empty() {
                sess.rtt_out.extend_from_slice(&chunk);
            }
        }
        executed += budget;
        match status {
            1 => {
                exit_reason = "breakpoint".into();
                break;
            }
            2 => {
                exit_reason = "fault".into();
                break;
            }
            3 => {
                exit_reason = "halted".into();
                break;
            }
            4 => {
                exit_reason = format!(
                    "semihost_exit({})",
                    sess.sim.semihost_exit_code().unwrap_or(0)
                );
                break;
            }
            _ => {
                if stop_on_halt && is_spin_loop(&sess.sim, sess.profile.arch) {
                    exit_reason = "spin_loop".into();
                    break;
                }
            }
        }
    }

    let uart_s = String::from_utf8_lossy(&sess.uart_tx);
    let semi_s = String::from_utf8_lossy(&sess.semihost_out);
    let rtt_s = String::from_utf8_lossy(&sess.rtt_out);
    Ok(format!(
        "{{\"exit_reason\":{},\"cycles\":{},\"pc\":\"0x{:08X}\",\"uart_tx\":{},\"semihost_out\":{},\"rtt_out\":{},\"events\":{{\"pin_change\":{pin_changes},\"i2c_tx\":{i2c_events},\"spi_xfer\":{spi_events},\"fault\":{fault_events}}}}}",
        json_str(&exit_reason),
        sess.sim.total_cycles(),
        sess.sim.pc(),
        json_str(&uart_s),
        json_str(&semi_s),
        json_str(&rtt_s),
    ))
}

fn tool_debug_step(
    mgr: &mut SessionManager,
    args: &BTreeMap<String, JsonValue>,
) -> Result<String, String> {
    let id = req_str(args, "session_id")?;
    let mode = args
        .get("mode")
        .and_then(JsonValue::as_str)
        .unwrap_or("ins");
    let count = opt_u32(args, "count").unwrap_or(1).clamp(1, 1000) as usize;
    let sess = mgr.get_mut(id)?;
    let mut last_status = 0u8;
    for _ in 0..count {
        last_status = match mode {
            "into" => sess.sim.step_source(SourceStepMode::Into, 200_000),
            "over" => sess.sim.step_source(SourceStepMode::Over, 200_000),
            "out" => sess.sim.step_source(SourceStepMode::Out, 200_000),
            _ => {
                sess.sim.step();
                sess.sim.last_status()
            }
        };
        if last_status != 0 {
            break;
        }
    }
    let loc = sess
        .sim
        .lookup_pc(sess.sim.pc())
        .map(|l| format!("\"{}:{}\"", escape_json(&l.file), l.line))
        .unwrap_or_else(|| "null".into());
    Ok(format!(
        "{{\"pc\":\"0x{:08X}\",\"cycles\":{},\"status\":{last_status},\"source_loc\":{loc}}}",
        sess.sim.pc(),
        sess.sim.total_cycles()
    ))
}

fn tool_set_breakpoint(
    mgr: &mut SessionManager,
    args: &BTreeMap<String, JsonValue>,
) -> Result<String, String> {
    let id = req_str(args, "session_id")?;
    let enabled = args
        .get("enabled")
        .and_then(JsonValue::as_bool)
        .unwrap_or(true);
    let sess = mgr.get_mut(id)?;

    if let Some(addr) = opt_u32(args, "addr") {
        sess.sim.set_breakpoint(addr, enabled);
        return Ok(format!(
            "{{\"addr\":\"0x{addr:08X}\",\"enabled\":{enabled}}}"
        ));
    }
    if let (Some(file), Some(line)) = (
        args.get("file").and_then(JsonValue::as_str),
        opt_u32(args, "line"),
    ) {
        let resolved = sess.sim.toggle_source_breakpoint(file, line, enabled);
        return match resolved {
            Some(addr) => Ok(format!(
                "{{\"file\":{},\"line\":{line},\"addr\":\"0x{addr:08X}\",\"enabled\":{enabled}}}",
                json_str(file)
            )),
            None => Err(format!("No code address mapped to {file}:{line}")),
        };
    }
    Err("Provide either 'addr' or both 'file' and 'line'".into())
}

fn tool_inspect(
    mgr: &mut SessionManager,
    args: &BTreeMap<String, JsonValue>,
) -> Result<String, String> {
    let id = req_str(args, "session_id")?;
    let what = req_str(args, "what")?;
    let sess = mgr.get_mut(id)?;
    match what {
        "regs" => {
            let frame = sess.sim.peek_frame();
            let dec = decode_wire_v2(&frame).map_err(|e| format!("Wire decode failed: {e}"))?;
            let mut out = format!(
                "{{\"pc\":\"0x{:08X}\",\"cycles\":{},\"arch\":{}",
                dec.header.pc,
                dec.header.total_cycles,
                json_str(sess.profile.arch.as_str())
            );
            for tlv in &dec.tlvs {
                match (sess.profile.arch, TlvType::from_u8(tlv.raw_type)) {
                    (McuArch::ArmCortexM, Some(TlvType::CoreRegsArmCm))
                        if tlv.payload.len() >= 68 =>
                    {
                        let regs: Vec<String> = (0..17)
                            .map(|i| {
                                let w = u32::from_le_bytes([
                                    tlv.payload[i * 4],
                                    tlv.payload[i * 4 + 1],
                                    tlv.payload[i * 4 + 2],
                                    tlv.payload[i * 4 + 3],
                                ]);
                                format!("\"0x{w:08X}\"")
                            })
                            .collect();
                        out.push_str(&format!(",\"r\":[{}]", regs.join(",")));
                    }
                    (McuArch::Riscv32, Some(TlvType::CoreRegsRiscv32))
                        if tlv.payload.len() >= 132 =>
                    {
                        let regs: Vec<String> = (0..32)
                            .map(|i| {
                                let w = u32::from_le_bytes([
                                    tlv.payload[i * 4],
                                    tlv.payload[i * 4 + 1],
                                    tlv.payload[i * 4 + 2],
                                    tlv.payload[i * 4 + 3],
                                ]);
                                format!("\"0x{w:08X}\"")
                            })
                            .collect();
                        out.push_str(&format!(",\"x\":[{}]", regs.join(",")));
                    }
                    (McuArch::Mcs51, Some(TlvType::CoreRegsMcs51)) if tlv.payload.len() >= 392 => {
                        let sfr = &tlv.payload[264..392];
                        out.push_str(&format!(
                            ",\"a\":\"0x{:02X}\",\"b\":\"0x{:02X}\",\"psw\":\"0x{:02X}\",\"sp\":\"0x{:02X}\",\"dptr\":\"0x{:02X}{:02X}\"",
                            sfr[0xE0 - 0x80],
                            sfr[0xF0 - 0x80],
                            sfr[0xD0 - 0x80],
                            sfr[0x81 - 0x80],
                            sfr[0x83 - 0x80],
                            sfr[0x82 - 0x80]
                        ));
                    }
                    _ => {}
                }
            }
            out.push('}');
            Ok(out)
        }
        "mem" => {
            let space = opt_u32(args, "space").unwrap_or(if sess.profile.arch == McuArch::Mcs51 {
                0
            } else {
                2
            }) as u8;
            let addr = opt_u32(args, "addr").unwrap_or(sess.sim.pc());
            let len = opt_u32(args, "len").unwrap_or(64).clamp(1, 4096);
            let bytes = sess.sim.read_memory(space, addr, len);
            let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            Ok(format!(
                "{{\"space\":{space},\"addr\":\"0x{addr:08X}\",\"len\":{},\"hex\":\"{hex}\"}}",
                bytes.len()
            ))
        }
        "disasm" => {
            let addr = opt_u32(args, "addr").unwrap_or(sess.sim.pc());
            let count = opt_u32(args, "count").unwrap_or(16).clamp(1, 200) as usize;
            Ok(sess.sim.disassemble(addr, count))
        }
        "stack" => Ok(sess.sim.get_call_stack_tsv()),
        "locals" => {
            let frame = opt_u32(args, "frame").unwrap_or(0) as usize;
            Ok(sess.sim.get_frame_locals_tsv(frame))
        }
        "globals" => Ok(sess.sim.get_globals_tsv()),
        other => Err(format!("Unknown inspect target '{other}'")),
    }
}

fn tool_inject(
    mgr: &mut SessionManager,
    args: &BTreeMap<String, JsonValue>,
) -> Result<String, String> {
    let id = req_str(args, "session_id")?;
    let sess = mgr.get_mut(id)?;
    let mut actions = Vec::new();

    if let Some(rx) = args.get("uart_rx").and_then(JsonValue::as_str) {
        let n = sess.sim.uart_rx_bytes(rx.as_bytes());
        actions.push(format!("uart_rx={n}B"));
    }
    if let Some(pin_name) = args.get("pin").and_then(JsonValue::as_str) {
        let pin_id = parse_pin_name(sess.profile.arch, pin_name).ok_or_else(|| {
            format!(
                "Invalid pin '{pin_name}' for {}",
                sess.profile.arch.as_str()
            )
        })?;
        let level = if let Some(mv) = opt_u32(args, "analog_mv") {
            PinLevel::Analog(mv.min(u16::MAX as u32) as u16)
        } else {
            let v = opt_u32(args, "level").unwrap_or(1);
            if v == 0 {
                PinLevel::Low
            } else {
                PinLevel::High
            }
        };
        sess.sim.set_pin_input(pin_id, level);
        actions.push(format!("pin={pin_name}"));
    }
    if let (Some(idx), Some(key), Some(val)) = (
        opt_u32(args, "bus_index"),
        args.get("bus_key").and_then(JsonValue::as_str),
        args.get("bus_value").and_then(JsonValue::as_f64),
    ) {
        sess.sim.set_bus_device_param(idx as usize, key, val);
        actions.push(format!("bus[{idx}].{key}={val}"));
    }
    if actions.is_empty() {
        return Err("Provide at least one of uart_rx, pin, or bus_index/bus_key/bus_value".into());
    }
    Ok(format!(
        "{{\"injected\":{}}}",
        json_str(&actions.join(", "))
    ))
}

fn tool_capture_tft(
    mgr: &mut SessionManager,
    args: &BTreeMap<String, JsonValue>,
) -> Result<String, String> {
    let id = req_str(args, "session_id")?;
    let out_raw = req_str(args, "out_path")?;
    let out_path = mgr.resolve_path(out_raw, false)?;
    let sess = mgr.get(id)?;
    let (w, h) = sess.tft_dims.ok_or_else(|| {
        "No TFT attached to this session (pass tft in pulse_create_session)".to_string()
    })?;
    let fb = sess
        .sim
        .tft_render_rgba()
        .ok_or_else(|| "Failed to render TFT framebuffer".to_string())?;
    let non_black = write_ppm_rgb(&out_path, w, h, &fb)?;
    Ok(format!(
        "{{\"path\":{},\"width\":{w},\"height\":{h},\"non_black_pixels\":{non_black}}}",
        json_str(&out_path.to_string_lossy())
    ))
}
