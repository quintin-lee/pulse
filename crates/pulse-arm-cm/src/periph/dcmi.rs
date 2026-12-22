use std::collections::VecDeque;

use pulse_core::ext_bus::CameraSource;

use super::Nvic;

/// STM32F407/H7 数字摄像头接口 (DCMI)
/// - 地址: `0x5005_0000..=0x5005_03FF` (IRQ 78)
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
    camera: Option<Box<dyn CameraSource>>,
    frame_counter: u32,
    last_frame: Option<(u16, u16, Vec<u16>)>,
}

impl std::fmt::Debug for Dcmi {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Dcmi")
            .field("irq_num", &self.irq_num)
            .field("cr", &self.cr)
            .field("ris", &self.ris)
            .field("fifo_len", &self.fifo.len())
            .field("camera", &self.camera.as_ref().map(|c| c.name()))
            .finish()
    }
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
            camera: None,
            frame_counter: 0,
            last_frame: None,
        }
    }

    /// 软复位：重置控制器寄存器与 FIFO，但保留已挂载的摄像头图像源
    pub fn reset(&mut self) {
        self.cr = 0;
        self.ris = 0;
        self.ier = 0;
        self.escr = 0;
        self.esur = 0;
        self.cwstrt = 0;
        self.cwsize = 0;
        self.fifo.clear();
        self.frame_counter = 0;
        self.last_frame = None;
    }

    pub fn attach_camera(&mut self, camera: Box<dyn CameraSource>) {
        self.camera = Some(camera);
    }

    pub fn detach_camera(&mut self) {
        self.camera = None;
        self.last_frame = None;
    }

    pub fn camera_name(&self) -> Option<&str> {
        self.camera.as_ref().map(|c| c.name())
    }

    pub fn camera_summary(&self) -> String {
        self.camera
            .as_ref()
            .map(|c| c.state_summary())
            .unwrap_or_default()
    }

    /// 按 `CR.FCRC` 帧率分频从已挂载摄像头源拉取一帧 RGB565 图像并推入 FIFO
    pub fn capture_from_camera(&mut self, nvic: &mut Nvic) -> bool {
        let fcrc = (self.cr >> 8) & 0x03;
        let divisor = match fcrc {
            1 => 2,
            2 => 4,
            _ => 1,
        };
        self.frame_counter = self.frame_counter.wrapping_add(1);
        if !(self.frame_counter - 1).is_multiple_of(divisor) {
            return false;
        }
        let Some((w, h, pixels)) = self
            .camera
            .as_mut()
            .and_then(|c| Some((c.width(), c.height(), c.next_frame_rgb565()?)))
        else {
            return false;
        };
        self.inject_image_rgb565(w, h, &pixels, nvic);
        true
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
        let crop_w = (ex - sx) as u16;
        let crop_h = (ey - sy) as u16;
        if crop_w > 0 && crop_h > 0 {
            self.last_frame = Some((crop_w, crop_h, cropped.clone()));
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

    /// 将最近一次捕获的 RGB565 帧编码为 `[w: u16 LE, h: u16 LE] + RGBA8888` 预览字节
    pub fn preview_rgba_frame(&self) -> Vec<u8> {
        let Some((w, h, pixels)) = &self.last_frame else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(4 + pixels.len() * 4);
        out.extend_from_slice(&w.to_le_bytes());
        out.extend_from_slice(&h.to_le_bytes());
        for &px in pixels {
            let r5 = ((px >> 11) & 0x1F) as u8;
            let g6 = ((px >> 5) & 0x3F) as u8;
            let b5 = (px & 0x1F) as u8;
            out.push((r5 << 3) | (r5 >> 2));
            out.push((g6 << 2) | (g6 >> 4));
            out.push((b5 << 3) | (b5 >> 2));
            out.push(255);
        }
        out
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
                        if self.camera.is_some() {
                            let _ = self.capture_from_camera(nvic);
                        } else {
                            self.fifo
                                .extend([0x55AA_0001, 0x55AA_0002, 0x55AA_0003, 0x55AA_0004]);
                            // FRAME_RIS (0) | VSYNC_RIS (3) | LINE_RIS (4)
                            self.ris |= (1 << 0) | (1 << 3) | (1 << 4);
                            if (self.ris & self.ier) != 0 {
                                nvic.pend(self.irq_num);
                            }
                        }
                    } else {
                        // FRAME_RIS (0) | VSYNC_RIS (3) | LINE_RIS (4)
                        self.ris |= (1 << 0) | (1 << 3) | (1 << 4);
                        if (self.ris & self.ier) != 0 {
                            nvic.pend(self.irq_num);
                        }
                    }
                    // Snapshot mode (CM bit 1 == 1): auto-clear CAPTURE (bit 0)
                    if (val & (1 << 1)) != 0 {
                        self.cr &= !1;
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
