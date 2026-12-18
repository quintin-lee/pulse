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
///
/// 脚本策略：每步依次下发 `step` + `ir`，依赖 ucsim 0.9.x 的输出顺序——
/// 每次 `step` 都会先打印一行 `Stop at 0xADDR: (...) stepped N ticks`（含
/// 当前 PC 与本机机器周期增量），随后 `ir` 输出寄存器块：
///   `     R0 R1 R2 R3 R4 R5 R6 R7`（表头）
///   `     aa bb cc dd ee ff gg hh`（R0..R7 裸 8 字节）
///   `@R0 .. ACC= 0xNN .. B= 0xNN`
///   `@R1 .. PSW= 0xNN ..`
///   `SP 0xNN -> ..`
///   `   DPTR= 0xNNNN ..`
/// 按「Stop at」行切帧，块内先消费寄存器 dump 行再解析其余 SFR，避免 R-dump 行
/// 误触 PC/键值解析；`stepped N ticks` 累加得到累计机器周期，与 pulse51 的
/// `total_cycles` 口径一致。
pub fn capture_s51(ihx_path: &Path, steps: usize) -> Result<Vec<TraceFrame>, String> {
    let bin = find_s51_bin();
    let mut script = String::with_capacity(steps * 8);
    // uCsim 0.9.9 加载 .ihx 后 IRAM 由内部 RNG 填充固定非零模式，而 pulse51
    // 复位语义为 IRAM 全零；在首个 step 之前将 IRAM 清零，使两侧初值一致。
    script.push_str("reset\nfill iram 0 255 00\n");
    for _ in 0..steps {
        script.push_str("step\nir\n");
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
        stdin
            .write_all(script.as_bytes())
            .map_err(|e| e.to_string())?;
    }

    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let frames = parse_s51_stdout(&stdout)?;
    if frames.is_empty() {
        return Err("s51 未产生任何可解析寄存器帧（输出为空或版本不兼容）".to_string());
    }
    Ok(frames)
}

/// 解析 s51 `ir` 输出块：按 `Stop at 0xADDR` 行切帧，帧内顺序解析寄存器与周期
fn parse_s51_stdout(out: &str) -> Result<Vec<TraceFrame>, String> {
    let mut frames: Vec<TraceFrame> = Vec::new();
    let mut cum_ticks: u64 = 0;
    let mut pending: Option<FrameAcc> = None;

    for raw in out.lines() {
        let line = raw.trim();

        // 新帧起点：`Stop at 0xADDR: (insn) stepped N ticks`
        if let Some(at) = line.strip_prefix("Stop at ") {
            if let Some(mut p) = pending.take() {
                p.cycles = cum_ticks / 12;
                frames.push(p.into_frame(frames.len()));
            }
            let addr_hex = at.trim_start_matches("0x").trim_start_matches("0X");
            // `Stop at` 行中地址为 6 位十六进制（如 `00004e: (109) stepped 24 ticks`），
            // 只取前 6 位再解析，避免把后续冒号/指令文本带入 from_str_radix
            let pc = u16::from_str_radix(&addr_hex[..addr_hex.len().min(6)], 16).unwrap_or(0);
            cum_ticks = if let Some(n) = stepped_ticks(at) {
                cum_ticks.saturating_add(n)
            } else {
                cum_ticks
            };
            pending = Some(FrameAcc::new(pc));
            continue;
        }

        let Some(f) = pending.as_mut() else { continue };

        // R0..R7 裸 8 字节 dump 行（8 个 2 位十六进制 token，须先于 PC/键值解析）
        if !f.regs_set && is_bare_reg_dump(line) {
            f.regs = parse_reg_dump(line);
            f.regs_set = true;
            continue;
        }

        // SFR 键值对（ACC= / B= / PSW= / SP / DPTR=）
        if let Some(v) = extract_hex_after(line, "ACC=") {
            f.a = v as u8;
        }
        if let Some(v) = extract_hex_after(line, "B=") {
            f.b = v as u8;
        }
        if let Some(v) = extract_hex_after(line, "DPTR=") {
            f.dptr = v as u16;
        }
        if let Some(v) = extract_hex_after(line, "PSW=") {
            f.psw = v as u8;
        }
        // `SP 0xNN -> ...`：SP 行以 `SP ` 起头，须先于 DPTR 行匹配（避免被 `@DPTR=` 等行误吞）
        if let Some(v) = extract_hex_after(line, "SP ") {
            f.sp = v as u8;
        }
    }

    if let Some(mut p) = pending {
        p.cycles = cum_ticks / 12;
        frames.push(p.into_frame(frames.len()));
    }
    Ok(frames)
}

impl FrameAcc {
    /// 转换为 `TraceFrame`（step 为 1 基序号）
    fn into_frame(self, step: usize) -> TraceFrame {
        TraceFrame {
            step: step + 1,
            pc: self.pc,
            a: self.a,
            b: self.b,
            psw: self.psw,
            sp: self.sp,
            dptr: self.dptr,
            regs: self.regs,
            cycles: self.cycles,
        }
    }
}

struct FrameAcc {
    pc: u16,
    a: u8,
    b: u8,
    psw: u8,
    sp: u8,
    dptr: u16,
    regs: [u8; 8],
    regs_set: bool,
    cycles: u64,
}

impl FrameAcc {
    fn new(pc: u16) -> Self {
        Self {
            pc,
            a: 0,
            b: 0,
            psw: 0,
            sp: 0x07,
            dptr: 0,
            regs: [0; 8],
            regs_set: false,
            cycles: 0,
        }
    }
}

/// 从 `Stop at` 行尾部提取 `stepped N ticks` 的机器周期增量
fn stepped_ticks(stop_line: &str) -> Option<u64> {
    let idx = stop_line.find("stepped ")?;
    let rest = &stop_line[idx + "stepped ".len()..];
    rest.split_whitespace().next()?.parse::<u64>().ok()
}

/// 是否为 R0..R7 裸 8 字节 dump 行：恰好 8 个 2 位十六进制 token
fn is_bare_reg_dump(line: &str) -> bool {
    line.split_whitespace()
        .take(8)
        .all(|t| t.len() == 2 && t.chars().all(|c| c.is_ascii_hexdigit()))
        && line.split_whitespace().count() >= 8
}

/// 解析 R0..R7 dump 行为 8 字节数组
fn parse_reg_dump(line: &str) -> [u8; 8] {
    let mut out = [0u8; 8];
    for (i, tok) in line.split_whitespace().take(8).enumerate() {
        out[i] = u8::from_str_radix(tok, 16).unwrap_or(0);
    }
    out
}

fn extract_hex_after(line: &str, key: &str) -> Option<u32> {
    let idx = line.find(key)?;
    let rest = line[idx + key.len()..].trim_start();
    let tok = rest.split_whitespace().next()?;
    let clean = tok.trim_start_matches("0x").trim_start_matches("0X");
    u32::from_str_radix(clean, 16).ok()
}
