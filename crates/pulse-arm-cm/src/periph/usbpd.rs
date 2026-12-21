//! 虚拟 USB-PD 控制器（F469 FUSB302 风格寄存器子集）。
//!
//! 跨型号仿真超集：挂载于全部 F4 profile（CAP_USBPD），**非真实 F401/F411/F407 硅片外设**。
//! 无 NVIC 中断（真实 6 芯片无此向量）：仅状态位轮询。
//! 地址：0x5005_0400（F469 真实 USBPD 基址；本映射 DCMI 占 0x5005_0000..=03FF）。

/// 虚拟 USB-PD 控制器
#[derive(Debug, Clone)]
pub struct UsbPd {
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
    /// 0x20 消息 FIFO 状态
    pub recv: u32,
}

impl Default for UsbPd {
    fn default() -> Self {
        Self::new()
    }
}

impl UsbPd {
    pub fn new() -> Self {
        Self {
            creg: 0,
            capr: 0x0000_0001, // PD3.0 能力位
            sts: 0,
            pwrst: 0,
            pwrstat: 0,
            pdcntl: 0,
            pdcstat: 0,
            edc: 0,
            recv: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// 测试/调试钩子：注入 VBUS 状态（bit0）
    pub fn set_vbus(&mut self, vbus: u32) {
        self.pwrstat = (self.pwrstat & !1) | (vbus & 1);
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
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x00 => self.creg = val,
            0x08 => self.sts = val,
            0x0C => self.pwrst = val,
            0x14 => {
                self.pdcntl = val;
                if (val & 1) != 0 {
                    self.pdcstat |= 1; // PD_START → PD0_READY
                }
                if (val & (1 << 1)) != 0 {
                    self.pdcstat &= !0x7; // PD_OFF → 清 PD0/1/2_READY
                }
            }
            0x1C => self.edc = val,
            0x20 => self.recv = val,
            _ => {}
        }
    }
}
