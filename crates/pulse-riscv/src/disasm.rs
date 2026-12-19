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
        let (bytes_hex, mnem, operands, len) = if (lo & 3) != 3 {
            let (m, o) = disasm_c(lo);
            (format!("{lo:04X}"), m, o, 2u32)
        } else {
            let Some(hi) = read_halfword(pc.wrapping_add(2)) else {
                break;
            };
            let ins = (lo as u32) | ((hi as u32) << 16);
            let (m, o) = disasm_32(ins);
            (format!("{ins:08X}"), m, o, 4u32)
        };
        if i > 0 {
            out.push('\n');
        }
        let _ = write!(out, "{pc:08X}\t{bytes_hex}\t{mnem}\t{operands}");
        pc = pc.wrapping_add(len);
    }
    out
}

fn disasm_c(ins: u16) -> (&'static str, String) {
    let op = ins & 3;
    let f3 = (ins >> 13) & 7;
    let rd = ((ins >> 7) & 0x1F) as usize;
    let rs2 = ((ins >> 2) & 0x1F) as usize;
    let rp = (((ins >> 2) & 7) + 8) as usize;
    let r1p = (((ins >> 7) & 7) + 8) as usize;

    match (op, f3) {
        (0, 0) => ("C.ADDI4SPN", format!("{}, sp, ...", rn(rp))),
        (0, 2) => ("C.LW", format!("{}, ({})", rn(rp), rn(r1p))),
        (0, 6) => ("C.SW", format!("{}, ({})", rn(rp), rn(r1p))),
        (1, 0) if rd == 0 => ("C.NOP", String::new()),
        (1, 0) => ("C.ADDI", format!("{}, ...", rn(rd))),
        (1, 1) => ("C.JAL", "off".to_string()),
        (1, 2) => ("C.LI", format!("{}, imm", rn(rd))),
        (1, 3) => ("C.LUI", format!("{}, imm", rn(rd))),
        (1, 5) => ("C.J", "off".to_string()),
        (1, 6) => ("C.BEQZ", format!("{}, off", rn(r1p))),
        (1, 7) => ("C.BNEZ", format!("{}, off", rn(r1p))),
        (2, 0) => ("C.SLLI", format!("{}, shamt", rn(rd))),
        (2, 2) => ("C.LWSP", format!("{}, off(sp)", rn(rd))),
        (2, 4) if ins == 0x9002 => ("C.EBREAK", String::new()),
        (2, 4) if (ins & 0x1000) == 0 && rs2 == 0 => ("C.JR", rn(rd).to_string()),
        (2, 4) if (ins & 0x1000) == 0 => ("C.MV", format!("{}, {}", rn(rd), rn(rs2))),
        (2, 4) if rs2 == 0 => ("C.JALR", rn(rd).to_string()),
        (2, 4) => ("C.ADD", format!("{}, {}", rn(rd), rn(rs2))),
        (2, 6) => ("C.SWSP", format!("{}, off(sp)", rn(rs2))),
        _ => ("C.OP", format!("0x{ins:04X}")),
    }
}

fn disasm_32(ins: u32) -> (&'static str, String) {
    let op = ins & 0x7F;
    let rd = ((ins >> 7) & 0x1F) as usize;
    let f3 = (ins >> 12) & 7;
    let rs1 = ((ins >> 15) & 0x1F) as usize;
    let rs2 = ((ins >> 20) & 0x1F) as usize;
    let f7 = (ins >> 25) & 0x7F;

    match op {
        0x37 => ("LUI", format!("{}, 0x{:X}", rn(rd), ins >> 12)),
        0x17 => ("AUIPC", format!("{}, 0x{:X}", rn(rd), ins >> 12)),
        0x6F => ("JAL", format!("{}, off", rn(rd))),
        0x67 => (
            "JALR",
            format!("{}, {}({})", rn(rd), (ins as i32) >> 20, rn(rs1)),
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
            (m, format!("{}, {}, off", rn(rs1), rn(rs2)))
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
            )
        }
        0x23 => {
            let m = match f3 {
                0 => "SB",
                1 => "SH",
                2 => "SW",
                _ => "S?",
            };
            (m, format!("{}, ({})", rn(rs2), rn(rs1)))
        }
        0x13 => {
            let imm = (ins as i32) >> 20;
            let m = match f3 {
                0 => "ADDI",
                1 => "SLLI",
                2 => "SLTI",
                3 => "SLTIU",
                4 => "XORI",
                5 if (f7 & 0x20) != 0 => "SRAI",
                5 => "SRLI",
                6 => "ORI",
                7 => "ANDI",
                _ => "OP-IMM",
            };
            (m, format!("{}, {}, {imm}", rn(rd), rn(rs1)))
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
            (m, format!("{}, {}, {}", rn(rd), rn(rs1), rn(rs2)))
        }
        0x73 => match (f3, ins >> 20) {
            (0, 0x000) => ("ECALL", String::new()),
            (0, 0x001) => ("EBREAK", String::new()),
            (0, 0x302) => ("MRET", String::new()),
            (0, 0x105) => ("WFI", String::new()),
            (1, csr) => ("CSRRW", format!("{}, 0x{csr:03X}, {}", rn(rd), rn(rs1))),
            (2, csr) => ("CSRRS", format!("{}, 0x{csr:03X}, {}", rn(rd), rn(rs1))),
            (3, csr) => ("CSRRC", format!("{}, 0x{csr:03X}, {}", rn(rd), rn(rs1))),
            _ => ("SYSTEM", format!("0x{ins:08X}")),
        },
        _ => ("WORD", format!("0x{ins:08X}")),
    }
}
