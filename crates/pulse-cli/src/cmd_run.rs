use std::cmp;
use std::path::PathBuf;
use std::process;

use pulse_sim::display::{SpiTftBinding, TftController};
use pulse_sim::memory::{
    ACC, B, DPH, DPL, IE, IP, IPH, PCON, PSW, SP, WDT_CONTR_STC12, WDT_CONTR_STC89,
};
use pulse_sim::wire_v2::{decode_wire_v2, TlvType};
use pulse_sim::{EventKind, McuArch, McuProfile, Simulator};

use crate::{compile_with_sdcc, load_firmware_into_sim, parse_hex_u32, resolve_profile_or_exit};

pub(crate) fn is_halt_spin_loop(sim: &Simulator, arch: McuArch) -> bool {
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

fn format_mcs51_final_state(payload: &[u8], pc: u32, profile: &McuProfile) -> Vec<String> {
    let mut lines = Vec::new();
    if payload.len() < 4 + 4 + 256 + 128 {
        lines.push(format!("PC={pc:04X}"));
        return lines;
    }
    let pins = &payload[0..4];
    let latches = &payload[4..8];
    let sfr = &payload[264..392];

    let psw = sfr[(PSW - 0x80) as usize];
    let cy = (psw & 0x80) != 0;
    let ac = (psw & 0x40) != 0;
    let ov = (psw & 0x04) != 0;
    let par = (psw & 0x01) != 0;
    lines.push(format!(
        "PC={:04X}  CY={} AC={} OV={} P={}  A={:02X}  B={:02X}",
        pc,
        cy as u8,
        ac as u8,
        ov as u8,
        par as u8,
        sfr[(ACC - 0x80) as usize],
        sfr[(B - 0x80) as usize]
    ));
    let dptr = ((sfr[(DPH - 0x80) as usize] as u16) << 8) | (sfr[(DPL - 0x80) as usize] as u16);
    lines.push(format!(
        "SP={:02X}  DPL={:02X}  DPH={:02X}  DPTR={:04X}",
        sfr[(SP - 0x80) as usize],
        sfr[(DPL - 0x80) as usize],
        sfr[(DPH - 0x80) as usize],
        dptr
    ));
    lines.push(format!(
        "IE={:02X}  IP={:02X}  PCON={:02X}",
        sfr[(IE - 0x80) as usize],
        sfr[(IP - 0x80) as usize],
        sfr[(PCON - 0x80) as usize]
    ));
    let mcs = profile.features.mcs51_or_default();
    if mcs.has_auxr {
        lines.push(format!("IPH={:02X}", sfr[(IPH - 0x80) as usize]));
    }
    if mcs.has_wdt {
        let wdt_addr = if mcs.has_1t_timers {
            WDT_CONTR_STC12
        } else {
            WDT_CONTR_STC89
        };
        lines.push(format!(
            "WDT_CONTR={:02X} (@ {wdt_addr:#04X})",
            sfr[(wdt_addr - 0x80) as usize]
        ));
    }

    lines.push(String::new());
    lines.push("=== Port Levels ===".into());
    for p in 0..4u8 {
        lines.push(format!(
            "P{p}={:02X}  latch={:02X}  (SFR @ {:#04X})",
            pins[p as usize],
            latches[p as usize],
            0x80 + p * 0x10
        ));
    }
    lines
}

struct TftPinsOverride {
    spi: u8,
    dc: u8,
    cs: Option<u8>,
    rst: Option<u8>,
    bl: Option<u8>,
}

fn parse_tft_pins_override(raw: &str) -> Result<TftPinsOverride, String> {
    let parts: Vec<&str> = raw.split(':').collect();
    if parts.len() < 2 || parts.len() > 5 {
        return Err(format!(
            "Invalid --tft-pins '{raw}' (expected SPI:DC[:CS[:RST[:BL]]])"
        ));
    }
    let parse_u8 = |s: &str, name: &str| {
        s.trim()
            .parse::<u8>()
            .map_err(|_| format!("Invalid {name} pin in --tft-pins: {s}"))
    };
    let parse_opt = |idx: usize, name: &str| -> Result<Option<u8>, String> {
        match parts.get(idx).map(|s| s.trim()) {
            None | Some("") | Some("-") | Some("-1") => Ok(None),
            Some(s) => Ok(Some(parse_u8(s, name)?)),
        }
    };
    Ok(TftPinsOverride {
        spi: parse_u8(parts[0], "SPI")?,
        dc: parse_u8(parts[1], "DC")?,
        cs: parse_opt(2, "CS")?,
        rst: parse_opt(3, "RST")?,
        bl: parse_opt(4, "BL")?,
    })
}

fn build_cli_tft_binding(
    spec: &str,
    arch: McuArch,
    pins_override: Option<&str>,
) -> Result<SpiTftBinding, String> {
    let ctrl = TftController::parse(spec).ok_or_else(|| {
        format!("Unknown TFT controller '{spec}' (expected st7789|ili9341|st7735|gc9a01)")
    })?;
    let cfg = ctrl.default_config();
    let binding = if let Some(raw) = pins_override {
        let p = parse_tft_pins_override(raw)?;
        SpiTftBinding::new(p.spi, p.cs, p.dc, p.rst, p.bl, cfg)
    } else {
        match (arch, ctrl) {
            (McuArch::Riscv32, TftController::Gc9a01) => {
                SpiTftBinding::new(2, Some(10), 2, Some(3), Some(1), cfg)
            }
            (McuArch::Riscv32, _) => SpiTftBinding::new(2, Some(7), 2, Some(3), Some(10), cfg),
            _ => SpiTftBinding::new(1, Some(4), 3, Some(2), Some(1), cfg),
        }
    };
    Ok(binding)
}

fn write_ppm_rgb(
    path: &std::path::Path,
    width: u16,
    height: u16,
    rgba: &[u8],
) -> Result<(), String> {
    let mut out = Vec::with_capacity(32 + (width as usize) * (height as usize) * 3);
    out.extend_from_slice(format!("P6\n{width} {height}\n255\n").as_bytes());
    for px in rgba.as_chunks::<4>().0 {
        out.push(px[0]);
        out.push(px[1]);
        out.push(px[2]);
    }
    std::fs::write(path, out).map_err(|e| format!("Failed to write {}: {e}", path.display()))
}

pub(crate) fn format_frame_state(frame: &[u8], profile: &McuProfile) -> Option<Vec<String>> {
    let dec = decode_wire_v2(frame).ok()?;
    let mut lines = Vec::new();
    let read_u32 = |buf: &[u8], off: usize| -> u32 {
        u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
    };
    let mut gpio_payload: Option<&[u8]> = None;
    for tlv in &dec.tlvs {
        match TlvType::from_u8(tlv.raw_type) {
            Some(TlvType::CoreRegsMcs51) => {
                lines.extend(format_mcs51_final_state(
                    tlv.payload,
                    dec.header.pc,
                    profile,
                ));
            }
            Some(TlvType::CoreRegsArmCm) if tlv.payload.len() >= 80 => {
                let sp = read_u32(tlv.payload, 13 * 4);
                let lr = read_u32(tlv.payload, 14 * 4);
                let pc = read_u32(tlv.payload, 15 * 4);
                let xpsr = read_u32(tlv.payload, 64);
                let msp = read_u32(tlv.payload, 68);
                let psp = read_u32(tlv.payload, 72);
                let primask = read_u32(tlv.payload, 76);
                let extra = if tlv.payload.len() >= 92 {
                    format!(
                        "  BASEPRI={:02X}  FAULTMASK={}  CONTROL={:X}",
                        read_u32(tlv.payload, 80) & 0xFF,
                        read_u32(tlv.payload, 84) & 1,
                        read_u32(tlv.payload, 88) & 7
                    )
                } else {
                    String::new()
                };
                lines.push(format!(
                    "PC={pc:08X}  SP={sp:08X}  LR={lr:08X}  xPSR={xpsr:08X}  MSP={msp:08X}  PSP={psp:08X}  PRIMASK={primask}{extra}"
                ));
                for row in 0..3 {
                    let base = row * 4;
                    lines.push(format!(
                        "R{:<2}={:08X}  R{:<2}={:08X}  R{:<2}={:08X}  R{:<2}={:08X}",
                        base,
                        read_u32(tlv.payload, base * 4),
                        base + 1,
                        read_u32(tlv.payload, (base + 1) * 4),
                        base + 2,
                        read_u32(tlv.payload, (base + 2) * 4),
                        base + 3,
                        read_u32(tlv.payload, (base + 3) * 4),
                    ));
                }
                lines.push(format!("R12={:08X}", read_u32(tlv.payload, 12 * 4)));
            }
            Some(TlvType::FpuRegsArmCm) if tlv.payload.len() >= 136 => {
                let fpscr = read_u32(tlv.payload, 128);
                let fpccr = read_u32(tlv.payload, 132);
                let active_s: Vec<(usize, u32)> = (0..32)
                    .filter_map(|i| {
                        let bits = read_u32(tlv.payload, i * 4);
                        (bits != 0).then_some((i, bits))
                    })
                    .collect();
                if fpscr != 0 || (fpccr & 1) != 0 || !active_s.is_empty() {
                    let lspact_tag = if (fpccr & 1) != 0 { " [LSPACT]" } else { "" };
                    lines.push(format!(
                        "FPU: FPSCR={fpscr:08X}  FPCCR={fpccr:08X}{lspact_tag}"
                    ));
                    for chunk in active_s.chunks(4) {
                        let row: Vec<String> = chunk
                            .iter()
                            .map(|&(i, bits)| {
                                format!("S{:<2}={:.6} ({bits:08X})", i, f32::from_bits(bits))
                            })
                            .collect();
                        lines.push(row.join("  "));
                    }
                }
            }
            Some(TlvType::CoreRegsRiscv32) if tlv.payload.len() >= 144 => {
                let pc = read_u32(tlv.payload, 128);
                let mstatus = read_u32(tlv.payload, 132);
                let mcause = read_u32(tlv.payload, 136);
                let mepc = read_u32(tlv.payload, 140);
                lines.push(format!(
                    "PC={pc:08X}  mstatus={mstatus:08X}  mcause={mcause:08X}  mepc={mepc:08X}"
                ));
                lines.push(format!(
                    "ra={:08X}  sp={:08X}  gp={:08X}  tp={:08X}",
                    read_u32(tlv.payload, 4),
                    read_u32(tlv.payload, 8),
                    read_u32(tlv.payload, 12),
                    read_u32(tlv.payload, 16)
                ));
                lines.push(format!(
                    "a0={:08X}  a1={:08X}  a2={:08X}  a3={:08X}  a4={:08X}  a5={:08X}  a6={:08X}  a7={:08X}",
                    read_u32(tlv.payload, 10 * 4),
                    read_u32(tlv.payload, 11 * 4),
                    read_u32(tlv.payload, 12 * 4),
                    read_u32(tlv.payload, 13 * 4),
                    read_u32(tlv.payload, 14 * 4),
                    read_u32(tlv.payload, 15 * 4),
                    read_u32(tlv.payload, 16 * 4),
                    read_u32(tlv.payload, 17 * 4),
                ));
                lines.push(format!(
                    "t0={:08X}  t1={:08X}  t2={:08X}  t3={:08X}  t4={:08X}  t5={:08X}  t6={:08X}",
                    read_u32(tlv.payload, 5 * 4),
                    read_u32(tlv.payload, 6 * 4),
                    read_u32(tlv.payload, 7 * 4),
                    read_u32(tlv.payload, 28 * 4),
                    read_u32(tlv.payload, 29 * 4),
                    read_u32(tlv.payload, 30 * 4),
                    read_u32(tlv.payload, 31 * 4),
                ));
                lines.push(format!(
                    "s0={:08X}  s1={:08X}  s2={:08X}  s3={:08X}  s4={:08X}  s5={:08X}",
                    read_u32(tlv.payload, 8 * 4),
                    read_u32(tlv.payload, 9 * 4),
                    read_u32(tlv.payload, 18 * 4),
                    read_u32(tlv.payload, 19 * 4),
                    read_u32(tlv.payload, 20 * 4),
                    read_u32(tlv.payload, 21 * 4),
                ));
                lines.push(format!(
                    "s6={:08X}  s7={:08X}  s8={:08X}  s9={:08X}  s10={:08X} s11={:08X}",
                    read_u32(tlv.payload, 22 * 4),
                    read_u32(tlv.payload, 23 * 4),
                    read_u32(tlv.payload, 24 * 4),
                    read_u32(tlv.payload, 25 * 4),
                    read_u32(tlv.payload, 26 * 4),
                    read_u32(tlv.payload, 27 * 4),
                ));
            }
            Some(TlvType::GpioSnapshot) if tlv.payload.len() >= 4 => {
                gpio_payload = Some(tlv.payload);
            }
            _ => {}
        }
    }

    if let Some(gp) = gpio_payload {
        if profile.arch != McuArch::Mcs51 {
            let pin_count = u16::from_le_bytes([gp[0], gp[1]]) as usize;
            let bank_bytes = pin_count.div_ceil(8);
            if gp.len() >= 4 + bank_bytes * 2 {
                lines.push(String::new());
                lines.push(format!("=== GPIO Levels ({pin_count} pins) ==="));
                let levels = &gp[4..4 + bank_bytes];
                let dirs = &gp[4 + bank_bytes..4 + bank_bytes * 2];
                for bank in 0..bank_bytes {
                    lines.push(format!(
                        "BANK{bank}: levels=0x{:02X}  dirs=0x{:02X}",
                        levels[bank], dirs[bank]
                    ));
                }
            }
        }
    }
    Some(lines)
}

pub(crate) fn cmd_run(args: &[String]) {
    let mut firmware: Option<String> = None;
    let mut mcu_id: Option<String> = None;
    let mut max_cycles: u64 = 10_000_000;
    let mut uart_rx: Option<String> = None;
    let mut base_addr: Option<u32> = None;
    let mut tft_spec: Option<String> = None;
    let mut tft_pins: Option<String> = None;
    let mut screenshot_path: Option<PathBuf> = None;
    let mut plugins: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mcu" => {
                i += 1;
                let Some(raw) = args.get(i) else {
                    eprintln!("Missing value for --mcu");
                    process::exit(1);
                };
                mcu_id = Some(raw.clone());
            }
            "--max-cycles" => {
                i += 1;
                let Some(raw) = args.get(i) else {
                    eprintln!("Missing value for --max-cycles");
                    process::exit(1);
                };
                match raw.parse::<u64>() {
                    Ok(v) => max_cycles = v,
                    Err(_) => {
                        eprintln!("Invalid --max-cycles: {raw}");
                        process::exit(1);
                    }
                }
            }
            "--uart-rx" => {
                i += 1;
                let Some(raw) = args.get(i) else {
                    eprintln!("Missing value for --uart-rx");
                    process::exit(1);
                };
                uart_rx = Some(raw.clone());
            }
            "--base-addr" => {
                i += 1;
                let Some(raw) = args.get(i) else {
                    eprintln!("Missing value for --base-addr");
                    process::exit(1);
                };
                match parse_hex_u32(raw) {
                    Ok(v) => base_addr = Some(v),
                    Err(e) => {
                        eprintln!("{e}");
                        process::exit(1);
                    }
                }
            }
            "--tft" => {
                i += 1;
                let Some(raw) = args.get(i) else {
                    eprintln!("Missing value for --tft");
                    process::exit(1);
                };
                tft_spec = Some(raw.clone());
            }
            "--tft-pins" => {
                i += 1;
                let Some(raw) = args.get(i) else {
                    eprintln!("Missing value for --tft-pins");
                    process::exit(1);
                };
                tft_pins = Some(raw.clone());
            }
            "--screenshot" => {
                i += 1;
                let Some(raw) = args.get(i) else {
                    eprintln!("Missing value for --screenshot");
                    process::exit(1);
                };
                screenshot_path = Some(PathBuf::from(raw));
            }
            "--plugin" => {
                i += 1;
                let Some(raw) = args.get(i) else {
                    eprintln!("Missing value for --plugin");
                    process::exit(1);
                };
                plugins.push(raw.clone());
            }
            s if s.starts_with('-') => {
                eprintln!("Unknown flag: {s}");
                process::exit(1);
            }
            s => {
                if firmware.is_none() {
                    firmware = Some(s.to_string());
                } else {
                    eprintln!("Unexpected argument: {s}");
                    process::exit(1);
                }
            }
        }
        i += 1;
    }

    let fw_path = match firmware {
        Some(p) => p,
        None => {
            eprintln!(
                "Usage: pulse-cli run <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--max-cycles N] [--uart-rx \"...\"] [--base-addr HEX] [--tft CTRL] [--tft-pins SPI:DC[:CS[:RST[:BL]]]] [--screenshot OUT.ppm]"
            );
            process::exit(1);
        }
    };

    let profile = resolve_profile_or_exit(mcu_id.as_deref());
    let input_path = PathBuf::from(&fw_path);
    let resolved_path = if profile.arch == McuArch::Mcs51
        && input_path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("c"))
    {
        match compile_with_sdcc(&input_path) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("Error: {e}");
                process::exit(1);
            }
        }
    } else {
        input_path
    };

    let mut sim = Simulator::with_profile(profile);
    for raw_plugin in &plugins {
        match crate::load_cli_plugin_arg(&mut sim, raw_plugin) {
            Ok(summary) => eprintln!("Loaded plugin: {summary}"),
            Err(e) => {
                eprintln!("Error loading plugin '{raw_plugin}': {e}");
                process::exit(1);
            }
        }
    }
    let mut tft_dims: Option<(u16, u16)> = None;
    if let Some(spec) = tft_spec.as_deref() {
        match build_cli_tft_binding(spec, profile.arch, tft_pins.as_deref()) {
            Ok(binding) => {
                let w = binding.display.width();
                let h = binding.display.height();
                sim.attach_tft(binding);
                tft_dims = Some((w, h));
            }
            Err(e) => {
                eprintln!("Error: {e}");
                process::exit(1);
            }
        }
    }
    let loaded = match load_firmware_into_sim(&mut sim, &resolved_path, profile, base_addr) {
        Ok(n) => n,
        Err(e) => {
            eprintln!("Error: {e}");
            process::exit(1);
        }
    };

    if let Some(rx_str) = uart_rx.as_deref() {
        sim.uart_rx_bytes(rx_str.as_bytes());
    }

    let start = std::time::Instant::now();
    let mut tx_bytes: Vec<u8> = Vec::new();
    let mut pin_changes = 0usize;
    let mut i2c_events = 0usize;
    let mut spi_events = 0usize;
    let mut pwm_events = 0usize;
    let mut fault_events = 0usize;
    let mut last_frame = Vec::new();

    let mut cycles_executed = 0u64;
    let frame_budget: u64 = 100_000;
    loop {
        let remaining = max_cycles.saturating_sub(cycles_executed);
        if remaining == 0 {
            break;
        }
        let budget = cmp::min(frame_budget, remaining);
        let status = sim.run_frame(budget);
        let frame = sim.take_frame();
        if let Ok(dec) = decode_wire_v2(&frame) {
            for ev in &dec.events {
                match ev.kind {
                    EventKind::UartTx => tx_bytes.push((ev.value & 0xFF) as u8),
                    EventKind::PinChange => pin_changes += 1,
                    EventKind::I2cTx => i2c_events += 1,
                    EventKind::SpiXfer => spi_events += 1,
                    EventKind::PwmDuty => pwm_events += 1,
                    EventKind::Fault => fault_events += 1,
                    _ => {}
                }
            }
        }
        last_frame = frame;
        cycles_executed += budget;

        if status != 0 || is_halt_spin_loop(&sim, profile.arch) {
            break;
        }
    }

    if last_frame.is_empty() {
        last_frame = sim.take_frame();
    }
    let elapsed = start.elapsed();

    if !tx_bytes.is_empty() {
        outln!("UART TX ({} bytes):", tx_bytes.len());
        outln!("{}", String::from_utf8_lossy(&tx_bytes));
    } else {
        outln!("UART TX: (no data)");
    }

    outln!();
    outln!("=== Final State ===");
    if let Some(lines) = format_frame_state(&last_frame, profile) {
        for line in lines {
            outln!("{line}");
        }
    } else {
        outln!("PC={:08X}", sim.pc());
    }

    if pin_changes > 0 || i2c_events > 0 || spi_events > 0 || pwm_events > 0 || fault_events > 0 {
        outln!();
        outln!(
            "Events: PinChange={pin_changes}, I2cTx={i2c_events}, SpiXfer={spi_events}, PwmDuty={pwm_events}, Fault={fault_events}"
        );
    }

    if let Some(out_path) = screenshot_path.as_deref() {
        match (tft_dims, sim.tft_render_rgba()) {
            (Some((w, h)), Some(fb)) => {
                if let Err(e) = write_ppm_rgb(out_path, w, h, &fb) {
                    eprintln!("Error: {e}");
                    process::exit(1);
                }
                let non_black = fb
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .filter(|px| px[0] != 0 || px[1] != 0 || px[2] != 0)
                    .count();
                outln!(
                    "TFT Screenshot: {} ({}x{}, {} non-black pixels)",
                    out_path.display(),
                    w,
                    h,
                    non_black
                );
            }
            _ => {
                eprintln!("Error: --screenshot requires --tft <st7789|ili9341|st7735|gc9a01>");
                process::exit(1);
            }
        }
    }

    outln!();
    outln!(
        "MCU: {} ({}, {}) · Loaded {loaded} bytes, executed {} cycles in {} ms",
        profile.name,
        profile.id,
        profile.clock_mode.as_str(),
        sim.total_cycles(),
        elapsed.as_millis()
    );
}

// ---------------------------------------------------------------------------
// disasm sub-command
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::{format_mcs51_final_state, is_halt_spin_loop};
    use pulse_sim::mcu_profile::PROFILE_GENERIC_8052;
    use pulse_sim::memory::{ACC, B, DPH, DPL, PSW, SP};
    use pulse_sim::{FirmwareImage, McuArch, Simulator};

    #[test]
    fn detects_mcs51_halt_spin_loop_and_formats_core_regs() {
        let mut sim = Simulator::with_profile(&PROFILE_GENERIC_8052);
        sim.load_firmware(FirmwareImage::RawBin {
            data: &[0x80, 0xFE],
            base_addr: 0,
        })
        .unwrap();
        assert!(is_halt_spin_loop(&sim, McuArch::Mcs51));

        let mut payload = vec![0u8; 4 + 4 + 256 + 128];
        payload[0] = 0xAA;
        payload[4] = 0x55;
        let sfr = &mut payload[264..392];
        sfr[(PSW - 0x80) as usize] = 0x81;
        sfr[(ACC - 0x80) as usize] = 0x12;
        sfr[(B - 0x80) as usize] = 0x34;
        sfr[(SP - 0x80) as usize] = 0x07;
        sfr[(DPL - 0x80) as usize] = 0x78;
        sfr[(DPH - 0x80) as usize] = 0x56;

        let lines = format_mcs51_final_state(&payload, 0x0042, &PROFILE_GENERIC_8052);
        assert!(lines[0].contains("PC=0042"));
        assert!(lines[0].contains("CY=1"));
        assert!(lines[0].contains("A=12"));
        assert!(lines[1].contains("DPTR=5678"));
        assert!(lines.iter().any(|l| l.starts_with("P0=AA  latch=55")));
    }
}
