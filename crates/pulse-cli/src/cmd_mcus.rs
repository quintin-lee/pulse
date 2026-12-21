use std::process;

use pulse_sim::{find_mcu_profile, McuProfile, MCU_PROFILES};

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

pub(crate) fn cmd_mcus(args: &[String]) {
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
                let lower = val.to_ascii_lowercase();
                if !matches!(lower.as_str(), "mcs51" | "arm-cm" | "riscv32" | "xtensa") {
                    eprintln!(
                        "Invalid --arch value: {val} (expected mcs51, arm-cm, riscv32, or xtensa)"
                    );
                    process::exit(1);
                }
                filter_arch = Some(lower);
                i += 2;
            }
            "--engine" => {
                let Some(val) = args.get(i + 1) else {
                    eprintln!("Missing value for --engine (e.g. rust-native, qemu)");
                    process::exit(1);
                };
                let lower = val.to_ascii_lowercase();
                if !matches!(lower.as_str(), "rust-native" | "qemu") {
                    eprintln!("Invalid --engine value: {val} (expected rust-native or qemu)");
                    process::exit(1);
                }
                filter_engine = Some(lower);
                i += 2;
            }
            "--json" => {
                as_json = true;
                i += 1;
            }
            "--help" | "-h" => {
                outln!("Usage: pulse-cli mcus [ID] [--arch ARCH] [--engine ENGINE] [--json]");
                return;
            }
            arg if arg.starts_with('-') => {
                eprintln!("Unknown option for `mcus`: {arg}");
                eprintln!("Usage: pulse-cli mcus [ID] [--arch ARCH] [--engine ENGINE] [--json]");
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
            eprintln!("Unknown MCU model: {id} (run `pulse-cli mcus` to list models)");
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
