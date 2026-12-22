//! 虚拟 USB-PD 控制器（F469 FUSB302 风格寄存器子集）。
//!
//! 跨型号仿真超集：挂载于全部 F4 profile（CAP_USBPD），**非真实 F401/F411/F407 硅片外设**。
//! 分配空闲虚拟向量 IRQ 82；`IMR` 默认 0，保持旧轮询模式兼容。
//! 地址：0x5005_0400（F469 真实 USBPD 基址；本映射 DCMI 占 0x5005_0000..=03FF）。

use std::collections::VecDeque;

use super::Nvic;

/// 状态/中断标志位
pub const STS_VBUS_CHG: u32 = 1 << 0;
pub const STS_PD_READY: u32 = 1 << 1;
pub const STS_RX_NE: u32 = 1 << 2;
pub const STS_TX_DONE: u32 = 1 << 3;
pub const STS_HRST_RX: u32 = 1 << 4;

const FIFO_CAP: usize = 64;

/// 虚拟 USB-PD 控制器
#[derive(Debug, Clone)]
pub struct UsbPd {
    /// 关联的 NVIC 中断号（None 表示仅轮询）
    pub irq_num: Option<u8>,
    /// 0x00 控制/状态（CRST/CSTAT/SOP）
    pub creg: u32,
    /// 0x04 能力寄存器（bit0 = PD3.0 支持）
    pub capr: u32,
    /// 0x08 状态
    pub sts: u32,
    /// 0x0C 电源状态（原始）
    pub pwrst: u32,
    /// 0x10 电源状态（bit0 = VBUS 有效，由 set_vbus 驱动）
    pub pwrstat: u32,
    /// 0x14 PD 控制（bit0 = PD_START、bit1 = PD_OFF）
    pub pdcntl: u32,
    /// 0x18 PD 状态（bit0/1/2 = PD0/1/2_READY）
    pub pdcstat: u32,
    /// 0x1C 浪涌电流限值（写→读回）
    pub edc: u32,
    /// 0x20 消息 FIFO 深度/状态
    pub recv: u32,
    /// 0x24 中断屏蔽寄存器（1=允许对应 STS 位触发 NVIC）
    pub imr: u32,
    /// 0x2C TX 消息 FIFO（只写推入）
    pub tx_fifo: VecDeque<u32>,
    /// 0x30 RX 消息 FIFO（读弹出队首）
    pub rx_fifo: VecDeque<u32>,
}

impl Default for UsbPd {
    fn default() -> Self {
        Self::new()
    }
}

impl UsbPd {
    pub fn new() -> Self {
        Self {
            irq_num: None,
            creg: 0,
            capr: 0x0000_0001, // PD3.0 能力位
            sts: 0,
            pwrst: 0,
            pwrstat: 0,
            pdcntl: 0,
            pdcstat: 0,
            edc: 0,
            recv: 0,
            imr: 0,
            tx_fifo: VecDeque::new(),
            rx_fifo: VecDeque::new(),
        }
    }

    pub fn new_with_irq(irq_num: u8) -> Self {
        let mut pd = Self::new();
        pd.irq_num = Some(irq_num);
        pd
    }

    pub fn reset(&mut self) {
        let irq = self.irq_num;
        *self = Self::new();
        self.irq_num = irq;
    }

    #[inline]
    fn maybe_pend_irq(&self, nvic: &mut Nvic) {
        if let Some(irq) = self.irq_num {
            if (self.sts & self.imr) != 0 {
                nvic.pend(irq);
            }
        }
    }

    /// 测试/调试钩子：注入 VBUS 状态（bit0）；跳变时置位 STS_VBUS_CHG
    pub fn set_vbus(&mut self, vbus: u32) {
        let next = (self.pwrstat & !1) | (vbus & 1);
        if next != self.pwrstat {
            self.pwrstat = next;
            self.sts |= STS_VBUS_CHG;
        }
    }

    /// 注入 VBUS 状态并按 IMR 触发 NVIC
    pub fn set_vbus_with_irq(&mut self, vbus: u32, nvic: &mut Nvic) {
        self.set_vbus(vbus);
        self.maybe_pend_irq(nvic);
    }

    /// 注入一条 RX PD 消息，置位 STS_RX_NE 并按 IMR 触发 NVIC
    pub fn inject_rx_msg(&mut self, msg: u32, nvic: &mut Nvic) -> bool {
        if self.rx_fifo.len() >= FIFO_CAP {
            return false;
        }
        self.rx_fifo.push_back(msg);
        self.recv = self.rx_fifo.len() as u32;
        self.sts |= STS_RX_NE;
        self.maybe_pend_irq(nvic);
        true
    }

    /// 注入 Hard Reset 信号：清除 PD ready 状态位，置位 STS_HRST_RX 并按 IMR 触发 NVIC
    pub fn inject_hard_reset(&mut self, nvic: &mut Nvic) {
        self.pdcstat &= !0x7;
        self.sts |= STS_HRST_RX;
        self.maybe_pend_irq(nvic);
    }

    /// 弹出一条固件发送的 TX PD 消息
    pub fn pop_tx_msg(&mut self) -> Option<u32> {
        self.tx_fifo.pop_front()
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.creg,
            0x04 => self.capr,
            0x08 => self.sts,
            0x0C => self.pwrst,
            0x10 => self.pwrstat,
            0x14 => self.pdcntl,
            0x18 => self.pdcstat,
            0x1C => self.edc,
            0x20 => self.recv,
            0x24 => self.imr,
            0x30 => self.rx_fifo.front().copied().unwrap_or(0),
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        if off == 0x30 {
            let msg = self.rx_fifo.pop_front().unwrap_or(0);
            self.recv = self.rx_fifo.len() as u32;
            if self.rx_fifo.is_empty() {
                self.sts &= !STS_RX_NE;
            }
            return msg;
        }
        self.peek32(off)
    }

    fn apply_write(&mut self, off: u32, val: u32) -> bool {
        match off {
            0x00 => self.creg = val,
            0x08 => {
                self.sts = val;
                return true;
            }
            0x0C => self.pwrst = val,
            0x14 => {
                self.pdcntl = val;
                if (val & 1) != 0 {
                    self.pdcstat |= 1; // PD_START → PD0_READY
                    self.sts |= STS_PD_READY;
                    return true;
                }
                if (val & (1 << 1)) != 0 {
                    self.pdcstat &= !0x7; // PD_OFF → 清 PD0/1/2_READY
                }
            }
            0x1C => self.edc = val,
            0x20 => self.recv = val,
            0x24 => {
                self.imr = val;
                return true;
            }
            0x28 => self.sts &= !val, // ICR W1C
            0x2C => {
                if self.tx_fifo.len() < FIFO_CAP {
                    self.tx_fifo.push_back(val);
                }
                self.sts |= STS_TX_DONE;
                return true;
            }
            _ => {}
        }
        false
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        let _ = self.apply_write(off, val);
    }

    pub fn write32_with_irq(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        if self.apply_write(off, val) {
            self.maybe_pend_irq(nvic);
        }
    }
}
