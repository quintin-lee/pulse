use pulse_core::events::{EventKind, EventV2Buffer};

use super::Nvic;

/// STM32 通用/基础/高级定时器（惰性同步，支持向上/向下计数、CC 比较中断与高级定时器 BDTR.MOE）
#[derive(Debug, Clone)]
pub struct BasicTimer {
    pub channel: u8,
    pub irq_num: u8,
    pub is_32bit: bool,
    pub is_advanced: bool,
    pub has_bdtr: bool,
    pub has_rcr: bool,
    pub max_channels: u8,
    pub cr1: u32,
    pub cr2: u32,
    pub smcr: u32,
    pub dier: u32,
    pub sr: u32,
    pub ccmr1: u32,
    pub ccmr2: u32,
    pub ccer: u32,
    pub cnt: u32,
    pub psc: u32,
    pub arr: u32,
    pub rcr: u32,
    pub ccr: [u32; 4],
    pub bdtr: u32,
    pub last_sync: u64,
    pub sub_cycles: u64,
    pub bus_div: u32,
    pub brk_irq_num: Option<u8>,
    rep_left: u32,
    pub trgo_pulses: u32,
    pub dma_up_requests: u32,
    pub oc_toggle_state: [bool; 4],
    pub pin_drive_mask: u8,
}

impl BasicTimer {
    pub fn new(channel: u8, irq_num: u8, is_32bit: bool) -> Self {
        Self {
            channel,
            irq_num,
            is_32bit,
            is_advanced: false,
            has_bdtr: false,
            has_rcr: false,
            max_channels: 4,
            cr1: 0,
            cr2: 0,
            smcr: 0,
            dier: 0,
            sr: 0,
            ccmr1: 0,
            ccmr2: 0,
            ccer: 0,
            cnt: 0,
            psc: 0,
            arr: if is_32bit { 0xFFFF_FFFF } else { 0xFFFF },
            rcr: 0,
            ccr: [0; 4],
            bdtr: 0,
            last_sync: 0,
            sub_cycles: 0,
            bus_div: 1,
            brk_irq_num: None,
            rep_left: 0,
            trgo_pulses: 0,
            dma_up_requests: 0,
            oc_toggle_state: [false; 4],
            pin_drive_mask: 0,
        }
    }

    pub fn new_advanced(channel: u8, irq_num: u8) -> Self {
        let brk = if channel == 1 { 24 } else { 43 };
        Self::new_advanced_with_brk(channel, irq_num, brk)
    }

    pub fn new_advanced_with_brk(channel: u8, irq_num: u8, brk_irq_num: u8) -> Self {
        let mut t = Self::new(channel, irq_num, false);
        t.is_advanced = true;
        t.has_bdtr = true;
        t.has_rcr = true;
        t.brk_irq_num = Some(brk_irq_num);
        t
    }

    pub fn new_general_with_bdtr(
        channel: u8,
        irq_num: u8,
        brk_irq_num: u8,
        max_channels: u8,
    ) -> Self {
        let mut t = Self::new(channel, irq_num, false);
        t.has_bdtr = true;
        t.has_rcr = true;
        t.brk_irq_num = Some(brk_irq_num);
        t.max_channels = max_channels.clamp(1, 4);
        t
    }

    pub fn reset(&mut self) {
        let is_adv = self.is_advanced;
        let has_bdtr = self.has_bdtr;
        let has_rcr = self.has_rcr;
        let max_ch = self.max_channels;
        let bus_div = self.bus_div;
        let brk_irq = self.brk_irq_num;
        *self = Self::new(self.channel, self.irq_num, self.is_32bit);
        self.is_advanced = is_adv;
        self.has_bdtr = has_bdtr;
        self.has_rcr = has_rcr;
        self.max_channels = max_ch;
        self.bus_div = bus_div;
        self.brk_irq_num = brk_irq;
    }

    pub fn set_bus_div(&mut self, div: u32, now: u64, nvic: &mut Nvic) {
        self.sync(now, nvic);
        self.bus_div = div.max(1);
    }

    #[inline(always)]
    fn mask_val(&self, v: u32) -> u32 {
        if self.is_32bit {
            v
        } else {
            v & 0xFFFF
        }
    }

    #[inline(always)]
    fn down_counting(&self) -> bool {
        (self.cr1 & (1 << 4)) != 0
    }

    #[inline(always)]
    fn moe_active(&self) -> bool {
        !self.has_bdtr || (self.bdtr & (1 << 15)) != 0
    }

    fn oc_mode(&self, ch: usize) -> u32 {
        match ch {
            0 => (self.ccmr1 >> 4) & 0x07,
            1 => (self.ccmr1 >> 12) & 0x07,
            2 => (self.ccmr2 >> 4) & 0x07,
            3 => (self.ccmr2 >> 12) & 0x07,
            _ => 0,
        }
    }

    /// 计算输出比较/PWM 通道当前的引脚逻辑电平（输入捕获/未使能/MOE=0 时返回 None）
    pub fn channel_output_level(&self, ch: usize) -> Option<bool> {
        if ch >= self.max_channels as usize
            || (self.ccer & (1 << (ch * 4))) == 0
            || self.cc_input_mode(ch)
            || !self.moe_active()
        {
            return None;
        }
        let ccr = self.mask_val(self.ccr[ch]);
        let cnt = self.mask_val(self.cnt);
        let raw = match self.oc_mode(ch) {
            3 => self.oc_toggle_state[ch],
            4 => false, // Force inactive
            5 => true,  // Force active
            6 => {
                // PWM mode 1
                if self.down_counting() {
                    cnt <= ccr
                } else {
                    cnt < ccr
                }
            }
            7 => {
                // PWM mode 2
                if self.down_counting() {
                    cnt > ccr
                } else {
                    cnt >= ccr
                }
            }
            _ => return None,
        };
        let inverted = (self.ccer & (1 << (ch * 4 + 1))) != 0;
        Some(if inverted { !raw } else { raw })
    }

    fn check_compare_matches(&mut self, prev: u64, ticks: u64, period: u64, nvic: &mut Nvic) {
        for ch in 0..(self.max_channels as usize) {
            let cc_en = (self.ccer & (1 << (ch * 4))) != 0;
            let cc_ie = (self.dier & (1 << (ch + 1))) != 0;
            if !cc_en && !cc_ie {
                continue;
            }
            let ccr = self.mask_val(self.ccr[ch]) as u64;
            if ccr >= period {
                continue;
            }
            let hit = if ticks >= period {
                true
            } else if self.down_counting() {
                let dist = if prev >= ccr {
                    prev - ccr
                } else {
                    prev + period - ccr
                };
                dist > 0 && dist <= ticks
            } else {
                let dist = if ccr >= prev {
                    ccr - prev
                } else {
                    period - prev + ccr
                };
                dist > 0 && dist <= ticks
            };
            if hit {
                if self.oc_mode(ch) == 3 {
                    self.oc_toggle_state[ch] = !self.oc_toggle_state[ch];
                }
                self.sr |= 1 << (ch + 1);
                if cc_ie {
                    nvic.pend(self.irq_num);
                }
            }
        }
    }

    #[inline(always)]
    fn is_encoder_mode(&self) -> bool {
        matches!(self.smcr & 0x07, 1..=3)
    }

    #[inline(always)]
    pub fn cms(&self) -> u32 {
        (self.cr1 >> 5) & 0x03
    }

    #[inline(always)]
    pub fn mms(&self) -> u32 {
        (self.cr2 >> 4) & 0x07
    }

    #[inline(always)]
    pub fn sms(&self) -> u32 {
        self.smcr & 0x07
    }

    #[inline(always)]
    pub fn ts(&self) -> u32 {
        (self.smcr >> 4) & 0x07
    }

    #[inline(always)]
    fn is_external_slave_clock(&self) -> bool {
        self.is_encoder_mode() || self.sms() == 7
    }

    /// 根据 RM0090 四段公式计算死区时间（周期数）
    pub fn deadtime_cycles(&self) -> u32 {
        let dtg = self.bdtr & 0xFF;
        if (dtg & 0x80) == 0 {
            dtg
        } else if (dtg & 0xC0) == 0x80 {
            (64 + (dtg & 0x3F)) * 2
        } else if (dtg & 0xE0) == 0xC0 {
            (32 + (dtg & 0x1F)) * 8
        } else {
            (32 + (dtg & 0x1F)) * 16
        }
    }

    pub fn take_trgo_pulses(&mut self) -> u32 {
        let n = self.trgo_pulses;
        self.trgo_pulses = 0;
        n
    }

    pub fn take_dma_up_requests(&mut self) -> u32 {
        let n = self.dma_up_requests;
        self.dma_up_requests = 0;
        n
    }

    fn emit_update_event(&mut self, nvic: &mut Nvic) {
        if self.has_rcr {
            if self.rep_left > 0 {
                self.rep_left -= 1;
                return;
            }
            self.rep_left = self.rcr & 0xFF;
        }
        self.sr |= 0x01; // UIF
        if (self.dier & 0x01) != 0 {
            nvic.pend(self.irq_num);
        }
        if self.has_bdtr && (self.bdtr & (1 << 14)) != 0 {
            self.bdtr |= 1 << 15; // AOE re-enables MOE
        }
        if self.mms() == 2 {
            self.trgo_pulses = self.trgo_pulses.saturating_add(1);
        }
        if (self.dier & (1 << 8)) != 0 {
            self.dma_up_requests = self.dma_up_requests.saturating_add(1);
        }
    }

    pub fn trigger_break(&mut self, nvic: &mut Nvic) {
        if !self.has_bdtr || (self.bdtr & (1 << 12)) == 0 {
            return;
        }
        self.trigger_break_forced(nvic);
    }

    fn trigger_break_forced(&mut self, nvic: &mut Nvic) {
        if !self.has_bdtr {
            return;
        }
        self.bdtr &= !(1 << 15); // clear MOE
        self.sr |= 1 << 7; // BIF
        if (self.dier & (1 << 7)) != 0 {
            nvic.pend(self.brk_irq_num.unwrap_or(self.irq_num));
        }
    }

    pub fn on_trigger_input(&mut self, now: u64, nvic: &mut Nvic) {
        self.sr |= 1 << 6; // TIF
        if (self.dier & (1 << 6)) != 0 {
            nvic.pend(self.irq_num);
        }
        match self.sms() {
            4 => {
                // Reset mode
                self.cnt = 0;
                self.last_sync = now;
            }
            6 => {
                // Trigger mode
                self.cr1 |= 1;
                self.last_sync = now;
            }
            7 => {
                // External Clock Mode 1
                if (self.cr1 & 1) != 0 {
                    let arr = self.mask_val(self.arr);
                    if self.cnt >= arr {
                        self.cnt = 0;
                        self.emit_update_event(nvic);
                    } else {
                        self.cnt = self.cnt.wrapping_add(1);
                    }
                }
            }
            _ => {}
        }
    }

    #[inline(always)]
    fn cc_input_mode(&self, ch: usize) -> bool {
        let sel = match ch {
            0 => self.ccmr1 & 0x03,
            1 => (self.ccmr1 >> 8) & 0x03,
            2 => self.ccmr2 & 0x03,
            3 => (self.ccmr2 >> 8) & 0x03,
            _ => 0,
        };
        sel != 0
    }

    /// 触发指定通道的输入捕获（将当前 CNT 锁存到 CCRx，必要时置位 CCxOF 过捕获与中断）
    pub fn trigger_capture(&mut self, ch: usize, now: u64, nvic: &mut Nvic) {
        self.sync(now, nvic);
        if ch >= self.max_channels as usize
            || (self.ccer & (1 << (ch * 4))) == 0
            || !self.cc_input_mode(ch)
        {
            return;
        }
        self.ccr[ch] = self.mask_val(self.cnt);
        let if_bit = 1u32 << (ch + 1);
        if (self.sr & if_bit) != 0 {
            self.sr |= 1u32 << (ch + 9); // CCxOF
        }
        self.sr |= if_bit;
        if (self.dier & if_bit) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    /// 正交编码器模式步进（仅在 CR1.CEN=1 且 SMCR.SMS ∈ 1..=3 时生效）
    pub fn encoder_step(&mut self, delta: i32, nvic: &mut Nvic) {
        if (self.cr1 & 0x01) == 0 || !self.is_encoder_mode() || delta == 0 {
            return;
        }
        let period = (self.mask_val(self.arr) as i128) + 1;
        let cur = self.mask_val(self.cnt) as i128;
        let d = delta as i128;
        if delta < 0 {
            self.cr1 |= 1 << 4; // DIR = down
        } else {
            self.cr1 &= !(1 << 4); // DIR = up
        }
        let raw = cur + d;
        let wrapped = raw < 0 || raw >= period;
        let next = raw.rem_euclid(period) as u32;
        self.cnt = next;
        if wrapped {
            self.sr |= 0x01;
            if (self.dier & 0x01) != 0 {
                nvic.pend(self.irq_num);
            }
        }
    }

    pub fn sync(&mut self, now: u64, nvic: &mut Nvic) {
        let elapsed = now.saturating_sub(self.last_sync);
        self.last_sync = now;
        if (self.cr1 & 0x01) == 0 || self.is_external_slave_clock() {
            return;
        }
        let div = ((self.psc as u64) + 1).saturating_mul(self.bus_div.max(1) as u64);
        let total = self.sub_cycles + elapsed;
        let ticks = total / div;
        self.sub_cycles = total % div;
        if ticks == 0 {
            return;
        }
        let arr = self.mask_val(self.arr) as u64;
        let period = arr + 1;
        let cur = self.mask_val(self.cnt) as u64;
        self.check_compare_matches(cur, ticks, period, nvic);

        if self.cms() != 0 && arr > 0 {
            let tri_period = 2 * arr;
            let pos = if self.down_counting() {
                tri_period.saturating_sub(cur.min(arr))
            } else {
                cur.min(arr)
            };
            let next_total = pos.saturating_add(ticks);
            let bot_hits = (next_total / tri_period).saturating_sub(pos / tri_period);
            let top_hits = (next_total.saturating_add(arr) / tri_period)
                .saturating_sub(pos.saturating_add(arr) / tri_period);
            let uev_count = bot_hits.saturating_add(top_hits).min(16);
            for _ in 0..uev_count {
                self.emit_update_event(nvic);
            }
            if (self.cr1 & 0x08) != 0 && bot_hits > 0 {
                self.cnt = 0;
                self.cr1 &= !((1 << 4) | 0x01);
            } else {
                let rem = next_total % tri_period;
                if rem < arr {
                    self.cnt = rem as u32;
                    self.cr1 &= !(1 << 4);
                } else {
                    self.cnt = (tri_period - rem) as u32;
                    self.cr1 |= 1 << 4;
                }
            }
            return;
        }

        if self.down_counting() {
            if ticks > cur {
                let wraps = (1 + (ticks - cur - 1) / period).min(16);
                for _ in 0..wraps {
                    self.emit_update_event(nvic);
                }
                if (self.cr1 & 0x08) != 0 {
                    self.cnt = 0;
                    self.cr1 &= !0x01;
                } else {
                    let rem = (ticks - cur - 1) % period;
                    self.cnt = (period - 1 - rem) as u32;
                }
            } else {
                self.cnt = (cur - ticks) as u32;
            }
        } else {
            let pos = cur + ticks;
            if pos >= period {
                let wraps = (pos / period).min(16);
                for _ in 0..wraps {
                    self.emit_update_event(nvic);
                }
                if (self.cr1 & 0x08) != 0 {
                    self.cnt = 0;
                    self.cr1 &= !0x01;
                } else {
                    self.cnt = (pos % period) as u32;
                }
            } else {
                self.cnt = pos as u32;
            }
        }
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        if (self.cr1 & 0x01) == 0 || self.is_external_slave_clock() {
            return u64::MAX;
        }
        let period = (self.mask_val(self.arr) as u64) + 1;
        let cur = self.mask_val(self.cnt) as u64;
        let mut ticks_left = if self.down_counting() {
            cur.saturating_add(1)
        } else {
            period.saturating_sub(cur).max(1)
        };
        for ch in 0..(self.max_channels as usize) {
            let ie = (self.dier & (1 << (ch + 1))) != 0;
            let pin_wake =
                (self.pin_drive_mask & (1 << ch)) != 0 && (self.ccer & (1 << (ch * 4))) != 0;
            if ie || pin_wake {
                let ccr = self.mask_val(self.ccr[ch]) as u64;
                if ccr < period {
                    let dist = if self.down_counting() {
                        if cur > ccr {
                            cur - ccr
                        } else {
                            cur + period - ccr
                        }
                    } else if ccr > cur {
                        ccr - cur
                    } else {
                        period - cur + ccr
                    };
                    ticks_left = ticks_left.min(dist.max(1));
                }
            }
        }
        let div = ((self.psc as u64) + 1).saturating_mul(self.bus_div.max(1) as u64);
        let cycles_left = ticks_left
            .saturating_mul(div)
            .saturating_sub(self.sub_cycles);
        now.saturating_add(cycles_left.max(1))
    }

    fn emit_pwm_all(&self, events: &mut EventV2Buffer, cycle_offset: u32) {
        if !self.moe_active() {
            return;
        }
        let arr = self.arr.max(1);
        for ch in 0..(self.max_channels as usize) {
            if (self.ccer & (1 << (ch * 4))) != 0 {
                let duty_permille = ((self.ccr[ch] as u64 * 1000) / arr as u64).min(1000) as u32;
                events.push(
                    cycle_offset,
                    EventKind::PwmDuty,
                    self.channel,
                    ch as u16,
                    duty_permille,
                );
            }
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => self.smcr,
            0x0C => self.dier,
            0x10 => self.sr,
            0x18 => self.ccmr1,
            0x1C => self.ccmr2,
            0x20 => self.ccer,
            0x24 => self.cnt,
            0x28 => self.psc,
            0x2C => self.arr,
            0x30 => self.rcr,
            0x34..=0x40 => {
                let ch = ((off - 0x34) >> 2) as usize;
                if ch < self.max_channels as usize {
                    self.ccr[ch]
                } else {
                    0
                }
            }
            0x44 => self.bdtr,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32, now: u64, nvic: &mut Nvic) -> u32 {
        self.sync(now, nvic);
        self.peek32(off)
    }

    pub fn write32(
        &mut self,
        off: u32,
        val: u32,
        now: u64,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        self.sync(now, nvic);
        match off {
            0x00 => self.cr1 = val & 0x03FF,
            0x04 => self.cr2 = val,
            0x08 => self.smcr = val,
            0x0C => {
                self.dier = val;
                if (val & 0x01) != 0 && (self.sr & 0x01) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            0x10 => self.sr &= val,
            0x14 => {
                if (val & 0x01) != 0 {
                    self.cnt = if self.down_counting() {
                        self.mask_val(self.arr)
                    } else {
                        0
                    };
                    self.rep_left = self.rcr & 0xFF;
                    self.sr |= 0x01;
                    if (self.dier & 0x01) != 0 {
                        nvic.pend(self.irq_num);
                    }
                    if self.mms() == 0 {
                        self.trgo_pulses = self.trgo_pulses.saturating_add(1);
                    }
                }
                if (val & (1 << 7)) != 0 {
                    self.trigger_break_forced(nvic);
                }
                for ch in 0..(self.max_channels as usize) {
                    let bit = 1u32 << (ch + 1);
                    if (val & bit) != 0 {
                        if self.cc_input_mode(ch) {
                            self.ccr[ch] = self.mask_val(self.cnt);
                        }
                        self.sr |= bit;
                        if (self.dier & bit) != 0 {
                            nvic.pend(self.irq_num);
                        }
                    }
                }
            }
            0x18 => self.ccmr1 = val,
            0x1C => self.ccmr2 = val,
            0x20 => self.ccer = val,
            0x24 => self.cnt = self.mask_val(val),
            0x28 => self.psc = val & 0xFFFF,
            0x2C => self.arr = self.mask_val(val),
            0x30 => {
                self.rcr = val & 0xFFFF;
                if (self.cr1 & 1) == 0 {
                    self.rep_left = self.rcr & 0xFF;
                }
            }
            0x34 | 0x38 | 0x3C | 0x40 => {
                let ch = ((off - 0x34) >> 2) as usize;
                if ch >= self.max_channels as usize {
                    return;
                }
                self.ccr[ch] = self.mask_val(val);
                if (self.ccer & (1 << (ch * 4))) != 0 && self.moe_active() {
                    let arr = self.arr.max(1);
                    let duty_permille =
                        ((self.ccr[ch] as u64 * 1000) / arr as u64).min(1000) as u32;
                    events.push(
                        cycle_offset,
                        EventKind::PwmDuty,
                        self.channel,
                        ch as u16,
                        duty_permille,
                    );
                }
            }
            0x44 => {
                let prev_moe = self.moe_active();
                self.bdtr = val;
                if !prev_moe && self.moe_active() {
                    self.emit_pwm_all(events, cycle_offset);
                }
            }
            _ => {}
        }
    }
}
