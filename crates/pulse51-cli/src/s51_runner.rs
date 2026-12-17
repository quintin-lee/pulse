use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::trace::TraceFrame;

/// 自动探测系统中的 s51 或 ucsim_51 可执行文件
fn find_s51_bin() -> &'static str {
    for bin in ["ucsim_51", "s51"] {
        if Command::new(bin)
            .arg("-V")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok()
        {
            return bin;
        }
    }
    "s51"
}

/// 驱动开源 s51 逐条步进并解析寄存器与周期数
pub fn capture_s51(ihx_path: &Path, steps: usize) -> Result<Vec<TraceFrame>, String> {
    let bin = find_s51_bin();
    let mut script = String::with_capacity(steps * 18);
    // 禁用命令行回显，每步输出自定义分隔标记 + 寄存器 + 时钟周期
    for i in 1..=steps {
        script.push_str(&format!("step\nexpr \"@@STEP {i}\"\nir\ntimer get 0\n"));
    }
    script.push_str("quit\n");

    let mut child = Command::new(bin)
        .args(["-t", "C52", "-P"])
        .arg(ihx_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动参考模拟器 {bin} 失败（请确认已安装 sdcc/ucsim）: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(script.as_bytes()).map_err(|e| e.to_string())?;
    }

    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_s51_stdout(&stdout)
}

/// 解析 s51 `ir` (info registers) 输出块
/// 典型格式示例：
///   0x00 01 02 03 04 05 06 07  ...  (R0..R7)
///   ACC= 0x35  B= 0x00  DPTR= 0x0000  SP= 0x07  PSW= 0x01
///   0x0006 80 fe SJMP 0006          (当前 PC)
fn parse_s51_stdout(out: &str) -> Result<Vec<TraceFrame>, String> {
    let mut frames = Vec::new();
    let mut cur: Option<TraceFrame> = None;

    for raw in out.lines() {
        let line = raw.trim();
        if let Some(rest) = line.strip_prefix("@@STEP ") {
            if let Some(f) = cur.take() {
                frames.push(f);
            }
            let step = rest.trim().parse::<usize>().unwrap_or(frames.len() + 1);
            cur = Some(TraceFrame {
                step,
                pc: 0,
                a: 0,
                b: 0,
                psw: 0,
                sp: 0x07,
                dptr: 0,
                regs: [0; 8],
                cycles: 0,
            });
            continue;
        }
        let Some(ref mut f) = cur else {
            continue
        };

        // 解析键值对：ACC= 0x.. / B= 0x.. / DPTR= 0x.. / SP= 0x.. / PSW= 0x..
        if let Some(v) = extract_hex_after(line, "ACC=") {
            f.a = v as u8;
        }
        if let Some(v) = extract_hex_after(line, "B=") {
            f.b = v as u8;
        }
        if let Some(v) = extract_hex_after(line, "DPTR=") {
            f.dptr = v as u16;
        }
        if let Some(v) = extract_hex_after(line, "SP=") {
            f.sp = v as u8;
        }
        if let Some(v) = extract_hex_after(line, "PSW=") {
            f.psw = v as u8;
        }

        // 解析当前 PC 行（以 "0xXXXX " 开头且后跟指令字节）
        if line.starts_with("0x") && line.len() >= 7 {
            if let Ok(pc) = u16::from_str_radix(&line[2..6], 16) {
                if line.contains("PC") || !line.contains('=') {
                    f.pc = pc;
                }
            }
        }

        // 解析 R0..R7 行（s51 默认打印 8 个十六进制字节）
        if line.starts_with("0x00 ")
            || line.starts_with("0x08 ")
            || line.starts_with("0x10 ")
            || line.starts_with("0x18 ")
        {
            let bytes: Vec<u8> = line
                .split_whitespace()
                .skip(1)
                .take(8)
                .filter_map(|tok| u8::from_str_radix(tok, 16).ok())
                .collect();
            if bytes.len() == 8 {
                f.regs.copy_from_slice(&bytes);
            }
        }

        // 解析机器周期（如 "12345 ticks" 或 "12345 clks"）
        if line.contains("ticks") || line.contains("clks") {
            if let Some(n) = line.split_whitespace().find_map(|w| w.parse::<u64>().ok()) {
                f.cycles = n;
            }
        }
    }

    if let Some(f) = cur {
        frames.push(f);
    }
    Ok(frames)
}

fn extract_hex_after(line: &str, key: &str) -> Option<u32> {
    let idx = line.find(key)?;
    let rest = line[idx + key.len()..].trim_start();
    let tok = rest.split_whitespace().next()?;
    let clean = tok.trim_start_matches("0x").trim_start_matches("0X");
    u32::from_str_radix(clean, 16).ok()
}
