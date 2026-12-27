//! `pulse-cli replay` — 确定性回放校验与基线比对。
//!
//! 同一 `--mcu` + 固件 + 输入（`--uart-rx` / `--pin`）在相同 `--frame-budget` 下运行，
//! 逐帧抽取 Wire v2 帧的 FNV-1a 摘要，构成一条回放指纹。两种用法：
//!
//! - `replay <fw> --mcu ID [--repeat 2]`：把同一运行跑 `--repeat` 次，比较指纹是否逐帧一致
//!   （验证“相同输入产生相同输出”的确定性；`--repeat 1` 则输出指纹）。
//! - `replay <fw> --mcu ID --baseline FILE`：与已保存的指纹文件比对，检出行为漂移。
//! - `--save FILE`：将本次指纹写入文件，作为后续基线。

use std::fs;
use std::path::{Path, PathBuf};
use std::process;

use pulse_sim::replay::{fnv1a64, ReplayDigest};
use pulse_sim::Simulator;

struct Config {
    firmware: PathBuf,
    mcu: String,
    max_cycles: u64,
    frame_budget: u64,
    uart_rx: Option<String>,
    repeat: u32,
    baseline: Option<PathBuf>,
    save: Option<PathBuf>,
}

fn parse_args(args: &[String]) -> Result<Config, String> {
    let mut firmware: Option<PathBuf> = None;
    let mut cfg = Config {
        firmware: PathBuf::new(),
        mcu: "stc89c52rc".to_string(),
        max_cycles: 2_000_000,
        frame_budget: 100_000,
        uart_rx: None,
        repeat: 1,
        baseline: None,
        save: None,
    };
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mcu" => {
                i += 1;
                cfg.mcu = args.get(i).ok_or("Missing value for --mcu")?.clone();
            }
            "--max-cycles" => {
                i += 1;
                cfg.max_cycles = args
                    .get(i)
                    .ok_or("Missing value for --max-cycles")?
                    .parse()
                    .map_err(|_| "Invalid --max-cycles".to_string())?;
            }
            "--frame-budget" => {
                i += 1;
                cfg.frame_budget = args
                    .get(i)
                    .ok_or("Missing value for --frame-budget")?
                    .parse()
                    .map_err(|_| "Invalid --frame-budget".to_string())?;
            }
            "--uart-rx" => {
                i += 1;
                cfg.uart_rx = Some(args.get(i).ok_or("Missing value for --uart-rx")?.clone());
            }
            "--repeat" => {
                i += 1;
                cfg.repeat = args
                    .get(i)
                    .ok_or("Missing value for --repeat")?
                    .parse()
                    .map_err(|_| "Invalid --repeat".to_string())?;
            }
            "--baseline" => {
                i += 1;
                cfg.baseline = Some(PathBuf::from(
                    args.get(i).ok_or("Missing value for --baseline")?,
                ));
            }
            "--save" => {
                i += 1;
                cfg.save = Some(PathBuf::from(
                    args.get(i).ok_or("Missing value for --save")?,
                ));
            }
            other if other.starts_with("--") => return Err(format!("Unknown option: {other}")),
            path => {
                if firmware.is_some() {
                    return Err(format!("Unexpected extra argument: {path}"));
                }
                firmware = Some(PathBuf::from(path));
            }
        }
        i += 1;
    }
    cfg.firmware = firmware.ok_or("Missing firmware path")?;
    if cfg.frame_budget == 0 {
        return Err("--frame-budget must be > 0".to_string());
    }
    Ok(cfg)
}

fn load_firmware(sim: &mut Simulator, path: &Path) -> Result<usize, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "hex" | "ihx" => {
            let text = String::from_utf8(bytes).map_err(|e| format!("HEX 非 UTF-8: {e}"))?;
            sim.load_firmware(pulse_sim::FirmwareImage::IntelHex(&text))
                .map_err(|e| format!("加载失败: {e}"))
        }
        "elf" => sim
            .load_firmware(pulse_sim::FirmwareImage::Elf(&bytes))
            .map_err(|e| format!("加载失败: {e}")),
        _ => sim
            .load_firmware(pulse_sim::FirmwareImage::RawBin {
                data: &bytes,
                base_addr: 0,
            })
            .map_err(|e| format!("加载失败: {e}")),
    }
}

fn run_once(cfg: &Config, profile: &'static pulse_sim::McuProfile) -> Result<ReplayDigest, String> {
    let mut sim = Simulator::try_with_profile(profile)?;
    load_firmware(&mut sim, &cfg.firmware)?;
    if let Some(rx) = cfg.uart_rx.as_deref() {
        sim.uart_rx_bytes(rx.as_bytes());
    }

    let mut digest = ReplayDigest::new(profile.id, cfg.frame_budget);
    let mut ran = 0u64;
    while ran < cfg.max_cycles {
        let budget = cfg.frame_budget.min(cfg.max_cycles - ran);
        let status = sim.run_frame(budget);
        let pc = sim.pc();
        let cycles = sim.total_cycles();
        let frame = sim.take_frame();
        digest.push(&frame, pc, cycles);
        ran += budget;
        if status != 0 {
            break;
        }
    }
    Ok(digest)
}

/// 基线文件格式（每行一条）：
///   mcu_id <id>
///   frame_budget <n>
///   frame <hash_hex> <pc_hex> <cycles>
fn serialize(digest: &ReplayDigest) -> String {
    let mut out = String::new();
    out.push_str(&format!("mcu_id {}\n", digest.mcu_id));
    out.push_str(&format!("frame_budget {}\n", digest.frame_budget));
    for f in &digest.frames {
        out.push_str(&format!(
            "frame {:016x} {:08x} {}\n",
            f.hash, f.pc, f.total_cycles
        ));
    }
    out
}

fn parse_baseline(text: &str) -> Result<ReplayDigest, String> {
    let mut mcu_id = String::new();
    let mut frame_budget = 0u64;
    let mut frames = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        match parts.first().copied() {
            Some("mcu_id") => {
                mcu_id = parts.get(1).copied().unwrap_or_default().to_string();
            }
            Some("frame_budget") => {
                frame_budget = parts
                    .get(1)
                    .ok_or("baseline frame_budget 缺值")?
                    .parse()
                    .map_err(|_| "baseline frame_budget 非法".to_string())?;
            }
            Some("frame") => {
                if parts.len() < 4 {
                    return Err("baseline frame 行字段不足".to_string());
                }
                let hash = u64::from_str_radix(parts[1], 16)
                    .map_err(|_| "baseline frame hash 非法".to_string())?;
                let pc = u32::from_str_radix(parts[2], 16)
                    .map_err(|_| "baseline frame pc 非法".to_string())?;
                let total_cycles: u64 = parts[3]
                    .parse()
                    .map_err(|_| "baseline frame cycles 非法".to_string())?;
                frames.push(pulse_sim::replay::FrameDigest {
                    hash,
                    pc,
                    total_cycles,
                });
            }
            _ => return Err(format!("baseline 未知行: {line}")),
        }
    }
    if mcu_id.is_empty() || frame_budget == 0 {
        return Err("baseline 缺少 mcu_id 或 frame_budget".to_string());
    }
    Ok(ReplayDigest {
        mcu_id,
        frame_budget,
        frames,
    })
}

pub(crate) fn cmd_replay(args: &[String]) -> ! {
    let cfg = match parse_args(args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("replay: {e}");
            eprintln!(
                "Usage: pulse-cli replay <fw> [--mcu ID] [--max-cycles N] [--frame-budget N] \
                 [--uart-rx TEXT] [--repeat N] [--baseline FILE] [--save FILE]"
            );
            process::exit(2);
        }
    };
    let Some(profile) = pulse_sim::find_mcu_profile(&cfg.mcu) else {
        eprintln!("replay: 未知 MCU 型号 {}", cfg.mcu);
        process::exit(2);
    };

    // 基线比对模式：单次运行与文件比较
    if let Some(baseline_path) = cfg.baseline.as_deref() {
        let text = match fs::read_to_string(baseline_path) {
            Ok(t) => t,
            Err(e) => {
                eprintln!("replay: 读取基线 {} 失败: {e}", baseline_path.display());
                process::exit(1);
            }
        };
        let baseline = match parse_baseline(&text) {
            Ok(b) => b,
            Err(e) => {
                eprintln!("replay: 解析基线失败: {e}");
                process::exit(1);
            }
        };
        let actual = match run_once(&cfg, profile) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("replay: {e}");
                process::exit(1);
            }
        };
        match baseline.first_divergence(&actual) {
            None => {
                outln!(
                    "PASS: {} 帧回放指纹与基线一致 (mcu={}, overall={:016x})",
                    actual.frames.len(),
                    actual.mcu_id,
                    actual.overall_hash()
                );
                process::exit(0);
            }
            Some((idx, reason)) => {
                eprintln!("FAIL: 与基线在第 {idx} 帧分叉: {reason}");
                process::exit(1);
            }
        }
    }

    let first = match run_once(&cfg, profile) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("replay: {e}");
            process::exit(1);
        }
    };

    if let Some(save_path) = cfg.save.as_deref() {
        if let Err(e) = fs::write(save_path, serialize(&first)) {
            eprintln!("replay: 写入 {} 失败: {e}", save_path.display());
            process::exit(1);
        }
        outln!(
            "已保存 {} 帧指纹 -> {} (overall={:016x})",
            first.frames.len(),
            save_path.display(),
            first.overall_hash()
        );
    }

    let repeat = cfg.repeat.max(1);
    for run in 2..=repeat {
        let again = match run_once(&cfg, profile) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("replay: 第 {run} 次运行失败: {e}");
                process::exit(1);
            }
        };
        if let Some((idx, reason)) = first.first_divergence(&again) {
            eprintln!("FAIL: 第 {run} 次运行与第 1 次在第 {idx} 帧分叉（不确定性）: {reason}");
            process::exit(1);
        }
    }

    outln!(
        "PASS: {} 帧确定性回放一致 (repeat={}, mcu={}, frame_budget={}, overall={:016x})",
        first.frames.len(),
        repeat,
        first.mcu_id,
        first.frame_budget,
        first.overall_hash()
    );
    let _ = fnv1a64; // 保持导入用于文档/诊断一致
    process::exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn baseline_round_trips_through_serialize_and_parse() {
        let mut d = ReplayDigest::new("stc89c52rc", 1000);
        d.push(b"frame-0", 0x0000, 1000);
        d.push(b"frame-1", 0x0034, 2000);
        let text = serialize(&d);
        let parsed = parse_baseline(&text).unwrap();
        assert_eq!(parsed.mcu_id, d.mcu_id);
        assert_eq!(parsed.frame_budget, d.frame_budget);
        assert_eq!(parsed.frames, d.frames);
        assert_eq!(parsed.overall_hash(), d.overall_hash());
    }

    #[test]
    fn parse_baseline_rejects_garbage() {
        assert!(parse_baseline("frame 12 34").is_err());
        assert!(parse_baseline("mcu_id only\n").is_err());
        assert!(parse_baseline("bogus line\n").is_err());
    }

    #[test]
    fn parse_args_defaults_and_errors() {
        let cfg = parse_args(&["fw.hex".into()]).unwrap();
        assert_eq!(cfg.mcu, "stc89c52rc");
        assert_eq!(cfg.repeat, 1);
        assert!(cfg.baseline.is_none());
        assert!(parse_args(&[]).is_err());
        assert!(parse_args(&["fw.hex".into(), "--frame-budget".into(), "0".into()]).is_err());
        assert!(parse_args(&["fw.hex".into(), "--bogus".into()]).is_err());
    }
}
