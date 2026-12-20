use crate::profiles::PROFILE_GENERIC_8052;
use pulse_core::arch::McuProfile;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisasmLine {
    pub addr: u16,
    pub len: u8,
    pub bytes: [u8; 3],
    pub mnemonic: &'static str,
    pub operands: String,
    pub target: Option<u16>, // 供前端点击跳转或绘制分支箭头
}

/// 根据 MCU 型号将 0x80..=0xFF 直接地址转为对应 SFR 符号名
fn fmt_dir_for_profile(addr: u8, profile: &McuProfile) -> String {
    match profile.sfr_name(addr) {
        Some(name) => name.into(),
        None => format!("{addr:02X}H"),
    }
}

/// 根据 MCU 型号将常见位地址转为可读符号（如 P1.0、TR0、EA、CY）
fn fmt_bit_for_profile(bit: u8, profile: &McuProfile) -> String {
    if !profile.features.mcs51_or_default().has_timer2 && matches!(bit, 0xAD | 0xBD | 0xC8..=0xCF) {
        return format!("{bit:02X}H");
    }
    match bit {
        0x80..=0x87 => format!("P0.{}", bit & 7),
        0x90..=0x97 => format!("P1.{}", bit & 7),
        0xA0..=0xA7 => format!("P2.{}", bit & 7),
        0xB0..=0xB7 => format!("P3.{}", bit & 7),
        0x88 => "IT0".into(),
        0x89 => "IE0".into(),
        0x8A => "IT1".into(),
        0x8B => "IE1".into(),
        0x8C => "TR0".into(),
        0x8D => "TF0".into(),
        0x8E => "TR1".into(),
        0x8F => "TF1".into(),
        0x98 => "RI".into(),
        0x99 => "TI".into(),
        0x9A => "RB8".into(),
        0x9B => "TB8".into(),
        0x9C => "REN".into(),
        0x9D => "SM2".into(),
        0x9E => "SM1".into(),
        0x9F => "SM0".into(),
        0xA8 => "EX0".into(),
        0xA9 => "ET0".into(),
        0xAA => "EX1".into(),
        0xAB => "ET1".into(),
        0xAC => "ES".into(),
        0xAD => "ET2".into(),
        0xAF => "EA".into(),
        0xB8 => "PX0".into(),
        0xB9 => "PT0".into(),
        0xBA => "PX1".into(),
        0xBB => "PT1".into(),
        0xBC => "PS".into(),
        0xBD => "PT2".into(),
        0xC8 => "CP/RL2".into(),
        0xC9 => "C/T2".into(),
        0xCA => "TR2".into(),
        0xCB => "EXEN2".into(),
        0xCC => "TCLK".into(),
        0xCD => "RCLK".into(),
        0xCE => "EXF2".into(),
        0xCF => "TF2".into(),
        0xD0 => "P".into(),
        0xD2 => "OV".into(),
        0xD3 => "RS0".into(),
        0xD4 => "RS1".into(),
        0xD5 => "F0".into(),
        0xD6 => "AC".into(),
        0xD7 => "CY".into(),
        _ => format!("{bit:02X}H"),
    }
}

#[inline(always)]
fn rel_target(addr: u16, len: u8, rel: u8) -> u16 {
    addr.wrapping_add(len as u16)
        .wrapping_add_signed((rel as i8) as i16)
}

#[inline(always)]
fn addr11_target(addr: u16, op: u8, lo: u8) -> u16 {
    (addr.wrapping_add(2) & 0xF800) | (((op as u16) >> 5) << 8) | (lo as u16)
}

/// 按标准 8052 SFR 表反汇编 ROM 中指定地址的一条指令
pub fn disasm_at(rom: &[u8; 65536], addr: u16) -> DisasmLine {
    disasm_at_for_profile(rom, addr, &PROFILE_GENERIC_8052)
}

/// 按指定 MCU 型号 SFR 表反汇编 ROM 中指定地址的一条指令
pub fn disasm_at_for_profile(rom: &[u8; 65536], addr: u16, profile: &McuProfile) -> DisasmLine {
    let fmt_dir = |a: u8| fmt_dir_for_profile(a, profile);
    let fmt_bit = |b: u8| fmt_bit_for_profile(b, profile);
    let b0 = rom[addr as usize];
    let b1 = rom[addr.wrapping_add(1) as usize];
    let b2 = rom[addr.wrapping_add(2) as usize];

    let mut target = None;
    let (len, mnemonic, operands): (u8, &'static str, String) = match b0 {
        0x00 => (1, "NOP", String::new()),

        // 11 位分页跳转 / 调用 (AJMP / ACALL)
        op if (op & 0x1F) == 0x01 => {
            let t = addr11_target(addr, op, b1);
            target = Some(t);
            (2, "AJMP", format!("{t:04X}H"))
        }
        op if (op & 0x1F) == 0x11 => {
            let t = addr11_target(addr, op, b1);
            target = Some(t);
            (2, "ACALL", format!("{t:04X}H"))
        }

        // 长跳转 / 长调用 / 返回
        0x02 => {
            let t = ((b1 as u16) << 8) | (b2 as u16);
            target = Some(t);
            (3, "LJMP", format!("{t:04X}H"))
        }
        0x12 => {
            let t = ((b1 as u16) << 8) | (b2 as u16);
            target = Some(t);
            (3, "LCALL", format!("{t:04X}H"))
        }
        0x22 => (1, "RET", String::new()),
        0x32 => (1, "RETI", String::new()),

        // 相对跳转
        0x40 | 0x50 | 0x60 | 0x70 | 0x80 => {
            let mn = match b0 {
                0x40 => "JC",
                0x50 => "JNC",
                0x60 => "JZ",
                0x70 => "JNZ",
                _ => "SJMP",
            };
            let t = rel_target(addr, 2, b1);
            target = Some(t);
            (2, mn, format!("{t:04X}H"))
        }

        // 位条件跳转 (JBC / JB / JNB)
        0x10 | 0x20 | 0x30 => {
            let mn = match b0 {
                0x10 => "JBC",
                0x20 => "JB",
                _ => "JNB",
            };
            let t = rel_target(addr, 3, b2);
            target = Some(t);
            (3, mn, format!("{}, {t:04X}H", fmt_bit(b1)))
        }

        // 标准 ALU 族：ADD / ADDC / ORL / ANL / XRL / SUBB（统一解码 72 条）
        0x24..=0x2F | 0x34..=0x3F | 0x44..=0x4F | 0x54..=0x5F | 0x64..=0x6F | 0x94..=0x9F => {
            let mn = match b0 >> 4 {
                0x2 => "ADD",
                0x3 => "ADDC",
                0x4 => "ORL",
                0x5 => "ANL",
                0x6 => "XRL",
                _ => "SUBB",
            };
            match b0 & 0x0F {
                0x4 => (2, mn, format!("A, #{b1:02X}H")),
                0x5 => (2, mn, format!("A, {}", fmt_dir(b1))),
                0x6 | 0x7 => (1, mn, format!("A, @R{}", b0 & 1)),
                n => (1, mn, format!("A, R{}", n - 8)),
            }
        }

        // ORL / ANL / XRL direct 目标
        0x42 | 0x52 | 0x62 => {
            let mn = match b0 >> 4 {
                0x4 => "ORL",
                0x5 => "ANL",
                _ => "XRL",
            };
            (2, mn, format!("{}, A", fmt_dir(b1)))
        }
        0x43 | 0x53 | 0x63 => {
            let mn = match b0 >> 4 {
                0x4 => "ORL",
                0x5 => "ANL",
                _ => "XRL",
            };
            (3, mn, format!("{}, #{b2:02X}H", fmt_dir(b1)))
        }

        // INC / DEC 族
        // 旋转 / 累加器操作
        0x03 => (1, "RR", "A".into()),
        0x13 => (1, "RRC", "A".into()),
        0x23 => (1, "RL", "A".into()),
        0x33 => (1, "RLC", "A".into()),
        0xC4 => (1, "SWAP", "A".into()),
        0xE4 => (1, "CLR", "A".into()),
        0xF4 => (1, "CPL", "A".into()),

        // INC / DEC 族
        0x04 => (1, "INC", "A".into()),
        0x14 => (1, "DEC", "A".into()),
        0x05 => (2, "INC", fmt_dir(b1)),
        0x15 => (2, "DEC", fmt_dir(b1)),
        0x06..=0x07 => (1, "INC", format!("@R{}", b0 & 1)),
        0x16..=0x17 => (1, "DEC", format!("@R{}", b0 & 1)),
        0x08..=0x0F => (1, "INC", format!("R{}", b0 & 7)),
        0x18..=0x1F => (1, "DEC", format!("R{}", b0 & 7)),
        0xA3 => (1, "INC", "DPTR".into()),

        // JMP / MOVC 补充
        0x73 => (1, "JMP", "@A+DPTR".into()),
        0x83 => (1, "MOVC", "A, @A+PC".into()),

        // MOV 常见族
        0x74 => (2, "MOV", format!("A, #{b1:02X}H")),
        0x75 => (3, "MOV", format!("{}, #{b2:02X}H", fmt_dir(b1))),
        0x76..=0x77 => (2, "MOV", format!("@R{}, #{b1:02X}H", b0 & 1)),
        0x78..=0x7F => (2, "MOV", format!("R{}, #{b1:02X}H", b0 & 7)),
        // 注意：0x85 机器码顺序为 [0x85, src, dst]，汇编语法为 MOV dst, src
        0x85 => (3, "MOV", format!("{}, {}", fmt_dir(b2), fmt_dir(b1))),
        0x86..=0x87 => (2, "MOV", format!("{}, @R{}", fmt_dir(b1), b0 & 1)),
        0x88..=0x8F => (2, "MOV", format!("{}, R{}", fmt_dir(b1), b0 & 7)),
        0x90 => (
            3,
            "MOV",
            format!("DPTR, #{:04X}H", ((b1 as u16) << 8) | (b2 as u16)),
        ),
        0xA6..=0xA7 => (2, "MOV", format!("@R{}, {}", b0 & 1, fmt_dir(b1))),
        0xA8..=0xAF => (2, "MOV", format!("R{}, {}", b0 & 7, fmt_dir(b1))),
        0xE5 => (2, "MOV", format!("A, {}", fmt_dir(b1))),
        0xE6..=0xE7 => (1, "MOV", format!("A, @R{}", b0 & 1)),
        0xE8..=0xEF => (1, "MOV", format!("A, R{}", b0 & 7)),
        0xF5 => (2, "MOV", format!("{}, A", fmt_dir(b1))),
        0xF6..=0xF7 => (1, "MOV", format!("@R{}, A", b0 & 1)),
        0xF8..=0xFF => (1, "MOV", format!("R{}, A", b0 & 7)),

        // MOVX 族
        0xE0 => (1, "MOVX", "A, @DPTR".into()),
        0xE2..=0xE3 => (1, "MOVX", format!("A, @R{}", b0 & 1)),
        0xF0 => (1, "MOVX", "@DPTR, A".into()),
        0xF2..=0xF3 => (1, "MOVX", format!("@R{}, A", b0 & 1)),
        0x93 => (1, "MOVC", "A, @A+DPTR".into()),

        // XCH / XCHD 族
        0xC5 => (2, "XCH", format!("A, {}", fmt_dir(b1))),
        0xC6..=0xC7 => (1, "XCH", format!("A, @R{}", b0 & 1)),
        0xC8..=0xCF => (1, "XCH", format!("A, R{}", b0 & 7)),
        0xD6..=0xD7 => (1, "XCHD", format!("A, @R{}", b0 & 1)),

        // CJNE / DJNZ
        0xB4 => {
            let t = rel_target(addr, 3, b2);
            target = Some(t);
            (3, "CJNE", format!("A, #{b1:02X}H, {t:04X}H"))
        }
        0xB5 => {
            let t = rel_target(addr, 3, b2);
            target = Some(t);
            (3, "CJNE", format!("A, {}, {t:04X}H", fmt_dir(b1)))
        }
        0xB6..=0xB7 => {
            let t = rel_target(addr, 3, b2);
            target = Some(t);
            (3, "CJNE", format!("@R{}, #{b1:02X}H, {t:04X}H", b0 & 1))
        }
        0xB8..=0xBF => {
            let t = rel_target(addr, 3, b2);
            target = Some(t);
            (3, "CJNE", format!("R{}, #{b1:02X}H, {t:04X}H", b0 & 7))
        }
        0xD5 => {
            let t = rel_target(addr, 3, b2);
            target = Some(t);
            (3, "DJNZ", format!("{}, {t:04X}H", fmt_dir(b1)))
        }
        0xD8..=0xDF => {
            let t = rel_target(addr, 2, b1);
            target = Some(t);
            (2, "DJNZ", format!("R{}, {t:04X}H", b0 & 7))
        }

        // 位操作与堆栈 / 乘除 / BCD
        0xC2 => (2, "CLR", fmt_bit(b1)),
        0xD2 => (2, "SETB", fmt_bit(b1)),
        0xB2 => (2, "CPL", fmt_bit(b1)),
        0xC3 => (1, "CLR", "C".into()),
        0xD3 => (1, "SETB", "C".into()),
        0xB3 => (1, "CPL", "C".into()),
        0xA2 => (2, "MOV", format!("C, {}", fmt_bit(b1))),
        0x92 => (2, "MOV", format!("{}, C", fmt_bit(b1))),
        // 位逻辑（CY 与位地址）
        0x72 => (2, "ORL", format!("C, {}", fmt_bit(b1))),
        0xA0 => (2, "ORL", format!("C, /{}", fmt_bit(b1))),
        0x82 => (2, "ANL", format!("C, {}", fmt_bit(b1))),
        0xB0 => (2, "ANL", format!("C, /{}", fmt_bit(b1))),
        0xC0 => (2, "PUSH", fmt_dir(b1)),
        0xD0 => (2, "POP", fmt_dir(b1)),
        0x84 => (1, "DIV", "AB".into()),
        0xA4 => (1, "MUL", "AB".into()),
        0xD4 => (1, "DA", "A".into()),

        // 未定义操作码（0xA5）或数据区回退
        _ => (1, "DB", format!("{b0:02X}H")),
    };

    DisasmLine {
        addr,
        len,
        bytes: [b0, b1, b2],
        mnemonic,
        operands,
        target,
    }
}

/// 从 start_pc 起连续反汇编 count 条指令（供前端调试窗口渲染）
pub fn disasm_window(rom: &[u8; 65536], start_pc: u16, count: usize) -> Vec<DisasmLine> {
    disasm_window_for_profile(rom, start_pc, count, &PROFILE_GENERIC_8052)
}

/// 按指定 MCU 型号连续反汇编 count 条指令
pub fn disasm_window_for_profile(
    rom: &[u8; 65536],
    start_pc: u16,
    count: usize,
    profile: &McuProfile,
) -> Vec<DisasmLine> {
    let mut lines = Vec::with_capacity(count);
    let mut pc = start_pc;
    for _ in 0..count {
        let line = disasm_at_for_profile(rom, pc, profile);
        let next = pc.wrapping_add(line.len as u16);
        lines.push(line);
        if next < pc {
            break; // 到达 64KB 边界停止
        }
        pc = next;
    }
    lines
}

/// 将反汇编窗口格式化为 TSV 文本，供 WASM 与 Tauri 前端按 '\t' 分割解析
pub fn disasm_window_tsv(rom: &[u8; 65536], start_pc: u16, count: usize) -> String {
    disasm_window_tsv_for_profile(rom, start_pc, count, &PROFILE_GENERIC_8052)
}

/// 按指定 MCU 型号输出 TSV 文本反汇编窗口
pub fn disasm_window_tsv_for_profile(
    rom: &[u8; 65536],
    start_pc: u16,
    count: usize,
    profile: &McuProfile,
) -> String {
    let lines = disasm_window_for_profile(rom, start_pc, count, profile);
    let mut out = String::with_capacity(lines.len() * 36);
    for l in lines {
        let mut hex_bytes = String::with_capacity(8);
        for (i, &byte) in l.bytes.iter().take(l.len as usize).enumerate() {
            if i > 0 {
                hex_bytes.push(' ');
            }
            hex_bytes.push_str(&format!("{:02X}", byte));
        }
        let tgt = l.target.map(|t| format!("{t:04X}")).unwrap_or_default();
        out.push_str(&format!(
            "{:04X}\t{}\t{}\t{}\t{}\n",
            l.addr, hex_bytes, l.mnemonic, l.operands, tgt
        ));
    }
    out
}
