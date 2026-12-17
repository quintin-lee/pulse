mod s51_runner;
mod trace;

use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

fn compile_with_sdcc(c_file: &Path) -> Result<PathBuf, String> {
    let out_dir = std::env::temp_dir().join("pulse51-diff");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    let stem = c_file
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("fw");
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

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 || args[1] != "diff" {
        eprintln!("用法: pulse51-cli diff <firmware.c | firmware.ihx> [max_steps]");
        return ExitCode::FAILURE;
    }

    let input = PathBuf::from(&args[2]);
    let max_steps: usize = args
        .get(3)
        .and_then(|s| s.parse().ok())
        .unwrap_or(2000);

    let ihx_path = if input.extension().and_then(|e| e.to_str()) == Some("c") {
        match compile_with_sdcc(&input) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("{e}");
                return ExitCode::FAILURE;
            }
        }
    } else {
        input
    };

    let hex = match std::fs::read_to_string(&ihx_path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("读取 {} 失败: {e}", ihx_path.display());
            return ExitCode::FAILURE;
        }
    };

    let (mcu, ours) = match trace::capture_pulse51(&hex, max_steps) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };

    let ref_s51 = match s51_runner::capture_s51(&ihx_path, ours.len()) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };

    match trace::diff_traces(&mcu.rom, &ours, &ref_s51, true) {
        Ok(checked) => {
            println!(
                "PASS: {} 条指令寄存器与周期完全一致 ({})",
                checked,
                ihx_path.display()
            );
            ExitCode::SUCCESS
        }
        Err(report) => {
            eprintln!("{report}");
            ExitCode::FAILURE
        }
    }
}
