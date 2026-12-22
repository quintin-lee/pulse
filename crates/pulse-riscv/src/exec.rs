use crate::cpu::Esp32C3Mcu;

pub fn trigger_irq_if_enabled(mcu: &mut Esp32C3Mcu) {
    // mstatus.MIE (bit 3)
    if (mcu.regs.mstatus & 0x08) == 0 {
        return;
    }
    let Some(line) = mcu.periph.highest_pending_cpu_irq() else {
        return;
    };
    mcu.regs.mepc = mcu.regs.pc;
    mcu.regs.mcause = 0x8000_0000 | (line as u32);
    // Clear MIE, push MPIE = 1, MPP = Machine (0b11)
    mcu.regs.mstatus = (mcu.regs.mstatus & !0x08) | 0x80 | 0x1800;
    let base = mcu.regs.mtvec & !3;
    let vectored = (mcu.regs.mtvec & 3) == 1;
    mcu.regs.pc = if vectored {
        base.wrapping_add((line as u32) * 4)
    } else {
        base
    };
}

fn enter_sync_trap(mcu: &mut Esp32C3Mcu, cause: u32, tval: u32, pc: u32) {
    mcu.regs.mepc = pc;
    mcu.regs.mcause = cause;
    mcu.regs.mtval = tval;
    let mie = (mcu.regs.mstatus >> 3) & 1;
    mcu.regs.mstatus = (mcu.regs.mstatus & !0x88) | (mie << 7) | 0x1800;
    mcu.regs.pc = mcu.regs.mtvec & !3;
}

pub fn step_instruction(mcu: &mut Esp32C3Mcu, frame_end: u64) -> u8 {
    let pc = mcu.regs.pc;
    let lo = mcu.fetch_u16(pc);
    if (lo & 3) != 3 {
        return exec_rvc(mcu, lo, pc);
    }
    let hi = mcu.fetch_u16(pc.wrapping_add(2));
    let ins = (lo as u32) | ((hi as u32) << 16);
    exec_rv32(mcu, ins, pc, frame_end)
}

#[inline]
fn sign_ext(val: u32, bits: u8) -> i32 {
    let shift = 32 - bits;
    ((val << shift) as i32) >> shift
}

fn exec_rvc(mcu: &mut Esp32C3Mcu, ins: u16, pc: u32) -> u8 {
    let op = ins & 0x3;
    let funct3 = (ins >> 13) & 0x7;
    let rd_prime = (((ins >> 2) & 0x7) + 8) as usize;
    let rs1_prime = (((ins >> 7) & 0x7) + 8) as usize;
    let rd = ((ins >> 7) & 0x1F) as usize;
    let rs2 = ((ins >> 2) & 0x1F) as usize;
    let next_pc = pc.wrapping_add(2);

    match (op, funct3) {
        // Quadrant 0
        (0, 0) => {
            // C.ADDI4SPN
            let nzuimm = (((ins >> 7) & 0x30)
                | ((ins >> 1) & 0x3C0)
                | ((ins >> 4) & 0x04)
                | ((ins >> 2) & 0x08)) as u32;
            if nzuimm == 0 {
                mcu.faulted = Some(pc);
            } else {
                mcu.regs
                    .set_reg(rd_prime, mcu.regs.reg(2).wrapping_add(nzuimm));
                mcu.regs.pc = next_pc;
            }
        }
        (0, 2) => {
            // C.LW
            let off = ((((ins >> 10) & 7) << 3) | (((ins >> 6) & 1) << 2) | (((ins >> 5) & 1) << 6))
                as u32;
            let addr = mcu.regs.reg(rs1_prime).wrapping_add(off);
            let val = mcu.bus_read32(addr);
            mcu.regs.set_reg(rd_prime, val);
            mcu.regs.pc = next_pc;
            return 2;
        }
        (0, 6) => {
            // C.SW
            let off = ((((ins >> 10) & 7) << 3) | (((ins >> 6) & 1) << 2) | (((ins >> 5) & 1) << 6))
                as u32;
            let addr = mcu.regs.reg(rs1_prime).wrapping_add(off);
            mcu.bus_write32(addr, mcu.regs.reg(rd_prime));
            mcu.regs.pc = next_pc;
            return 2;
        }

        // Quadrant 1
        (1, 0) => {
            // C.NOP / C.ADDI
            let imm = sign_ext((((ins >> 12) & 1) << 5 | ((ins >> 2) & 0x1F)) as u32, 6);
            if rd != 0 {
                mcu.regs
                    .set_reg(rd, (mcu.regs.reg(rd) as i32).wrapping_add(imm) as u32);
            }
            mcu.regs.pc = next_pc;
        }
        (1, 1) | (1, 5) => {
            // C.JAL (1) / C.J (5)
            let off = decode_c_j_imm(ins);
            if funct3 == 1 {
                mcu.regs.set_reg(1, next_pc);
            }
            mcu.regs.pc = (pc as i32).wrapping_add(off) as u32;
            return 2;
        }
        (1, 2) => {
            // C.LI
            let imm = sign_ext((((ins >> 12) & 1) << 5 | ((ins >> 2) & 0x1F)) as u32, 6);
            mcu.regs.set_reg(rd, imm as u32);
            mcu.regs.pc = next_pc;
        }
        (1, 3) => {
            if rd == 2 {
                // C.ADDI16SP
                let raw = ((((ins >> 12) & 1) << 9)
                    | (((ins >> 6) & 1) << 4)
                    | (((ins >> 5) & 1) << 6)
                    | (((ins >> 3) & 3) << 7)
                    | (((ins >> 2) & 1) << 5)) as u32;
                let imm = sign_ext(raw, 10);
                mcu.regs
                    .set_reg(2, (mcu.regs.reg(2) as i32).wrapping_add(imm) as u32);
            } else if rd != 0 {
                // C.LUI
                let raw = ((((ins >> 12) & 1) << 5) | ((ins >> 2) & 0x1F)) as u32;
                let imm = sign_ext(raw, 6) << 12;
                mcu.regs.set_reg(rd, imm as u32);
            }
            mcu.regs.pc = next_pc;
        }
        (1, 4) => {
            let sub = (ins >> 10) & 3;
            let shamt = ((((ins >> 12) & 1) << 5) | ((ins >> 2) & 0x1F)) as u32;
            match sub {
                0 => {
                    // C.SRLI
                    mcu.regs
                        .set_reg(rs1_prime, mcu.regs.reg(rs1_prime).wrapping_shr(shamt));
                }
                1 => {
                    // C.SRAI
                    mcu.regs.set_reg(
                        rs1_prime,
                        (mcu.regs.reg(rs1_prime) as i32).wrapping_shr(shamt) as u32,
                    );
                }
                2 => {
                    // C.ANDI
                    let imm = sign_ext(shamt, 6) as u32;
                    mcu.regs.set_reg(rs1_prime, mcu.regs.reg(rs1_prime) & imm);
                }
                3 => {
                    let op2 = (ins >> 5) & 3;
                    let a = mcu.regs.reg(rs1_prime);
                    let b = mcu.regs.reg(rd_prime);
                    let res = match op2 {
                        0 => a.wrapping_sub(b),
                        1 => a ^ b,
                        2 => a | b,
                        _ => a & b,
                    };
                    mcu.regs.set_reg(rs1_prime, res);
                }
                _ => {}
            }
            mcu.regs.pc = next_pc;
        }
        (1, 6) | (1, 7) => {
            // C.BEQZ (6) / C.BNEZ (7)
            let off = decode_c_b_imm(ins);
            let take = if funct3 == 6 {
                mcu.regs.reg(rs1_prime) == 0
            } else {
                mcu.regs.reg(rs1_prime) != 0
            };
            mcu.regs.pc = if take {
                (pc as i32).wrapping_add(off) as u32
            } else {
                next_pc
            };
        }

        // Quadrant 2
        (2, 0) => {
            // C.SLLI
            let shamt = ((((ins >> 12) & 1) << 5) | ((ins >> 2) & 0x1F)) as u32;
            mcu.regs.set_reg(rd, mcu.regs.reg(rd).wrapping_shl(shamt));
            mcu.regs.pc = next_pc;
        }
        (2, 2) => {
            // C.LWSP
            let off = ((((ins >> 12) & 1) << 5) | (((ins >> 4) & 7) << 2) | (((ins >> 2) & 3) << 6))
                as u32;
            let addr = mcu.regs.reg(2).wrapping_add(off);
            let val = mcu.bus_read32(addr);
            mcu.regs.set_reg(rd, val);
            mcu.regs.pc = next_pc;
            return 2;
        }
        (2, 4) => {
            let bit12 = (ins >> 12) & 1;
            match (bit12, rd, rs2) {
                (0, _, 0) if rd != 0 => {
                    // C.JR
                    mcu.regs.pc = mcu.regs.reg(rd) & !1;
                    return 2;
                }
                (0, _, _) if rd != 0 && rs2 != 0 => {
                    // C.MV
                    mcu.regs.set_reg(rd, mcu.regs.reg(rs2));
                    mcu.regs.pc = next_pc;
                }
                (1, 0, 0) => {
                    // C.EBREAK
                    mcu.bkpt_hit_pending = true;
                    mcu.regs.pc = next_pc;
                }
                (1, _, 0) if rd != 0 => {
                    // C.JALR
                    let target = mcu.regs.reg(rd) & !1;
                    mcu.regs.set_reg(1, next_pc);
                    mcu.regs.pc = target;
                    return 2;
                }
                (1, _, _) if rd != 0 && rs2 != 0 => {
                    // C.ADD
                    mcu.regs
                        .set_reg(rd, mcu.regs.reg(rd).wrapping_add(mcu.regs.reg(rs2)));
                    mcu.regs.pc = next_pc;
                }
                _ => mcu.regs.pc = next_pc,
            }
        }
        (2, 6) => {
            // C.SWSP
            let off = ((((ins >> 9) & 0xF) << 2) | (((ins >> 7) & 3) << 6)) as u32;
            let addr = mcu.regs.reg(2).wrapping_add(off);
            mcu.bus_write32(addr, mcu.regs.reg(rs2));
            mcu.regs.pc = next_pc;
            return 2;
        }
        _ => {
            mcu.faulted = Some(pc);
        }
    }
    1
}

fn decode_c_j_imm(ins: u16) -> i32 {
    let i = ins as u32;
    let imm = (((i >> 12) & 1) << 11)
        | (((i >> 11) & 1) << 4)
        | (((i >> 9) & 3) << 8)
        | (((i >> 8) & 1) << 10)
        | (((i >> 7) & 1) << 6)
        | (((i >> 6) & 1) << 7)
        | (((i >> 3) & 7) << 1)
        | (((i >> 2) & 1) << 5);
    sign_ext(imm, 12)
}

fn decode_c_b_imm(ins: u16) -> i32 {
    let i = ins as u32;
    let imm = (((i >> 12) & 1) << 8)
        | (((i >> 10) & 3) << 3)
        | (((i >> 5) & 3) << 6)
        | (((i >> 3) & 3) << 1)
        | (((i >> 2) & 1) << 5);
    sign_ext(imm, 9)
}

fn exec_rv32(mcu: &mut Esp32C3Mcu, ins: u32, pc: u32, frame_end: u64) -> u8 {
    let opcode = ins & 0x7F;
    let rd = ((ins >> 7) & 0x1F) as usize;
    let funct3 = (ins >> 12) & 0x7;
    let rs1 = ((ins >> 15) & 0x1F) as usize;
    let rs2 = ((ins >> 20) & 0x1F) as usize;
    let funct7 = (ins >> 25) & 0x7F;
    let next_pc = pc.wrapping_add(4);

    match opcode {
        // LUI
        0x37 => {
            mcu.regs.set_reg(rd, ins & 0xFFFF_F000);
            mcu.regs.pc = next_pc;
        }
        // AUIPC
        0x17 => {
            mcu.regs.set_reg(rd, pc.wrapping_add(ins & 0xFFFF_F000));
            mcu.regs.pc = next_pc;
        }
        // JAL
        0x6F => {
            let imm = (((ins >> 31) & 1) << 20)
                | (((ins >> 21) & 0x3FF) << 1)
                | (((ins >> 20) & 1) << 11)
                | (((ins >> 12) & 0xFF) << 12);
            let off = sign_ext(imm, 21);
            mcu.regs.set_reg(rd, next_pc);
            mcu.regs.pc = (pc as i32).wrapping_add(off) as u32;
            return 2;
        }
        // JALR
        0x67 => {
            let imm = sign_ext(ins >> 20, 12);
            let target = (mcu.regs.reg(rs1) as i32).wrapping_add(imm) as u32 & !1;
            mcu.regs.set_reg(rd, next_pc);
            mcu.regs.pc = target;
            return 2;
        }
        // Branch
        0x63 => {
            let imm = (((ins >> 31) & 1) << 12)
                | (((ins >> 25) & 0x3F) << 5)
                | (((ins >> 8) & 0xF) << 1)
                | (((ins >> 7) & 1) << 11);
            let off = sign_ext(imm, 13);
            let a = mcu.regs.reg(rs1);
            let b = mcu.regs.reg(rs2);
            let take = match funct3 {
                0 => a == b,
                1 => a != b,
                4 => (a as i32) < (b as i32),
                5 => (a as i32) >= (b as i32),
                6 => a < b,
                7 => a >= b,
                _ => false,
            };
            mcu.regs.pc = if take {
                (pc as i32).wrapping_add(off) as u32
            } else {
                next_pc
            };
        }
        // Load
        0x03 => {
            let off = sign_ext(ins >> 20, 12);
            let addr = (mcu.regs.reg(rs1) as i32).wrapping_add(off) as u32;
            let val = match funct3 {
                0 => (mcu.bus_read8(addr) as i8) as i32 as u32,
                1 => (mcu.bus_read16(addr) as i16) as i32 as u32,
                2 => mcu.bus_read32(addr),
                4 => mcu.bus_read8(addr) as u32,
                5 => mcu.bus_read16(addr) as u32,
                _ => {
                    mcu.faulted = Some(pc);
                    return 1;
                }
            };
            mcu.regs.set_reg(rd, val);
            mcu.regs.pc = next_pc;
            return 2;
        }
        // Store
        0x23 => {
            let imm = (((ins >> 25) & 0x7F) << 5) | ((ins >> 7) & 0x1F);
            let off = sign_ext(imm, 12);
            let addr = (mcu.regs.reg(rs1) as i32).wrapping_add(off) as u32;
            let val = mcu.regs.reg(rs2);
            match funct3 {
                0 => mcu.bus_write8(addr, val as u8),
                1 => mcu.bus_write16(addr, val as u16),
                2 => mcu.bus_write32(addr, val),
                _ => {
                    mcu.faulted = Some(pc);
                    return 1;
                }
            }
            mcu.regs.pc = next_pc;
            return 2;
        }
        // OP-IMM
        0x13 => {
            let imm = sign_ext(ins >> 20, 12);
            let a = mcu.regs.reg(rs1);
            let shamt = (ins >> 20) & 0x1F;
            let res = match funct3 {
                0 => (a as i32).wrapping_add(imm) as u32,
                2 => u32::from((a as i32) < imm),
                3 => u32::from(a < (imm as u32)),
                4 => a ^ (imm as u32),
                6 => a | (imm as u32),
                7 => a & (imm as u32),
                1 => a << shamt,
                5 => {
                    if (funct7 & 0x20) != 0 {
                        ((a as i32) >> shamt) as u32
                    } else {
                        a >> shamt
                    }
                }
                _ => 0,
            };
            mcu.regs.set_reg(rd, res);
            mcu.regs.pc = next_pc;
        }
        // OP (RV32I + M extension)
        0x33 => {
            let a = mcu.regs.reg(rs1);
            let b = mcu.regs.reg(rs2);
            let res = if funct7 == 0x01 {
                exec_m_ext(funct3, a, b)
            } else {
                match (funct3, funct7) {
                    (0, 0x00) => a.wrapping_add(b),
                    (0, 0x20) => a.wrapping_sub(b),
                    (1, 0x00) => a << (b & 0x1F),
                    (2, 0x00) => u32::from((a as i32) < (b as i32)),
                    (3, 0x00) => u32::from(a < b),
                    (4, 0x00) => a ^ b,
                    (5, 0x00) => a >> (b & 0x1F),
                    (5, 0x20) => ((a as i32) >> (b & 0x1F)) as u32,
                    (6, 0x00) => a | b,
                    (7, 0x00) => a & b,
                    _ => {
                        mcu.faulted = Some(pc);
                        return 1;
                    }
                }
            };
            mcu.regs.set_reg(rd, res);
            mcu.regs.pc = next_pc;
        }
        // MISC-MEM (FENCE / FENCE.I)
        0x0F => {
            mcu.regs.pc = next_pc;
        }
        // SYSTEM (ECALL / EBREAK / MRET / WFI / CSR)
        0x73 => {
            let csr = (ins >> 20) as u16;
            if funct3 == 0 {
                match ins >> 20 {
                    0x000 => enter_sync_trap(mcu, 11, 0, pc), // ECALL
                    0x001 => {
                        // EBREAK (check RISC-V semihosting 3-instruction magic sequence when enabled)
                        if mcu.semihost.enabled
                            && mcu.fetch_u32(pc.wrapping_sub(4)) == 0x01F0_1013
                            && mcu.fetch_u32(pc.wrapping_add(4)) == 0x4070_5013
                        {
                            let op = mcu.regs.reg(10);
                            let param = mcu.regs.reg(11);
                            let cycles = mcu.total_cycles;
                            let clock_hz = mcu.clock_hz;
                            let mut state = std::mem::take(&mut mcu.semihost);
                            let ret = pulse_core::semihost::handle_semihost_call(
                                &mut state,
                                op,
                                param,
                                cycles,
                                clock_hz,
                                |addr, len| mcu.peek_bytes(addr, len),
                            );
                            let exited = state.exit_code.is_some();
                            mcu.semihost = state;
                            mcu.regs.set_reg(10, ret);
                            if !exited {
                                mcu.regs.pc = pc.wrapping_add(8);
                            } else {
                                mcu.regs.pc = pc;
                            }
                            return 1;
                        }
                        mcu.bkpt_hit_pending = true;
                        mcu.regs.pc = next_pc;
                    }
                    0x302 => {
                        // MRET
                        let mpie = (mcu.regs.mstatus >> 7) & 1;
                        mcu.regs.mstatus = (mcu.regs.mstatus & !0x08) | (mpie << 3) | 0x80;
                        mcu.regs.pc = mcu.regs.mepc;
                    }
                    0x105 => {
                        // WFI: 快进周期至下一个外设事件或帧预算终点
                        mcu.regs.pc = next_pc;
                        mcu.wfi_skip_cycles(frame_end);
                    }
                    _ => mcu.regs.pc = next_pc,
                }
            } else {
                let old = mcu.regs.read_csr(csr, mcu.total_cycles);
                let src = if funct3 >= 5 {
                    rs1 as u32
                } else {
                    mcu.regs.reg(rs1)
                };
                let write_val = match funct3 & 3 {
                    1 => src,
                    2 => old | src,
                    3 => old & !src,
                    _ => old,
                };
                if (funct3 & 3) == 1 || rs1 != 0 {
                    mcu.regs.write_csr(csr, write_val);
                }
                mcu.regs.set_reg(rd, old);
                mcu.regs.pc = next_pc;
            }
        }
        _ => {
            mcu.faulted = Some(pc);
        }
    }
    1
}

fn exec_m_ext(funct3: u32, a: u32, b: u32) -> u32 {
    match funct3 {
        0 => a.wrapping_mul(b),
        1 => (((a as i32 as i64).wrapping_mul(b as i32 as i64)) >> 32) as u32,
        2 => (((a as i32 as i64).wrapping_mul(b as u64 as i64)) >> 32) as u32,
        3 => (((a as u64).wrapping_mul(b as u64)) >> 32) as u32,
        4 => {
            let sa = a as i32;
            let sb = b as i32;
            if sb == 0 {
                u32::MAX
            } else {
                sa.wrapping_div(sb) as u32
            }
        }
        5 => a.checked_div(b).unwrap_or(u32::MAX),
        6 => {
            let sa = a as i32;
            let sb = b as i32;
            if sb == 0 {
                a
            } else {
                sa.wrapping_rem(sb) as u32
            }
        }
        7 => a.checked_rem(b).unwrap_or(a),
        _ => 0,
    }
}
