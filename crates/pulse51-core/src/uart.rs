use crate::cpu::Mcu;
use crate::events::EventKind;
use crate::memory::{PCON, RCAP2H, RCAP2L, SCON, TH1, TL1, TMOD};

pub const PCON_SMOD: u8 = 0x80;
pub const PCON_TB8: u8 = 0x01; // TB8/RB8：Mode 3 第 9 数据位（TX 写 PCON.TB8，RX 读 PCON.RB8）
pub const SCON_REN: u8 = 0x10;
pub const SCON_TI: u8 = 0x02;
pub const SCON_RI: u8 = 0x01;

const RX_FIFO_CAP: usize = 64;

pub struct UartState {
    pub rx_buf: u8,              // 供 CPU 读 SBUF 的接收锁存器
    pub tx_active: bool,
    pub tx_shift: u8,            // 当前正在发送的字节
    pub tx_ovf_rem: u32,         // 距离发送完成还需多少次 Timer1 溢出（Mode 0/2 为 0）
    pub tx_fixed_rem: u64,       // 距离发送完成还需多少机器周期（Mode 0/2 专用）
    pub rx_active: bool,
    pub rx_shift: u8,            // 当前正在接收的字节
    pub rx_ovf_rem: u32,         // 距离接收完成还需多少次 Timer1 溢出（Mode 0/2 为 0）
    pub rx_fixed_rem: u64,       // 距离接收完成还需多少机器周期（Mode 0/2 专用）

    // 宿主机 -> 单片机的零堆分配接收队列
    rx_fifo: [u8; RX_FIFO_CAP],
    rx_head: usize,
    rx_tail: usize,
    rx_len: usize,
}

impl UartState {
    pub const fn new() -> Self {
        Self {
            rx_buf: 0,
            tx_active: false,
            tx_shift: 0,
            tx_ovf_rem: 0,
            tx_fixed_rem: 0,
            rx_active: false,
            rx_shift: 0,
            rx_ovf_rem: 0,
            rx_fixed_rem: 0,
            rx_fifo: [0; RX_FIFO_CAP],
            rx_head: 0,
            rx_tail: 0,
            rx_len: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    pub fn push_rx_fifo(&mut self, byte: u8) -> bool {
        if self.rx_len >= RX_FIFO_CAP {
            return false;
        }
        self.rx_fifo[self.rx_tail] = byte;
        self.rx_tail = (self.rx_tail + 1) % RX_FIFO_CAP;
        self.rx_len += 1;
        true
    }

    fn pop_rx_fifo(&mut self) -> Option<u8> {
        if self.rx_len == 0 {
            return None;
        }
        let b = self.rx_fifo[self.rx_head];
        self.rx_head = (self.rx_head + 1) % RX_FIFO_CAP;
        self.rx_len -= 1;
        Some(b)
    }
}

impl Mcu {
    /// 计算当前串口模式下，收发 1 字节需要多少次 Timer 1 溢出（Mode 1/3）。
    /// Mode 0 和 Mode 2 不由 Timer 1 驱动，返回 None（由 `cycles_until_uart_event` 处理）。
    /// - Mode 1 (SM=01): 10 bit (1 起始 + 8 数据 + 1 停止)
    /// - Mode 3 (SM=11): 11 bit (含 TB8/RB8)
    #[inline(always)]
    fn uart_ovf_per_byte(&self) -> Option<u32> {
        let scon = self.sfr[(SCON - 0x80) as usize];
        let mode = scon >> 6;
        let bits = match mode {
            1 => 10u32,
            3 => 11u32,
            _ => return None, // Mode 0/2 不由 Timer1 驱动
        };
        let smod = (self.sfr[(PCON - 0x80) as usize] & PCON_SMOD) != 0;
        let ovf_per_bit = if smod { 16u32 } else { 32u32 };
        Some(bits * ovf_per_bit)
    }

    /// Mode 0（同步移位）：每字节 8 bit × 16 机器周期/bit = 128 机器周期，
    /// 不依赖任何定时器，由 P3.0(RXD) 作为时钟线同步移位。
    /// Mode 2（11 bit 固定波特率）：每 bit fosc/32 (SMOD=0) 或 fosc/16 (SMOD=1)，
    /// 11 bit 总耗时 = 11 × (SMOD?16:32) 机器周期。
    #[inline(always)]
    fn uart_cycles_per_byte(&self) -> Option<u64> {
        let scon = self.sfr[(SCON - 0x80) as usize];
        let mode = scon >> 6;
        let smod = (self.sfr[(PCON - 0x80) as usize] & PCON_SMOD) != 0;
        match mode {
            // Mode 0: 8 bit × 16 cycles/bit = 128 cycles/byte（固定，与 SMOD 无关）
            0 => Some(128),
            // Mode 2: 11 bit × (SMOD?16:32) cycles/bit
            2 => Some(11 * if smod { 16 } else { 32 }),
            _ => None,
        }
    }

    /// CPU 写 SBUF 时触发发送（SBUF 物理双缓冲：写走 TX 移位器）
    pub fn uart_start_tx(&mut self, byte: u8) {
        self.sync_timers();
        // Mode 0/2：不依赖 Timer 1，直接按固定周期完成
        if let Some(cycles) = self.uart_cycles_per_byte() {
            self.uart.tx_shift = byte;
            self.uart.tx_ovf_rem = 0;
            self.uart.tx_fixed_rem = cycles;
            self.uart.tx_active = true;
            self.recalc_next_event_cycle();
            return;
        }
        // Mode 1/3：由 Timer 1（或 8052 Timer 2）驱动
        if let Some(ovf) = self.uart_ovf_per_byte() {
            self.uart.tx_shift = byte;
            self.uart.tx_ovf_rem = ovf;
            self.uart.tx_fixed_rem = 0;
            self.uart.tx_active = true;
            self.recalc_next_event_cycle();
        }
    }

    /// 宿主机（终端 / 测试代码）向单片机串口注入字节
    pub fn uart_inject_rx(&mut self, byte: u8) -> bool {
        self.sync_timers();
        let ok = self.uart.push_rx_fifo(byte);
        self.uart_try_start_rx();
        self.recalc_next_event_cycle();
        ok
    }

    /// 若 REN=1 且当前空闲，则从宿主机队列取出下一字节开始接收
    pub fn uart_try_start_rx(&mut self) {
        let scon = self.sfr[(SCON - 0x80) as usize];
        if (scon & SCON_REN) == 0 || self.uart.rx_active {
            return;
        }
        // Mode 0/2：不依赖 Timer 1，直接按固定周期完成
        if let Some(cycles) = self.uart_cycles_per_byte() {
            if let Some(byte) = self.uart.pop_rx_fifo() {
                self.uart.rx_shift = byte;
                self.uart.rx_ovf_rem = 0;
                self.uart.rx_fixed_rem = cycles;
                self.uart.rx_active = true;
                self.recalc_next_event_cycle();
            }
            return;
        }
        // Mode 1/3：由 Timer 1（或 8052 Timer 2）驱动
        if let Some(ovf) = self.uart_ovf_per_byte() {
            if let Some(byte) = self.uart.pop_rx_fifo() {
                self.uart.rx_shift = byte;
                self.uart.rx_ovf_rem = ovf;
                self.uart.rx_fixed_rem = 0;
                self.uart.rx_active = true;
                self.recalc_next_event_cycle();
            }
        }
    }

    /// 结算固定周期 UART 模式（Mode 0 / Mode 2）：当 `tx_fixed_rem`/`rx_fixed_rem` 扣减到 0 时完成字节。
    /// 这些模式不依赖定时器溢出，而是在 `uart_start_tx` / `uart_try_start_rx` 时记录
    /// `tx_fixed_rem`/`rx_fixed_rem`（剩余机器周期数），`sync_timers` 在 delta 推进后扣减。
    pub fn uart_complete_fixed_mode_byte(&mut self) {
        let scon_idx = (SCON - 0x80) as usize;

        // 完成 TX（仅固定模式：tx_ovf_rem==0 表示非 Timer 驱动，tx_fixed_rem==0 表示周期已到）
        if self.uart.tx_active && self.uart.tx_ovf_rem == 0 && self.uart.tx_fixed_rem == 0 {
            self.uart.tx_active = false;
            let byte = self.uart.tx_shift;
            self.sfr[scon_idx] |= SCON_TI;
            let offset = (self.total_cycles - self.frame_start_cycle) as u32;
            self.events.push(offset, EventKind::UartTx, 0, byte);
        }

        // 完成 RX（仅固定模式：rx_ovf_rem==0 表示非 Timer 驱动，rx_fixed_rem==0 表示周期已到）
        if self.uart.rx_active && self.uart.rx_ovf_rem == 0 && self.uart.rx_fixed_rem == 0 {
            self.uart.rx_active = false;
            if (self.sfr[scon_idx] & SCON_RI) == 0 {
                self.uart.rx_buf = self.uart.rx_shift;
                self.sfr[scon_idx] |= SCON_RI;
            }
            self.uart_try_start_rx();
        }
    }

    /// 推进固定周期 UART 模式的剩余机器周期（由 sync_timers 在 delta 结算后调用）。
    /// 当 tx_fixed_rem/rx_fixed_rem 扣减到 0 时触发 uart_complete_fixed_mode_byte。
    pub fn uart_advance_fixed_mode(&mut self, delta: u64) {
        if self.uart.tx_active && self.uart.tx_ovf_rem == 0 && self.uart.tx_fixed_rem > 0 {
            self.uart.tx_fixed_rem = self.uart.tx_fixed_rem.saturating_sub(delta);
        }
        if self.uart.rx_active && self.uart.rx_ovf_rem == 0 && self.uart.rx_fixed_rem > 0 {
            self.uart.rx_fixed_rem = self.uart.rx_fixed_rem.saturating_sub(delta);
        }
    }

    /// 由 timers.rs 在结算 Timer 1/2 溢出时回调，传入精确的溢出次数。
    /// 仅处理 Timer 驱动的 Mode 1/3；Mode 0/2（固定周期）由 `uart_complete_fixed_mode_byte` 处理。
    pub fn uart_on_timer1_overflows(&mut self, ovf_count: u64) {
        if ovf_count == 0 {
            return;
        }

        // 固定周期模式（Mode 0/2）：tx_ovf_rem/rx_ovf_rem == 0 表示非 Timer 驱动，跳过
        if self.uart.tx_ovf_rem == 0 && self.uart.rx_ovf_rem == 0 {
            return;
        }

        // 1. 推进 TX
        if self.uart.tx_active && self.uart.tx_ovf_rem > 0 {
            if ovf_count >= self.uart.tx_ovf_rem as u64 {
                self.uart.tx_active = false;
                self.uart.tx_ovf_rem = 0;
                self.sfr[(SCON - 0x80) as usize] |= SCON_TI;
                let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                self.events.push(offset, EventKind::UartTx, 0, self.uart.tx_shift);
            } else {
                self.uart.tx_ovf_rem -= ovf_count as u32;
            }
        }

        // 2. 推进 RX（仅 Timer 驱动模式）
        if self.uart.rx_active && self.uart.rx_ovf_rem > 0 {
            let mut rem_ovf = ovf_count;
            while self.uart.rx_active && rem_ovf >= self.uart.rx_ovf_rem as u64 {
                rem_ovf -= self.uart.rx_ovf_rem as u64;
                self.uart.rx_active = false;
                self.uart.rx_ovf_rem = 0;

                // 硬件规则：仅当 RI == 0 时才覆盖接收缓冲（简化忽略 SM2）
                let scon_idx = (SCON - 0x80) as usize;
                if (self.sfr[scon_idx] & SCON_RI) == 0 {
                    self.uart.rx_buf = self.uart.rx_shift;
                    self.sfr[scon_idx] |= SCON_RI;
                }
                self.uart_try_start_rx();
            }
            if self.uart.rx_active {
                self.uart.rx_ovf_rem -= rem_ovf as u32;
            }
        }
    }

    /// 计算下一次 UART TX 或 RX 完成还需多少机器周期（供 next_event_cycle 调度）。
    /// - Mode 0/2（固定周期）：不依赖定时器，直接返回 tx_fixed_rem/rx_fixed_rem 中较小者。
    /// - Mode 1/3：可由 Timer 1（Mode 2）或 8052 Timer 2（16 位自动重装）驱动，
    ///   将溢出次数换算为机器周期。
    pub fn cycles_until_uart_event(&self) -> Option<u64> {
        if !self.uart.tx_active && !self.uart.rx_active {
            return None;
        }

        // 固定周期模式（Mode 0/2）：tx_ovf_rem/rx_ovf_rem == 0 且 tx_fixed_rem/rx_fixed_rem > 0
        // 直接返回剩余机器周期数（min_fixed 是绝对剩余量，不是 0/1 哨兵）
        let mut min_fixed = u64::MAX;
        if self.uart.tx_active && self.uart.tx_ovf_rem == 0 {
            min_fixed = min_fixed.min(self.uart.tx_fixed_rem);
        }
        if self.uart.rx_active && self.uart.rx_ovf_rem == 0 {
            min_fixed = min_fixed.min(self.uart.rx_fixed_rem);
        }
        if min_fixed != u64::MAX {
            return Some(min_fixed.max(1)); // 至少 1 个周期，让 sync_timers 能推进
        }

        let mut min_ovf = u32::MAX;
        if self.uart.tx_active {
            min_ovf = min_ovf.min(self.uart.tx_ovf_rem);
        }
        if self.uart.rx_active {
            min_ovf = min_ovf.min(self.uart.rx_ovf_rem);
        }
        if min_ovf == 0 || min_ovf == u32::MAX {
            return None;
        }

        // 8052：若 Timer 2 作为波特率发生器（TCLK|RCLK=1），用其 16 位周期计算
        if self.is_timer2_baud_gen() {
            let rcap2l = self.sfr[(RCAP2L - 0x80) as usize] as u64;
            let rcap2h = self.sfr[(RCAP2H - 0x80) as usize] as u64;
            let rcap2 = ((rcap2h as u64) << 8) | rcap2l;
            let tl2 = self.sfr[(crate::memory::TL2 - 0x80) as usize] as u64;
            let th2 = self.sfr[(crate::memory::TH2 - 0x80) as usize] as u64;
            let cur = ((th2 as u64) << 8) | tl2;
            let first_ovf = 65536 - cur;
            let period = 65536 - rcap2; // 恒在 1..=65536
            return Some(first_ovf + ((min_ovf - 1) as u64) * period);
        }

        // 经典 8051：UART Mode 1/3 依赖 Timer 1
        // Mode 2（自动重装）：每次溢出周期 = 256 - TH1（固定）
        // Mode 0/1（非重装）：每次溢出周期不固定，需逐个周期推进
        if !self.is_timer_running(1) {
            return None;
        }
        let t1_mode = (self.sfr[(TMOD - 0x80) as usize] >> 4) & 0x03;
        let tl1 = self.sfr[(TL1 - 0x80) as usize] as u64;
        let th1 = self.sfr[(TH1 - 0x80) as usize] as u64;

        match t1_mode {
            2 => {
                // Mode 2：16 位自动重装，周期恒定为 256 - TH1
                let first_ovf = 256 - tl1;
                let period = 256 - th1; // 恒在 1..=256
                Some(first_ovf + ((min_ovf - 1) as u64) * period)
            }
            0 | 1 => {
                // Mode 0/1（非自动重装）：首次溢出到 0xFFFF/0x1FFF 后回卷至 0
                // 每个溢出周期不同，保守返回“至少需要 min_ovf 次溢出”的周期数
                let cur = if t1_mode == 1 {
                    ((th1 as u64) << 8) | tl1
                } else {
                    ((th1 as u64) << 5) | (tl1 & 0x1F)
                };
                let limit = if t1_mode == 1 { 65536u64 } else { 8192u64 };
                let first_ovf = limit - cur;
                // 非重装模式下后续周期均为完整周期（65536 或 8192）
                let period = limit;
                Some(first_ovf + ((min_ovf - 1) as u64) * period)
            }
            _ => None, // Mode 3 下 Timer 1 硬件空闲，不驱动 UART
        }
    }
}
