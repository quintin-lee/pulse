use super::{Nvic, Stm32Variant};

/// 单元素 DMA 搬运占用的近似总线周期数（读拍 + 写拍）。
/// `dma_cycle_accurate` 模式下每搬运一个元素按该成本推进周期。
pub const DMA_ELEM_CYCLES: u64 = 2;

/// P2P 链式握手延迟：源流 TC 到目标流启动之间的近似周期数（项目扩展，非真实硅片参数）。
pub const DMA_P2P_HANDOFF_CYCLES: u64 = 2;

/// 外设 DMA 硬件请求源标识
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DmaRequest {
    UsartRx(u8),
    UsartTx(u8),
    SpiRx(u8),
    SpiTx(u8),
    I2cRx(u8),
    I2cTx(u8),
    Adc(u8),
    Dac(u8),
    TimUp(u8),
    Sdio,
    Dcmi,
}

/// DMA1 单通道状态
#[derive(Debug, Clone, Copy, Default)]
pub struct DmaChannel {
    pub ccr: u32,
    pub cndtr: u32,
    pub cpar: u32,
    pub cmar: u32,
    pub initial_ndtr: u32,
    pub cur_par: u32,
    pub cur_mar: u32,
    pub hw_paced: bool,
    /// 周期精确模式下下一元素完成/推进的截止周期（None 表示未调度）
    pub accurate_next: Option<u64>,
}

/// DMA1 控制器 (0x4002_0000..=0x4002_00FF，F0 为 5 通道 / F1 为 7 通道)
#[derive(Debug, Clone)]
pub struct Dma1 {
    pub variant: Stm32Variant,
    pub is_dma2: bool,
    pub isr: u32,
    pub channels: [DmaChannel; 7],
    pending_channel: Option<usize>,
}

impl Dma1 {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            is_dma2: false,
            isr: 0,
            channels: [DmaChannel::default(); 7],
            pending_channel: None,
        }
    }

    pub fn new_f1_dma2() -> Self {
        Self {
            variant: Stm32Variant::F1,
            is_dma2: true,
            isr: 0,
            channels: [DmaChannel::default(); 7],
            pending_channel: None,
        }
    }

    pub fn reset(&mut self) {
        let is_dma2 = self.is_dma2;
        *self = Self::new(self.variant);
        self.is_dma2 = is_dma2;
    }

    #[inline]
    pub fn channel_count(&self) -> usize {
        if self.is_dma2 {
            5
        } else if self.variant == Stm32Variant::F1 {
            7
        } else {
            5
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.isr,
            0x08..=0x90 => {
                let rel = off - 0x08;
                let ch = (rel / 0x14) as usize;
                let reg = rel % 0x14;
                if ch >= self.channel_count() {
                    return 0;
                }
                match reg {
                    0x00 => self.channels[ch].ccr,
                    0x04 => self.channels[ch].cndtr,
                    0x08 => self.channels[ch].cpar,
                    0x0C => self.channels[ch].cmar,
                    _ => 0,
                }
            }
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x04 => self.isr &= !val,
            0x08..=0x90 => {
                let rel = off - 0x08;
                let ch = (rel / 0x14) as usize;
                let reg = rel % 0x14;
                if ch >= self.channel_count() {
                    return;
                }
                match reg {
                    0x00 => {
                        let prev_ccr = self.channels[ch].ccr;
                        self.channels[ch].ccr = val;
                        if (prev_ccr & 1) == 0 && (val & 1) != 0 && self.channels[ch].cndtr > 0 {
                            self.channels[ch].initial_ndtr = self.channels[ch].cndtr;
                            self.channels[ch].cur_par = self.channels[ch].cpar;
                            self.channels[ch].cur_mar = self.channels[ch].cmar;
                            self.channels[ch].hw_paced = false;
                            self.channels[ch].accurate_next = None;
                            self.pending_channel = Some(ch);
                        } else if (val & 1) == 0 {
                            self.channels[ch].hw_paced = false;
                            self.channels[ch].accurate_next = None;
                        }
                    }
                    0x04 => self.channels[ch].cndtr = val & 0xFFFF,
                    0x08 => self.channels[ch].cpar = val,
                    0x0C => self.channels[ch].cmar = val,
                    _ => {}
                }
            }
            _ => {}
        }
    }

    pub fn take_pending_channel(&mut self) -> Option<usize> {
        self.pending_channel.take()
    }

    /// 周期精确模式：安排通道在 `now + DMA_ELEM_CYCLES` 后搬运首个元素
    pub fn arm_accurate_channel(&mut self, ch: usize, now: u64) {
        if ch < self.channel_count() {
            self.channels[ch].accurate_next = Some(now.saturating_add(DMA_ELEM_CYCLES));
        }
    }

    pub fn route_request(&self, req: DmaRequest) -> Option<usize> {
        let ch = if self.is_dma2 {
            match req {
                DmaRequest::SpiRx(2) => 0,
                DmaRequest::SpiTx(2) | DmaRequest::TimUp(5) => 1,
                DmaRequest::UsartRx(3) | DmaRequest::TimUp(6) | DmaRequest::Dac(0) => 2,
                DmaRequest::TimUp(7) | DmaRequest::Dac(1) | DmaRequest::Sdio => 3,
                DmaRequest::UsartTx(3) | DmaRequest::Adc(2) => 4,
                _ => return None,
            }
        } else if self.variant == Stm32Variant::F1 {
            match req {
                DmaRequest::Adc(0) => 0,
                DmaRequest::UsartTx(2) | DmaRequest::SpiRx(0) | DmaRequest::TimUp(2) => 1,
                DmaRequest::UsartRx(2) | DmaRequest::SpiTx(0) | DmaRequest::TimUp(3) => 2,
                DmaRequest::UsartTx(0) | DmaRequest::SpiRx(1) | DmaRequest::I2cTx(1) => 3,
                DmaRequest::UsartRx(0)
                | DmaRequest::SpiTx(1)
                | DmaRequest::I2cRx(1)
                | DmaRequest::TimUp(1) => 4,
                DmaRequest::UsartRx(1) | DmaRequest::I2cTx(0) => 5,
                DmaRequest::UsartTx(1) | DmaRequest::I2cRx(0) | DmaRequest::TimUp(4) => 6,
                _ => return None,
            }
        } else {
            match req {
                DmaRequest::Adc(0) => 0,
                DmaRequest::UsartTx(0)
                | DmaRequest::SpiRx(0)
                | DmaRequest::I2cTx(0)
                | DmaRequest::TimUp(2) => 1,
                DmaRequest::UsartRx(0)
                | DmaRequest::SpiTx(0)
                | DmaRequest::I2cRx(0)
                | DmaRequest::TimUp(3) => 2,
                DmaRequest::UsartTx(1) | DmaRequest::SpiRx(1) => 3,
                DmaRequest::UsartRx(1) | DmaRequest::SpiTx(1) | DmaRequest::TimUp(1) => 4,
                _ => return None,
            }
        };
        if ch < self.channel_count()
            && (self.channels[ch].ccr & 1) != 0
            && self.channels[ch].cndtr > 0
        {
            Some(ch)
        } else {
            None
        }
    }

    pub fn irq_for_channel(&self, ch: usize) -> u8 {
        if self.is_dma2 {
            match ch {
                0 => 56,
                1 => 57,
                2 => 58,
                _ => 59,
            }
        } else {
            match self.variant {
                Stm32Variant::F1
                | Stm32Variant::F4
                | Stm32Variant::L4
                | Stm32Variant::H7
                | Stm32Variant::Wb => 11 + ch as u8,
                _ => match ch {
                    0 => 9,
                    1 | 2 => 10,
                    _ => 11,
                },
            }
        }
    }

    pub fn notify_half_transfer(&mut self, ch: usize, nvic: &mut Nvic) {
        if ch >= self.channel_count() {
            return;
        }
        self.isr |= 0x05u32 << (ch * 4); // GIF | HTIF
        if (self.channels[ch].ccr & (1 << 2)) != 0 {
            nvic.pend(self.irq_for_channel(ch));
        }
    }

    /// 清除所有通道的周期精确调度（关闭精确模式 / 复位时）
    pub fn clear_accurate(&mut self) {
        let count = self.channel_count();
        for c in self.channels.iter_mut().take(count) {
            c.accurate_next = None;
        }
    }

    pub fn notify_transfer_complete(&mut self, ch: usize, nvic: &mut Nvic) {
        if ch >= self.channel_count() {
            return;
        }
        self.isr |= 0x03u32 << (ch * 4); // GIF | TCIF
        let ccr = self.channels[ch].ccr;
        if (ccr & (1 << 5)) != 0 {
            // CIRC reload
            self.channels[ch].cndtr = self.channels[ch].initial_ndtr;
            self.channels[ch].cur_par = self.channels[ch].cpar;
            self.channels[ch].cur_mar = self.channels[ch].cmar;
        } else {
            self.channels[ch].ccr &= !1;
            self.channels[ch].hw_paced = false;
            self.channels[ch].accurate_next = None;
        }
        if (ccr & (1 << 1)) != 0 {
            nvic.pend(self.irq_for_channel(ch));
        }
    }

    pub fn complete_channel(&mut self, ch: usize, nvic: &mut Nvic) {
        if ch >= self.channel_count() {
            return;
        }
        self.isr |= 0x07u32 << (ch * 4);
        if (self.channels[ch].ccr & ((1 << 1) | (1 << 2))) != 0 {
            nvic.pend(self.irq_for_channel(ch));
        }
    }

    /// 所有已调度通道中最早的截止周期（无则 u64::MAX）
    pub fn next_accurate_deadline(&self) -> u64 {
        self.channels
            .iter()
            .take(self.channel_count())
            .filter_map(|c| c.accurate_next)
            .min()
            .unwrap_or(u64::MAX)
    }

    pub fn any_accurate_active(&self) -> bool {
        self.channels
            .iter()
            .take(self.channel_count())
            .any(|c| c.accurate_next.is_some())
    }

    /// 调度一个通道在指定截止周期执行下一元素
    pub fn schedule_accurate_channel(&mut self, ch: usize, deadline: u64) {
        if ch < self.channel_count() {
            self.channels[ch].accurate_next = Some(deadline);
        }
    }
}

/// STM32F4 DMA2 单流状态（Stream 0..7，偏移 0x10 + st * 0x18）
#[derive(Debug, Clone, Copy)]
pub struct Dma2Stream {
    pub cr: u32,
    pub ndtr: u32,
    pub par: u32,
    pub m0ar: u32,
    pub m1ar: u32,
    pub fcr: u32,
    pub initial_ndtr: u32,
    pub cur_par: u32,
    pub cur_mar: u32,
    pub hw_paced: bool,
    /// 周期精确模式下下一元素完成/推进的截止周期（None 表示未调度）
    pub accurate_next: Option<u64>,
}

impl Dma2Stream {
    pub const fn new() -> Self {
        Self {
            cr: 0,
            ndtr: 0,
            par: 0,
            m0ar: 0,
            m1ar: 0,
            fcr: 0x0000_0021, // FS=100 (empty), FTH=01 (1/2 full)
            initial_ndtr: 0,
            cur_par: 0,
            cur_mar: 0,
            hw_paced: false,
            accurate_next: None,
        }
    }
}

impl Default for Dma2Stream {
    fn default() -> Self {
        Self::new()
    }
}

/// STM32F407 DMA1/DMA2 控制器 (DMA1: 0x4002_6000, DMA2: 0x4002_6400，8 Stream)
/// DMA1 P2P 链接描述符（p2pmd[i]：bits[3:0]=目标流，bit4=EN，bit5=NOTIFY_IRQ）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct P2pLink {
    pub target: usize,
    pub quiet: bool,
}

/// 周期精确模式下待启动的 P2P 链式握手（源流 TC 后经 `DMA_P2P_HANDOFF_CYCLES` 启动目标流）
#[derive(Debug, Clone, Copy)]
pub struct P2pHandoff {
    pub from: usize,
    pub to: usize,
    pub deadline: u64,
    pub quiet: bool,
}

#[derive(Debug, Clone)]
pub struct Dma2 {
    pub is_dma1: bool,
    pub lisr: u32,
    pub hisr: u32,
    pub streams: [Dma2Stream; 8],
    /// P2P 链接表（仅 is_dma1 有效；虚拟偏移 0xD0..0xEF）：
    /// p2pmd[i] bits[3:0]=目标流号、bit4=EN、bit5=NOTIFY_IRQ（0=目标流静默，1=允许目标流 HT/TC 中断）。
    /// 流 i TC 且 EN=1 且目标≠i → 自动启动目标流（多跳 DAG，最长 8 流，visited 掩码防环）。
    pub p2pmd: [u32; 8],
    /// P2P 静默流位掩码：该位为 1 的流完成时不挂 HT/TC 中断
    pub p2p_quiet_mask: u8,
    /// 最近一次 P2P 链式执行实际发生的跳数（诊断用）
    pub p2p_last_hops: u8,
    /// 最近一次 P2P 链式执行是否因成环或超过上限而中止（诊断用）
    pub p2p_cycle_aborted: bool,
    /// 周期精确模式 P2P 待启动握手队列
    pub p2p_handoffs: Vec<P2pHandoff>,
    /// 周期精确模式每条流在链中的继承状态（visited_mask, hops）
    pub p2p_chain_state: [Option<(u8, u8)>; 8],
    pending_stream: Option<usize>,
}

impl Default for Dma2 {
    fn default() -> Self {
        Self::new()
    }
}

impl Dma2 {
    pub fn new() -> Self {
        Self::new_with_kind(false)
    }

    pub fn new_dma1() -> Self {
        Self::new_with_kind(true)
    }

    pub fn new_with_kind(is_dma1: bool) -> Self {
        Self {
            is_dma1,
            lisr: 0,
            hisr: 0,
            streams: [Dma2Stream::new(); 8],
            p2pmd: [0; 8],
            p2p_quiet_mask: 0,
            p2p_last_hops: 0,
            p2p_cycle_aborted: false,
            p2p_handoffs: Vec::new(),
            p2p_chain_state: [None; 8],
            pending_stream: None,
        }
    }

    pub fn reset(&mut self) {
        let is_dma1 = self.is_dma1;
        *self = Self::new_with_kind(is_dma1);
    }

    fn flag_shift(stream: usize) -> u32 {
        match stream & 3 {
            0 => 0,
            1 => 6,
            2 => 16,
            _ => 22,
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.lisr,
            0x04 => self.hisr,
            0x10..=0xCC => {
                let rel = off - 0x10;
                let st = (rel / 0x18) as usize;
                let reg = rel % 0x18;
                if st >= 8 {
                    return 0;
                }
                match reg {
                    0x00 => self.streams[st].cr,
                    0x04 => self.streams[st].ndtr,
                    0x08 => self.streams[st].par,
                    0x0C => self.streams[st].m0ar,
                    0x10 => self.streams[st].m1ar,
                    0x14 => self.streams[st].fcr,
                    _ => 0,
                }
            }
            0xD0..=0xEF if self.is_dma1 => self.p2pmd[((off - 0xD0) / 4) as usize],
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x08 => self.lisr &= !val,
            0x0C => self.hisr &= !val,
            0x10..=0xCC => {
                let rel = off - 0x10;
                let st = (rel / 0x18) as usize;
                let reg = rel % 0x18;
                if st >= 8 {
                    return;
                }
                match reg {
                    0x00 => {
                        let prev = self.streams[st].cr;
                        self.streams[st].cr = val;
                        if (prev & 1) == 0 && (val & 1) != 0 && self.streams[st].ndtr > 0 {
                            let dbm = (val & (1 << 18)) != 0;
                            let ct = (val & (1 << 19)) != 0;
                            self.streams[st].initial_ndtr = self.streams[st].ndtr;
                            self.streams[st].cur_par = self.streams[st].par;
                            self.streams[st].cur_mar = if dbm && ct {
                                self.streams[st].m1ar
                            } else {
                                self.streams[st].m0ar
                            };
                            self.streams[st].hw_paced = false;
                            self.streams[st].accurate_next = None;
                            self.p2p_quiet_mask &= !(1 << st);
                            // 固件直接置 EN 表示新一轮链头：清除之前继承的链状态与在途握手
                            self.p2p_chain_state[st] = None;
                            self.p2p_handoffs.retain(|h| h.to != st);
                            self.pending_stream = Some(st);
                        } else if (val & 1) == 0 {
                            self.streams[st].hw_paced = false;
                            self.streams[st].accurate_next = None;
                        }
                    }
                    0x04 => self.streams[st].ndtr = val & 0xFFFF,
                    0x08 => self.streams[st].par = val,
                    0x0C => self.streams[st].m0ar = val,
                    0x10 => self.streams[st].m1ar = val,
                    0x14 => self.streams[st].fcr = (self.streams[st].fcr & 0x38) | (val & 0x87),
                    _ => {}
                }
            }
            0xD0..=0xEF if self.is_dma1 => {
                let i = ((off - 0xD0) / 4) as usize;
                self.p2pmd[i] = val;
            }
            _ => {}
        }
    }

    pub fn take_pending_stream(&mut self) -> Option<usize> {
        self.pending_stream.take()
    }

    /// 周期精确模式：安排流在 `now + DMA_ELEM_CYCLES` 后搬运首个元素
    pub fn arm_accurate_stream(&mut self, st: usize, now: u64) {
        if st < 8 {
            self.streams[st].accurate_next = Some(now.saturating_add(DMA_ELEM_CYCLES));
        }
    }

    /// 调度一个流在指定截止周期执行下一元素（用于元素间续拍）
    pub fn schedule_accurate_stream(&mut self, st: usize, deadline: u64) {
        if st < 8 {
            self.streams[st].accurate_next = Some(deadline);
        }
    }

    /// 周期精确模式：硬件自动启动目标流（等价于 EN 0→1 写入的快照 + 置 EN）。
    /// 已使能的流不重复启动（EN 写保护语义）。
    pub fn auto_start_stream(&mut self, st: usize) -> bool {
        if st >= 8 || self.streams[st].ndtr == 0 || (self.streams[st].cr & 1) != 0 {
            return false;
        }
        let cr = self.streams[st].cr;
        let dbm = (cr & (1 << 18)) != 0;
        let ct = (cr & (1 << 19)) != 0;
        self.streams[st].initial_ndtr = self.streams[st].ndtr;
        self.streams[st].cur_par = self.streams[st].par;
        self.streams[st].cur_mar = if dbm && ct {
            self.streams[st].m1ar
        } else {
            self.streams[st].m0ar
        };
        self.streams[st].cr = (cr & !1) | 1;
        self.streams[st].hw_paced = false;
        true
    }

    /// 周期精确模式：记录一条流在链中的继承状态（visited_mask, hops）
    pub fn set_p2p_chain_state(&mut self, st: usize, visited: u8, hops: u8) {
        if st < 8 {
            self.p2p_chain_state[st] = Some((visited, hops));
        }
    }

    /// 取出并清除某条流的链继承状态（无则视为链头 (0, 0)）
    pub fn take_p2p_chain_state(&mut self, st: usize) -> (u8, u8) {
        if st < 8 {
            self.p2p_chain_state[st].take().unwrap_or((0, 0))
        } else {
            (0, 0)
        }
    }

    /// 设置/清除某条流的 P2P 静默标志（该流完成时不挂 HT/TC 中断）
    pub fn set_p2p_quiet(&mut self, st: usize, quiet: bool) {
        if st < 8 {
            if quiet {
                self.p2p_quiet_mask |= 1 << st;
            } else {
                self.p2p_quiet_mask &= !(1 << st);
            }
        }
    }

    /// 周期精确模式：入队一次 P2P 链式握手（源流 TC → deadline 后启动目标流）
    pub fn enqueue_p2p_handoff(&mut self, from: usize, to: usize, deadline: u64, quiet: bool) {
        if self.p2p_handoffs.len() < 64 {
            self.p2p_handoffs.push(P2pHandoff {
                from,
                to,
                deadline,
                quiet,
            });
        }
    }

    /// 周期精确模式：取出所有已到期的 P2P 握手
    pub fn take_due_p2p_handoffs(&mut self, now: u64) -> Vec<P2pHandoff> {
        let (due, rest): (Vec<_>, Vec<_>) =
            self.p2p_handoffs.drain(..).partition(|h| h.deadline <= now);
        self.p2p_handoffs = rest;
        due
    }

    /// 周期精确模式：最早到期的 P2P 握手截止周期（无则 u64::MAX）
    pub fn next_p2p_deadline(&self) -> u64 {
        self.p2p_handoffs
            .iter()
            .map(|h| h.deadline)
            .min()
            .unwrap_or(u64::MAX)
    }

    /// 所有已调度流（含 P2P 握手）中最早的截止周期（无则 u64::MAX）
    pub fn next_accurate_deadline(&self) -> u64 {
        let streams = self
            .streams
            .iter()
            .filter_map(|s| s.accurate_next)
            .min()
            .unwrap_or(u64::MAX);
        streams.min(self.next_p2p_deadline())
    }

    pub fn any_accurate_active(&self) -> bool {
        !self.p2p_handoffs.is_empty()
            || self.streams.iter().any(|s| s.accurate_next.is_some())
            || self.p2p_chain_state.iter().any(|c| c.is_some())
    }

    /// 流 st 的 P2P 链接详情（EN=1 且 t≠st 且 t<8 时返回 Some(P2pLink)）
    pub fn p2p_link_info(&self, st: usize) -> Option<P2pLink> {
        if st >= 8 {
            return None;
        }
        let v = self.p2pmd[st];
        if (v & (1 << 4)) == 0 {
            return None;
        }
        let t = (v & 0x0F) as usize;
        if t != st && t < 8 {
            Some(P2pLink {
                target: t,
                quiet: (v & (1 << 5)) == 0,
            })
        } else {
            None
        }
    }

    /// 流 st 的 P2P 链接目标（EN=1 且 t≠st 且 t<8 时返回 Some(t)）
    pub fn p2p_link(&self, st: usize) -> Option<usize> {
        self.p2p_link_info(st).map(|l| l.target)
    }

    pub fn find_matching_stream(&self, req: DmaRequest) -> Option<usize> {
        let candidates: &[(usize, u32)] = if self.is_dma1 {
            match req {
                DmaRequest::SpiRx(2) => &[(0, 0), (2, 0)],
                DmaRequest::SpiTx(2) => &[(5, 0), (7, 0)],
                DmaRequest::SpiRx(1) => &[(3, 0)],
                DmaRequest::SpiTx(1) => &[(4, 0)],
                DmaRequest::I2cRx(0) => &[(0, 1), (5, 1)],
                DmaRequest::I2cTx(0) => &[(6, 1), (7, 1)],
                DmaRequest::I2cRx(1) => &[(2, 7), (3, 7)],
                DmaRequest::I2cTx(1) => &[(7, 7)],
                DmaRequest::I2cRx(2) => &[(2, 3)],
                DmaRequest::I2cTx(2) => &[(4, 3)],
                DmaRequest::UsartRx(1) => &[(5, 4)],
                DmaRequest::UsartTx(1) => &[(6, 4)],
                DmaRequest::UsartRx(2) => &[(1, 4)],
                DmaRequest::UsartTx(2) => &[(3, 4)],
                DmaRequest::UsartRx(3) => &[(2, 4)],
                DmaRequest::UsartTx(3) => &[(4, 4)],
                DmaRequest::UsartRx(4) => &[(0, 4)],
                DmaRequest::UsartTx(4) => &[(7, 4)],
                DmaRequest::Dac(0) => &[(5, 7)],
                DmaRequest::Dac(1) => &[(6, 7)],
                DmaRequest::TimUp(2) => &[(1, 3), (7, 3)],
                DmaRequest::TimUp(3) => &[(2, 5)],
                DmaRequest::TimUp(4) => &[(6, 2)],
                DmaRequest::TimUp(5) => &[(0, 6), (6, 6)],
                DmaRequest::TimUp(6) => &[(1, 7)],
                DmaRequest::TimUp(7) => &[(2, 1), (4, 1)],
                _ => &[],
            }
        } else {
            match req {
                DmaRequest::Adc(0) => &[(0, 0), (4, 0)],
                DmaRequest::Adc(1) => &[(2, 1), (3, 1)],
                DmaRequest::Adc(2) => &[(0, 2), (1, 2)],
                DmaRequest::Dcmi => &[(1, 1), (7, 1)],
                DmaRequest::Sdio => &[(3, 4), (6, 4)],
                DmaRequest::UsartRx(0) => &[(2, 4), (5, 4)],
                DmaRequest::UsartTx(0) => &[(7, 4)],
                DmaRequest::UsartRx(5) => &[(1, 5), (2, 5)],
                DmaRequest::UsartTx(5) => &[(6, 5), (7, 5)],
                DmaRequest::SpiRx(0) => &[(0, 3), (2, 3)],
                DmaRequest::SpiTx(0) => &[(3, 3), (5, 3)],
                DmaRequest::TimUp(1) => &[(5, 6)],
                DmaRequest::TimUp(8) => &[(1, 7)],
                _ => &[],
            }
        };
        for &(st, chsel) in candidates {
            let s = &self.streams[st];
            if (s.cr & 1) != 0 && s.ndtr > 0 && ((s.cr >> 25) & 7) == chsel {
                return Some(st);
            }
        }
        None
    }

    pub fn irq_for_stream(&self, st: usize) -> u8 {
        if self.is_dma1 {
            match st {
                0..=6 => 11 + st as u8,
                7 => 47,
                _ => 0,
            }
        } else {
            match st {
                0..=4 => 56 + st as u8,
                5..=7 => 68 + (st - 5) as u8,
                _ => 0,
            }
        }
    }

    pub fn notify_half_transfer(&mut self, st: usize, nvic: &mut Nvic) {
        if st >= 8 {
            return;
        }
        let mask = 0x10u32 << Self::flag_shift(st); // HTIF
        if st < 4 {
            self.lisr |= mask;
        } else {
            self.hisr |= mask;
        }
        if (self.streams[st].cr & (1 << 3)) != 0 && (self.p2p_quiet_mask & (1 << st)) == 0 {
            nvic.pend(self.irq_for_stream(st));
        }
    }

    /// 清除所有流及 P2P 调度的周期精确状态
    pub fn clear_accurate(&mut self) {
        for s in &mut self.streams {
            s.accurate_next = None;
        }
        self.p2p_handoffs.clear();
        self.p2p_chain_state = [None; 8];
        self.p2p_quiet_mask = 0;
    }

    pub fn notify_transfer_complete(&mut self, st: usize, nvic: &mut Nvic) {
        if st >= 8 {
            return;
        }
        let mask = 0x20u32 << Self::flag_shift(st); // TCIF
        if st < 4 {
            self.lisr |= mask;
        } else {
            self.hisr |= mask;
        }
        let cr = self.streams[st].cr;
        let circ = (cr & (1 << 8)) != 0;
        let dbm = (cr & (1 << 18)) != 0;
        if dbm {
            self.streams[st].cr ^= 1 << 19;
            self.streams[st].ndtr = self.streams[st].initial_ndtr;
            self.streams[st].cur_par = self.streams[st].par;
            self.streams[st].cur_mar = if (self.streams[st].cr & (1 << 19)) != 0 {
                self.streams[st].m1ar
            } else {
                self.streams[st].m0ar
            };
        } else if circ {
            self.streams[st].ndtr = self.streams[st].initial_ndtr;
            self.streams[st].cur_par = self.streams[st].par;
            self.streams[st].cur_mar = self.streams[st].m0ar;
        } else {
            self.streams[st].cr &= !1;
            self.streams[st].hw_paced = false;
            self.streams[st].accurate_next = None;
        }
        if (cr & (1 << 4)) != 0 && (self.p2p_quiet_mask & (1 << st)) == 0 {
            nvic.pend(self.irq_for_stream(st));
        }
        self.p2p_quiet_mask &= !(1 << st);
    }

    pub fn complete_stream(&mut self, st: usize, nvic: &mut Nvic) {
        if st >= 8 {
            return;
        }
        // TCIF (bit 5) | HTIF (bit 4) within stream's 6-bit group
        let mask = 0x30u32 << Self::flag_shift(st);
        if st < 4 {
            self.lisr |= mask;
        } else {
            self.hisr |= mask;
        }
        let circ = (self.streams[st].cr & (1 << 8)) != 0;
        let dbm = (self.streams[st].cr & (1 << 18)) != 0;
        // 硬件在单次传输完成后清零 EN 位（CIRC 或 DBM 模式下保持使能）
        if !circ && !dbm {
            self.streams[st].cr &= !1;
            self.streams[st].accurate_next = None;
        }
        // DBM 模式下每次传输完成翻转 CT (bit 19)
        if dbm {
            self.streams[st].cr ^= 1 << 19;
        }
        // TCIE (bit 4) | HTIE (bit 3)；P2P 静默流不挂中断
        let quiet = (self.p2p_quiet_mask & (1 << st)) != 0;
        self.p2p_quiet_mask &= !(1 << st);
        if !quiet && (self.streams[st].cr & ((1 << 4) | (1 << 3))) != 0 {
            nvic.pend(self.irq_for_stream(st));
        }
    }
}
