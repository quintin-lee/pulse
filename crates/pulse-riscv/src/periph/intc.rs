use super::Esp32C3Peripherals;

impl Esp32C3Peripherals {
    pub fn highest_pending_cpu_irq(&self) -> Option<u8> {
        let mut active_lines: u32 = 0;
        for (src, &line) in self.irq_map.iter().enumerate() {
            if (self.pending_src_mask & (1u64 << src)) != 0 && line > 0 && line < 32 {
                active_lines |= 1u32 << line;
            }
        }
        let enabled = active_lines & self.cpu_int_enable;
        if enabled == 0 {
            return None;
        }
        let mut best: Option<(u32, u8)> = None;
        for line in 1..32u8 {
            if (enabled & (1u32 << line)) == 0 {
                continue;
            }
            let prio = self.cpu_int_prio[line as usize] & 0x0F;
            if prio == 0 || (self.cpu_int_thresh > 0 && prio < (self.cpu_int_thresh & 0x0F)) {
                continue;
            }
            let cand = (prio, line);
            if best.is_none_or(|cur| cand > cur) {
                best = Some(cand);
            }
        }
        best.map(|(_, line)| line)
    }

    pub(super) fn peek_system(&self, off: u32) -> u32 {
        match off {
            0x08 => self.system_cpu_per_conf,
            0x10 => self.system_perip_clk_en0,
            0x18 => self.system_perip_rst_en0,
            _ => 0,
        }
    }

    pub(super) fn write_system(&mut self, off: u32, val: u32) {
        match off {
            0x08 => self.system_cpu_per_conf = val,
            0x10 => self.system_perip_clk_en0 = val,
            0x18 => self.system_perip_rst_en0 = val,
            _ => {}
        }
    }

    pub(super) fn peek_intc(&self, off: u32) -> u32 {
        if off < 0x100 {
            let src = (off / 4) as usize;
            self.irq_map.get(src).copied().unwrap_or(0) as u32
        } else if off == 0x104 {
            self.cpu_int_enable
        } else if off == 0x108 {
            self.cpu_int_type
        } else if (0x118..0x194).contains(&off) {
            let line = 1 + ((off - 0x118) / 4) as usize;
            self.cpu_int_prio[line]
        } else if off == 0x194 {
            self.cpu_int_thresh
        } else {
            0
        }
    }

    pub(super) fn write_intc(&mut self, off: u32, val: u32) {
        if off < 0x100 {
            let src = (off / 4) as usize;
            if let Some(slot) = self.irq_map.get_mut(src) {
                *slot = (val & 0x1F) as u8;
            }
        } else if off == 0x104 {
            self.cpu_int_enable = val;
        } else if off == 0x108 {
            self.cpu_int_type = val;
        } else if (0x118..0x194).contains(&off) {
            let line = 1 + ((off - 0x118) / 4) as usize;
            self.cpu_int_prio[line] = val;
        } else if off == 0x194 {
            self.cpu_int_thresh = val;
        }
    }
}
