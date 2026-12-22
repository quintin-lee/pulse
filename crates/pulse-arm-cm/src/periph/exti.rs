use super::{Nvic, Stm32Variant};

/// EXTI 外部中断/事件控制器 (0x4001_0400..=0x4001_041F)
#[derive(Debug, Clone)]
pub struct Exti {
    pub variant: Stm32Variant,
    pub imr: u32,
    pub emr: u32,
    pub rtsr: u32,
    pub ftsr: u32,
    pub pr: u32,
}

impl Exti {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            imr: 0,
            emr: 0,
            rtsr: 0,
            ftsr: 0,
            pr: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    fn pend_line_irq(&self, line: u8, nvic: &mut Nvic) {
        match self.variant {
            Stm32Variant::F1
            | Stm32Variant::F4
            | Stm32Variant::L4
            | Stm32Variant::H7
            | Stm32Variant::Wb => match line {
                0..=4 => nvic.pend(6 + line),
                5..=9 => nvic.pend(23),
                10..=15 => nvic.pend(40),
                _ => {}
            },
            Stm32Variant::F0 | Stm32Variant::C0 | Stm32Variant::G0 => match line {
                0..=1 => nvic.pend(5),
                2..=3 => nvic.pend(6),
                4..=15 => nvic.pend(7),
                _ => {}
            },
        }
    }

    pub fn on_pin_change(
        &mut self,
        bank: u8,
        bit: u8,
        old_high: bool,
        new_high: bool,
        exticr: &[u32; 4],
        nvic: &mut Nvic,
    ) {
        if bit >= 16 || old_high == new_high {
            return;
        }
        let reg = exticr[(bit / 4) as usize];
        let selected_bank = ((reg >> ((bit % 4) * 4)) & 0x0F) as u8;
        if selected_bank != bank {
            return;
        }
        let m = 1u32 << bit;
        let rising = !old_high && new_high && (self.rtsr & m) != 0;
        let falling = old_high && !new_high && (self.ftsr & m) != 0;
        if rising || falling {
            self.pr |= m;
            if (self.imr & m) != 0 {
                self.pend_line_irq(bit, nvic);
            }
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.imr,
            0x04 => self.emr,
            0x08 => self.rtsr,
            0x0C => self.ftsr,
            0x10 => 0,
            0x14 => self.pr,
            _ => 0,
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x00 => self.imr = val,
            0x04 => self.emr = val,
            0x08 => self.rtsr = val,
            0x0C => self.ftsr = val,
            0x10 => {
                // SWIER: 软件触发挂起（仅在 IMR 使能时触发）
                let trig = val & 0xFFFF;
                for bit in 0..16u8 {
                    let m = 1u32 << bit;
                    if (trig & m) != 0 && (self.imr & m) != 0 {
                        self.pr |= m;
                        self.pend_line_irq(bit, nvic);
                    }
                }
            }
            0x14 => self.pr &= !val,
            _ => {}
        }
    }
}
