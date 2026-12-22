use pulse_core::arch::PinLevel;
use pulse_core::events::{EventKind, EventV2Buffer};

use super::Stm32Variant;

/// STM32 GPIO Bank（同时支持 F0 `MODER` 与 F1 `CRL`/`CRH` 双寄存器布局）
#[derive(Debug, Clone)]
pub struct GpioBank {
    pub bank_idx: u8,
    pub variant: Stm32Variant,
    // F0 registers
    pub moder: u32,
    pub otyper: u32,
    pub ospeedr: u32,
    pub pupdr: u32,
    pub afrl: u32,
    pub afrh: u32,
    // F1 registers
    pub crl: u32,
    pub crh: u32,
    // Shared registers
    pub odr: u32,
    pub lckr: u32,
    pub external_driven: u16,
    pub external_val: u16,
    pub af_driven: u16,
    pub af_val: u16,
    pub last_pins: u16,
}

impl GpioBank {
    pub fn new(bank_idx: u8, variant: Stm32Variant) -> Self {
        let (moder, pupdr) = match (variant, bank_idx) {
            (Stm32Variant::F4, 0) => (0xA800_0000, 0x6400_0000),
            (Stm32Variant::F4, 1) => (0x0000_0280, 0x0000_0100),
            (Stm32Variant::F0, 0) => (0x2800_0000, 0x2400_0000),
            _ => (0, 0),
        };
        Self {
            bank_idx,
            variant,
            moder,
            otyper: 0,
            ospeedr: 0,
            pupdr,
            afrl: 0,
            afrh: 0,
            crl: 0x4444_4444,
            crh: 0x4444_4444,
            odr: 0,
            lckr: 0,
            external_driven: 0,
            external_val: 0,
            af_driven: 0,
            af_val: 0,
            last_pins: 0,
        }
    }

    pub fn is_af_output(&self, bit: u8, expected_af: u8) -> bool {
        if bit >= 16 {
            return false;
        }
        match self.variant {
            Stm32Variant::F0 | Stm32Variant::F4 => {
                let mode = (self.moder >> ((bit as u32) * 2)) & 0x03;
                if mode != 2 {
                    return false;
                }
                let af = if bit < 8 {
                    (self.afrl >> ((bit as u32) * 4)) & 0x0F
                } else {
                    (self.afrh >> (((bit - 8) as u32) * 4)) & 0x0F
                };
                af == expected_af as u32
            }
            Stm32Variant::F1 => {
                let (mode, cnf) = self.f1_mode_cnf(bit as u32);
                mode != 0 && (cnf & 2) != 0
            }
        }
    }

    pub fn set_af_output(
        &mut self,
        bit: u8,
        high: bool,
        events: Option<(&mut EventV2Buffer, u32)>,
    ) {
        if bit >= 16 {
            return;
        }
        let m = 1u16 << bit;
        self.af_driven |= m;
        if high {
            self.af_val |= m;
        } else {
            self.af_val &= !m;
        }
        if let Some((ev, off)) = events {
            self.emit_pin_diff(ev, off);
        } else {
            self.last_pins = self.compute_pins();
        }
    }

    pub fn clear_af_output(&mut self, bit: u8, events: Option<(&mut EventV2Buffer, u32)>) {
        if bit >= 16 {
            return;
        }
        let m = 1u16 << bit;
        if (self.af_driven & m) == 0 {
            return;
        }
        self.af_driven &= !m;
        if let Some((ev, off)) = events {
            self.emit_pin_diff(ev, off);
        } else {
            self.last_pins = self.compute_pins();
        }
    }

    pub fn reset(&mut self) {
        let ext_d = self.external_driven;
        let ext_v = self.external_val;
        *self = Self::new(self.bank_idx, self.variant);
        self.external_driven = ext_d;
        self.external_val = ext_v;
        self.last_pins = self.compute_pins();
    }

    #[inline(always)]
    fn f1_mode_cnf(&self, bit: u32) -> (u32, u32) {
        let word = if bit < 8 { self.crl } else { self.crh };
        let shift = (bit & 7) * 4;
        let nibble = (word >> shift) & 0x0F;
        (nibble & 0x03, (nibble >> 2) & 0x03)
    }

    pub fn dir_mask(&self) -> u16 {
        let mut mask = 0u16;
        for bit in 0..16 {
            let is_out = match self.variant {
                Stm32Variant::F0 | Stm32Variant::F4 => {
                    let mode = (self.moder >> (bit * 2)) & 0x03;
                    mode == 1 || mode == 2
                }
                Stm32Variant::F1 => self.f1_mode_cnf(bit).0 != 0,
            };
            if is_out {
                mask |= 1u16 << bit;
            }
        }
        mask
    }

    pub fn compute_pins(&self) -> u16 {
        let mut pins = 0u16;
        for bit in 0..16 {
            let bit_mask = 1u16 << bit;
            let out_bit = ((self.odr as u16) & bit_mask) != 0;
            let ext_driven = (self.external_driven & bit_mask) != 0;
            let ext_high = (self.external_val & bit_mask) != 0;

            let level = match self.variant {
                Stm32Variant::F0 | Stm32Variant::F4 => {
                    let mode = (self.moder >> (bit * 2)) & 0x03;
                    let pupd = (self.pupdr >> (bit * 2)) & 0x03;
                    match mode {
                        1 | 2 => {
                            let eff_out = if mode == 2 && (self.af_driven & bit_mask) != 0 {
                                (self.af_val & bit_mask) != 0
                            } else {
                                out_bit
                            };
                            let open_drain = ((self.otyper as u16) & bit_mask) != 0;
                            if open_drain && eff_out {
                                if ext_driven {
                                    ext_high
                                } else {
                                    pupd == 1
                                }
                            } else if open_drain && !eff_out {
                                false
                            } else {
                                eff_out
                            }
                        }
                        _ => {
                            if ext_driven {
                                ext_high
                            } else {
                                pupd == 1
                            }
                        }
                    }
                }
                Stm32Variant::F1 => {
                    let (mode, cnf) = self.f1_mode_cnf(bit);
                    if mode != 0 {
                        let eff_out = if (cnf & 2) != 0 && (self.af_driven & bit_mask) != 0 {
                            (self.af_val & bit_mask) != 0
                        } else {
                            out_bit
                        };
                        // Output: cnf bit0 == 1 means open-drain
                        let open_drain = (cnf & 1) != 0;
                        if open_drain && eff_out {
                            !ext_driven || ext_high
                        } else if open_drain && !eff_out {
                            false
                        } else {
                            eff_out
                        }
                    } else if ext_driven {
                        ext_high
                    } else if cnf == 2 {
                        // Input pull-up (ODR=1) / pull-down (ODR=0)
                        out_bit
                    } else {
                        false
                    }
                }
            };
            if level {
                pins |= bit_mask;
            }
        }
        pins
    }

    fn emit_pin_diff(&mut self, events: &mut EventV2Buffer, cycle_offset: u32) {
        let next = self.compute_pins();
        let diff = next ^ self.last_pins;
        if diff != 0 {
            for bit in 0..16u16 {
                let m = 1u16 << bit;
                if (diff & m) != 0 {
                    let level = ((next & m) != 0) as u32;
                    let pin_id = (self.bank_idx as u16) * 16 + bit;
                    events.push(
                        cycle_offset,
                        EventKind::PinChange,
                        self.bank_idx,
                        pin_id,
                        level,
                    );
                }
            }
            self.last_pins = next;
        }
    }

    pub fn set_pin_input(
        &mut self,
        bit: u8,
        level: PinLevel,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        if bit >= 16 {
            return;
        }
        let m = 1u16 << bit;
        match level {
            PinLevel::Low => {
                self.external_driven |= m;
                self.external_val &= !m;
            }
            PinLevel::High => {
                self.external_driven |= m;
                self.external_val |= m;
            }
            PinLevel::Floating => {
                self.external_driven &= !m;
            }
            PinLevel::Analog(mv) => {
                self.external_driven |= m;
                if mv >= 1650 {
                    self.external_val |= m;
                } else {
                    self.external_val &= !m;
                }
            }
        }
        self.emit_pin_diff(events, cycle_offset);
    }

    pub fn read32(&self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F0 | Stm32Variant::F4 => match off {
                0x00 => self.moder,
                0x04 => self.otyper,
                0x08 => self.ospeedr,
                0x0C => self.pupdr,
                0x10 => self.compute_pins() as u32,
                0x14 => self.odr,
                0x18 => 0,
                0x1C => self.lckr,
                0x20 => self.afrl,
                0x24 => self.afrh,
                0x28 => 0,
                _ => 0,
            },
            Stm32Variant::F1 => match off {
                0x00 => self.crl,
                0x04 => self.crh,
                0x08 => self.compute_pins() as u32,
                0x0C => self.odr,
                0x10 => 0,
                0x14 => 0,
                0x18 => self.lckr,
                _ => 0,
            },
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, events: &mut EventV2Buffer, cycle_offset: u32) {
        match self.variant {
            Stm32Variant::F0 | Stm32Variant::F4 => match off {
                0x00 => self.moder = val,
                0x04 => self.otyper = val & 0xFFFF,
                0x08 => self.ospeedr = val,
                0x0C => self.pupdr = val,
                0x14 => self.odr = val & 0xFFFF,
                0x18 => {
                    let set_mask = val & 0xFFFF;
                    let reset_mask = (val >> 16) & 0xFFFF;
                    self.odr = (self.odr & !reset_mask) | set_mask;
                }
                0x1C => self.lckr = val,
                0x20 => self.afrl = val,
                0x24 => self.afrh = val,
                0x28 if self.variant == Stm32Variant::F0 => self.odr &= !(val & 0xFFFF),
                _ => {}
            },
            Stm32Variant::F1 => match off {
                0x00 => self.crl = val,
                0x04 => self.crh = val,
                0x0C => self.odr = val & 0xFFFF,
                0x10 => {
                    let set_mask = val & 0xFFFF;
                    let reset_mask = (val >> 16) & 0xFFFF;
                    self.odr = (self.odr & !reset_mask) | set_mask;
                }
                0x14 => self.odr &= !(val & 0xFFFF),
                0x18 => self.lckr = val,
                _ => {}
            },
        }
        self.emit_pin_diff(events, cycle_offset);
    }
}
