use crate::cpu::Mcu;
use crate::events::EventKind;
use crate::memory::{PCON, RCAP2H, RCAP2L, SCON, TH1, TL1, TMOD};

pub const PCON_SMOD: u8 = 0x80;
pub const SCON_REN: u8 = 0x10;
pub const SCON_TI: u8 = 0x02;
pub const SCON_RI: u8 = 0x01;

const RX_FIFO_CAP: usize = 64;

pub struct UartState {
    pub rx_buf: u8,              // 供 CPU 读 SBUF 的接收锁存器
    pub tx_active: bool,
    pub tx_shift: u8,            // 当前正在发送的字节
    pub tx_ovf_rem: u32,         // 距离发送完成还需多少次 Timer1 溢出
    pub rx_active: bool,
    pub rx_shift: u8,            // 当前正在接收的字节
    pub rx_ovf_rem: u32,         // 距离接收完成还需多少次 Timer1 溢出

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
            rx_active: false,
            rx_shift: 0,
            rx_ovf_rem: 0,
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
    /// 计算当前串口模式下，收发 1 字节需要多少次 Timer 1 溢出
    /// Mode 1 (SM=01): 10 bit (1 起始 + 8 数据 + 1 停止)
    /// Mode 3 (SM=11): 11 bit (含 TB8/RB8)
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

    /// CPU 写 SBUF 时触发发送（SBUF 物理双缓冲：写走 TX 移位器）
    pub fn uart_start_tx(&mut self, byte: u8) {
        self.sync_timers();
        if let Some(ovf) = self.uart_ovf_per_byte() {
            self.uart.tx_shift = byte;
            self.uart.tx_ovf_rem = ovf;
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
        if let Some(ovf) = self.uart_ovf_per_byte() {
            if let Some(byte) = self.uart.pop_rx_fifo() {
                self.uart.rx_shift = byte;
                self.uart.rx_ovf_rem = ovf;
                self.uart.rx_active = true;
            }
        }
    }

    /// 由 timers.rs 在结算 Timer 1 溢出时回调，传入精确的溢出次数
    pub fn uart_on_timer1_overflows(&mut self, ovf_count: u64) {
        if ovf_count == 0 {
            return;
        }

        // 1. 推进 TX
        if self.uart.tx_active {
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

        // 2. 推进 RX
        if self.uart.rx_active {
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
    /// UART Mode 1/3 可由 Timer 1（Mode 2）或 8052 Timer 2（16 位自动重装）驱动。
    pub fn cycles_until_uart_event(&self) -> Option<u64> {
        if !self.uart.tx_active && !self.uart.rx_active {
            return None;
        }

        let mut min_ovf = u32::MAX;
        if self.uart.tx_active {
            min_ovf = min_ovf.min(self.uart.tx_ovf_rem);
        }
        if self.uart.rx_active {
            min_ovf = min_ovf.min(self.uart.rx_ovf_rem);
        }
        if min_ovf == 0 {
            return Some(0);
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

        // 经典 8051：UART Mode 1/3 依赖 Timer 1 运行在 Mode 2
        if !self.is_timer_running(1) {
            return None;
        }
        let t1_mode = (self.sfr[(TMOD - 0x80) as usize] >> 4) & 0x03;
        if t1_mode != 2 {
            return None;
        }

        let tl1 = self.sfr[(TL1 - 0x80) as usize] as u64;
        let th1 = self.sfr[(TH1 - 0x80) as usize] as u64;
        let first_ovf = 256 - tl1;
        let period = 256 - th1;
        Some(first_ovf + ((min_ovf - 1) as u64) * period)
    }
}
