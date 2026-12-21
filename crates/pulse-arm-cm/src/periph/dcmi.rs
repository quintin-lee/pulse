use std::collections::VecDeque;

use super::Nvic;

/// STM32F407 数字摄像头接口 (DCMI)
/// - 地址: `0x5005_0000..=0x5005_03FF` (IRQ 78)
#[derive(Debug, Clone)]
pub struct Dcmi {
    pub irq_num: u8,
    pub cr: u32,
    pub ris: u32,
    pub ier: u32,
    pub escr: u32,
    pub esur: u32,
    pub cwstrt: u32,
    pub cwsize: u32,
    pub fifo: VecDeque<u32>,
}

impl Default for Dcmi {
    fn default() -> Self {
        Self::new()
    }
}

impl Dcmi {
    pub fn new() -> Self {
        Self {
            irq_num: 78,
            cr: 0,
            ris: 0,
            ier: 0,
            escr: 0,
            esur: 0,
            cwstrt: 0,
            cwsize: 0,
            fifo: VecDeque::new(),
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    pub fn inject_frame(&mut self, words: &[u32], nvic: &mut Nvic) {
        for &w in words {
            self.fifo.push_back(w);
        }
        self.ris |= 1; // FRAME_RIS
        if (self.ris & self.ier) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    /// 当前是否有待 DMA2 搬运的图像数据
    pub fn has_dma_demand(&self) -> bool {
        (self.cr & (1 << 14)) != 0 && !self.fifo.is_empty()
    }

    /// 注入 RGB565 图像帧：若开启 `CR.CROP` 则按 `CWSTRT`/`CWSIZE` 裁剪，再按每字 2 像素（LE）推入 FIFO
    pub fn inject_image_rgb565(
        &mut self,
        width: u16,
        height: u16,
        pixels: &[u16],
        nvic: &mut Nvic,
    ) {
        let w = width as usize;
        let h = height as usize;
        let (sx, sy, ex, ey) = if (self.cr & (1 << 2)) != 0 {
            // 8-bit interface (EDM=0) uses 2 PCLKs per RGB565 pixel; 10/12/14-bit uses 1
            let clocks_per_px = if ((self.cr >> 10) & 0x03) == 0 { 2 } else { 1 };
            let start_x = ((self.cwstrt & 0x3FFF) as usize) / clocks_per_px;
            let start_y = ((self.cwstrt >> 16) & 0x1FFF) as usize;
            let crop_w = (((self.cwsize & 0x3FFF) as usize) + 1) / clocks_per_px;
            let crop_h = ((self.cwsize >> 16) & 0x3FFF) as usize + 1;
            (
                start_x.min(w),
                start_y.min(h),
                start_x.saturating_add(crop_w).min(w),
                start_y.saturating_add(crop_h).min(h),
            )
        } else {
            (0, 0, w, h)
        };
        let mut cropped = Vec::with_capacity((ex - sx) * (ey - sy));
        for y in sy..ey {
            for x in sx..ex {
                let idx = y * w + x;
                if let Some(&px) = pixels.get(idx) {
                    cropped.push(px);
                }
            }
        }
        for pair in cropped.chunks(2) {
            let p0 = pair[0] as u32;
            let p1 = pair.get(1).copied().unwrap_or(0) as u32;
            self.fifo.push_back(p0 | (p1 << 16));
        }
        self.ris |= (1 << 0) | (1 << 3) | (1 << 4); // FRAME | VSYNC | LINE
        if (self.ris & self.ier) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr,
            0x04 => {
                if self.fifo.is_empty() {
                    0
                } else {
                    1 << 2 // FNE
                }
            }
            0x08 => self.ris,
            0x0C => self.ier,
            0x10 => self.ris & self.ier, // MIS
            0x18 => self.escr,
            0x1C => self.esur,
            0x20 => self.cwstrt,
            0x24 => self.cwsize,
            0x28 => self.fifo.front().copied().unwrap_or(0),
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        if off == 0x28 {
            return self.fifo.pop_front().unwrap_or(0);
        }
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x00 => {
                let was_active = (self.cr & (1 << 14)) != 0 && (self.cr & 1) != 0;
                self.cr = val;
                let now_active = (val & (1 << 14)) != 0 && (val & 1) != 0;
                if !was_active && now_active {
                    if self.fifo.is_empty() {
                        self.fifo
                            .extend([0x55AA_0001, 0x55AA_0002, 0x55AA_0003, 0x55AA_0004]);
                    }
                    // FRAME_RIS (0) | VSYNC_RIS (3) | LINE_RIS (4)
                    self.ris |= (1 << 0) | (1 << 3) | (1 << 4);
                    // Snapshot mode (CM bit 1 == 1): auto-clear CAPTURE (bit 0)
                    if (val & (1 << 1)) != 0 {
                        self.cr &= !1;
                    }
                    if (self.ris & self.ier) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
            }
            0x0C => {
                self.ier = val;
                if (self.ris & self.ier) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            0x14 => self.ris &= !val, // ICR
            0x18 => self.escr = val,
            0x1C => self.esur = val,
            0x20 => self.cwstrt = val,
            0x24 => self.cwsize = val,
            _ => {}
        }
    }
}
