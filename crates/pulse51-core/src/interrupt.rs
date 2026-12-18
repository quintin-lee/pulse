use crate::cpu::Mcu;
use crate::memory::{IE, IP, SCON, SP, T2CON, TCON};
use crate::timers::{
    T2CON_EXF2, T2CON_TF2, TCON_IE0, TCON_IE1, TCON_IT0, TCON_IT1, TCON_TF0, TCON_TF1,
};

const IE_EA: u8 = 0x80;
const SCON_RI_TI: u8 = 0x03;

// P3 引脚位掩码：INT0 = P3.2 (bit 2 = 0x04)，INT1 = P3.3 (bit 3 = 0x08)
const P3_INT0: u8 = 0x04;
const P3_INT1: u8 = 0x08;

const PRIO_LOW_MASK: u8 = 0x01;
const PRIO_HIGH_MASK: u8 = 0x02;

struct IrqDesc {
    enable_bit: u8, // 在 IE / IP 中的位掩码
    vector: u16,    // 中断向量地址
}

/// 8051 同级固定自然查询顺序：INT0 -> T0 -> INT1 -> T1 -> UART -> T2
/// enable_bit 对应 IE / IP 寄存器中的标准 8051/8052 位定义：
/// EX0=0x01(IE.0), ET0=0x02(IE.1), EX1=0x04(IE.2), ET1=0x08(IE.3), ES=0x10(IE.4), ET2=0x20(IE.5, 8052)
const IRQ_TABLE: [IrqDesc; 6] = [
    IrqDesc {
        enable_bit: 0x01,
        vector: 0x0003,
    }, // External 0 (EX0, IE bit 0)
    IrqDesc {
        enable_bit: 0x02,
        vector: 0x000B,
    }, // Timer 0 (ET0, IE bit 1)
    IrqDesc {
        enable_bit: 0x04,
        vector: 0x0013,
    }, // External 1 (EX1, IE bit 2)
    IrqDesc {
        enable_bit: 0x08,
        vector: 0x001B,
    }, // Timer 1 (ET1, IE bit 3)
    IrqDesc {
        enable_bit: 0x10,
        vector: 0x0023,
    }, // Serial (ES, IE bit 4)
    IrqDesc {
        enable_bit: 0x20,
        vector: 0x002B,
    }, // Timer 2 (ET2, IE bit 5, 8052)
];

impl Mcu {
    #[inline(always)]
    fn is_irq_pending(&self, idx: usize) -> bool {
        let tcon = self.sfr[(TCON - 0x80) as usize];
        let scon = self.sfr[(SCON - 0x80) as usize];
        let t2con = self.sfr[(T2CON - 0x80) as usize];
        match idx {
            0 => (tcon & TCON_IE0) != 0,
            1 => (tcon & TCON_TF0) != 0,
            2 => (tcon & TCON_IE1) != 0,
            3 => (tcon & TCON_TF1) != 0,
            4 => (scon & SCON_RI_TI) != 0,
            5 => self.profile.features.has_timer2 && (t2con & (T2CON_TF2 | T2CON_EXF2)) != 0, // Timer 2：TF2（溢出）或 EXF2（捕获）
            _ => false,
        }
    }

    /// 硬件进入 ISR 时自动清除对应中断标志（串口 RI/TI 需软件手动清除；
    /// Timer 2 的 TF2/EXF2 亦需软件手动清除，进入 ISR 时不自动清零）
    fn clear_hardware_irq_flag(&mut self, idx: usize) {
        let tcon = &mut self.sfr[(TCON - 0x80) as usize];
        match idx {
            0 if (*tcon & TCON_IT0) != 0 => *tcon &= !TCON_IE0,
            1 => *tcon &= !TCON_TF0,
            2 if (*tcon & TCON_IT1) != 0 => *tcon &= !TCON_IE1,
            3 => *tcon &= !TCON_TF1,
            // 4（UART）与 5（Timer 2）均为软件清零，进入 ISR 时不做硬件清除
            _ => {}
        }
    }

    pub fn push_u8(&mut self, val: u8) {
        let sp = self.sfr[(SP - 0x80) as usize].wrapping_add(1);
        self.sfr[(SP - 0x80) as usize] = sp;
        self.write_indirect(sp, val);
    }

    pub fn pop_u8(&mut self) -> u8 {
        let sp = self.sfr[(SP - 0x80) as usize];
        let val = self.read_indirect(sp);
        self.sfr[(SP - 0x80) as usize] = sp.wrapping_sub(1);
        val
    }

    /// 根据 P3.2 (INT0) / P3.3 (INT1) 当前引脚电平与 TCON.ITx 触发模式，
    /// 更新 TCON.IE0 / IE1 外部中断请求标志：
    ///   - ITx == 1（下降沿触发）：检测到 1 -> 0 下降沿时置位 IEx（ISR 内硬件自动清零）。
    ///   - ITx == 0（低电平触发）：IEx 实时镜像引脚电平（拉低置位，拉高清零，持续保持）。
    ///
    /// 硬件行为，与 IE.EA / EXx 使能位无关，故在 check_interrupts 入口处始终执行。
    #[inline(always)]
    pub fn update_ext_interrupts(&mut self) {
        let p3 = self.ports[3].read_pin();
        let prev = self.prev_int_pins;
        let tcon = self.sfr[(TCON - 0x80) as usize];

        // INT0 (P3.2)
        if (tcon & TCON_IT0) != 0 {
            if (prev & P3_INT0) != 0 && (p3 & P3_INT0) == 0 {
                self.sfr[(TCON - 0x80) as usize] |= TCON_IE0;
            }
        } else if (p3 & P3_INT0) == 0 {
            self.sfr[(TCON - 0x80) as usize] |= TCON_IE0;
        } else {
            self.sfr[(TCON - 0x80) as usize] &= !TCON_IE0;
        }

        // INT1 (P3.3)
        if (tcon & TCON_IT1) != 0 {
            if (prev & P3_INT1) != 0 && (p3 & P3_INT1) == 0 {
                self.sfr[(TCON - 0x80) as usize] |= TCON_IE1;
            }
        } else if (p3 & P3_INT1) == 0 {
            self.sfr[(TCON - 0x80) as usize] |= TCON_IE1;
        } else {
            self.sfr[(TCON - 0x80) as usize] &= !TCON_IE1;
        }

        // 提交本次采样：prev_int_pins 是唯一的"历史电平"，
        // 由本函数（每条指令 step 末尾经 check_interrupts 调用）统一刷新，
        // update_ext_pulse_counters 只读取不提交，保证两者看到同一份历史。
        self.prev_int_pins = p3;
    }

    /// 每条指令结束后调用：先刷新外部中断请求标志，再按两级优先级仲裁并响应中断
    pub fn check_interrupts(&mut self) {
        self.update_ext_interrupts();
        let ie = self.sfr[(IE - 0x80) as usize];
        if (ie & IE_EA) == 0 {
            return;
        }
        // 高优先级 ISR 正在运行时，禁止任何中断抢占
        if (self.irq_active_mask & PRIO_HIGH_MASK) != 0 {
            return;
        }

        let ip = self.sfr[(IP - 0x80) as usize];
        let low_active = (self.irq_active_mask & PRIO_LOW_MASK) != 0;

        // 1. 先扫描高优先级中断（允许抢占低优先级 ISR）
        if let Some(idx) = self.pick_pending_irq(ie, ip, true) {
            self.enter_interrupt(idx, true);
            return;
        }
        // 2. 仅当无任何 ISR 运行时，才响应低优先级中断
        if !low_active {
            if let Some(idx) = self.pick_pending_irq(ie, ip, false) {
                self.enter_interrupt(idx, false);
            }
        }
    }

    fn pick_pending_irq(&self, ie: u8, ip: u8, high_priority: bool) -> Option<usize> {
        for (idx, desc) in IRQ_TABLE.iter().enumerate() {
            if (ie & desc.enable_bit) == 0 {
                continue;
            }
            let is_high = (ip & desc.enable_bit) != 0;
            if is_high == high_priority && self.is_irq_pending(idx) {
                return Some(idx);
            }
        }
        None
    }

    fn enter_interrupt(&mut self, idx: usize, is_high: bool) {
        let pc = self.pc;
        self.push_u8((pc & 0xFF) as u8);
        self.push_u8((pc >> 8) as u8);

        self.clear_hardware_irq_flag(idx);
        self.irq_active_mask |= if is_high {
            PRIO_HIGH_MASK
        } else {
            PRIO_LOW_MASK
        };
        self.pc = IRQ_TABLE[idx].vector;

        // 8051 硬件响应中断（类似 LCALL）耗时 2 个机器周期
        self.total_cycles += 2;
        if self.total_cycles >= self.next_event_cycle {
            self.sync_timers();
        }
    }

    /// RETI 指令（0x32）核心逻辑：弹出 PC、清除当前最高活跃优先级、设置 1 指令延迟
    pub fn execute_reti(&mut self) -> u8 {
        let hi = self.pop_u8() as u16;
        let lo = self.pop_u8() as u16;
        self.pc = (hi << 8) | lo;

        if (self.irq_active_mask & PRIO_HIGH_MASK) != 0 {
            self.irq_active_mask &= !PRIO_HIGH_MASK;
        } else {
            self.irq_active_mask &= !PRIO_LOW_MASK;
        }
        self.irq_delay = true;
        2
    }
}
