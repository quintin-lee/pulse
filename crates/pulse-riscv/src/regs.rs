#[derive(Debug, Clone)]
pub struct Rv32Regs {
    pub x: [u32; 32],
    pub pc: u32,
    pub mstatus: u32,
    pub misa: u32,
    pub mie: u32,
    pub mtvec: u32,
    pub mscratch: u32,
    pub mepc: u32,
    pub mcause: u32,
    pub mtval: u32,
    pub mip: u32,
}

impl Default for Rv32Regs {
    fn default() -> Self {
        Self::new()
    }
}

impl Rv32Regs {
    pub const fn new() -> Self {
        Self {
            x: [0; 32],
            pc: 0,
            mstatus: 0x0000_1800, // MPP = Machine
            misa: 0x4000_1104,    // RV32IMC (bits I=8, M=12, C=2)
            mie: 0,
            mtvec: 0,
            mscratch: 0,
            mepc: 0,
            mcause: 0,
            mtval: 0,
            mip: 0,
        }
    }

    #[inline(always)]
    pub fn reg(&self, idx: usize) -> u32 {
        if idx == 0 {
            0
        } else {
            self.x[idx & 31]
        }
    }

    #[inline(always)]
    pub fn set_reg(&mut self, idx: usize, val: u32) {
        let i = idx & 31;
        if i != 0 {
            self.x[i] = val;
        }
    }

    pub fn read_csr(&self, csr: u16, total_cycles: u64) -> u32 {
        match csr {
            0x300 => self.mstatus,
            0x301 => self.misa,
            0x304 => self.mie,
            0x305 => self.mtvec,
            0x340 => self.mscratch,
            0x341 => self.mepc,
            0x342 => self.mcause,
            0x343 => self.mtval,
            0x344 => self.mip,
            0xB00 | 0xC00 => total_cycles as u32,
            0xB80 | 0xC80 => (total_cycles >> 32) as u32,
            0xB02 | 0xC02 => total_cycles as u32,
            0xB82 | 0xC82 => (total_cycles >> 32) as u32,
            0xF11..=0xF14 => 0, // mvendorid/marchid/mimpid/mhartid
            _ => 0,
        }
    }

    pub fn write_csr(&mut self, csr: u16, val: u32) {
        match csr {
            0x300 => self.mstatus = val,
            0x304 => self.mie = val,
            0x305 => self.mtvec = val,
            0x340 => self.mscratch = val,
            0x341 => self.mepc = val & !1,
            0x342 => self.mcause = val,
            0x343 => self.mtval = val,
            0x344 => self.mip = val,
            _ => {}
        }
    }

    /// 编码为 144B `TlvType::CoreRegsRiscv32` 负载（与 protocol.ts 对齐）
    pub fn encode_tlv_144(&self) -> [u8; 144] {
        let mut out = [0u8; 144];
        for (i, &val) in self.x.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&val.to_le_bytes());
        }
        out[128..132].copy_from_slice(&self.pc.to_le_bytes());
        out[132..136].copy_from_slice(&self.mstatus.to_le_bytes());
        out[136..140].copy_from_slice(&self.mcause.to_le_bytes());
        out[140..144].copy_from_slice(&self.mepc.to_le_bytes());
        out
    }
}
