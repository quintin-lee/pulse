use super::{Nvic, Stm32Variant};

const CRC32_POLY: u32 = 0x04C1_1DB7;

/// STM32 CRC-32 硬件计算单元 (0x4002_3000..=0x4002_30FF，F0/F1/F4)
#[derive(Debug, Clone)]
pub struct CrcUnit {
    pub variant: Stm32Variant,
    pub dr: u32,
    pub idr: u8,
    pub cr: u32,
    pub init: u32,
}

impl CrcUnit {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            dr: 0xFFFF_FFFF,
            idr: 0,
            cr: 0,
            init: 0xFFFF_FFFF,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    fn apply_rev_in(&self, word: u32) -> u32 {
        if self.variant != Stm32Variant::F0 {
            return word;
        }
        match (self.cr >> 5) & 0x03 {
            1 => {
                let b = word.to_le_bytes().map(u8::reverse_bits);
                u32::from_le_bytes(b)
            }
            2 => {
                let lo = (word as u16).reverse_bits() as u32;
                let hi = ((word >> 16) as u16).reverse_bits() as u32;
                lo | (hi << 16)
            }
            3 => word.reverse_bits(),
            _ => word,
        }
    }

    #[inline]
    fn crc32_update(mut crc: u32, data: u32) -> u32 {
        crc ^= data;
        for _ in 0..32 {
            if (crc & 0x8000_0000) != 0 {
                crc = (crc << 1) ^ CRC32_POLY;
            } else {
                crc <<= 1;
            }
        }
        crc
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => {
                if self.variant == Stm32Variant::F0 && (self.cr & (1 << 7)) != 0 {
                    self.dr.reverse_bits()
                } else {
                    self.dr
                }
            }
            0x04 => self.idr as u32,
            0x08 => self.cr,
            0x10 if self.variant == Stm32Variant::F0 => self.init,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x00 => {
                let word = self.apply_rev_in(val);
                self.dr = Self::crc32_update(self.dr, word);
            }
            0x04 => self.idr = val as u8,
            0x08 => {
                if self.variant == Stm32Variant::F0 {
                    self.cr = val & 0x0000_00FE;
                } else {
                    self.cr = 0;
                }
                if (val & 1) != 0 {
                    self.dr = self.init;
                }
            }
            0x10 if self.variant == Stm32Variant::F0 => {
                self.init = val;
            }
            _ => {}
        }
    }
}

/// STM32F407 硬件随机数发生器 RNG (0x5006_0800..=0x5006_08FF，IRQ 80)
#[derive(Debug, Clone)]
pub struct RngUnit {
    pub cr: u32,
    state: u64,
    pub last_val: u32,
}

impl Default for RngUnit {
    fn default() -> Self {
        Self::new()
    }
}

impl RngUnit {
    pub const IRQ_NUM: u8 = 80;

    pub fn new() -> Self {
        Self {
            cr: 0,
            state: 0x9E37_79B9_7F4A_7C15,
            last_val: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    fn next_word(&mut self, now: u64) -> u32 {
        let mut candidate = 0u32;
        for _ in 0..4 {
            let mut x = self.state ^ now.rotate_left(17);
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            self.state = if x == 0 { 0xA076_1D64_78BD_642F } else { x };
            candidate = (self.state.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 32) as u32;
            if candidate != self.last_val {
                break;
            }
        }
        self.last_val = candidate;
        candidate
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr,
            0x04 => {
                if (self.cr & (1 << 2)) != 0 {
                    1 // DRDY
                } else {
                    0
                }
            }
            0x08 => self.last_val,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32, now: u64) -> u32 {
        match off {
            0x08 if (self.cr & (1 << 2)) != 0 => self.next_word(now),
            _ => self.peek32(off),
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        if off == 0x00 {
            self.cr = val & 0x0C; // RNGEN (2), IE (3)
            if (self.cr & (1 << 2)) != 0 && (self.cr & (1 << 3)) != 0 {
                nvic.pend(Self::IRQ_NUM);
            }
        }
    }
}
