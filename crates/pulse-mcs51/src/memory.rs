use crate::cpu::Mcu;
use pulse_core::events::EventKind;

// 常用 SFR 地址常量
pub const P0: u8 = 0x80;
pub const SP: u8 = 0x81;
pub const DPL: u8 = 0x82;
pub const DPH: u8 = 0x83;
pub const PCON: u8 = 0x87;
pub const TCON: u8 = 0x88;
pub const TMOD: u8 = 0x89;
pub const TL0: u8 = 0x8A;
pub const TL1: u8 = 0x8B;
pub const TH0: u8 = 0x8C;
pub const TH1: u8 = 0x8D;
pub const AUXR: u8 = 0x8E;
pub const P1: u8 = 0x90;
pub const P1M1: u8 = 0x91;
pub const P1M0: u8 = 0x92;
pub const P0M1: u8 = 0x93;
pub const P0M0: u8 = 0x94;
pub const P2M1: u8 = 0x95;
pub const P2M0: u8 = 0x96;
pub const SCON: u8 = 0x98;
pub const SBUF: u8 = 0x99;
pub const P2: u8 = 0xA0;
pub const AUXR1: u8 = 0xA2;
pub const IE: u8 = 0xA8;
pub const P3: u8 = 0xB0;
pub const P3M1: u8 = 0xB1;
pub const P3M0: u8 = 0xB2;
pub const IPH: u8 = 0xB7;
pub const IP: u8 = 0xB8;
pub const WDT_CONTR_STC12: u8 = 0xC1;
// 8052 扩展：Timer 2 控制与数据寄存器
pub const T2CON: u8 = 0xC8;
pub const RCAP2L: u8 = 0xCA;
pub const RCAP2H: u8 = 0xCB;
pub const TL2: u8 = 0xCC;
pub const TH2: u8 = 0xCD;
pub const PSW: u8 = 0xD0;
pub const ACC: u8 = 0xE0;
pub const WDT_CONTR_STC89: u8 = 0xE1;
pub const B: u8 = 0xF0;

// PSW 标志位掩码
pub const PSW_CY: u8 = 0x80;
pub const PSW_AC: u8 = 0x40;
pub const PSW_OV: u8 = 0x04;
pub const PSW_P: u8 = 0x01;

// PCON 省电控制位掩码
pub const PCON_IDL: u8 = 0x01;
pub const PCON_PD: u8 = 0x02;

#[derive(Debug, Clone, Copy)]
pub struct PortState {
    pub latch: u8,
    pub external_in: u8,
    pub keypad_mask: u16, // bit (r*4 + c) == 1: 第 r 行第 c 列按键按下 (r,c in 0..4)
    /// 外部总线器件（DS18B20 / AT24C02 / DS1302）线与拉低掩码：bit = 0 表示被器件拉低
    pub bus_in: u8,
}

impl PortState {
    pub const fn new() -> Self {
        Self {
            latch: 0xFF,
            external_in: 0xFF,
            keypad_mask: 0,
            bus_in: 0xFF,
        }
    }

    /// 瞬时引脚电平：准双向口线与短路计算。
    /// 支持 4×4 矩阵键盘：低 4 位为行，高 4 位为列。
    /// 两种扫描模式都能正确工作：
    ///   - 行扫描：行拉低 -> 对应列被拉低
    ///   - 列扫描（线翻转）：列拉低 -> 对应行被拉低
    ///
    /// 无按键时（keypad_mask == 0）直接返回 latch & external_in，热路径零开销。
    #[inline(always)]
    pub fn read_pin(&self) -> u8 {
        let mut pin = self.latch & self.external_in & self.bus_in;
        if self.keypad_mask == 0 {
            return pin;
        }
        let mut r: u8 = 0;
        while r < 4 {
            let row_keys = ((self.keypad_mask >> (r * 4)) & 0x0F) as u8;
            if row_keys != 0 {
                let col_mask = row_keys << 4;
                // 行被拉低 -> 该行按下的对应列被拉低
                if (pin & (1 << r)) == 0 {
                    pin &= !col_mask;
                }
                // 列被拉低 -> 该列按下的对应行被拉低（线翻转/短路）
                if (pin & col_mask) != col_mask {
                    pin &= !(1 << r);
                }
            }
            r += 1;
        }
        pin
    }

    #[inline(always)]
    pub fn set_keypad_mask(&mut self, mask: u16) {
        self.keypad_mask = mask;
    }
}

impl Default for PortState {
    fn default() -> Self {
        Self::new()
    }
}

impl Mcu {
    /// 读端口引脚：若该端口挂有外部总线器件，先把器件推进到当前周期（惰性求值）
    #[inline(always)]
    fn read_port_pin(&mut self, idx: usize) -> u8 {
        if self.bus_port_mask & (1 << idx) != 0 {
            self.bus_sync();
        }
        self.ports[idx].read_pin()
    }

    #[inline(always)]
    pub fn read_sfr(&mut self, addr: u8) -> u8 {
        // 执行态 SFR 读取触发数据空间读观察点（GDB Z3/Z4）
        self.wp_data.check(addr as u32, 1, false);
        match addr {
            P0 => self.read_port_pin(0),
            P1 => self.read_port_pin(1),
            P2 => self.read_port_pin(2),
            P3 => self.read_port_pin(3),
            SBUF => {
                self.sync_timers();
                self.uart.rx_buf
            }
            SCON => {
                self.sync_timers();
                self.sfr[(SCON - 0x80) as usize]
            }
            TCON | TL0 | TL1 | TH0 | TH1 => {
                self.sync_timers();
                self.sfr[(addr - 0x80) as usize]
            }
            T2CON | TL2 | TH2 | RCAP2L | RCAP2H => {
                if !self.profile.features.mcs51_or_default().has_timer2 {
                    return 0xFF;
                }
                self.sync_timers();
                self.sfr[(addr - 0x80) as usize]
            }
            _ => self.sfr[(addr - 0x80) as usize],
        }
    }

    /// 供调试器无副作用查看 SFR
    #[inline(always)]
    pub fn peek_sfr(&self, addr: u8) -> u8 {
        match addr {
            P0 => self.ports[0].read_pin(),
            P1 => self.ports[1].read_pin(),
            P2 => self.ports[2].read_pin(),
            P3 => self.ports[3].read_pin(),
            SBUF => self.uart.rx_buf,
            T2CON | RCAP2L | RCAP2H | TL2 | TH2
                if !self.profile.features.mcs51_or_default().has_timer2 =>
            {
                0xFF
            }
            _ => self.sfr[(addr - 0x80) as usize],
        }
    }

    /// 供读-改-写指令（如 CPL P1.0、ANL P1, #imm）使用：读锁存器而非外部引脚。
    /// 对动态 SFR（TCON/TL0/TL1/TH0/TH1/SCON）需先同步定时器再读锁存值。
    #[inline(always)]
    pub fn read_sfr_rmw(&self, addr: u8) -> u8 {
        match addr {
            P0 => self.ports[0].latch,
            P1 => self.ports[1].latch,
            P2 => self.ports[2].latch,
            P3 => self.ports[3].latch,
            T2CON | RCAP2L | RCAP2H | TL2 | TH2
                if !self.profile.features.mcs51_or_default().has_timer2 =>
            {
                0xFF
            }
            _ => self.sfr[(addr - 0x80) as usize],
        }
    }

    /// 动态 SFR 锁存器读取：先同步定时器/UART 再读，避免用过期快照做 RMW。
    /// 用于 CPL bit / JBC / ANL-C / ORL-C 等读-改-写指令的 SFR 路径。
    #[inline(always)]
    pub fn read_sfr_rmw_sync(&mut self, addr: u8) -> u8 {
        self.wp_data.check(addr as u32, 1, false);
        match addr {
            TCON | TL0 | TL1 | TH0 | TH1 => {
                self.sync_timers();
                self.sfr[(addr - 0x80) as usize]
            }
            T2CON | TL2 | TH2 | RCAP2L | RCAP2H => {
                if !self.profile.features.mcs51_or_default().has_timer2 {
                    return 0xFF;
                }
                self.sync_timers();
                self.sfr[(addr - 0x80) as usize]
            }
            SCON => {
                self.sync_timers();
                self.sfr[(SCON - 0x80) as usize]
            }
            P0 => self.ports[0].latch,
            P1 => self.ports[1].latch,
            P2 => self.ports[2].latch,
            P3 => self.ports[3].latch,
            _ => self.sfr[(addr - 0x80) as usize],
        }
    }

    #[inline(always)]
    pub fn write_sfr(&mut self, addr: u8, val: u8) {
        // 执行态 SFR 写入触发数据空间写观察点（GDB Z2/Z4）
        self.wp_data.check(addr as u32, 1, true);
        match addr {
            P0 | P1 | P2 | P3 => {
                let idx = match addr {
                    P0 => 0,
                    P1 => 1,
                    P2 => 2,
                    _ => 3,
                };
                if idx == 1 || idx == 3 {
                    self.sync_timers();
                }
                let old_pin = self.ports[idx].read_pin();
                self.ports[idx].latch = val;
                if self.bus_port_mask & (1 << idx) != 0 {
                    // 总线器件在锁存器写入瞬间观察主机驱动电平（周期精确）
                    self.bus_sync();
                }
                let new_pin = self.ports[idx].read_pin();
                if old_pin != new_pin {
                    let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                    self.events.push(
                        offset,
                        EventKind::PinChange,
                        idx as u8,
                        idx as u16,
                        new_pin as u32,
                    );
                    if idx == 1 {
                        self.update_timer2_ext_pins();
                        self.recalc_next_event_cycle();
                    } else if idx == 3 {
                        self.update_ext_pulse_counters();
                        self.recalc_next_event_cycle();
                    }
                }
            }
            ACC => {
                self.sfr[(ACC - 0x80) as usize] = val;
                self.update_parity(val);
            }
            SBUF => {
                // SBUF 物理双缓冲：写走 TX 移位器，不写入 sfr[0x19]
                self.uart_start_tx(val);
            }
            SCON => {
                self.sync_timers();
                self.sfr[(SCON - 0x80) as usize] = val;
                self.uart_try_start_rx(); // 软件置位 REN=1 或清 RI 时，立即尝试接收队列中等待的字节
                self.recalc_next_event_cycle();
            }
            PCON => {
                self.sync_timers();
                self.sfr[(PCON - 0x80) as usize] = val;
                self.recalc_next_event_cycle();
            }
            IE | IP => {
                self.sfr[(addr - 0x80) as usize] = val;
                self.irq_delay = true;
                // 使能中断源后若定时器已溢出或 UART 有事件，立即重算唤醒周期
                self.sync_timers();
                self.recalc_next_event_cycle();
            }
            IPH => {
                self.sfr[(IPH - 0x80) as usize] = val;
                if self.profile.features.mcs51_or_default().has_auxr {
                    self.irq_delay = true;
                    self.sync_timers();
                    self.recalc_next_event_cycle();
                }
            }
            WDT_CONTR_STC89 | WDT_CONTR_STC12 => {
                if self.wdt_sfr_addr() == Some(addr) {
                    let was_enabled = self.wdt_enabled;
                    self.sync_timers();
                    // 若在同步瞬间刚发生看门狗超时复位，保留复位后状态不覆盖
                    if was_enabled && !self.wdt_enabled {
                        return;
                    }
                    let next_en = self.wdt_enabled || (val & 0x20) != 0;
                    if (val & 0x10) != 0 || (!self.wdt_enabled && next_en) {
                        self.wdt_counter = 0;
                    }
                    self.wdt_enabled = next_en;
                    self.sfr[(addr - 0x80) as usize] =
                        (val & !0x10) | if next_en { 0x20 } else { 0 };
                    self.recalc_next_event_cycle();
                } else {
                    self.sfr[(addr - 0x80) as usize] = val;
                }
            }
            TCON | TMOD | TL0 | TL1 | TH0 | TH1 => {
                self.sync_timers();
                self.sfr[(addr - 0x80) as usize] = val;
                self.recalc_next_event_cycle();
            }
            T2CON | TL2 | TH2 | RCAP2L | RCAP2H => {
                if !self.profile.features.mcs51_or_default().has_timer2 {
                    return;
                }
                self.sync_timers();
                self.sfr[(addr - 0x80) as usize] = val;
                self.recalc_next_event_cycle();
            }
            AUXR => {
                if self.profile.features.mcs51_or_default().has_auxr {
                    self.sync_timers();
                    self.sfr[(AUXR - 0x80) as usize] = val;
                    self.recalc_next_event_cycle();
                } else {
                    self.sfr[(AUXR - 0x80) as usize] = val;
                }
            }
            AUXR1 => {
                let old = self.sfr[(AUXR1 - 0x80) as usize];
                self.sfr[(AUXR1 - 0x80) as usize] = val;
                if self.profile.features.mcs51_or_default().has_dual_dptr
                    && ((old ^ val) & 0x01) != 0
                {
                    let cur_dpl = self.sfr[(DPL - 0x80) as usize];
                    let cur_dph = self.sfr[(DPH - 0x80) as usize];
                    self.sfr[(DPL - 0x80) as usize] = self.dptr_alt.0;
                    self.sfr[(DPH - 0x80) as usize] = self.dptr_alt.1;
                    self.dptr_alt = (cur_dpl, cur_dph);
                }
            }
            PSW => {
                // 保护奇偶位 P：写入后保持 P 与当前 ACC 一致
                self.sfr[(PSW - 0x80) as usize] = val;
                let acc = self.sfr[(ACC - 0x80) as usize];
                let expected_p = (acc.count_ones() & 1) as u8;
                let psw = &mut self.sfr[(PSW - 0x80) as usize];
                if expected_p != 0 {
                    *psw |= PSW_P;
                } else {
                    *psw &= !PSW_P;
                }
            }
            _ => {
                self.sfr[(addr - 0x80) as usize] = val;
            }
        }
    }

    /// 直接寻址：0x00..=0x7F 访问 IRAM，0x80..=0xFF 访问 SFR
    #[inline(always)]
    pub fn read_direct(&mut self, addr: u8) -> u8 {
        if addr < 0x80 {
            self.wp_data.check(addr as u32, 1, false);
            self.iram[addr as usize]
        } else {
            self.read_sfr(addr)
        }
    }

    #[inline(always)]
    pub fn read_direct_rmw(&mut self, addr: u8) -> u8 {
        if addr < 0x80 {
            self.wp_data.check(addr as u32, 1, false);
            self.iram[addr as usize]
        } else {
            // 动态 SFR（TCON/TL0/TL1/TH0/TH1/SCON）读-改-写前必须同步定时器，
            // 避免用滞后快照覆盖硬件新置位的 TF0/TF1/RI/TI。
            self.read_sfr_rmw_sync(addr)
        }
    }

    #[inline(always)]
    pub fn write_direct(&mut self, addr: u8, val: u8) {
        if addr < 0x80 {
            self.wp_data.check(addr as u32, 1, true);
            self.iram[addr as usize] = val;
        } else {
            self.write_sfr(addr, val);
        }
    }

    /// 间接寻址（@R0/@R1 与堆栈）：若型号无高 128B IRAM（如 AT89C51），0x80..=0xFF 读返回 0xFF、写忽略
    #[inline(always)]
    pub fn read_indirect(&mut self, addr: u8) -> u8 {
        self.wp_data.check(addr as u32, 1, false);
        if addr >= 0x80 && !self.profile.features.mcs51_or_default().has_upper_iram {
            return 0xFF;
        }
        self.iram[addr as usize]
    }

    #[inline(always)]
    pub fn write_indirect(&mut self, addr: u8, val: u8) {
        self.wp_data.check(addr as u32, 1, true);
        if addr >= 0x80 && !self.profile.features.mcs51_or_default().has_upper_iram {
            return;
        }
        self.iram[addr as usize] = val;
    }

    /// 位地址所属字节（IRAM 位地址区 0x00..=0x7F 映射到 0x20..0x2F，SFR 位映射到 0x80..0xFF）
    #[inline(always)]
    fn bit_byte_addr(bit_addr: u8) -> u8 {
        if bit_addr < 0x80 {
            0x20 + (bit_addr >> 3)
        } else {
            bit_addr & 0xF8
        }
    }

    /// 位读取（JB / JNB / MOV C,bit / ANL C,bit / ORL C,bit）：
    /// 对端口读取**引脚**电平（与字节读 `MOV A, P1` 一致），动态 SFR 先同步。
    #[inline(always)]
    pub fn read_bit(&mut self, bit_addr: u8) -> bool {
        let mask = 1u8 << (bit_addr & 0x07);
        let byte = if bit_addr < 0x80 {
            let byte_addr = Self::bit_byte_addr(bit_addr);
            self.wp_data.check(byte_addr as u32, 1, false);
            self.iram[byte_addr as usize]
        } else {
            self.read_sfr(bit_addr & 0xF8)
        };
        (byte & mask) != 0
    }

    /// 读-改-写位读取（CPL bit / JBC）：对端口读取**锁存器**，动态 SFR 先同步。
    #[inline(always)]
    pub fn read_bit_latch(&mut self, bit_addr: u8) -> bool {
        let mask = 1u8 << (bit_addr & 0x07);
        let byte = if bit_addr < 0x80 {
            let byte_addr = Self::bit_byte_addr(bit_addr);
            self.wp_data.check(byte_addr as u32, 1, false);
            self.iram[byte_addr as usize]
        } else {
            self.read_sfr_rmw_sync(bit_addr & 0xF8)
        };
        (byte & mask) != 0
    }

    #[inline(always)]
    pub fn write_bit(&mut self, bit_addr: u8, val: bool) {
        let mask = 1u8 << (bit_addr & 0x07);
        if bit_addr < 0x80 {
            let idx = Self::bit_byte_addr(bit_addr) as usize;
            self.wp_data.check(idx as u32, 1, true);
            if val {
                self.iram[idx] |= mask;
            } else {
                self.iram[idx] &= !mask;
            }
        } else {
            // 对 SFR 位：读-改-写必须使用同步锁存器值，避免用过期 TCON/SCON 快照覆盖
            // 硬件新置位的 TF0/TF1/RI/TI。
            let sfr_addr = bit_addr & 0xF8;
            let mut byte = self.read_sfr_rmw_sync(sfr_addr);
            if val {
                byte |= mask;
            } else {
                byte &= !mask;
            }
            self.write_sfr(sfr_addr, byte);
        }
    }

    #[inline(always)]
    pub fn reg_bank_base(&self) -> usize {
        (((self.sfr[(PSW - 0x80) as usize] >> 3) & 0x03) as usize) * 8
    }

    #[inline(always)]
    pub fn read_rn(&mut self, n: usize) -> u8 {
        let idx = self.reg_bank_base() + n;
        self.wp_data.check(idx as u32, 1, false);
        self.iram[idx]
    }

    #[inline(always)]
    pub fn write_rn(&mut self, n: usize, val: u8) {
        let idx = self.reg_bank_base() + n;
        self.wp_data.check(idx as u32, 1, true);
        self.iram[idx] = val;
    }

    /// MOVX 外部数据存储器读取（触发 XRAM 观察点）
    #[inline(always)]
    pub fn read_xram(&mut self, addr: u16) -> u8 {
        self.wp_xram.check(addr as u32, 1, false);
        self.xram[addr as usize]
    }

    /// MOVX 外部数据存储器写入（触发 XRAM 观察点）
    #[inline(always)]
    pub fn write_xram(&mut self, addr: u16, val: u8) {
        self.wp_xram.check(addr as u32, 1, true);
        self.xram[addr as usize] = val;
    }

    #[inline(always)]
    pub fn update_parity(&mut self, acc: u8) {
        let psw = &mut self.sfr[(PSW - 0x80) as usize];
        if (acc.count_ones() & 1) != 0 {
            *psw |= PSW_P;
        } else {
            *psw &= !PSW_P;
        }
    }
}
