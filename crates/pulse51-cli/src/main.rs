mod s51_runner;
mod trace;

use std::cmp;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{self, Command};

use pulse51_core::disasm::{disasm_at_for_profile, disasm_window_for_profile};
use pulse51_core::mcu_profile::PROFILE_GENERIC_8052;
use pulse51_core::memory::{ACC, B, DPH, DPL, IE, IP, IPH, PCON, PSW, SP};
use pulse51_core::{find_mcu_profile, EventKind, Mcu, RunStatus, MCU_PROFILES};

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
            cmd_mcus();
        }
        _ => {
            println!("Usage:");
            println!("  pulse51-cli diff <firmware.c|firmware.ihx> [max_steps]");
            println!("  pulse51-cli run <fw.c|fw.ihx|fw.ihex> [--mcu ID] [--max-cycles N] [--uart-rx \"...\"]");
            println!("  pulse51-cli disasm <fw.ihx|fw.ihex> [start_hex] [count] [--mcu ID]");
            println!("  pulse51-cli mcus");
        }
    }
}

fn cmd_mcus() {
    println!(
        "{:<16}  {:<20}  {:<4}  {:<8}  {:<8}  {:<8}",
        "ID", "NAME", "MODE", "ROM", "IRAM", "XRAM"
    );
    for p in MCU_PROFILES {
        println!(
            "{:<16}  {:<20}  {:<4}  {:<8}  {:<8}  {:<8}",
            p.id,
            p.name,
            p.clock_mode.as_str(),
            p.rom_size,
            p.iram_size,
            p.xram_size
        );
    }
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
            println!(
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
                "Usage: pulse51-cli run <fw.c|fw.ihx> [--mcu ID] [--max-cycles N] [--uart-rx \"...\"]"
            );
            process::exit(1);
        }
    };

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

    let hex_text = match fs::read_to_string(&ihx_path) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("Error: cannot read {}: {e}", ihx_path.display());
            process::exit(1);
        }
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
    let loaded = match mcu.load_hex(&hex_text) {
        Ok(n) => n,
        Err(e) => {
            eprintln!("Error: failed to load HEX: {e:?}");
            process::exit(1);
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
        println!("UART TX ({} bytes):", tx_bytes.len());
        println!("{}", String::from_utf8_lossy(&tx_bytes));
    } else {
        println!("UART TX: (no data)");
    }

    // Final registers
    println!();
    println!("=== Final State ===");
    let psw = mcu.sfr[(PSW - 0x80) as usize];
    let cy = (psw & 0x80) != 0;
    let ac = (psw & 0x40) != 0;
    let ov = (psw & 0x04) != 0;
    let par = (psw & 0x01) != 0;
    println!(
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
    println!(
        "SP={:02X}  DPL={:02X}  DPH={:02X}  DPTR={:04X}",
        mcu.sfr[(SP - 0x80) as usize],
        mcu.sfr[(DPL - 0x80) as usize],
        mcu.sfr[(DPH - 0x80) as usize],
        dptr
    );
    println!(
        "IE={:02X}  IP={:02X}  PCON={:02X}",
        mcu.sfr[(IE - 0x80) as usize],
        mcu.sfr[(IP - 0x80) as usize],
        mcu.sfr[(PCON - 0x80) as usize]
    );
    if mcu.profile.features.has_auxr {
        println!("IPH={:02X}", mcu.sfr[(IPH - 0x80) as usize]);
    }
    if let Some(wdt_addr) = mcu.wdt_sfr_addr() {
        println!(
            "WDT_CONTR={:02X} (@ {wdt_addr:#04X})",
            mcu.sfr[(wdt_addr - 0x80) as usize]
        );
    }

    // Port levels
    println!();
    println!("=== Port Levels ===");
    for p in 0..4u8 {
        let pin = mcu.ports[p as usize].read_pin();
        let latch = mcu.ports[p as usize].latch;
        println!(
            "P{p}={pin:02X}  latch={latch:02X}  (SFR @ {:#04X})",
            0x80 + p * 0x10
        );
    }

    println!();
    println!(
        "MCU: {} ({}, {}) · Loaded {loaded} bytes, executed {} cycles in {} ms",
        mcu.profile.name,
        mcu.profile.id,
        mcu.profile.clock_mode.as_str(),
        mcu.total_cycles,
        elapsed.as_millis()
    );
}

// ---------------------------------------------------------------------------
// disasm sub-command
// ---------------------------------------------------------------------------

fn cmd_disasm(args: &[String]) {
    let mut fw_path: Option<String> = None;
    let mut mcu_id: Option<String> = None;
    let mut start: u16 = 0;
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
        if a.starts_with('-') {
            eprintln!("Unexpected flag: {a}");
            process::exit(1);
        }
        match positional {
            0 => {
                fw_path = Some(a.clone());
            }
            1 => match u16::from_str_radix(a, 16) {
                Ok(v) => start = v,
                Err(_) => {
                    eprintln!("Invalid start address: {a} (expected hex, e.g. 0080)");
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

    let profile = if let Some(id) = mcu_id.as_deref() {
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

    let path_str = match fw_path {
        Some(p) => p,
        None => {
            eprintln!("Usage: pulse51-cli disasm <fw.ihx> [start_hex] [count] [--mcu ID]");
            process::exit(1);
        }
    };

    let hex_text = match fs::read_to_string(&path_str) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("Error: cannot read {path_str}: {e}");
            process::exit(1);
        }
    };

    let mut rom = [0u8; 65536];
    match pulse51_core::loader::load_intel_hex(&hex_text, &mut rom) {
        Ok(_) => {}
        Err(e) => {
            eprintln!("Error: failed to parse HEX: {e:?}");
            process::exit(1);
        }
    }

    println!("Profile: {} ({})", profile.name, profile.id);
    println!(
        "{:<6}  {:<12}  {:<10}  {:<16}  TARGET",
        "ADDR", "BYTES", "MNEMONIC", "OPERANDS"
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
        println!(
            "{:04X}    {:<12}  {:<10}  {:<16}  {}",
            line.addr, hex_bytes, line.mnemonic, line.operands, tgt
        );
    }

    let detail = disasm_at_for_profile(&rom, start, profile);
    println!();
    println!(
        "Instruction at {start:04X}: {} {}",
        detail.mnemonic, detail.operands
    );
}
