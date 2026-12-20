use core::fmt::Write as _;

pub struct DisasmRow {
    pub addr: u32,
    pub len: u8,
    pub bytes: [u8; 4],
    pub mnemonic: &'static str,
    pub operands: String,
    pub target: Option<u32>,
}

const REG_NAMES: [&str; 16] = [
    "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11", "R12", "SP", "LR",
    "PC",
];

const COND_NAMES: [&str; 15] = [
    "EQ", "NE", "CS", "CC", "MI", "PL", "VS", "VC", "HI", "LS", "GE", "LT", "GT", "LE", "",
];

fn fmt_reg_list(mask: u8, extra: Option<&str>) -> String {
    let mut list = Vec::new();
    for (i, &name) in REG_NAMES[..8].iter().enumerate() {
        if (mask & (1 << i)) != 0 {
            list.push(name);
        }
    }
    if let Some(ex) = extra {
        list.push(ex);
    }
    format!("{{{}}}", list.join(", "))
}

pub fn disasm_thumb_at<F: Fn(u32) -> u16>(addr: u32, read16: &F) -> DisasmRow {
    let hw1 = read16(addr);
    let b0 = (hw1 & 0xFF) as u8;
    let b1 = (hw1 >> 8) as u8;

    // 32-bit Thumb instructions in ARMv6-M: prefix 11101 / 11110 / 11111
    if (hw1 >> 11) >= 0x1D {
        let hw2 = read16(addr.wrapping_add(2));
        let b2 = (hw2 & 0xFF) as u8;
        let b3 = (hw2 >> 8) as u8;
        let bytes = [b0, b1, b2, b3];
        // BL
        if (hw1 & 0xF800) == 0xF000 && (hw2 & 0xD000) == 0xD000 {
            let s = ((hw1 >> 10) & 1) as i32;
            let j1 = ((hw2 >> 13) & 1) as i32;
            let j2 = ((hw2 >> 11) & 1) as i32;
            let i1 = 1 ^ (j1 ^ s);
            let i2 = 1 ^ (j2 ^ s);
            let imm10 = (hw1 & 0x03FF) as i32;
            let imm11 = (hw2 & 0x07FF) as i32;
            let mut imm = (s << 24) | (i1 << 23) | (i2 << 22) | (imm10 << 12) | (imm11 << 1);
            if s != 0 {
                imm |= !0x01FF_FFFF;
            }
            let target = addr.wrapping_add(4).wrapping_add(imm as u32);
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: "BL",
                operands: format!("0x{target:08X}"),
                target: Some(target),
            };
        }
        if (hw1 & 0xFFE0) == 0xF3E0 && (hw2 & 0xD000) == 0x8000 {
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: "MRS",
                operands: format!("{}, sys(0x{:02X})", REG_NAMES[rd], hw2 & 0xFF),
                target: None,
            };
        }
        if (hw1 & 0xFFF0) == 0xF380 && (hw2 & 0xD000) == 0x8000 {
            let rn = (hw1 & 0x0F) as usize;
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: "MSR",
                operands: format!("sys(0x{:02X}), {}", hw2 & 0xFF, REG_NAMES[rn]),
                target: None,
            };
        }
        if hw1 == 0xF3BF && (hw2 & 0xFF00) == 0x8F00 {
            let op = (hw2 >> 4) & 0x0F;
            let mnem = match op {
                4 => "DSB",
                5 => "DMB",
                6 => "ISB",
                _ => "BARRIER",
            };
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: mnem,
                operands: String::new(),
                target: None,
            };
        }
        // B.W
        if (hw1 & 0xF800) == 0xF000 && (hw2 & 0xD000) == 0x9000 {
            let s = ((hw1 >> 10) & 1) as i32;
            let j1 = ((hw2 >> 13) & 1) as i32;
            let j2 = ((hw2 >> 11) & 1) as i32;
            let i1 = 1 ^ (j1 ^ s);
            let i2 = 1 ^ (j2 ^ s);
            let imm10 = (hw1 & 0x03FF) as i32;
            let imm11 = (hw2 & 0x07FF) as i32;
            let mut imm = (s << 24) | (i1 << 23) | (i2 << 22) | (imm10 << 12) | (imm11 << 1);
            if s != 0 {
                imm |= !0x01FF_FFFF;
            }
            let target = addr.wrapping_add(4).wrapping_add(imm as u32);
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: "B.W",
                operands: format!("0x{target:08X}"),
                target: Some(target),
            };
        }
        // B<cond>.W
        if (hw1 & 0xF800) == 0xF000 && (hw2 & 0xD000) == 0x8000 {
            let cond = ((hw1 >> 6) & 0x0F) as usize;
            if cond < 14 {
                let s = ((hw1 >> 10) & 1) as i32;
                let j1 = ((hw2 >> 13) & 1) as i32;
                let j2 = ((hw2 >> 11) & 1) as i32;
                let imm6 = (hw1 & 0x003F) as i32;
                let imm11 = (hw2 & 0x07FF) as i32;
                let mut imm = (s << 20) | (j2 << 19) | (j1 << 18) | (imm6 << 12) | (imm11 << 1);
                if s != 0 {
                    imm |= !0x001F_FFFF;
                }
                let target = addr.wrapping_add(4).wrapping_add(imm as u32);
                let mnem = match cond {
                    0 => "BEQ.W",
                    1 => "BNE.W",
                    2 => "BCS.W",
                    3 => "BCC.W",
                    4 => "BMI.W",
                    5 => "BPL.W",
                    6 => "BVS.W",
                    7 => "BVC.W",
                    8 => "BHI.W",
                    9 => "BLS.W",
                    10 => "BGE.W",
                    11 => "BLT.W",
                    12 => "BGT.W",
                    13 => "BLE.W",
                    _ => "B.W",
                };
                return DisasmRow {
                    addr,
                    len: 4,
                    bytes,
                    mnemonic: mnem,
                    operands: format!("0x{target:08X}"),
                    target: Some(target),
                };
            }
        }
        // MOVW / MOVT
        if ((hw1 & 0xFBF0) == 0xF240 || (hw1 & 0xFBF0) == 0xF2C0) && (hw2 & 0x8000) == 0 {
            let is_top = (hw1 & 0x0080) != 0;
            let i = ((hw1 >> 10) & 1) as u32;
            let imm4 = (hw1 & 0x0F) as u32;
            let imm3 = ((hw2 >> 12) & 0x07) as u32;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let imm8 = (hw2 & 0xFF) as u32;
            let imm16 = (imm4 << 12) | (i << 11) | (imm3 << 8) | imm8;
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: if is_top { "MOVT" } else { "MOVW" },
                operands: format!("{}, #0x{imm16:04X}", REG_NAMES[rd]),
                target: None,
            };
        }
        // UDIV / SDIV
        if ((hw1 & 0xFFF0) == 0xFBB0 || (hw1 & 0xFFF0) == 0xFB90) && (hw2 & 0xF0F0) == 0xF0F0 {
            let mnem = if (hw1 & 0x0020) != 0 { "UDIV" } else { "SDIV" };
            let rn = (hw1 & 0x0F) as usize;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let rm = (hw2 & 0x0F) as usize;
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: mnem,
                operands: format!("{}, {}, {}", REG_NAMES[rd], REG_NAMES[rn], REG_NAMES[rm]),
                target: None,
            };
        }
        // LDR.W / STR.W (32-bit)
        if (hw1 & 0xFE00) == 0xF800 {
            let size = (hw1 >> 5) & 3;
            let is_load = (hw1 & 0x0010) != 0;
            let is_signed = (hw1 & 0x0100) != 0;
            let is_imm12 = (hw1 & 0x0080) != 0;
            let rn = (hw1 & 0x0F) as usize;
            let rt = ((hw2 >> 12) & 0x0F) as usize;
            let mnem = match (is_load, size, is_signed) {
                (true, 0, false) => "LDRB.W",
                (true, 0, true) => "LDRSB.W",
                (true, 1, false) => "LDRH.W",
                (true, 1, true) => "LDRSH.W",
                (true, _, _) => "LDR.W",
                (false, 0, _) => "STRB.W",
                (false, 1, _) => "STRH.W",
                _ => "STR.W",
            };
            let (operands, target) = if rn == 15 {
                let imm12 = (hw2 & 0x0FFF) as u32;
                let base = addr.wrapping_add(4) & !3;
                let lit_addr = if is_imm12 {
                    base.wrapping_add(imm12)
                } else {
                    base.wrapping_sub(imm12)
                };
                let sign = if is_imm12 { "" } else { "-" };
                (
                    format!("{}, [PC, #{sign}0x{imm12:X}]", REG_NAMES[rt]),
                    Some(lit_addr),
                )
            } else if is_imm12 {
                let imm12 = (hw2 & 0x0FFF) as u32;
                if imm12 == 0 {
                    (format!("{}, [{}]", REG_NAMES[rt], REG_NAMES[rn]), None)
                } else {
                    (
                        format!("{}, [{}, #0x{imm12:X}]", REG_NAMES[rt], REG_NAMES[rn]),
                        None,
                    )
                }
            } else if (hw2 & 0x0FC0) == 0 {
                let rm = (hw2 & 0x0F) as usize;
                let sh = (hw2 >> 4) & 3;
                if sh == 0 {
                    (
                        format!("{}, [{}, {}]", REG_NAMES[rt], REG_NAMES[rn], REG_NAMES[rm]),
                        None,
                    )
                } else {
                    (
                        format!(
                            "{}, [{}, {}, LSL #{sh}]",
                            REG_NAMES[rt], REG_NAMES[rn], REG_NAMES[rm]
                        ),
                        None,
                    )
                }
            } else {
                let p = (hw2 & 0x0400) != 0;
                let u = (hw2 & 0x0200) != 0;
                let w = (hw2 & 0x0100) != 0;
                let imm8 = (hw2 & 0xFF) as u32;
                let sign = if u { "" } else { "-" };
                let ops = if p {
                    let wb = if w { "!" } else { "" };
                    if imm8 == 0 && !w {
                        format!("{}, [{}]", REG_NAMES[rt], REG_NAMES[rn])
                    } else {
                        format!(
                            "{}, [{}, #{sign}0x{imm8:X}]{wb}",
                            REG_NAMES[rt], REG_NAMES[rn]
                        )
                    }
                } else {
                    format!("{}, [{}], #{sign}0x{imm8:X}", REG_NAMES[rt], REG_NAMES[rn])
                };
                (ops, None)
            };
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: mnem,
                operands,
                target,
            };
        }
        // STRD / LDRD (immediate & literal)
        if (hw1 & 0xFE40) == 0xE840 && (hw1 & 0x0120) != 0 {
            let p = (hw1 & 0x0100) != 0;
            let u = (hw1 & 0x0080) != 0;
            let w = (hw1 & 0x0020) != 0;
            let is_load = (hw1 & 0x0010) != 0;
            let rn = (hw1 & 0x0F) as usize;
            let rt = ((hw2 >> 12) & 0x0F) as usize;
            let rt2 = ((hw2 >> 8) & 0x0F) as usize;
            let imm32 = ((hw2 & 0x00FF) as u32) << 2;
            let sign = if u { "" } else { "-" };
            let mnem = if is_load { "LDRD" } else { "STRD" };
            let (operands, target) = if is_load && rn == 15 {
                let base = addr.wrapping_add(4) & !3;
                let lit_addr = if u {
                    base.wrapping_add(imm32)
                } else {
                    base.wrapping_sub(imm32)
                };
                (
                    format!(
                        "{}, {}, [PC, #{sign}{imm32}]",
                        REG_NAMES[rt], REG_NAMES[rt2]
                    ),
                    Some(lit_addr),
                )
            } else if p {
                let wb = if w { "!" } else { "" };
                let ops = if imm32 == 0 && !w {
                    format!("{}, {}, [{}]", REG_NAMES[rt], REG_NAMES[rt2], REG_NAMES[rn])
                } else {
                    format!(
                        "{}, {}, [{}, #{sign}{imm32}]{wb}",
                        REG_NAMES[rt], REG_NAMES[rt2], REG_NAMES[rn]
                    )
                };
                (ops, None)
            } else {
                (
                    format!(
                        "{}, {}, [{}], #{sign}{imm32}",
                        REG_NAMES[rt], REG_NAMES[rt2], REG_NAMES[rn]
                    ),
                    None,
                )
            };
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: mnem,
                operands,
                target,
            };
        }
        // 32-bit register shift (LSL.W / LSR.W / ASR.W / ROR.W)
        if (hw1 & 0xFF80) == 0xFA00 && (hw2 & 0xF0F0) == 0xF000 {
            let op1 = ((hw1 >> 5) & 0x03) as usize;
            let set_flags = (hw1 & 0x0010) != 0;
            let rn = (hw1 & 0x0F) as usize;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let rm = (hw2 & 0x0F) as usize;
            let mnem = match (op1, set_flags) {
                (0, false) => "LSL.W",
                (0, true) => "LSLS.W",
                (1, false) => "LSR.W",
                (1, true) => "LSRS.W",
                (2, false) => "ASR.W",
                (2, true) => "ASRS.W",
                (_, false) => "ROR.W",
                (_, true) => "RORS.W",
            };
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: mnem,
                operands: format!("{}, {}, {}", REG_NAMES[rd], REG_NAMES[rn], REG_NAMES[rm]),
                target: None,
            };
        }
        // 32-bit Extend / Extend-and-Add (SXTH.W / UXTH.W / SXTB16 / UXTB16 / SXTB.W / UXTB.W and *TA*)
        if (hw1 & 0xFF80) == 0xFA00 && (hw2 & 0xF0C0) == 0xF080 {
            let op = ((hw1 >> 4) & 0x07) as usize;
            if op <= 5 {
                let rn = (hw1 & 0x0F) as usize;
                let rd = ((hw2 >> 8) & 0x0F) as usize;
                let rot = (((hw2 >> 4) & 0x03) as u32) << 3;
                let rm = (hw2 & 0x0F) as usize;
                let mnem = if rn == 15 {
                    ["SXTH.W", "UXTH.W", "SXTB16", "UXTB16", "SXTB.W", "UXTB.W"][op]
                } else {
                    ["SXTAH", "UXTAH", "SXTAB16", "UXTAB16", "SXTAB", "UXTAB"][op]
                };
                let mut operands = if rn == 15 {
                    format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm])
                } else {
                    format!("{}, {}, {}", REG_NAMES[rd], REG_NAMES[rn], REG_NAMES[rm])
                };
                if rot != 0 {
                    operands.push_str(&format!(", ROR #{rot}"));
                }
                return DisasmRow {
                    addr,
                    len: 4,
                    bytes,
                    mnemonic: mnem,
                    operands,
                    target: None,
                };
            }
        }
        // BFC / BFI / SBFX / UBFX
        if (hw1 & 0xFB10) == 0xF300 && (hw2 & 0x8000) == 0 {
            let op = (hw1 >> 4) & 0x1F;
            let rn = (hw1 & 0x0F) as usize;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let lsb = (((hw2 >> 12) & 0x07) << 2) | ((hw2 >> 6) & 0x03);
            let widthm1 = (hw2 & 0x1F) as u32;
            match op {
                0x1C | 0x14 => {
                    let mnem = if op == 0x1C { "UBFX" } else { "SBFX" };
                    return DisasmRow {
                        addr,
                        len: 4,
                        bytes,
                        mnemonic: mnem,
                        operands: format!(
                            "{}, {}, #{lsb}, #{}",
                            REG_NAMES[rd],
                            REG_NAMES[rn],
                            widthm1 + 1
                        ),
                        target: None,
                    };
                }
                0x16 => {
                    let width = widthm1.saturating_sub(lsb as u32) + 1;
                    let (mnem, operands) = if rn == 15 {
                        ("BFC", format!("{}, #{lsb}, #{width}", REG_NAMES[rd]))
                    } else {
                        (
                            "BFI",
                            format!("{}, {}, #{lsb}, #{width}", REG_NAMES[rd], REG_NAMES[rn]),
                        )
                    };
                    return DisasmRow {
                        addr,
                        len: 4,
                        bytes,
                        mnemonic: mnem,
                        operands,
                        target: None,
                    };
                }
                _ => {}
            }
        }
        // Data-processing modified immediate (11110 i 0 op S rn | 0 imm3 rd imm8)
        if (hw1 & 0xFA00) == 0xF000 && (hw2 & 0x8000) == 0 {
            let i = ((hw1 >> 10) & 1) as u32;
            let op = ((hw1 >> 5) & 0x0F) as u8;
            let set_flags = ((hw1 >> 4) & 1) != 0;
            let rn = (hw1 & 0x0F) as usize;
            let imm3 = ((hw2 >> 12) & 0x07) as u32;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let imm8 = (hw2 & 0xFF) as u32;
            if let Some((mnem, omit_rn, omit_rd)) = t2_alu_mnemonic(op, set_flags, rn, rd) {
                let imm32 = thumb_expand_imm((i << 11) | (imm3 << 8) | imm8);
                let operands = if omit_rn {
                    format!("{}, #0x{imm32:X}", REG_NAMES[rd])
                } else if omit_rd {
                    format!("{}, #0x{imm32:X}", REG_NAMES[rn])
                } else {
                    format!("{}, {}, #0x{imm32:X}", REG_NAMES[rd], REG_NAMES[rn])
                };
                return DisasmRow {
                    addr,
                    len: 4,
                    bytes,
                    mnemonic: mnem,
                    operands,
                    target: None,
                };
            }
        }
        // Data-processing shifted register (11101 01 op S rn | 0 imm3 rd imm2 type rm)
        if (hw1 & 0xFE00) == 0xEA00 && (hw2 & 0x8000) == 0 {
            let op = ((hw1 >> 5) & 0x0F) as u8;
            let set_flags = ((hw1 >> 4) & 1) != 0;
            let rn = (hw1 & 0x0F) as usize;
            let imm3 = ((hw2 >> 12) & 0x07) as u32;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let imm2 = ((hw2 >> 6) & 0x03) as u32;
            let stype = ((hw2 >> 4) & 0x03) as u8;
            let rm = (hw2 & 0x0F) as usize;
            if let Some((mnem, omit_rn, omit_rd)) = t2_alu_mnemonic(op, set_flags, rn, rd) {
                let shift_n = (imm3 << 2) | imm2;
                let sh = match (stype, shift_n) {
                    (0, 0) => String::new(),
                    (0, n) => format!(", LSL #{n}"),
                    (1, 0) => ", LSR #32".to_string(),
                    (1, n) => format!(", LSR #{n}"),
                    (2, 0) => ", ASR #32".to_string(),
                    (2, n) => format!(", ASR #{n}"),
                    (3, 0) => ", RRX".to_string(),
                    (_, n) => format!(", ROR #{n}"),
                };
                let operands = if omit_rn {
                    format!("{}, {}{sh}", REG_NAMES[rd], REG_NAMES[rm])
                } else if omit_rd {
                    format!("{}, {}{sh}", REG_NAMES[rn], REG_NAMES[rm])
                } else {
                    format!(
                        "{}, {}, {}{sh}",
                        REG_NAMES[rd], REG_NAMES[rn], REG_NAMES[rm]
                    )
                };
                return DisasmRow {
                    addr,
                    len: 4,
                    bytes,
                    mnemonic: mnem,
                    operands,
                    target: None,
                };
            }
        }
        // CLZ / RBIT
        if (hw1 & 0xFFF0) == 0xFAB0 && (hw2 & 0xF0F0) == 0xF080 {
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let rm = (hw2 & 0x0F) as usize;
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: "CLZ",
                operands: format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]),
                target: None,
            };
        }
        if (hw1 & 0xFFF0) == 0xFA90 && (hw2 & 0xF0F0) == 0xF0A0 {
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let rm = (hw2 & 0x0F) as usize;
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: "RBIT",
                operands: format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]),
                target: None,
            };
        }
        // MUL / MLA / MLS / UDIV / SDIV / UMULL / SMULL
        if (hw1 & 0xFFF0) == 0xFB00 && (hw2 & 0x00F0) == 0x0000 {
            let rn = (hw1 & 0x0F) as usize;
            let ra = ((hw2 >> 12) & 0x0F) as usize;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let rm = (hw2 & 0x0F) as usize;
            let (mnem, operands) = if ra == 15 {
                (
                    "MUL.W",
                    format!("{}, {}, {}", REG_NAMES[rd], REG_NAMES[rn], REG_NAMES[rm]),
                )
            } else {
                (
                    "MLA",
                    format!(
                        "{}, {}, {}, {}",
                        REG_NAMES[rd], REG_NAMES[rn], REG_NAMES[rm], REG_NAMES[ra]
                    ),
                )
            };
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: mnem,
                operands,
                target: None,
            };
        }
        if (hw1 & 0xFFF0) == 0xFB00 && (hw2 & 0x00F0) == 0x0010 {
            let rn = (hw1 & 0x0F) as usize;
            let ra = ((hw2 >> 12) & 0x0F) as usize;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let rm = (hw2 & 0x0F) as usize;
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: "MLS",
                operands: format!(
                    "{}, {}, {}, {}",
                    REG_NAMES[rd], REG_NAMES[rn], REG_NAMES[rm], REG_NAMES[ra]
                ),
                target: None,
            };
        }
        if ((hw1 & 0xFFF0) == 0xFBA0 || (hw1 & 0xFFF0) == 0xFB80) && (hw2 & 0x00F0) == 0x0000 {
            let mnem = if (hw1 & 0xFFF0) == 0xFB80 {
                "SMULL"
            } else {
                "UMULL"
            };
            let rn = (hw1 & 0x0F) as usize;
            let rd_lo = ((hw2 >> 12) & 0x0F) as usize;
            let rd_hi = ((hw2 >> 8) & 0x0F) as usize;
            let rm = (hw2 & 0x0F) as usize;
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: mnem,
                operands: format!(
                    "{}, {}, {}, {}",
                    REG_NAMES[rd_lo], REG_NAMES[rd_hi], REG_NAMES[rn], REG_NAMES[rm]
                ),
                target: None,
            };
        }
        // PUSH.W / POP.W
        if hw1 == 0xE92D || hw1 == 0xE8BD {
            let mnem = if hw1 == 0xE92D { "PUSH.W" } else { "POP.W" };
            return DisasmRow {
                addr,
                len: 4,
                bytes,
                mnemonic: mnem,
                operands: format!("mask=0x{hw2:04X}"),
                target: None,
            };
        }
        if let Some(row) = crate::fpu::disasm_vfp(addr, hw1, hw2, bytes) {
            return row;
        }
        return DisasmRow {
            addr,
            len: 4,
            bytes,
            mnemonic: "THUMB32",
            operands: format!("0x{hw1:04X} 0x{hw2:04X}"),
            target: None,
        };
    }

    let bytes = [b0, b1, 0, 0];
    let mk = |mnemonic: &'static str, operands: String, target: Option<u32>| DisasmRow {
        addr,
        len: 2,
        bytes,
        mnemonic,
        operands,
        target,
    };

    let top3 = hw1 >> 13;
    match top3 {
        0 => {
            let op = (hw1 >> 11) & 3;
            let imm5 = (hw1 >> 6) & 0x1F;
            let rm = ((hw1 >> 3) & 7) as usize;
            let rd = (hw1 & 7) as usize;
            if op == 3 {
                let sub = (hw1 >> 9) & 3;
                let rn = rd;
                let rm3 = ((hw1 >> 6) & 7) as usize;
                let mnem = if (sub & 1) == 0 { "ADDS" } else { "SUBS" };
                let ops = if (sub & 2) == 0 {
                    format!("{}, {}, {}", REG_NAMES[rn], REG_NAMES[rm], REG_NAMES[rm3])
                } else {
                    format!("{}, {}, #{rm3}", REG_NAMES[rn], REG_NAMES[rm])
                };
                mk(mnem, ops, None)
            } else {
                let mnem = match op {
                    0 => {
                        if imm5 == 0 {
                            return mk(
                                "MOVS",
                                format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]),
                                None,
                            );
                        }
                        "LSLS"
                    }
                    1 => "LSRS",
                    _ => "ASRS",
                };
                let sh = if imm5 == 0 && op != 0 { 32 } else { imm5 };
                mk(
                    mnem,
                    format!("{}, {}, #{sh}", REG_NAMES[rd], REG_NAMES[rm]),
                    None,
                )
            }
        }
        1 => {
            let op = (hw1 >> 11) & 3;
            let rd = ((hw1 >> 8) & 7) as usize;
            let imm8 = (hw1 & 0xFF) as u32;
            let mnem = match op {
                0 => "MOVS",
                1 => "CMP",
                2 => "ADDS",
                _ => "SUBS",
            };
            mk(mnem, format!("{}, #0x{imm8:02X}", REG_NAMES[rd]), None)
        }
        2 => {
            let sub = (hw1 >> 10) & 7;
            match sub {
                0 => {
                    let op = (hw1 >> 6) & 0xF;
                    let rm = ((hw1 >> 3) & 7) as usize;
                    let rd = (hw1 & 7) as usize;
                    const DP: [&str; 16] = [
                        "ANDS", "EORS", "LSLS", "LSRS", "ASRS", "ADCS", "SBCS", "RORS", "TST",
                        "RSBS", "CMP", "CMN", "ORRS", "MULS", "BICS", "MVNS",
                    ];
                    mk(
                        DP[op as usize],
                        format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]),
                        None,
                    )
                }
                1 => {
                    let op = (hw1 >> 8) & 3;
                    let rm = ((hw1 >> 3) & 0xF) as usize;
                    let rd = ((((hw1 >> 7) & 1) << 3) | (hw1 & 7)) as usize;
                    match op {
                        0 => mk("ADD", format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]), None),
                        1 => mk("CMP", format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]), None),
                        2 => mk("MOV", format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]), None),
                        _ => {
                            let m = if (hw1 & 0x80) != 0 { "BLX" } else { "BX" };
                            mk(m, REG_NAMES[rm].to_string(), None)
                        }
                    }
                }
                2 | 3 => {
                    let rt = ((hw1 >> 8) & 7) as usize;
                    let imm = ((hw1 & 0xFF) as u32) << 2;
                    let pc_aligned = addr.wrapping_add(4) & !3;
                    let target = pc_aligned.wrapping_add(imm);
                    mk(
                        "LDR",
                        format!("{}, [PC, #0x{imm:X}]", REG_NAMES[rt]),
                        Some(target),
                    )
                }
                _ => {
                    let op = (hw1 >> 9) & 7;
                    let rm = ((hw1 >> 6) & 7) as usize;
                    let rn = ((hw1 >> 3) & 7) as usize;
                    let rt = (hw1 & 7) as usize;
                    const MEM_REG: [&str; 8] = [
                        "STR", "STRH", "STRB", "LDRSB", "LDR", "LDRH", "LDRB", "LDRSH",
                    ];
                    mk(
                        MEM_REG[op as usize],
                        format!("{}, [{}, {}]", REG_NAMES[rt], REG_NAMES[rn], REG_NAMES[rm]),
                        None,
                    )
                }
            }
        }
        3 => {
            let op = (hw1 >> 11) & 3;
            let imm5 = ((hw1 >> 6) & 0x1F) as u32;
            let rn = ((hw1 >> 3) & 7) as usize;
            let rt = (hw1 & 7) as usize;
            let (mnem, scale) = match op {
                0 => ("STR", 4),
                1 => ("LDR", 4),
                2 => ("STRB", 1),
                _ => ("LDRB", 1),
            };
            mk(
                mnem,
                format!(
                    "{}, [{}, #0x{:X}]",
                    REG_NAMES[rt],
                    REG_NAMES[rn],
                    imm5 * scale
                ),
                None,
            )
        }
        4 => {
            if (hw1 & 0x1000) == 0 {
                let mnem = if (hw1 & 0x0800) != 0 { "LDRH" } else { "STRH" };
                let imm = (((hw1 >> 6) & 0x1F) as u32) << 1;
                let rn = ((hw1 >> 3) & 7) as usize;
                let rt = (hw1 & 7) as usize;
                mk(
                    mnem,
                    format!("{}, [{}, #0x{imm:X}]", REG_NAMES[rt], REG_NAMES[rn]),
                    None,
                )
            } else {
                let mnem = if (hw1 & 0x0800) != 0 { "LDR" } else { "STR" };
                let rt = ((hw1 >> 8) & 7) as usize;
                let imm = ((hw1 & 0xFF) as u32) << 2;
                mk(mnem, format!("{}, [SP, #0x{imm:X}]", REG_NAMES[rt]), None)
            }
        }
        5 => {
            if (hw1 & 0x1000) == 0 {
                let mnem = if (hw1 & 0x0800) != 0 { "ADD" } else { "ADR" };
                let rd = ((hw1 >> 8) & 7) as usize;
                let imm = ((hw1 & 0xFF) as u32) << 2;
                let base = if (hw1 & 0x0800) != 0 { "SP" } else { "PC" };
                mk(mnem, format!("{}, {base}, #0x{imm:X}", REG_NAMES[rd]), None)
            } else {
                match (hw1 >> 8) & 0x0F {
                    0x0 => {
                        let mnem = if (hw1 & 0x80) != 0 { "SUB" } else { "ADD" };
                        let imm = ((hw1 & 0x7F) as u32) << 2;
                        mk(mnem, format!("SP, #0x{imm:X}"), None)
                    }
                    0x1 | 0x3 | 0x9 | 0xB if (hw1 & 0x0500) == 0x0100 => {
                        let nonzero = (hw1 & 0x0800) != 0;
                        let i = ((hw1 >> 9) & 1) as u32;
                        let imm5 = ((hw1 >> 3) & 0x1F) as u32;
                        let rn = (hw1 & 7) as usize;
                        let target = addr.wrapping_add(4).wrapping_add((i << 6) | (imm5 << 1));
                        mk(
                            if nonzero { "CBNZ" } else { "CBZ" },
                            format!("{}, 0x{target:08X}", REG_NAMES[rn]),
                            Some(target),
                        )
                    }
                    0x2 => {
                        let op = (hw1 >> 6) & 3;
                        let rm = ((hw1 >> 3) & 7) as usize;
                        let rd = (hw1 & 7) as usize;
                        let mnem = ["SXTH", "SXTB", "UXTH", "UXTB"][op as usize];
                        mk(mnem, format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]), None)
                    }
                    0x4 | 0x5 => {
                        let extra = ((hw1 >> 8) & 1) != 0;
                        mk(
                            "PUSH",
                            fmt_reg_list((hw1 & 0xFF) as u8, extra.then_some("LR")),
                            None,
                        )
                    }
                    0x6 => {
                        let mnem = if (hw1 & 0x10) != 0 { "CPSID" } else { "CPSIE" };
                        mk(mnem, "i".into(), None)
                    }
                    0xA => {
                        let op = (hw1 >> 6) & 3;
                        let rm = ((hw1 >> 3) & 7) as usize;
                        let rd = (hw1 & 7) as usize;
                        let mnem = ["REV", "REV16", "UDF", "REVSH"][op as usize];
                        mk(mnem, format!("{}, {}", REG_NAMES[rd], REG_NAMES[rm]), None)
                    }
                    0xC | 0xD => {
                        let extra = ((hw1 >> 8) & 1) != 0;
                        mk(
                            "POP",
                            fmt_reg_list((hw1 & 0xFF) as u8, extra.then_some("PC")),
                            None,
                        )
                    }
                    0xE => mk("BKPT", format!("#0x{:02X}", hw1 & 0xFF), None),
                    0xF => {
                        if (hw1 & 0x0F) != 0 {
                            let first_cond = ((hw1 >> 4) & 0x0F) as usize;
                            let cname = COND_NAMES.get(first_cond).copied().unwrap_or("");
                            return mk("IT", cname.to_string(), None);
                        }
                        let hint = (hw1 >> 4) & 0x0F;
                        let mnem = match hint {
                            0 => "NOP",
                            1 => "YIELD",
                            2 => "WFE",
                            3 => "WFI",
                            4 => "SEV",
                            _ => "HINT",
                        };
                        mk(mnem, String::new(), None)
                    }
                    _ => mk("DC16", format!("0x{hw1:04X}"), None),
                }
            }
        }
        6 => {
            if (hw1 & 0x1000) == 0 {
                let mnem = if (hw1 & 0x0800) != 0 {
                    "LDMIA"
                } else {
                    "STMIA"
                };
                let rn = ((hw1 >> 8) & 7) as usize;
                mk(
                    mnem,
                    format!(
                        "{}!, {}",
                        REG_NAMES[rn],
                        fmt_reg_list((hw1 & 0xFF) as u8, None)
                    ),
                    None,
                )
            } else {
                let cond = ((hw1 >> 8) & 0x0F) as usize;
                if cond == 0xE {
                    mk("UDF", format!("#0x{:02X}", hw1 & 0xFF), None)
                } else if cond == 0xF {
                    mk("SVC", format!("#0x{:02X}", hw1 & 0xFF), None)
                } else {
                    let off = ((hw1 as i8) as i32) * 2;
                    let target = addr.wrapping_add(4).wrapping_add(off as u32);
                    let mnem = match cond {
                        0 => "BEQ",
                        1 => "BNE",
                        2 => "BCS",
                        3 => "BCC",
                        4 => "BMI",
                        5 => "BPL",
                        6 => "BVS",
                        7 => "BVC",
                        8 => "BHI",
                        9 => "BLS",
                        10 => "BGE",
                        11 => "BLT",
                        12 => "BGT",
                        13 => "BLE",
                        _ => "B",
                    };
                    let _ = COND_NAMES[cond];
                    mk(mnem, format!("0x{target:08X}"), Some(target))
                }
            }
        }
        _ => {
            let off = (((hw1 & 0x07FF) as i32) << 21) >> 20;
            let target = addr.wrapping_add(4).wrapping_add(off as u32);
            mk("B", format!("0x{target:08X}"), Some(target))
        }
    }
}

fn thumb_expand_imm(imm12: u32) -> u32 {
    if (imm12 >> 10) == 0 {
        let b = imm12 & 0xFF;
        match (imm12 >> 8) & 3 {
            0 => b,
            1 => (b << 16) | b,
            2 => (b << 24) | (b << 8),
            _ => (b << 24) | (b << 16) | (b << 8) | b,
        }
    } else {
        (0x80u32 | (imm12 & 0x7F)).rotate_right(imm12 >> 7)
    }
}

fn t2_alu_mnemonic(
    op: u8,
    set_flags: bool,
    rn: usize,
    rd: usize,
) -> Option<(&'static str, bool, bool)> {
    match (op, set_flags, rn, rd) {
        (0x0, true, _, 15) => Some(("TST.W", false, true)),
        (0x0, false, _, _) => Some(("AND.W", false, false)),
        (0x0, true, _, _) => Some(("ANDS.W", false, false)),
        (0x1, false, _, _) => Some(("BIC.W", false, false)),
        (0x1, true, _, _) => Some(("BICS.W", false, false)),
        (0x2, false, 15, _) => Some(("MOV.W", true, false)),
        (0x2, true, 15, _) => Some(("MOVS.W", true, false)),
        (0x2, false, _, _) => Some(("ORR.W", false, false)),
        (0x2, true, _, _) => Some(("ORRS.W", false, false)),
        (0x3, false, 15, _) => Some(("MVN.W", true, false)),
        (0x3, true, 15, _) => Some(("MVNS.W", true, false)),
        (0x3, false, _, _) => Some(("ORN.W", false, false)),
        (0x3, true, _, _) => Some(("ORNS.W", false, false)),
        (0x4, true, _, 15) => Some(("TEQ.W", false, true)),
        (0x4, false, _, _) => Some(("EOR.W", false, false)),
        (0x4, true, _, _) => Some(("EORS.W", false, false)),
        (0x8, true, _, 15) => Some(("CMN.W", false, true)),
        (0x8, false, _, _) => Some(("ADD.W", false, false)),
        (0x8, true, _, _) => Some(("ADDS.W", false, false)),
        (0xA, false, _, _) => Some(("ADC.W", false, false)),
        (0xA, true, _, _) => Some(("ADCS.W", false, false)),
        (0xB, false, _, _) => Some(("SBC.W", false, false)),
        (0xB, true, _, _) => Some(("SBCS.W", false, false)),
        (0xD, true, _, 15) => Some(("CMP.W", false, true)),
        (0xD, false, _, _) => Some(("SUB.W", false, false)),
        (0xD, true, _, _) => Some(("SUBS.W", false, false)),
        (0xE, false, _, _) => Some(("RSB.W", false, false)),
        (0xE, true, _, _) => Some(("RSBS.W", false, false)),
        _ => None,
    }
}

pub fn disasm_thumb_tsv<F: Fn(u32) -> u16>(start_pc: u32, count: usize, read16: F) -> String {
    let mut out = String::with_capacity(count * 40);
    let mut addr = start_pc & !1;
    for _ in 0..count {
        let row = disasm_thumb_at(addr, &read16);
        let bytes_str = if row.len == 4 {
            format!(
                "{:02X} {:02X} {:02X} {:02X}",
                row.bytes[0], row.bytes[1], row.bytes[2], row.bytes[3]
            )
        } else {
            format!("{:02X} {:02X}", row.bytes[0], row.bytes[1])
        };
        let tgt_str = match row.target {
            Some(t) => format!("{t:08X}"),
            None => String::new(),
        };
        let _ = writeln!(
            out,
            "{:08X}\t{}\t{}\t{}\t{}",
            row.addr, bytes_str, row.mnemonic, row.operands, tgt_str
        );
        addr = addr.wrapping_add(row.len as u32);
    }
    out
}
