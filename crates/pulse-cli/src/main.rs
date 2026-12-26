use std::env;
use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::{self, Command};

use pulse_sim::mcu_profile::PROFILE_STC89C52RC;
use pulse_sim::{find_mcu_profile, FirmwareImage, McuArch, McuProfile, RuntimeEngine, Simulator};

pub(crate) fn write_stdout_line(args: std::fmt::Arguments<'_>) {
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

#[macro_export]
macro_rules! outln {
    () => {
        $crate::write_stdout_line(format_args!(""))
    };
    ($($arg:tt)*) => {
        $crate::write_stdout_line(format_args!($($arg)*))
    };
}

mod can_bridge;
mod cmd_bench;
mod cmd_debug;
mod cmd_diff;
mod cmd_diff_qemu;
mod cmd_disasm;
mod cmd_gdb;
mod cmd_mcus;
mod cmd_run;
mod eth_bridge;
mod s51_runner;
mod sd_storage;
mod trace;
mod uart_bridge;
mod vcd;

fn main() {
    let args: Vec<String> = env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("diff") => {
            let firmware = args
                .get(2)
                .map(String::as_str)
                .unwrap_or("tests/firmware/alu_stress.c");
            let max_steps: usize = match args.get(3) {
                Some(raw) => match raw.parse() {
                    Ok(n) => n,
                    Err(_) => {
                        eprintln!("Invalid max_steps: {raw}");
                        process::exit(1);
                    }
                },
                None => 2000,
            };
            cmd_diff::cmd_diff(firmware, max_steps);
        }
        Some("diff-qemu") => {
            cmd_diff_qemu::cmd_diff_qemu(&args[2..]);
        }
        Some("bench") => {
            cmd_bench::cmd_bench(&args[2..]);
        }
        Some("run") => {
            cmd_run::cmd_run(&args[2..]);
        }
        Some("debug") => {
            cmd_debug::cmd_debug(&args[2..]);
        }
        Some("gdb") => {
            cmd_gdb::cmd_gdb(&args[2..]);
        }
        Some("disasm") => {
            cmd_disasm::cmd_disasm(&args[2..]);
        }
        Some("mcus") => {
            cmd_mcus::cmd_mcus(&args[2..]);
        }
        None | Some("--help") | Some("-h") => {
            outln!("Usage:");
            outln!("  pulse-cli diff <firmware.c|firmware.ihx> [max_steps]");
            outln!("  pulse-cli diff-qemu <firmware.elf> [--mcu ID] [--max-steps N] [--machine NAME] [--qemu PATH]");
            outln!("  pulse-cli bench [--json] [--scale N] [--repeat N] [--only <arch>]");
            outln!("  pulse-cli run <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--max-cycles N] [--max-ms MS] [--uart-rx \"...\"] [--uart-tcp HOST:PORT] [--uart-pty] [--can-if IFACE] [--can-udp BIND[,PEER]] [--vcd OUT.vcd] [--vcd-pins P1,P2,...] [--base-addr HEX] [--tft CTRL] [--tft-pins SPI:DC[:CS[:RST[:BL]]]] [--screenshot OUT.ppm] [--expect-screenshot GOLDEN.ppm] [--screenshot-tolerance N] [--plugin PATH[:SPEC]] [--semihosting] [--rtt] [--expect-uart STR] [--expect-semihost STR] [--fail-on-fault] [--exit-on-timeout CODE] [--format text|json|junit]");
            outln!("  pulse-cli debug <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--cdb FILE] [--base-addr HEX] [--uart-rx \"...\"] [--plugin PATH[:SPEC]] [--cmd \"c1; c2\"]");
            outln!("  pulse-cli gdb <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--listen HOST:PORT] [--port PORT] [--base-addr HEX] [--plugin PATH[:SPEC]] [--uart-stdout] [--uart-tcp HOST:PORT] [--uart-pty] [--can-if IFACE] [--can-udp BIND[,PEER]] [--once] [--halt]");
            outln!("  pulse-cli disasm <fw.ihx|fw.elf|fw.bin> [start_hex] [count] [--mcu ID] [--base-addr HEX]");
            outln!("  pulse-cli mcus [ID] [--arch ARCH] [--engine ENGINE] [--json]");
        }
        Some(other) => {
            eprintln!("Unknown subcommand: {other}");
            eprintln!("Run `pulse-cli --help` for usage.");
            process::exit(1);
        }
    }
}

pub(crate) fn split_plugin_arg(raw: &str) -> (&str, &str) {
    // Windows 盘符（如 C:\foo.dll）的第一个 ':' 在索引 1，须跳过盘符冒号
    let search_from = if raw.len() >= 2 && raw.as_bytes()[1] == b':' {
        2
    } else {
        0
    };
    match raw[search_from..].find(':') {
        Some(rel) => {
            let idx = search_from + rel;
            (&raw[..idx], &raw[idx + 1..])
        }
        None => (raw, ""),
    }
}

pub(crate) fn load_cli_plugin_arg(sim: &mut Simulator, raw: &str) -> Result<String, String> {
    let (path_str, spec) = split_plugin_arg(raw.trim());
    if path_str.is_empty() {
        return Err("Plugin path cannot be empty".into());
    }
    if path_str.to_ascii_lowercase().ends_with(".json") {
        let content = fs::read_to_string(path_str)
            .map_err(|e| format!("Failed reading plugin manifest {path_str}: {e}"))?;
        sim.load_declarative_plugin(&content)
    } else {
        sim.load_native_plugin(path_str, spec)
    }
}

pub(crate) fn parse_hex_u32(raw: &str) -> Result<u32, String> {
    let trimmed = raw
        .trim()
        .strip_prefix("0x")
        .or_else(|| raw.trim().strip_prefix("0X"))
        .unwrap_or(raw.trim());
    u32::from_str_radix(trimmed, 16)
        .map_err(|_| format!("Invalid hex address: {raw} (expected hex, e.g. 08000000)"))
}

pub(crate) fn resolve_profile_or_exit(mcu_id: Option<&str>) -> &'static McuProfile {
    let profile = if let Some(id) = mcu_id {
        match find_mcu_profile(id) {
            Some(p) => p,
            None => {
                eprintln!("Unknown MCU model: {id} (run `pulse-cli mcus` to list models)");
                process::exit(1);
            }
        }
    } else {
        &PROFILE_STC89C52RC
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

pub(crate) fn load_firmware_into_sim(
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

pub(crate) fn compile_with_sdcc(c_file: &Path) -> Result<PathBuf, String> {
    compile_with_sdcc_opts(c_file, false)
}

pub(crate) fn compile_with_sdcc_opts(c_file: &Path, debug: bool) -> Result<PathBuf, String> {
    let out_dir = std::env::temp_dir().join(format!("pulse-diff-{}", process::id()));
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    let stem = c_file.file_stem().and_then(|s| s.to_str()).unwrap_or("fw");
    let ihx_path = out_dir.join(format!("{stem}.ihx"));

    let mut cmd = Command::new("sdcc");
    cmd.arg("-mmcs51");
    if debug {
        cmd.arg("--debug");
    }
    let status = cmd
        .args(["--model-small", "-o"])
        .arg(&ihx_path)
        .arg(c_file)
        .status()
        .map_err(|e| format!("调用 sdcc 失败: {e}"))?;

    if !status.success() {
        return Err(format!("sdcc 编译 {} 失败", c_file.display()));
    }
    Ok(ihx_path)
}
