use std::fs;
use std::path::PathBuf;
use std::process;

use crate::{compile_with_sdcc, s51_runner, trace};

pub(crate) fn cmd_diff(firmware: &str, max_steps: usize) -> ! {
    let input = PathBuf::from(firmware);
    let iters = max_steps;

    let ihx_path = if input
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("c"))
    {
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

    let (mcu, ours) = match trace::capture_pulse(&hex, iters) {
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
