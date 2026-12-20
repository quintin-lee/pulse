use std::fmt::Write as _;

const REG_NAMES: [&str; 32] = [
    "zero", "ra", "sp", "gp", "tp", "t0", "t1", "t2", "s0", "s1", "a0", "a1", "a2", "a3", "a4",
    "a5", "a6", "a7", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10", "s11", "t3", "t4",
    "t5", "t6",
];

#[inline]
fn rn(idx: usize) -> &'static str {
    REG_NAMES[idx & 31]
}

#[inline]
fn sign_ext(val: u32, bits: u8) -> i32 {
    let shift = 32 - bits;
    ((val << shift) as i32) >> shift
}

#[inline]
fn decode_c_j_imm(ins: u16) -> i32 {
    let raw = ((((ins >> 12) & 1) << 11)
        | (((ins >> 11) & 1) << 4)
        | (((ins >> 9) & 3) << 8)
        | (((ins >> 8) & 1) << 10)
        | (((ins >> 7) & 1) << 6)
        | (((ins >> 6) & 1) << 7)
        | (((ins >> 3) & 7) << 1)
        | (((ins >> 2) & 1) << 5)) as u32;
    sign_ext(raw, 12)
}

#[inline]
fn decode_c_b_imm(ins: u16) -> i32 {
    let raw = ((((ins >> 12) & 1) << 8)
        | (((ins >> 10) & 3) << 3)
        | (((ins >> 5) & 3) << 6)
        | (((ins >> 3) & 3) << 1)
        | (((ins >> 2) & 1) << 5)) as u32;
    sign_ext(raw, 9)
}

pub fn disassemble_rv32_tsv(
    start_pc: u32,
    count: usize,
    read_halfword: &mut dyn FnMut(u32) -> Option<u16>,
) -> String {
    let mut out = String::new();
    let mut pc = start_pc & !1;

    for i in 0..count {
        let Some(lo) = read_halfword(pc) else {
            break;
        };
        let (bytes_hex, mnem, operands, target, len) = if (lo & 3) != 3 {
            let (m, o, t) = disasm_c(lo, pc);
            (format!("{lo:04X}"), m, o, t, 2u32)
        } else {
            let Some(hi) = read_halfword(pc.wrapping_add(2)) else {
                break;
            };
            let ins = (lo as u32) | ((hi as u32) << 16);
            let (m, o, t) = disasm_32(ins, pc);
            (format!("{ins:08X}"), m, o, t, 4u32)
        };
        if i > 0 {
            out.push('\n');
        }
        if let Some(tgt) = target {
            let _ = write!(out, "{pc:08X}\t{bytes_hex}\t{mnem}\t{operands}\t{tgt:08X}");
        } else {
            let _ = write!(out, "{pc:08X}\t{bytes_hex}\t{mnem}\t{operands}");
        }
        pc = pc.wrapping_add(len);
    }
    out
}

fn disasm_c(ins: u16, pc: u32) -> (&'static str, String, Option<u32>) {
    let op = ins & 3;
    let f3 = (ins >> 13) & 7;
    let rd = ((ins >> 7) & 0x1F) as usize;
    let rs2 = ((ins >> 2) & 0x1F) as usize;
    let rp = (((ins >> 2) & 7) + 8) as usize;
    let r1p = (((ins >> 7) & 7) + 8) as usize;

    match (op, f3) {
        (0, 0) => {
            let nzuimm = (((ins >> 7) & 0x30)
                | ((ins >> 1) & 0x3C0)
                | ((ins >> 4) & 0x04)
                | ((ins >> 2) & 0x08)) as u32;
            if nzuimm == 0 {
                ("C.ILLEGAL", format!("0x{ins:04X}"), None)
            } else {
                ("C.ADDI4SPN", format!("{}, sp, {nzuimm}", rn(rp)), None)
            }
        }
        (0, 2) => {
            let off = ((((ins >> 10) & 7) << 3) | (((ins >> 6) & 1) << 2) | (((ins >> 5) & 1) << 6))
                as u32;
            ("C.LW", format!("{}, {off}({})", rn(rp), rn(r1p)), None)
        }
        (0, 6) => {
            let off = ((((ins >> 10) & 7) << 3) | (((ins >> 6) & 1) << 2) | (((ins >> 5) & 1) << 6))
                as u32;
            ("C.SW", format!("{}, {off}({})", rn(rp), rn(r1p)), None)
        }
        (1, 0) if rd == 0 => ("C.NOP", String::new(), None),
        (1, 0) => {
            let imm = sign_ext((((ins >> 12) & 1) << 5 | ((ins >> 2) & 0x1F)) as u32, 6);
            ("C.ADDI", format!("{}, {imm}", rn(rd)), None)
        }
        (1, 1) => {
            let tgt = (pc as i32).wrapping_add(decode_c_j_imm(ins)) as u32;
            ("C.JAL", format!("0x{tgt:08X}"), Some(tgt))
        }
        (1, 2) => {
            let imm = sign_ext((((ins >> 12) & 1) << 5 | ((ins >> 2) & 0x1F)) as u32, 6);
            ("C.LI", format!("{}, {imm}", rn(rd)), None)
        }
        (1, 3) if rd == 2 => {
            let raw = ((((ins >> 12) & 1) << 9)
                | (((ins >> 6) & 1) << 4)
                | (((ins >> 5) & 1) << 6)
                | (((ins >> 3) & 3) << 7)
                | (((ins >> 2) & 1) << 5)) as u32;
            let imm = sign_ext(raw, 10);
            ("C.ADDI16SP", format!("sp, {imm}"), None)
        }
        (1, 3) => {
            let raw = ((((ins >> 12) & 1) << 5) | ((ins >> 2) & 0x1F)) as u32;
            let imm = (sign_ext(raw, 6) as u32) & 0xF_FFFF;
            ("C.LUI", format!("{}, 0x{imm:X}", rn(rd)), None)
        }
        (1, 4) => {
            let sub = (ins >> 10) & 3;
            let shamt = ((((ins >> 12) & 1) << 5) | ((ins >> 2) & 0x1F)) as u32;
            match sub {
                0 => ("C.SRLI", format!("{}, {shamt}", rn(r1p)), None),
                1 => ("C.SRAI", format!("{}, {shamt}", rn(r1p)), None),
                2 => {
                    let imm = sign_ext(shamt, 6);
                    ("C.ANDI", format!("{}, {imm}", rn(r1p)), None)
                }
                _ => {
                    let m = match (ins >> 5) & 3 {
                        0 => "C.SUB",
                        1 => "C.XOR",
                        2 => "C.OR",
                        _ => "C.AND",
                    };
                    (m, format!("{}, {}", rn(r1p), rn(rp)), None)
                }
            }
        }
        (1, 5) => {
            let tgt = (pc as i32).wrapping_add(decode_c_j_imm(ins)) as u32;
            ("C.J", format!("0x{tgt:08X}"), Some(tgt))
        }
        (1, 6) => {
            let tgt = (pc as i32).wrapping_add(decode_c_b_imm(ins)) as u32;
            ("C.BEQZ", format!("{}, 0x{tgt:08X}", rn(r1p)), Some(tgt))
        }
        (1, 7) => {
            let tgt = (pc as i32).wrapping_add(decode_c_b_imm(ins)) as u32;
            ("C.BNEZ", format!("{}, 0x{tgt:08X}", rn(r1p)), Some(tgt))
        }
        (2, 0) => {
            let shamt = ((((ins >> 12) & 1) << 5) | ((ins >> 2) & 0x1F)) as u32;
            ("C.SLLI", format!("{}, {shamt}", rn(rd)), None)
        }
        (2, 2) => {
            let off = ((((ins >> 12) & 1) << 5) | (((ins >> 4) & 7) << 2) | (((ins >> 2) & 3) << 6))
                as u32;
            ("C.LWSP", format!("{}, {off}(sp)", rn(rd)), None)
        }
        (2, 4) if ins == 0x9002 => ("C.EBREAK", String::new(), None),
        (2, 4) if (ins & 0x1000) == 0 && rs2 == 0 => ("C.JR", rn(rd).to_string(), None),
        (2, 4) if (ins & 0x1000) == 0 => ("C.MV", format!("{}, {}", rn(rd), rn(rs2)), None),
        (2, 4) if rs2 == 0 => ("C.JALR", rn(rd).to_string(), None),
        (2, 4) => ("C.ADD", format!("{}, {}", rn(rd), rn(rs2)), None),
        (2, 6) => {
            let off = ((((ins >> 9) & 0xF) << 2) | (((ins >> 7) & 3) << 6)) as u32;
            ("C.SWSP", format!("{}, {off}(sp)", rn(rs2)), None)
        }
        _ => ("C.OP", format!("0x{ins:04X}"), None),
    }
}

fn disasm_32(ins: u32, pc: u32) -> (&'static str, String, Option<u32>) {
    let op = ins & 0x7F;
    let rd = ((ins >> 7) & 0x1F) as usize;
    let f3 = (ins >> 12) & 7;
    let rs1 = ((ins >> 15) & 0x1F) as usize;
    let rs2 = ((ins >> 20) & 0x1F) as usize;
    let f7 = (ins >> 25) & 0x7F;

    match op {
        0x37 => ("LUI", format!("{}, 0x{:X}", rn(rd), ins >> 12), None),
        0x17 => ("AUIPC", format!("{}, 0x{:X}", rn(rd), ins >> 12), None),
        0x6F => {
            let raw = (((ins >> 31) & 1) << 20)
                | (((ins >> 12) & 0xFF) << 12)
                | (((ins >> 20) & 1) << 11)
                | (((ins >> 21) & 0x3FF) << 1);
            let off = sign_ext(raw, 21);
            let tgt = (pc as i32).wrapping_add(off) as u32;
            ("JAL", format!("{}, 0x{tgt:08X}", rn(rd)), Some(tgt))
        }
        0x67 => (
            "JALR",
            format!("{}, {}({})", rn(rd), (ins as i32) >> 20, rn(rs1)),
            None,
        ),
        0x63 => {
            let m = match f3 {
                0 => "BEQ",
                1 => "BNE",
                4 => "BLT",
                5 => "BGE",
                6 => "BLTU",
                7 => "BGEU",
                _ => "B?",
            };
            let raw = (((ins >> 31) & 1) << 12)
                | (((ins >> 7) & 1) << 11)
                | (((ins >> 25) & 0x3F) << 5)
                | (((ins >> 8) & 0xF) << 1);
            let off = sign_ext(raw, 13);
            let tgt = (pc as i32).wrapping_add(off) as u32;
            (
                m,
                format!("{}, {}, 0x{tgt:08X}", rn(rs1), rn(rs2)),
                Some(tgt),
            )
        }
        0x03 => {
            let m = match f3 {
                0 => "LB",
                1 => "LH",
                2 => "LW",
                4 => "LBU",
                5 => "LHU",
                _ => "L?",
            };
            (
                m,
                format!("{}, {}({})", rn(rd), (ins as i32) >> 20, rn(rs1)),
                None,
            )
        }
        0x23 => {
            let m = match f3 {
                0 => "SB",
                1 => "SH",
                2 => "SW",
                _ => "S?",
            };
            let raw = (((ins >> 25) & 0x7F) << 5) | ((ins >> 7) & 0x1F);
            let imm = sign_ext(raw, 12);
            (m, format!("{}, {imm}({})", rn(rs2), rn(rs1)), None)
        }
        0x13 => {
            let imm = (ins as i32) >> 20;
            let shamt = (ins >> 20) & 0x1F;
            match f3 {
                0 => ("ADDI", format!("{}, {}, {imm}", rn(rd), rn(rs1)), None),
                1 => ("SLLI", format!("{}, {}, {shamt}", rn(rd), rn(rs1)), None),
                2 => ("SLTI", format!("{}, {}, {imm}", rn(rd), rn(rs1)), None),
                3 => ("SLTIU", format!("{}, {}, {imm}", rn(rd), rn(rs1)), None),
                4 => ("XORI", format!("{}, {}, {imm}", rn(rd), rn(rs1)), None),
                5 if (f7 & 0x20) != 0 => {
                    ("SRAI", format!("{}, {}, {shamt}", rn(rd), rn(rs1)), None)
                }
                5 => ("SRLI", format!("{}, {}, {shamt}", rn(rd), rn(rs1)), None),
                6 => ("ORI", format!("{}, {}, {imm}", rn(rd), rn(rs1)), None),
                7 => ("ANDI", format!("{}, {}, {imm}", rn(rd), rn(rs1)), None),
                _ => ("OP-IMM", format!("{}, {}, {imm}", rn(rd), rn(rs1)), None),
            }
        }
        0x33 => {
            let m = if f7 == 1 {
                match f3 {
                    0 => "MUL",
                    1 => "MULH",
                    2 => "MULHSU",
                    3 => "MULHU",
                    4 => "DIV",
                    5 => "DIVU",
                    6 => "REM",
                    7 => "REMU",
                    _ => "M?",
                }
            } else {
                match (f3, f7) {
                    (0, 0x20) => "SUB",
                    (0, _) => "ADD",
                    (1, _) => "SLL",
                    (2, _) => "SLT",
                    (3, _) => "SLTU",
                    (4, _) => "XOR",
                    (5, 0x20) => "SRA",
                    (5, _) => "SRL",
                    (6, _) => "OR",
                    (7, _) => "AND",
                    _ => "OP",
                }
            };
            (m, format!("{}, {}, {}", rn(rd), rn(rs1), rn(rs2)), None)
        }
        0x0F => match f3 {
            1 => ("FENCE.I", String::new(), None),
            _ => ("FENCE", String::new(), None),
        },
        0x73 => match (f3, ins >> 20) {
            (0, 0x000) => ("ECALL", String::new(), None),
            (0, 0x001) => ("EBREAK", String::new(), None),
            (0, 0x302) => ("MRET", String::new(), None),
            (0, 0x105) => ("WFI", String::new(), None),
            (1, csr) => (
                "CSRRW",
                format!("{}, 0x{csr:03X}, {}", rn(rd), rn(rs1)),
                None,
            ),
            (2, csr) => (
                "CSRRS",
                format!("{}, 0x{csr:03X}, {}", rn(rd), rn(rs1)),
                None,
            ),
            (3, csr) => (
                "CSRRC",
                format!("{}, 0x{csr:03X}, {}", rn(rd), rn(rs1)),
                None,
            ),
            (5, csr) => ("CSRRWI", format!("{}, 0x{csr:03X}, {rs1}", rn(rd)), None),
            (6, csr) => ("CSRRSI", format!("{}, 0x{csr:03X}, {rs1}", rn(rd)), None),
            (7, csr) => ("CSRRCI", format!("{}, 0x{csr:03X}, {rs1}", rn(rd)), None),
            _ => ("SYSTEM", format!("0x{ins:08X}"), None),
        },
        _ => ("WORD", format!("0x{ins:08X}"), None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_rvc_and_rv32_without_placeholders_and_emits_branch_targets() {
        let words: &[u16] = &[
            0x4505, // C.LI a0, 1 @ +0
            0xA001, // C.J +0 -> 0x42000002
            0x8CE1, // C.ANDI s1, ... / C.SUB s1, s0 (op=1, f3=4, sub=3, op2=3 -> C.AND)
            0x9101, // C.SRLI a0, 0 (actually sub=2 -> C.ANDI? check!)
        ];
        // Test SW s0, 24(sp) + BNE a0, a1, +8 + SLLI a2, a0, 3 + CSRRWI a3, 0x300, 8 + C.ADDI16SP sp, -16
        let sw: u32 = (24 << 7) | (2 << 15) | (8 << 20) | (2 << 12) | 0x23;
        let bne: u32 = (8 << 7) | (10 << 15) | (11 << 20) | (1 << 12) | 0x63;
        let slli: u32 = (3 << 20) | (10 << 15) | (1 << 12) | (12 << 7) | 0x13;
        let csrrwi: u32 = (0x300 << 20) | (8 << 15) | (5 << 12) | (13 << 7) | 0x73;
        let mut mem: Vec<u16> = words.to_vec();
        for w in [sw, bne, slli, csrrwi] {
            mem.push(w as u16);
            mem.push((w >> 16) as u16);
        }
        mem.push(0x7179); // C.ADDI16SP sp, -16

        let mut reader = |addr: u32| -> Option<u16> {
            let idx = ((addr - 0x4200_0000) / 2) as usize;
            mem.get(idx).copied()
        };
        let tsv = disassemble_rv32_tsv(0x4200_0000, 9, &mut reader);
        assert!(tsv.contains("C.LI\ta0, 1"), "{tsv}");
        assert!(tsv.contains("C.J\t0x42000002\t42000002"), "{tsv}");
        assert!(tsv.contains("SW\ts0, 24(sp)"), "{tsv}");
        assert!(tsv.contains("BNE\ta0, a1, 0x42000014\t42000014"), "{tsv}");
        assert!(tsv.contains("SLLI\ta2, a0, 3"), "{tsv}");
        assert!(tsv.contains("CSRRWI\ta3, 0x300, 8"), "{tsv}");
        assert!(tsv.contains("C.ADDI16SP\tsp, -48"), "{tsv}");
        assert!(!tsv.contains("off"), "{tsv}");
        assert!(!tsv.contains("imm"), "{tsv}");
        assert!(!tsv.contains("shamt"), "{tsv}");
        assert!(!tsv.contains("..."), "{tsv}");
    }
}
