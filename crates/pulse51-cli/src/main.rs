mod s51_runner;
mod trace;

use std::cmp;
use std::env;
use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::{self, Command};

fn write_stdout_line(args: std::fmt::Arguments<'_>) {
    let stdout = io::stdout();
    let mut lock = stdout.lock();
    if let Err(err) = writeln!(lock, "{args}") {
        if err.kind() == ErrorKind::BrokenPipe {
            process::exit(0);
        }
        eprintln!("Failed writing to stdout: {err}");
        process::exit(1);
    }
}

macro_rules! outln {
    () => {
        write_stdout_line(format_args!(""))
    };
    ($($arg:tt)*) => {
        write_stdout_line(format_args!($($arg)*))
    };
}

use pulse51_core::disasm::{disasm_at_for_profile, disasm_window_for_profile};
use pulse51_core::mcu_profile::PROFILE_GENERIC_8052;
use pulse51_core::memory::{ACC, B, DPH, DPL, IE, IP, IPH, PCON, PSW, SP};
use pulse51_core::wire_v2::{decode_wire_v2, TlvType};
use pulse51_core::{
    find_mcu_profile, EventKind, FirmwareImage, Mcu, McuArch, McuCore, McuProfile, RunStatus,
    RuntimeEngine, Simulator, MCU_PROFILES,
};

fn main() {
    let args: Vec<String> = env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("diff") => {
            let firmware = args
                .get(2)
                .map(String::as_str)
                .unwrap_or("tests/firmware/alu_stress.c");
            let max_steps: usize = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(2000);
            cmd_diff(firmware, max_steps);
        }
        Some("run") => {
            cmd_run(&args[2..]);
        }
        Some("disasm") => {
            cmd_disasm(&args[2..]);
        }
        Some("mcus") => {
            cmd_mcus(&args[2..]);
        }
        _ => {
            outln!("Usage:");
            outln!("  pulse51-cli diff <firmware.c|firmware.ihx> [max_steps]");
            outln!("  pulse51-cli run <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--max-cycles N] [--uart-rx \"...\"] [--base-addr HEX]");
            outln!("  pulse51-cli disasm <fw.ihx|fw.elf|fw.bin> [start_hex] [count] [--mcu ID] [--base-addr HEX]");
            outln!("  pulse51-cli mcus [ID] [--arch ARCH] [--engine ENGINE] [--json]");
        }
    }
}

fn format_mcu_json(p: &McuProfile) -> String {
    p.to_json()
}

fn pad_chars(s: &str, width: usize) -> String {
    let len = s.chars().count();
    if len >= width {
        s.to_string()
    } else {
        let mut out = String::with_capacity(s.len() + (width - len));
        out.push_str(s);
        for _ in 0..(width - len) {
            out.push(' ');
        }
        out
    }
}

fn print_mcu_detail(p: &McuProfile) {
    outln!("ID:             {}", p.id);
    outln!("Name:           {}", p.name);
    outln!("Vendor:         {}", p.vendor);
    outln!("Family:         {}", p.family);
    outln!("Architecture:   {}", p.arch.as_str());
    outln!("Runtime Engine: {}", p.runtime_engine.as_str());
    outln!("Description:    {}", p.description);
    outln!(
        "Clock:          {} Hz ({})",
        p.default_clock_hz,
        p.clock_mode.as_str()
    );
    outln!("Flash Base:     0x{:08X}", p.flash_base);
    outln!("RAM Base:       0x{:08X}", p.ram_base);
    outln!("ROM / Flash:    {} bytes", p.rom_size);
    outln!("IRAM / SRAM:    {} bytes", p.iram_size);
    outln!("XRAM:           {} bytes", p.xram_size);
    outln!(
        "External Bus:   {}",
        if p.has_external_bus { "yes" } else { "no" }
    );
    outln!(
        "Ports / Pins:   {} ports / {} pins",
        p.port_count,
        p.pin_count
    );
    outln!("IRQ Count:      {}", p.irq_count);
    outln!(
        "Wi-Fi Support:  {}",
        if p.supports_wifi { "yes" } else { "no" }
    );
}

fn cmd_mcus(args: &[String]) {
    let mut filter_arch: Option<String> = None;
    let mut filter_engine: Option<String> = None;
    let mut target_id: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--arch" => {
                let Some(val) = args.get(i + 1) else {
                    eprintln!("Missing value for --arch (e.g. mcs51, arm-cm, riscv32, xtensa)");
                    process::exit(1);
                };
                filter_arch = Some(val.to_ascii_lowercase());
                i += 2;
            }
            "--engine" => {
                let Some(val) = args.get(i + 1) else {
                    eprintln!("Missing value for --engine (e.g. rust-native, qemu)");
                    process::exit(1);
                };
                filter_engine = Some(val.to_ascii_lowercase());
                i += 2;
            }
            "--json" => {
                as_json = true;
                i += 1;
            }
            "--help" | "-h" => {
                outln!("Usage: pulse51-cli mcus [ID] [--arch ARCH] [--engine ENGINE] [--json]");
                return;
            }
            arg if arg.starts_with('-') => {
                eprintln!("Unknown option for `mcus`: {arg}");
                eprintln!("Usage: pulse51-cli mcus [ID] [--arch ARCH] [--engine ENGINE] [--json]");
                process::exit(1);
            }
            id => {
                if target_id.is_some() {
                    eprintln!("Unexpected extra argument for `mcus`: {id}");
                    process::exit(1);
                }
                target_id = Some(id.to_string());
                i += 1;
            }
        }
    }

    if let Some(id) = target_id {
        let Some(p) = find_mcu_profile(&id) else {
            eprintln!("Unknown MCU model: {id} (run `pulse51-cli mcus` to list models)");
            process::exit(1);
        };
        if as_json {
            outln!("{}", format_mcu_json(p));
        } else {
            print_mcu_detail(p);
        }
        return;
    }

    let matched: Vec<&McuProfile> = MCU_PROFILES
        .iter()
        .filter(|p| {
            filter_arch
                .as_deref()
                .is_none_or(|a| p.arch.as_str().eq_ignore_ascii_case(a))
        })
        .filter(|p| {
            filter_engine
                .as_deref()
                .is_none_or(|e| p.runtime_engine.as_str().eq_ignore_ascii_case(e))
        })
        .collect();

    if as_json {
        let items: Vec<String> = matched.iter().map(|p| format_mcu_json(p)).collect();
        outln!("[{}]", items.join(","));
        return;
    }

    if matched.is_empty() {
        outln!("No matching MCU profiles.");
        return;
    }

    let headers = [
        "ID",
        "ARCH",
        "ENGINE",
        "NAME",
        "MODE",
        "FLASH_BASE",
        "ROM",
        "IRAM",
        "XRAM",
        "PINS",
        "WIFI",
    ];
    let rows: Vec<[String; 11]> = matched
        .iter()
        .map(|p| {
            [
                p.id.to_string(),
                p.arch.as_str().to_string(),
                p.runtime_engine.as_str().to_string(),
                p.name.to_string(),
                p.clock_mode.as_str().to_string(),
                format!("0x{:08X}", p.flash_base),
                p.rom_size.to_string(),
                p.iram_size.to_string(),
                p.xram_size.to_string(),
                p.pin_count.to_string(),
                if p.supports_wifi { "yes" } else { "-" }.to_string(),
            ]
        })
        .collect();

    let mut widths = [0usize; 11];
    for col in 0..11 {
        widths[col] = headers[col].chars().count();
        for row in &rows {
            widths[col] = widths[col].max(row[col].chars().count());
        }
    }

    let header_line: Vec<String> = (0..11).map(|c| pad_chars(headers[c], widths[c])).collect();
    outln!("{}", header_line.join("  "));
    for row in &rows {
        let line: Vec<String> = (0..11).map(|c| pad_chars(&row[c], widths[c])).collect();
        outln!("{}", line.join("  "));
    }
}

fn parse_hex_u32(raw: &str) -> Result<u32, String> {
    let trimmed = raw
        .trim()
        .strip_prefix("0x")
        .or_else(|| raw.trim().strip_prefix("0X"))
        .unwrap_or(raw.trim());
    u32::from_str_radix(trimmed, 16)
        .map_err(|_| format!("Invalid hex address: {raw} (expected hex, e.g. 08000000)"))
}

fn resolve_profile_or_exit(mcu_id: Option<&str>) -> &'static McuProfile {
    let profile = if let Some(id) = mcu_id {
        match find_mcu_profile(id) {
            Some(p) => p,
            None => {
                eprintln!("Unknown MCU model: {id} (run `pulse51-cli mcus` to list models)");
                process::exit(1);
            }
        }
    } else {
        &PROFILE_GENERIC_8052
    };
    if profile.runtime_engine == RuntimeEngine::Qemu {
        eprintln!(
            "Model '{}' ({}) requires QEMU runtime and must be run in the desktop app (`apps/desktop`).",
            profile.name, profile.id
        );
        process::exit(1);
    }
    profile
}

fn load_firmware_into_sim(
    sim: &mut Simulator,
    path: &Path,
    profile: &McuProfile,
    base_addr: Option<u32>,
) -> Result<usize, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext == "c" {
        return Err(format!(
            "Automatic .c compilation only supports MCS-51 (sdcc); for {} ({}), please pass a compiled .elf, .bin, or .hex file.",
            profile.name, profile.id
        ));
    }
    let bytes = fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let is_elf = ext == "elf" || bytes.starts_with(b"\x7FELF");
    if is_elf {
        return sim
            .load_firmware(FirmwareImage::Elf(&bytes))
            .map_err(|e| format!("failed to load ELF: {e}"));
    }
    if matches!(ext.as_str(), "hex" | "ihx" | "ihex") {
        let hex_text =
            String::from_utf8(bytes).map_err(|e| format!("HEX file is not valid UTF-8: {e}"))?;
        return sim
            .load_firmware(FirmwareImage::IntelHex(&hex_text))
            .map_err(|e| format!("failed to load HEX: {e}"));
    }
    if profile.arch == McuArch::Riscv32
        && (bytes.first().copied() == Some(0xE9) || bytes.get(0x10000).copied() == Some(0xE9))
    {
        return sim
            .load_firmware(FirmwareImage::EspFlashImage(&bytes))
            .map_err(|e| format!("failed to load ESP flash image: {e}"));
    }
    let base = base_addr.unwrap_or(profile.flash_base);
    sim.load_firmware(FirmwareImage::RawBin {
        data: &bytes,
        base_addr: base,
    })
    .map_err(|e| format!("failed to load BIN @ {base:#010X}: {e}"))
}

// ---------------------------------------------------------------------------
// diff sub-command
// ---------------------------------------------------------------------------

fn compile_with_sdcc(c_file: &Path) -> Result<PathBuf, String> {
    let out_dir = std::env::temp_dir().join("pulse51-diff");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    let stem = c_file.file_stem().and_then(|s| s.to_str()).unwrap_or("fw");
    let ihx_path = out_dir.join(format!("{stem}.ihx"));

    let status = Command::new("sdcc")
        .args(["-mmcs51", "--model-small", "-o"])
        .arg(&ihx_path)
        .arg(c_file)
        .status()
        .map_err(|e| format!("调用 sdcc 失败: {e}"))?;

    if !status.success() {
        return Err(format!("sdcc 编译 {} 失败", c_file.display()));
    }
    Ok(ihx_path)
}

fn cmd_diff(firmware: &str, max_steps: usize) -> ! {
    let input = PathBuf::from(firmware);
    let iters = max_steps;

    let ihx_path = if input.extension().and_then(|e| e.to_str()) == Some("c") {
        match compile_with_sdcc(&input) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("{e}");
                process::exit(1);
            }
        }
    } else {
        input
    };

    let hex = match fs::read_to_string(&ihx_path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("读取 {} 失败: {e}", ihx_path.display());
            process::exit(1);
        }
    };

    let (mcu, ours) = match trace::capture_pulse51(&hex, iters) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{e}");
            process::exit(1);
        }
    };

    let ref_s51 = match s51_runner::capture_s51(&ihx_path, ours.len()) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{e}");
            process::exit(1);
        }
    };

    match trace::diff_traces(&mcu.rom, &ours, &ref_s51, true) {
        Ok(checked) => {
            outln!(
                "PASS: {} 条指令寄存器与周期完全一致 ({})",
                checked,
                ihx_path.display()
            );
            process::exit(0);
        }
        Err(report) => {
            eprintln!("{report}");
            process::exit(1);
        }
    }
}

// ---------------------------------------------------------------------------
// run sub-command
// ---------------------------------------------------------------------------

fn cmd_run(args: &[String]) {
    let mut firmware: Option<String> = None;
    let mut mcu_id: Option<String> = None;
    let mut max_cycles: u64 = 10_000_000;
    let mut uart_rx: Option<String> = None;
    let mut base_addr: Option<u32> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mcu" => {
                i += 1;
                mcu_id = args.get(i).cloned();
            }
            "--max-cycles" => {
                i += 1;
                max_cycles = args
                    .get(i)
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(max_cycles);
            }
            "--uart-rx" => {
                i += 1;
                uart_rx = args.get(i).cloned();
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
                "Usage: pulse51-cli run <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--max-cycles N] [--uart-rx \"...\"] [--base-addr HEX]"
            );
            process::exit(1);
        }
    };

    let profile = resolve_profile_or_exit(mcu_id.as_deref());
    if profile.arch != McuArch::Mcs51 {
        cmd_run_multi_arch(
            Path::new(&fw_path),
            profile,
            max_cycles,
            uart_rx.as_deref(),
            base_addr,
        );
        return;
    }

    let input_path = PathBuf::from(&fw_path);
    let ihx_path = if input_path.extension().and_then(|e| e.to_str()) == Some("c") {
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

    let mut mcu = if let Some(id) = mcu_id.as_deref() {
        match find_mcu_profile(id) {
            Some(profile) => Mcu::with_profile(profile),
            None => {
                eprintln!("Unknown MCU model: {id} (run `pulse51-cli mcus` to list models)");
                process::exit(1);
            }
        }
    } else {
        Mcu::new()
    };
    let is_bin = ihx_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("bin"));
    let loaded = if is_bin {
        let bytes = match fs::read(&ihx_path) {
            Ok(b) => b,
            Err(e) => {
                eprintln!("Error: cannot read {}: {e}", ihx_path.display());
                process::exit(1);
            }
        };
        match mcu.load_firmware(FirmwareImage::RawBin {
            data: &bytes,
            base_addr: base_addr.unwrap_or(0),
        }) {
            Ok(n) => n,
            Err(e) => {
                eprintln!("Error: failed to load BIN: {e}");
                process::exit(1);
            }
        }
    } else {
        let hex_text = match fs::read_to_string(&ihx_path) {
            Ok(t) => t,
            Err(e) => {
                eprintln!("Error: cannot read {}: {e}", ihx_path.display());
                process::exit(1);
            }
        };
        match mcu.load_hex(&hex_text) {
            Ok(n) => n,
            Err(e) => {
                eprintln!("Error: failed to load HEX: {e:?}");
                process::exit(1);
            }
        }
    };

    // Inject UART RX bytes if requested
    if let Some(rx_str) = &uart_rx {
        for byte in rx_str.bytes() {
            mcu.uart_inject_rx(byte);
        }
    }

    let start = std::time::Instant::now();

    // Collect UART TX bytes across the entire run
    let mut tx_bytes: Vec<u8> = Vec::new();

    // Run to while(1) or cycle limit
    let mut cycles_executed = 0u64;
    let frame_budget: u64 = 100_000;
    loop {
        let remaining = max_cycles.saturating_sub(cycles_executed);
        if remaining == 0 {
            break;
        }
        let budget = cmp::min(frame_budget, remaining);
        let status = mcu.run_cycles(budget);

        // Collect UART TX events before the next frame clears the buffer
        for ev in mcu.events.as_slice() {
            if ev.kind == EventKind::UartTx {
                tx_bytes.push(ev.value);
            }
        }
        cycles_executed += budget;

        match status {
            RunStatus::BudgetReached => {
                // Check if PC is stuck at while(1) loop (SJMP -2 = 0x80 0xFE)
                let pc = mcu.pc;
                if pc < 0xFFFE {
                    let b0 = mcu.rom[pc as usize];
                    let b1 = mcu.rom[(pc + 1) as usize];
                    if b0 == 0x80 && b1 == 0xFE {
                        break;
                    }
                }
            }
            RunStatus::BreakpointHit(_) | RunStatus::Fault(_) | RunStatus::Halted => break,
        }
    }

    let elapsed = start.elapsed();

    if !tx_bytes.is_empty() {
        outln!("UART TX ({} bytes):", tx_bytes.len());
        outln!("{}", String::from_utf8_lossy(&tx_bytes));
    } else {
        outln!("UART TX: (no data)");
    }

    // Final registers
    outln!();
    outln!("=== Final State ===");
    let psw = mcu.sfr[(PSW - 0x80) as usize];
    let cy = (psw & 0x80) != 0;
    let ac = (psw & 0x40) != 0;
    let ov = (psw & 0x04) != 0;
    let par = (psw & 0x01) != 0;
    outln!(
        "PC={:04X}  CY={} AC={} OV={} P={}  A={:02X}  B={:02X}",
        mcu.pc,
        cy as u8,
        ac as u8,
        ov as u8,
        par as u8,
        mcu.sfr[(ACC - 0x80) as usize],
        mcu.sfr[(B - 0x80) as usize]
    );
    let dptr =
        ((mcu.sfr[(DPH - 0x80) as usize] as u16) << 8) | (mcu.sfr[(DPL - 0x80) as usize] as u16);
    outln!(
        "SP={:02X}  DPL={:02X}  DPH={:02X}  DPTR={:04X}",
        mcu.sfr[(SP - 0x80) as usize],
        mcu.sfr[(DPL - 0x80) as usize],
        mcu.sfr[(DPH - 0x80) as usize],
        dptr
    );
    outln!(
        "IE={:02X}  IP={:02X}  PCON={:02X}",
        mcu.sfr[(IE - 0x80) as usize],
        mcu.sfr[(IP - 0x80) as usize],
        mcu.sfr[(PCON - 0x80) as usize]
    );
    if mcu.profile.features.has_auxr {
        outln!("IPH={:02X}", mcu.sfr[(IPH - 0x80) as usize]);
    }
    if let Some(wdt_addr) = mcu.wdt_sfr_addr() {
        outln!(
            "WDT_CONTR={:02X} (@ {wdt_addr:#04X})",
            mcu.sfr[(wdt_addr - 0x80) as usize]
        );
    }

    // Port levels
    outln!();
    outln!("=== Port Levels ===");
    for p in 0..4u8 {
        let pin = mcu.ports[p as usize].read_pin();
        let latch = mcu.ports[p as usize].latch;
        outln!(
            "P{p}={pin:02X}  latch={latch:02X}  (SFR @ {:#04X})",
            0x80 + p * 0x10
        );
    }

    outln!();
    outln!(
        "MCU: {} ({}, {}) · Loaded {loaded} bytes, executed {} cycles in {} ms",
        mcu.profile.name,
        mcu.profile.id,
        mcu.profile.clock_mode.as_str(),
        mcu.total_cycles,
        elapsed.as_millis()
    );
}

fn cmd_run_multi_arch(
    fw_path: &Path,
    profile: &'static McuProfile,
    max_cycles: u64,
    uart_rx: Option<&str>,
    base_addr: Option<u32>,
) {
    let mut sim = Simulator::with_profile(profile);
    let loaded = match load_firmware_into_sim(&mut sim, fw_path, profile, base_addr) {
        Ok(n) => n,
        Err(e) => {
            eprintln!("Error: {e}");
            process::exit(1);
        }
    };

    if let Some(rx_str) = uart_rx {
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
        let frame = sim.take_frame_v2();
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

        if status != 0 {
            break;
        }

        // Detect tight while(1) self-branch halt loops across Flash/SRAM/IRAM
        let pc = sim.pc();
        match profile.arch {
            McuArch::ArmCortexM => {
                let ins = sim.read_memory(2, pc & !1, 2);
                if ins.as_slice() == [0xFE, 0xE7] {
                    break;
                }
            }
            McuArch::Riscv32 => {
                let ins = sim.read_memory(2, pc, 4);
                if ins.len() >= 2 && ins[0..2] == [0x01, 0xA0] {
                    break;
                }
                if ins.len() >= 4 && ins[0..4] == [0x6F, 0x00, 0x00, 0x00] {
                    break;
                }
            }
            _ => {}
        }
    }

    if last_frame.is_empty() {
        last_frame = sim.take_frame_v2();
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
    if let Ok(dec) = decode_wire_v2(&last_frame) {
        let read_u32 = |buf: &[u8], off: usize| -> u32 {
            u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
        };
        let mut gpio_payload: Option<&[u8]> = None;
        for tlv in &dec.tlvs {
            match TlvType::from_u8(tlv.raw_type) {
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
                    outln!(
                        "PC={pc:08X}  SP={sp:08X}  LR={lr:08X}  xPSR={xpsr:08X}  MSP={msp:08X}  PSP={psp:08X}  PRIMASK={primask}{extra}"
                    );
                    for row in 0..3 {
                        let base = row * 4;
                        outln!(
                            "R{:<2}={:08X}  R{:<2}={:08X}  R{:<2}={:08X}  R{:<2}={:08X}",
                            base,
                            read_u32(tlv.payload, base * 4),
                            base + 1,
                            read_u32(tlv.payload, (base + 1) * 4),
                            base + 2,
                            read_u32(tlv.payload, (base + 2) * 4),
                            base + 3,
                            read_u32(tlv.payload, (base + 3) * 4),
                        );
                    }
                    outln!("R12={:08X}", read_u32(tlv.payload, 12 * 4));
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
                        outln!("FPU: FPSCR={fpscr:08X}  FPCCR={fpccr:08X}{lspact_tag}");
                        for chunk in active_s.chunks(4) {
                            let row: Vec<String> = chunk
                                .iter()
                                .map(|&(i, bits)| {
                                    format!("S{:<2}={:.6} ({bits:08X})", i, f32::from_bits(bits))
                                })
                                .collect();
                            outln!("{}", row.join("  "));
                        }
                    }
                }
                Some(TlvType::CoreRegsRiscv32) if tlv.payload.len() >= 144 => {
                    let pc = read_u32(tlv.payload, 128);
                    let mstatus = read_u32(tlv.payload, 132);
                    let mcause = read_u32(tlv.payload, 136);
                    let mepc = read_u32(tlv.payload, 140);
                    outln!(
                        "PC={pc:08X}  mstatus={mstatus:08X}  mcause={mcause:08X}  mepc={mepc:08X}"
                    );
                    outln!(
                        "ra={:08X}  sp={:08X}  gp={:08X}  tp={:08X}",
                        read_u32(tlv.payload, 4),
                        read_u32(tlv.payload, 8),
                        read_u32(tlv.payload, 12),
                        read_u32(tlv.payload, 16)
                    );
                    outln!(
                        "a0={:08X}  a1={:08X}  a2={:08X}  a3={:08X}  a4={:08X}  a5={:08X}  a6={:08X}  a7={:08X}",
                        read_u32(tlv.payload, 10 * 4),
                        read_u32(tlv.payload, 11 * 4),
                        read_u32(tlv.payload, 12 * 4),
                        read_u32(tlv.payload, 13 * 4),
                        read_u32(tlv.payload, 14 * 4),
                        read_u32(tlv.payload, 15 * 4),
                        read_u32(tlv.payload, 16 * 4),
                        read_u32(tlv.payload, 17 * 4),
                    );
                    outln!(
                        "t0={:08X}  t1={:08X}  t2={:08X}  t3={:08X}  t4={:08X}  t5={:08X}  t6={:08X}",
                        read_u32(tlv.payload, 5 * 4),
                        read_u32(tlv.payload, 6 * 4),
                        read_u32(tlv.payload, 7 * 4),
                        read_u32(tlv.payload, 28 * 4),
                        read_u32(tlv.payload, 29 * 4),
                        read_u32(tlv.payload, 30 * 4),
                        read_u32(tlv.payload, 31 * 4),
                    );
                    outln!(
                        "s0={:08X}  s1={:08X}  s2={:08X}  s3={:08X}  s4={:08X}  s5={:08X}",
                        read_u32(tlv.payload, 8 * 4),
                        read_u32(tlv.payload, 9 * 4),
                        read_u32(tlv.payload, 18 * 4),
                        read_u32(tlv.payload, 19 * 4),
                        read_u32(tlv.payload, 20 * 4),
                        read_u32(tlv.payload, 21 * 4),
                    );
                    outln!(
                        "s6={:08X}  s7={:08X}  s8={:08X}  s9={:08X}  s10={:08X} s11={:08X}",
                        read_u32(tlv.payload, 22 * 4),
                        read_u32(tlv.payload, 23 * 4),
                        read_u32(tlv.payload, 24 * 4),
                        read_u32(tlv.payload, 25 * 4),
                        read_u32(tlv.payload, 26 * 4),
                        read_u32(tlv.payload, 27 * 4),
                    );
                }
                Some(TlvType::GpioSnapshot) if tlv.payload.len() >= 4 => {
                    gpio_payload = Some(tlv.payload);
                }
                _ => {}
            }
        }

        if let Some(gp) = gpio_payload {
            let pin_count = u16::from_le_bytes([gp[0], gp[1]]) as usize;
            let bank_bytes = pin_count.div_ceil(8);
            if gp.len() >= 4 + bank_bytes * 2 {
                outln!();
                outln!("=== GPIO Levels ({pin_count} pins) ===");
                let levels = &gp[4..4 + bank_bytes];
                let dirs = &gp[4 + bank_bytes..4 + bank_bytes * 2];
                for bank in 0..bank_bytes {
                    outln!(
                        "BANK{bank}: levels=0x{:02X}  dirs=0x{:02X}",
                        levels[bank],
                        dirs[bank]
                    );
                }
            }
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

fn cmd_disasm(args: &[String]) {
    let mut fw_path: Option<String> = None;
    let mut mcu_id: Option<String> = None;
    let mut base_addr: Option<u32> = None;
    let mut start: u32 = 0;
    let mut start_specified = false;
    let mut count: usize = 64;
    let mut positional = 0usize;

    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == "--mcu" {
            i += 1;
            mcu_id = args.get(i).cloned();
            i += 1;
            continue;
        }
        if a == "--base-addr" {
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
            i += 1;
            continue;
        }
        if a.starts_with('-') {
            eprintln!("Unexpected flag: {a}");
            process::exit(1);
        }
        match positional {
            0 => {
                fw_path = Some(a.clone());
            }
            1 => match parse_hex_u32(a) {
                Ok(v) => {
                    start = v;
                    start_specified = true;
                }
                Err(e) => {
                    eprintln!("{e}");
                    process::exit(1);
                }
            },
            _ => match a.parse::<usize>() {
                Ok(v) => count = v,
                Err(_) => {
                    eprintln!("Invalid count: {a}");
                    process::exit(1);
                }
            },
        }
        positional += 1;
        i += 1;
    }

    let profile = resolve_profile_or_exit(mcu_id.as_deref());

    let path_str = match fw_path {
        Some(p) => p,
        None => {
            eprintln!("Usage: pulse51-cli disasm <fw.ihx|fw.elf|fw.bin> [start_hex] [count] [--mcu ID] [--base-addr HEX]");
            process::exit(1);
        }
    };

    if profile.arch != McuArch::Mcs51 {
        let mut sim = Simulator::with_profile(profile);
        if let Err(e) = load_firmware_into_sim(&mut sim, Path::new(&path_str), profile, base_addr) {
            eprintln!("Error: {e}");
            process::exit(1);
        }
        let start_pc = if start_specified { start } else { sim.pc() };
        let tsv = sim.disassemble(start_pc, count);
        outln!(
            "Profile: {} ({}, {})",
            profile.name,
            profile.id,
            profile.arch.as_str()
        );
        outln!(
            "{:<10}  {:<12}  {:<12}  {:<22}  TARGET",
            "ADDR",
            "BYTES",
            "MNEMONIC",
            "OPERANDS"
        );
        for out_line in format_disasm_tsv_lines(&tsv, sim.debug_map()) {
            outln!("{out_line}");
        }
        return;
    }

    if start > 0xFFFF {
        eprintln!("Invalid 8051 start address: {start:#X} (expected 0000..=FFFF)");
        process::exit(1);
    }
    let start = start as u16;

    let mut rom = [0u8; 65536];
    let is_bin = Path::new(&path_str)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("bin"));
    if is_bin {
        let bytes = match fs::read(&path_str) {
            Ok(b) => b,
            Err(e) => {
                eprintln!("Error: cannot read {path_str}: {e}");
                process::exit(1);
            }
        };
        let base = base_addr.unwrap_or(0) as usize;
        if base >= rom.len() {
            eprintln!("Error: base address {base:#X} out of 64KB ROM range");
            process::exit(1);
        }
        let n = bytes.len().min(rom.len() - base);
        rom[base..base + n].copy_from_slice(&bytes[..n]);
    } else {
        let hex_text = match fs::read_to_string(&path_str) {
            Ok(t) => t,
            Err(e) => {
                eprintln!("Error: cannot read {path_str}: {e}");
                process::exit(1);
            }
        };
        match pulse51_core::loader::load_intel_hex(&hex_text, &mut rom) {
            Ok(_) => {}
            Err(e) => {
                eprintln!("Error: failed to parse HEX: {e:?}");
                process::exit(1);
            }
        }
    }

    outln!("Profile: {} ({})", profile.name, profile.id);
    outln!(
        "{:<6}  {:<12}  {:<10}  {:<16}  TARGET",
        "ADDR",
        "BYTES",
        "MNEMONIC",
        "OPERANDS"
    );
    for line in disasm_window_for_profile(&rom, start, count, profile) {
        let mut hex_bytes = String::with_capacity(8);
        for (i, &byte) in line.bytes.iter().take(line.len as usize).enumerate() {
            if i > 0 {
                hex_bytes.push(' ');
            }
            hex_bytes.push_str(&format!("{:02X}", byte));
        }
        let tgt = line.target.map(|t| format!("{t:04X}")).unwrap_or_default();
        outln!(
            "{:04X}    {:<12}  {:<10}  {:<16}  {}",
            line.addr,
            hex_bytes,
            line.mnemonic,
            line.operands,
            tgt
        );
    }

    let detail = disasm_at_for_profile(&rom, start, profile);
    outln!();
    outln!(
        "Instruction at {start:04X}: {} {}",
        detail.mnemonic,
        detail.operands
    );
}

fn format_disasm_tsv_lines(tsv: &str, debug_map: &pulse51_core::DebugMap) -> Vec<String> {
    let mut out = Vec::new();
    let mut prev_loc: Option<(String, u32)> = None;
    for line in tsv.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        let addr = cols.first().copied().unwrap_or("");
        let bytes = cols.get(1).copied().unwrap_or("");
        let mnem = cols.get(2).copied().unwrap_or("");
        let ops = cols.get(3).copied().unwrap_or("");
        let tgt = cols.get(4).copied().unwrap_or("");
        let addr_u32 = u32::from_str_radix(addr.trim().trim_start_matches("0x"), 16).ok();

        if let Some(a) = addr_u32 {
            if let Some(fn_name) = debug_map.func_at_start(a) {
                out.push(format!("\n<{fn_name}>:"));
            }
        }
        let mut comment = String::new();
        if let Some(loc) = addr_u32.and_then(|a| debug_map.lookup_pc(a)) {
            let key = (loc.file.clone(), loc.line);
            if prev_loc.as_ref() != Some(&key) {
                comment = format!(" ; {}:{}", loc.file, loc.line);
                prev_loc = Some(key);
            }
        }
        out.push(format!(
            "{addr:<10}  {bytes:<12}  {mnem:<12}  {ops:<22}  {tgt}{comment}"
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::format_disasm_tsv_lines;
    use pulse51_core::DebugMap;

    #[test]
    fn formats_disasm_with_function_labels_and_source_comments() {
        let mut dbg = DebugMap::default();
        dbg.add_func_symbol("main", 0x0800_0100, 0x0800_0110);
        dbg.add_line(0x0800_0100, "src/main.c".into(), 12);
        dbg.add_line(0x0800_0104, "src/main.c".into(), 13);
        dbg.finalize();

        let tsv = "08000100\t00 20\tMOVS\tr0, #0\t\n08000102\t01 30\tADDS\tr0, #1\t\n08000104\tFE E7\tB\t0x08000104\t08000104\n";
        let lines = format_disasm_tsv_lines(tsv, &dbg);
        assert_eq!(lines[0], "\n<main>:");
        assert!(lines[1].ends_with("; src/main.c:12"));
        assert!(!lines[2].contains("; "));
        assert!(lines[3].ends_with("; src/main.c:13"));
    }
}
