use std::path::Path;
use std::process;

use pulse_sim::{McuArch, Simulator};

use crate::{load_firmware_into_sim, parse_hex_u32, resolve_profile_or_exit};

pub(crate) fn cmd_disasm(args: &[String]) {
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
            let Some(raw) = args.get(i) else {
                eprintln!("Missing value for --mcu");
                process::exit(1);
            };
            mcu_id = Some(raw.clone());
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
            eprintln!("Usage: pulse-cli disasm <fw.ihx|fw.elf|fw.bin> [start_hex] [count] [--mcu ID] [--base-addr HEX]");
            process::exit(1);
        }
    };

    if profile.arch == McuArch::Mcs51 && start > 0xFFFF {
        eprintln!("Invalid 8051 start address: {start:#X} (expected 0000..=FFFF)");
        process::exit(1);
    }

    let mut sim = match Simulator::try_with_profile(profile) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Error: {e}");
            process::exit(1);
        }
    };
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
}

pub(crate) fn format_disasm_tsv_lines(tsv: &str, debug_map: &pulse_sim::DebugMap) -> Vec<String> {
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
        let addr_u32 = u32::from_str_radix(
            addr.trim()
                .strip_prefix("0x")
                .or_else(|| addr.trim().strip_prefix("0X"))
                .unwrap_or(addr.trim()),
            16,
        )
        .ok();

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
    use pulse_sim::DebugMap;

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
