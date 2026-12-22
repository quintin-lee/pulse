use super::Stm32Variant;

/// STM32 DBGMCU 调试支持与设备标识寄存器
/// - F0: `0x4001_5800..=0x4001_580F`
/// - F1 / F4: `0xE004_2000..=0xE004_200F`
#[derive(Debug, Clone)]
pub struct DbgMcu {
    pub variant: Stm32Variant,
    pub high_density: bool,
    pub custom_idcode: Option<u32>,
    pub cr: u32,
    pub apb1_fz: u32,
    pub apb2_fz: u32,
}

impl DbgMcu {
    pub fn new(variant: Stm32Variant) -> Self {
        Self::new_with_density(variant, false)
    }

    pub fn new_with_density(variant: Stm32Variant, high_density: bool) -> Self {
        Self {
            variant,
            high_density,
            custom_idcode: None,
            cr: 0,
            apb1_fz: 0,
            apb2_fz: 0,
        }
    }

    pub fn reset(&mut self) {
        self.cr = 0;
        self.apb1_fz = 0;
        self.apb2_fz = 0;
    }

    #[inline]
    pub fn idcode(&self) -> u32 {
        if let Some(id) = self.custom_idcode {
            return id;
        }
        match self.variant {
            Stm32Variant::F0 => 0x1000_0440,
            Stm32Variant::C0 => 0x1000_6443,
            Stm32Variant::G0 => 0x1000_6460,
            Stm32Variant::F1 => {
                if self.high_density {
                    0x1003_6414
                } else {
                    0x1003_6410
                }
            }
            Stm32Variant::F4 => 0x1007_6413,
            Stm32Variant::L4 => 0x1007_6415,
            Stm32Variant::H7 => 0x2003_6450,
            Stm32Variant::Wb => 0x1007_6495,
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.idcode(),
            0x04 => self.cr,
            0x08 => self.apb1_fz,
            0x0C => self.apb2_fz,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x04 => self.cr = val,
            0x08 => self.apb1_fz = val,
            0x0C => self.apb2_fz = val,
            _ => {}
        }
    }
}

/// 读取 STM32 系统存储区中的出厂只读信息（96-bit UID、Flash 容量 KB、F4 内部校准值）。
/// 地址不在对应区域内时返回 `None`。
pub fn read_sys_rom8(variant: Stm32Variant, rom_size: usize, addr: u32) -> Option<u8> {
    let flash_kb = (rom_size / 1024).min(u16::MAX as usize) as u16;
    let uid: [u32; 3] = match variant {
        Stm32Variant::F0 => [0x5055_4C53, 0x3033_3046, 0x0000_00F0],
        Stm32Variant::C0 => [0x5055_4C53, 0x3133_3043, 0x0000_00C0],
        Stm32Variant::G0 => [0x5055_4C53, 0x3137_3047, 0x0000_0060],
        Stm32Variant::F1 => [0x5055_4C53, 0x3130_3346, 0x0000_00F1],
        Stm32Variant::F4 => [0x5055_4C53, 0x3430_3746, 0x0000_00F4],
        Stm32Variant::L4 => [0x5055_4C53, 0x3437_364C, 0x0000_004C],
        Stm32Variant::H7 => [0x5055_4C53, 0x3734_3348, 0x0000_0048],
        Stm32Variant::Wb => [0x5055_4C53, 0x3535_4257, 0x0000_0057],
    };
    let read_uid = |base: u32, a: u32| -> u8 {
        let off = (a - base) as usize;
        let word = uid[off / 4];
        ((word >> ((off & 3) * 8)) & 0xFF) as u8
    };
    let read_u16 = |base: u32, val: u16, a: u32| -> u8 {
        let off = (a - base) as usize;
        val.to_le_bytes()[off]
    };

    match variant {
        Stm32Variant::F0 => {
            if (0x1FFF_F7AC..=0x1FFF_F7B7).contains(&addr) {
                Some(read_uid(0x1FFF_F7AC, addr))
            } else if (0x1FFF_F7CC..=0x1FFF_F7CD).contains(&addr) {
                Some(read_u16(0x1FFF_F7CC, flash_kb, addr))
            } else {
                None
            }
        }
        Stm32Variant::H7 => {
            if (0x1FF1_E800..=0x1FF1_E80B).contains(&addr) {
                Some(read_uid(0x1FF1_E800, addr))
            } else if (0x1FF1_E880..=0x1FF1_E881).contains(&addr) {
                Some(read_u16(0x1FF1_E880, flash_kb, addr))
            } else {
                None
            }
        }
        Stm32Variant::C0 | Stm32Variant::G0 | Stm32Variant::L4 | Stm32Variant::Wb => {
            if (0x1FFF_7590..=0x1FFF_759B).contains(&addr) {
                Some(read_uid(0x1FFF_7590, addr))
            } else if (0x1FFF_75E0..=0x1FFF_75E1).contains(&addr) {
                Some(read_u16(0x1FFF_75E0, flash_kb, addr))
            } else {
                None
            }
        }
        Stm32Variant::F1 => {
            if (0x1FFF_F7E0..=0x1FFF_F7E1).contains(&addr) {
                Some(read_u16(0x1FFF_F7E0, flash_kb, addr))
            } else if (0x1FFF_F7E8..=0x1FFF_F7F3).contains(&addr) {
                Some(read_uid(0x1FFF_F7E8, addr))
            } else {
                None
            }
        }
        Stm32Variant::F4 => {
            if (0x1FFF_7A10..=0x1FFF_7A1B).contains(&addr) {
                Some(read_uid(0x1FFF_7A10, addr))
            } else if (0x1FFF_7A22..=0x1FFF_7A23).contains(&addr) {
                Some(read_u16(0x1FFF_7A22, flash_kb, addr))
            } else if (0x1FFF_7A2A..=0x1FFF_7A2B).contains(&addr) {
                Some(read_u16(0x1FFF_7A2A, 1500, addr)) // VREFINT_CAL
            } else if (0x1FFF_7A2C..=0x1FFF_7A2D).contains(&addr) {
                Some(read_u16(0x1FFF_7A2C, 943, addr)) // TS_CAL1
            } else if (0x1FFF_7A2E..=0x1FFF_7A2F).contains(&addr) {
                Some(read_u16(0x1FFF_7A2E, 1220, addr)) // TS_CAL2
            } else {
                None
            }
        }
    }
}
