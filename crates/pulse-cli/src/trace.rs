use pulse_sim::disasm::disasm_at;
use pulse_sim::memory::{ACC, B, DPH, DPL, PSW, SP};
use pulse_sim::Mcu;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TraceFrame {
    pub step: usize,
    pub pc: u16,
    pub a: u8,
    pub b: u8,
    pub psw: u8,
    pub sp: u8,
    pub dptr: u16,
    pub regs: [u8; 8], // 当前寄存器组的 R0..R7
    pub cycles: u64,   // 累计机器周期
}

impl TraceFrame {
    pub fn from_mcu(mcu: &Mcu, step: usize) -> Self {
        let sfr = |addr: u8| mcu.sfr[(addr - 0x80) as usize];
        let base = mcu.reg_bank_base();
        let mut regs = [0u8; 8];
        regs.copy_from_slice(&mcu.iram[base..base + 8]);

        Self {
            step,
            pc: mcu.pc,
            a: sfr(ACC),
            b: sfr(B),
            psw: sfr(PSW),
            sp: sfr(SP),
            dptr: ((sfr(DPH) as u16) << 8) | (sfr(DPL) as u16),
            regs,
            cycles: mcu.total_cycles,
        }
    }
}

/// 运行 pulse-sim 并采集逐条指令轨迹；遇到 SJMP -2 (while(1)) 自动结束
pub fn capture_pulse(hex: &str, max_steps: usize) -> Result<(Mcu, Vec<TraceFrame>), String> {
    let mut mcu = Mcu::new();
    mcu.load_hex(hex)
        .map_err(|e| format!("HEX 加载失败: {e:?}"))?;

    let mut frames = Vec::with_capacity(max_steps.min(8192));
    for step in 0..max_steps {
        let pc = mcu.pc;
        // 检测 SDCC 生成的 while(1) 原地死循环 (80 FE)
        if mcu.rom[pc as usize] == 0x80 && mcu.rom[pc.wrapping_add(1) as usize] == 0xFE {
            break;
        }
        mcu.step();
        frames.push(TraceFrame::from_mcu(&mcu, step + 1));
    }
    Ok((mcu, frames))
}

fn fmt_psw_bits(psw: u8) -> String {
    format!(
        "CY={} AC={} F0={} RS={} OV={} P={}",
        (psw >> 7) & 1,
        (psw >> 6) & 1,
        (psw >> 5) & 1,
        (psw >> 3) & 3,
        (psw >> 2) & 1,
        psw & 1
    )
}

/// 逐条比对 pulse 与参考模拟器轨迹，遇到首个分歧立即打印完整上下文
pub fn diff_traces(
    rom: &[u8; 65536],
    ours: &[TraceFrame],
    ref_s51: &[TraceFrame],
    check_cycles: bool,
) -> Result<usize, String> {
    let len = ours.len().min(ref_s51.len());
    for i in 0..len {
        let a = &ours[i];
        let r = &ref_s51[i];
        let reg_mismatch = a.pc != r.pc
            || a.a != r.a
            || a.b != r.b
            || a.psw != r.psw
            || a.sp != r.sp
            || a.dptr != r.dptr
            || a.regs != r.regs;
        let cyc_mismatch = check_cycles && a.cycles != r.cycles;

        if reg_mismatch || cyc_mismatch {
            let prev_pc = if i > 0 { ours[i - 1].pc } else { 0x0000 };
            let ins = disasm_at(rom, prev_pc);
            return Err(format!(
                "差分失败 @ 第 {} 步 | 执行指令 {:04X}: {} {}\n\
                 - 字段   | pulse            | s51 (参考)\n\
                 - PC     | {:04X}             | {:04X}\n\
                 - A / B  | {:02X} / {:02X}          | {:02X} / {:02X}\n\
                 - SP     | {:02X}               | {:02X}\n\
                 - DPTR   | {:04X}             | {:04X}\n\
                 - PSW    | {:02X} ({})\n\
                          | {:02X} ({})\n\
                 - R0..R7 | {:02X?}\n\
                          | {:02X?}\n\
                 - Cycles | {}               | {}",
                a.step,
                prev_pc,
                ins.mnemonic,
                ins.operands,
                a.pc,
                r.pc,
                a.a,
                a.b,
                r.a,
                r.b,
                a.sp,
                r.sp,
                a.dptr,
                r.dptr,
                a.psw,
                fmt_psw_bits(a.psw),
                r.psw,
                fmt_psw_bits(r.psw),
                a.regs,
                r.regs,
                a.cycles,
                r.cycles
            ));
        }
    }
    if ours.len() != ref_s51.len() {
        return Err(format!(
            "轨迹帧数不一致: pulse={} 帧, s51={} 帧",
            ours.len(),
            ref_s51.len()
        ));
    }
    Ok(len)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diff_traces_rejects_length_mismatch() {
        let rom = [0u8; 65536];
        let f = TraceFrame {
            step: 0,
            pc: 0,
            a: 0,
            b: 0,
            psw: 0,
            sp: 7,
            dptr: 0,
            regs: [0; 8],
            cycles: 0,
        };
        let err = diff_traces(&rom, &[f.clone(), f.clone()], &[f], true).unwrap_err();
        assert!(err.contains("轨迹帧数不一致"));
    }
}
