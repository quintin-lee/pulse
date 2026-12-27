//! `pulse-cli bench` — 零依赖性能基准，量化“模拟周期 / 真实秒”（MIPS 等价）。
//!
//! 周期精确仿真器的核心卖点之一是吞吐量（尤其 WASM 在浏览器里的帧预算），但仓库
//! 此前没有任何基准可回归。这里不引入 criterion：直接复用 `std::time::Instant`
//! 对固定固件跑 N 轮 `run_cycles`，输出每架构的 cycles/sec、每轮耗时与指令速率。

use std::path::{Path, PathBuf};
use std::process;
use std::time::Instant;

use pulse_sim::{FirmwareImage, McuArch, McuProfile, RuntimeEngine, Simulator};

#[derive(Clone, Copy)]
struct BenchTarget {
    label: &'static str,
    mcu: &'static str,
    firmware: &'static str,
    budget_per_round: u64,
    rounds: u32,
}

const TARGETS: &[BenchTarget] = &[
    BenchTarget {
        label: "8051 (STC89C52RC)",
        mcu: "stc89c52rc",
        firmware: "examples/firmware/marquee_uart.hex",
        budget_per_round: 200_000,
        rounds: 20,
    },
    BenchTarget {
        label: "Cortex-M0 (STM32F030)",
        mcu: "stm32f030",
        firmware: "examples/firmware/stm32f030_blink_uart.bin",
        budget_per_round: 1_000_000,
        rounds: 10,
    },
    BenchTarget {
        label: "Cortex-M4F (STM32F407)",
        mcu: "stm32f407zet6",
        firmware: "examples/firmware/stm32f407_explorer_demo.bin",
        budget_per_round: 2_000_000,
        rounds: 8,
    },
    BenchTarget {
        label: "RV32IMC (ESP32-C3)",
        mcu: "esp32-c3",
        firmware: "examples/firmware/esp32c3_oled_rgb_adc.bin",
        budget_per_round: 2_000_000,
        rounds: 8,
    },
];

struct BenchConfig {
    rounds_scale: u32,
    json: bool,
    only: Option<String>,
    repeat: u32,
}

fn parse_args(args: &[String]) -> Result<BenchConfig, String> {
    let mut cfg = BenchConfig {
        rounds_scale: 1,
        json: false,
        only: None,
        repeat: 1,
    };
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--json" => cfg.json = true,
            "--repeat" => {
                i += 1;
                cfg.repeat = args
                    .get(i)
                    .ok_or("Missing value for --repeat")?
                    .parse()
                    .map_err(|_| "Invalid --repeat".to_string())?;
            }
            "--scale" => {
                i += 1;
                cfg.rounds_scale = args
                    .get(i)
                    .ok_or("Missing value for --scale")?
                    .parse()
                    .map_err(|_| "Invalid --scale".to_string())?;
            }
            "--only" => {
                i += 1;
                cfg.only = Some(args.get(i).ok_or("Missing value for --only")?.clone());
            }
            other => return Err(format!("Unknown option: {other}")),
        }
        i += 1;
    }
    Ok(cfg)
}

fn require_runtime_engine(profile: &McuProfile) -> Result<(), String> {
    if profile.runtime_engine == RuntimeEngine::Qemu {
        return Err(format!(
            "{} ({}) 需要桌面端 QEMU，无法在纯 Rust bench 中运行",
            profile.name, profile.id
        ));
    }
    Ok(())
}

/// 基准固件路径相对仓库根解析（测试从 crate 目录运行，直接用相对路径会找不到）
fn firmware_path(rel: &str) -> PathBuf {
    let p = Path::new(rel);
    if p.is_absolute() {
        return p.to_path_buf();
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join(p)
}

fn load_target(sim: &mut Simulator, profile: &McuProfile, path: &str) -> Result<usize, String> {
    let p = firmware_path(path);
    if !p.exists() {
        return Err(format!(
            "缺少基准固件 {}（先运行 cargo test 或检查 examples/firmware）",
            p.display()
        ));
    }
    let bytes = std::fs::read(&p).map_err(|e| format!("读取 {} 失败: {e}", p.display()))?;
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "hex" | "ihx" => {
            let text = String::from_utf8(bytes).map_err(|e| format!("HEX 非 UTF-8: {e}"))?;
            sim.load_firmware(FirmwareImage::IntelHex(&text))
                .map_err(|e| format!("加载失败: {e}"))
        }
        "elf" => sim
            .load_firmware(FirmwareImage::Elf(&bytes))
            .map_err(|e| format!("加载失败: {e}")),
        _ => {
            let base = if profile.arch == McuArch::ArmCortexM || profile.arch == McuArch::Riscv32 {
                profile.flash_base
            } else {
                0
            };
            sim.load_firmware(FirmwareImage::RawBin {
                data: &bytes,
                base_addr: base,
            })
            .map_err(|e| format!("加载失败: {e}"))
        }
    }
}

pub(crate) fn cmd_bench(args: &[String]) {
    let cfg = match parse_args(args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("bench: {e}");
            eprintln!(
                "Usage: pulse-cli bench [--json] [--scale N] [--repeat N] [--only <arch-key>]"
            );
            process::exit(2);
        }
    };

    if !cfg.json {
        outln!(
            "Pulse benchmark (cycles/s higher is better) — {} target(s), {}× rounds each",
            TARGETS.len(),
            cfg.rounds_scale
        );
        outln!(
            "{:<26} {:>12} {:>12} {:>14} {:>12}",
            "target",
            "cycles",
            "wall_ms",
            "cycles/s",
            "kcycles/ms"
        );
    }

    let mut json_entries: Vec<String> = Vec::new();
    for target in TARGETS {
        if let Some(only) = &cfg.only {
            if !target.mcu.contains(only.as_str()) && !target.label.contains(only.as_str()) {
                continue;
            }
        }
        let Some(profile) = pulse_sim::find_mcu_profile(target.mcu) else {
            eprintln!("bench: 未知 MCU {}", target.mcu);
            process::exit(1);
        };
        if let Err(e) = require_runtime_engine(profile) {
            eprintln!("bench: {e}");
            process::exit(1);
        }
        let mut sim = match Simulator::try_with_profile(profile) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("bench: {e}");
                process::exit(1);
            }
        };
        if let Err(e) = load_target(&mut sim, profile, target.firmware) {
            eprintln!("bench: {e}");
            process::exit(1);
        }

        let rounds = target.rounds * cfg.rounds_scale;
        let mut total_cycles = 0u64;
        let mut total_ns = 0u128;
        let mut measured = 0u32;
        for _ in 0..cfg.repeat {
            let start = Instant::now();
            let mut cycles = 0u64;
            for _ in 0..rounds {
                sim.reset();
                sim.run_frame(target.budget_per_round);
                cycles += sim.total_cycles();
            }
            let elapsed = start.elapsed();
            total_cycles += cycles / u64::from(rounds);
            total_ns += elapsed.as_nanos();
            measured += 1;
        }
        let avg_cycles = total_cycles / u64::from(measured);
        let avg_ns = total_ns / u128::from(measured);
        let wall_ms = avg_ns as f64 / 1e6;
        let cycles_per_s = if avg_ns == 0 {
            0.0
        } else {
            avg_cycles as f64 / (avg_ns as f64 / 1e9)
        };
        let kcycles_per_ms = cycles_per_s / 1e6;

        if cfg.json {
            json_entries.push(format!(
                "{{\"target\":\"{}\",\"mcu\":\"{}\",\"arch\":\"{}\",\"cycles\":{},\"wall_ms\":{:.3},\"cycles_per_s\":{:.0},\"kcycles_per_ms\":{:.2}}}",
                target.label,
                profile.id,
                profile.arch.as_str(),
                avg_cycles,
                wall_ms,
                cycles_per_s,
                kcycles_per_ms
            ));
        } else {
            outln!(
                "{:<26} {:>12} {:>12.3} {:>14.0} {:>12.2}",
                target.label,
                avg_cycles,
                wall_ms,
                cycles_per_s,
                kcycles_per_ms
            );
        }
    }

    if cfg.json {
        outln!("[{}]", json_entries.join(","));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_args_supports_defaults_and_overrides() {
        let cfg = parse_args(&[]).unwrap();
        assert_eq!(cfg.rounds_scale, 1);
        assert_eq!(cfg.repeat, 1);
        assert!(!cfg.json);
        assert!(cfg.only.is_none());

        let cfg = parse_args(&[
            "--json".into(),
            "--scale".into(),
            "2".into(),
            "--repeat".into(),
            "3".into(),
            "--only".into(),
            "stm32".into(),
        ])
        .unwrap();
        assert!(cfg.json);
        assert_eq!(cfg.rounds_scale, 2);
        assert_eq!(cfg.repeat, 3);
        assert_eq!(cfg.only.as_deref(), Some("stm32"));

        assert!(parse_args(&["--bogus".into()]).is_err());
        assert!(parse_args(&["--scale".into()]).is_err());
    }

    #[test]
    fn bench_targets_are_all_rust_native_and_exist() {
        for target in TARGETS {
            let profile = pulse_sim::find_mcu_profile(target.mcu)
                .unwrap_or_else(|| panic!("unknown bench mcu {}", target.mcu));
            assert_eq!(profile.runtime_engine, RuntimeEngine::RustNative);
            assert!(
                firmware_path(target.firmware).exists(),
                "bench firmware missing: {}",
                target.firmware
            );
        }
    }
}
