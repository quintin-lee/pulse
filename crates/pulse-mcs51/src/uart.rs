use crate::cpu::Mcu;
use crate::memory::{AUXR, PCON, RCAP2H, RCAP2L, SCON, TH1, TL1, TMOD};
use pulse_core::events::EventKind;

pub const PCON_SMOD: u8 = 0x80;
pub const SCON_SM2: u8 = 0x20;
pub const SCON_REN: u8 = 0x10;
pub const SCON_TB8: u8 = 0x08;
pub const SCON_RB8: u8 = 0x04;
pub const SCON_TI: u8 = 0x02;
pub const SCON_RI: u8 = 0x01;

const RX_FIFO_CAP: usize = 64;

pub struct UartState {
    pub rx_buf: u8, // 供 CPU 读 SBUF 的接收锁存器
    pub tx_active: bool,
    pub tx_shift: u8,      // 当前正在发送的字节
    pub tx_ovf_rem: u32,   // 距离发送完成还需多少次 Timer1 溢出（Mode 0/2 为 0）
    pub tx_fixed_rem: u64, // 距离发送完成还需多少机器周期（Mode 0/2 专用）
    pub rx_active: bool,
    pub rx_shift: u8,      // 当前正在接收的字节
    pub rx_ovf_rem: u32,   // 距离接收完成还需多少次 Timer1 溢出（Mode 0/2 为 0）
    pub rx_fixed_rem: u64, // 距离接收完成还需多少机器周期（Mode 0/2 专用）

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
    /// 计算当前串口模式下，TX 或 RX 收发 1 字节所需的定时器溢出次数（Mode 1/3）。
    /// Timer 2 波特率发生器固定 16 次溢出/bit（不受 SMOD 影响）；Timer 1 为 32（SMOD=1 时 16）。
    #[inline(always)]
    fn uart_ovf_per_byte_dir(&self, use_timer2: bool) -> Option<u32> {
        let scon = self.sfr[(SCON - 0x80) as usize];
        let mode = scon >> 6;
        let bits = match mode {
            1 => 10u32,
            3 => 11u32,
            _ => return None,
        };
        let ovf_per_bit = if use_timer2 {
            16u32
        } else {
            let smod = (self.sfr[(PCON - 0x80) as usize] & PCON_SMOD) != 0;
            if smod {
                16u32
            } else {
                32u32
            }
        };
        Some(bits * ovf_per_bit)
    }

    /// Mode 0（同步移位）：8 bit × fosc/12 (STC12 UART_M0x6=1 时为 fosc/2)。
    /// Mode 2（11 bit 固定波特率）：fosc/64 (SMOD=0) 或 fosc/32 (SMOD=1)。
    #[inline(always)]
    fn uart_cycles_per_byte(&self) -> Option<u64> {
        let scon = self.sfr[(SCON - 0x80) as usize];
        let mode = scon >> 6;
        let smod = (self.sfr[(PCON - 0x80) as usize] & PCON_SMOD) != 0;
        if self.profile.features.mcs51_or_default().has_1t_timers {
            let auxr = self.sfr[(AUXR - 0x80) as usize];
            return match mode {
                0 => Some(if (auxr & 0x20) != 0 { 16 } else { 96 }),
                2 => Some(if smod { 352 } else { 704 }),
                _ => None,
            };
        }
        let cycles_per_mc = self.profile.clock_mode.cycles_per_machine() as u64;
        match mode {
            0 => Some(((8 * 12) / cycles_per_mc).max(1)),
            2 => {
                let osc_cycles = if smod { 352u64 } else { 704u64 };
                Some(((osc_cycles + cycles_per_mc / 2) / cycles_per_mc).max(1))
            }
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
        // Mode 1/3：由 Timer 1（或 8052 Timer 2 TCLK=1）驱动
        if let Some(ovf) = self.uart_ovf_per_byte_dir(self.is_timer2_tx_baud()) {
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
        // Mode 1/3：由 Timer 1（或 8052 Timer 2 RCLK=1）驱动
        if let Some(ovf) = self.uart_ovf_per_byte_dir(self.is_timer2_rx_baud()) {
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
            self.events
                .push(offset, EventKind::UartTx, 0, 0, byte as u32);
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

    /// 推进由指定定时器（Timer 1 或 Timer 2）驱动的 TX/RX 通道
    fn advance_uart_overflows(&mut self, ovf_count: u64, advance_tx: bool, advance_rx: bool) {
        if ovf_count == 0 {
            return;
        }

        if advance_tx && self.uart.tx_active && self.uart.tx_ovf_rem > 0 {
            if ovf_count >= self.uart.tx_ovf_rem as u64 {
                self.uart.tx_active = false;
                self.uart.tx_ovf_rem = 0;
                self.sfr[(SCON - 0x80) as usize] |= SCON_TI;
                let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                self.events
                    .push(offset, EventKind::UartTx, 0, 0, self.uart.tx_shift as u32);
            } else {
                self.uart.tx_ovf_rem -= ovf_count as u32;
            }
        }

        if advance_rx && self.uart.rx_active && self.uart.rx_ovf_rem > 0 {
            let mut rem_ovf = ovf_count;
            while self.uart.rx_active && rem_ovf >= self.uart.rx_ovf_rem as u64 {
                rem_ovf -= self.uart.rx_ovf_rem as u64;
                self.uart.rx_active = false;
                self.uart.rx_ovf_rem = 0;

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

    /// 由 timers.rs 在结算 Timer 1 溢出时回调（仅推进未切到 Timer 2 的通道）
    pub fn uart_on_timer1_overflows(&mut self, ovf_count: u64) {
        self.advance_uart_overflows(
            ovf_count,
            !self.is_timer2_tx_baud(),
            !self.is_timer2_rx_baud(),
        );
    }

    /// 由 timers.rs 在结算 Timer 2 溢出时回调（仅推进启用 TCLK/RCLK 的通道）
    pub fn uart_on_timer2_overflows(&mut self, ovf_count: u64) {
        self.advance_uart_overflows(
            ovf_count,
            self.is_timer2_tx_baud(),
            self.is_timer2_rx_baud(),
        );
    }

    fn cycles_for_uart_ovfs(&self, ovf_rem: u32, use_timer2: bool) -> Option<u64> {
        if ovf_rem == 0 {
            return None;
        }
        if use_timer2 {
            if !self.is_timer2_running() {
                return None;
            }
            let rcap2l = self.sfr[(RCAP2L - 0x80) as usize] as u64;
            let rcap2h = self.sfr[(RCAP2H - 0x80) as usize] as u64;
            let rcap2 = (rcap2h << 8) | rcap2l;
            let tl2 = self.sfr[(crate::memory::TL2 - 0x80) as usize] as u64;
            let th2 = self.sfr[(crate::memory::TH2 - 0x80) as usize] as u64;
            let cur = (th2 << 8) | tl2;
            let first_ovf = 65536 - cur;
            let period = 65536 - rcap2;
            let t2_ticks = first_ovf + ((ovf_rem - 1) as u64) * period;
            if self.profile.features.mcs51_or_default().has_1t_timers {
                return Some((t2_ticks * 2).saturating_sub(self.t2_sub as u64).max(1));
            }
            // Timer 2 波特率模式每机器周期走 cycles_per_machine/2 ticks（12T 为 6，6T 为 3）
            let t2_ticks_per_mc = (self.profile.clock_mode.cycles_per_machine() as u64 / 2).max(1);
            return Some(t2_ticks.div_ceil(t2_ticks_per_mc).max(1));
        }

        let tmod = self.sfr[(TMOD - 0x80) as usize];
        if (tmod & 0x03) == 3 || !self.is_timer_running(1) {
            return None;
        }
        let t1_mode = (tmod >> 4) & 0x03;
        let tl1 = self.sfr[(TL1 - 0x80) as usize] as u64;
        let th1 = self.sfr[(TH1 - 0x80) as usize] as u64;

        let ticks = match t1_mode {
            2 => {
                let first_ovf = 256 - tl1;
                let period = 256 - th1;
                Some(first_ovf + ((ovf_rem - 1) as u64) * period)
            }
            0 | 1 => {
                let cur = if t1_mode == 1 {
                    (th1 << 8) | tl1
                } else {
                    (th1 << 5) | (tl1 & 0x1F)
                };
                let limit = if t1_mode == 1 { 65536u64 } else { 8192u64 };
                let first_ovf = limit - cur;
                Some(first_ovf + ((ovf_rem - 1) as u64) * limit)
            }
            _ => None,
        }?;
        if self.timer1_divider() == 12 {
            Some((ticks * 12).saturating_sub(self.t1_sub as u64).max(1))
        } else {
            Some(ticks)
        }
    }

    /// 计算下一次 UART TX 或 RX 完成还需多少机器周期（供 next_event_cycle 调度）
    pub fn cycles_until_uart_event(&self) -> Option<u64> {
        if !self.uart.tx_active && !self.uart.rx_active {
            return None;
        }

        let mut min_cycles = u64::MAX;
        if self.uart.tx_active {
            if self.uart.tx_ovf_rem == 0 {
                min_cycles = min_cycles.min(self.uart.tx_fixed_rem.max(1));
            } else if let Some(c) =
                self.cycles_for_uart_ovfs(self.uart.tx_ovf_rem, self.is_timer2_tx_baud())
            {
                min_cycles = min_cycles.min(c);
            }
        }
        if self.uart.rx_active {
            if self.uart.rx_ovf_rem == 0 {
                min_cycles = min_cycles.min(self.uart.rx_fixed_rem.max(1));
            } else if let Some(c) =
                self.cycles_for_uart_ovfs(self.uart.rx_ovf_rem, self.is_timer2_rx_baud())
            {
                min_cycles = min_cycles.min(c);
            }
        }

        if min_cycles == u64::MAX {
            None
        } else {
            Some(min_cycles)
        }
    }
}

impl Default for UartState {
    fn default() -> Self {
        Self::new()
    }
}
