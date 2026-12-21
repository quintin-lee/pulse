//! 零外部依赖的 MIPI-DCS 彩色 TFT LCD 控制器仿真内核。
//!
//! 统一支持 ST7789、ILI9341、ST7735、GC9A01 四款常见 SPI/8080 彩屏主控，
//! 通过参数表区分分辨率、默认偏移、圆形裁切与复位色彩模式。

/// 常见的 MIPI-DCS 兼容 TFT 控制器型号。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TftController {
    St7789,
    Ili9341,
    St7735,
    Gc9a01,
}

impl TftController {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::St7789 => "st7789",
            Self::Ili9341 => "ili9341",
            Self::St7735 => "st7735",
            Self::Gc9a01 => "gc9a01",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "st7789" | "st7789v" | "st7789vw" => Some(Self::St7789),
            "ili9341" | "ili9341v" => Some(Self::Ili9341),
            "st7735" | "st7735s" | "st7735r" => Some(Self::St7735),
            "gc9a01" | "gc9a01a" => Some(Self::Gc9a01),
            _ => None,
        }
    }

    pub fn default_config(self) -> TftConfig {
        match self {
            Self::St7789 => TftConfig {
                controller: self,
                width: 240,
                height: 240,
                x_offset: 0,
                y_offset: 0,
                round: false,
                invert_default: true,
                bgr_default: false,
            },
            Self::Ili9341 => TftConfig {
                controller: self,
                width: 240,
                height: 320,
                x_offset: 0,
                y_offset: 0,
                round: false,
                invert_default: false,
                bgr_default: true,
            },
            Self::St7735 => TftConfig {
                controller: self,
                width: 128,
                height: 160,
                x_offset: 0,
                y_offset: 0,
                round: false,
                invert_default: false,
                bgr_default: true,
            },
            Self::Gc9a01 => TftConfig {
                controller: self,
                width: 240,
                height: 240,
                x_offset: 0,
                y_offset: 0,
                round: true,
                invert_default: true,
                bgr_default: true,
            },
        }
    }
}

/// TFT 显示屏几何与默认参数配置。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TftConfig {
    pub controller: TftController,
    pub width: u16,
    pub height: u16,
    pub x_offset: u16,
    pub y_offset: u16,
    pub round: bool,
    pub invert_default: bool,
    pub bgr_default: bool,
}

impl TftConfig {
    pub fn pixel_count(&self) -> usize {
        self.width as usize * self.height as usize
    }
}

/// 将 MIPI-DCS TFT 显示屏绑定到指定 SPI 通道与控制引脚（CS/DC/RST/BL）。
///
/// 引脚编号为架构扁平编号：
/// - STM32: `port_index * 16 + bit`（`PA0 = 0`, `PB0 = 16`, ...）
/// - ESP32-C3: `GPIO0 = 0` .. `GPIO21 = 21`
#[derive(Clone, Debug)]
pub struct SpiTftBinding {
    pub spi_channel: u8,
    pub cs_pin: Option<u8>,
    pub dc_pin: u8,
    pub rst_pin: Option<u8>,
    pub bl_pin: Option<u8>,
    pub display: MipiDcsDisplay,
}

impl SpiTftBinding {
    pub fn new(
        spi_channel: u8,
        cs_pin: Option<u8>,
        dc_pin: u8,
        rst_pin: Option<u8>,
        bl_pin: Option<u8>,
        config: TftConfig,
    ) -> Self {
        Self {
            spi_channel,
            cs_pin,
            dc_pin,
            rst_pin,
            bl_pin,
            display: MipiDcsDisplay::new(config),
        }
    }

    /// 从跨端 FFI/RPC 原始参数构造 SPI TFT 绑定（`cs_pin`/`rst_pin`/`bl_pin` < 0 表示未连接）。
    #[allow(clippy::too_many_arguments)]
    pub fn from_raw_params(
        controller: &str,
        width: u16,
        height: u16,
        x_offset: u16,
        y_offset: u16,
        round: bool,
        spi_channel: u8,
        dc_pin: u8,
        cs_pin: i16,
        rst_pin: i16,
        bl_pin: i16,
    ) -> Self {
        let ctrl = TftController::parse(controller).unwrap_or(TftController::St7789);
        let mut cfg = ctrl.default_config();
        if width >= 16 {
            cfg.width = width;
        }
        if height >= 16 {
            cfg.height = height;
        }
        cfg.x_offset = x_offset;
        cfg.y_offset = y_offset;
        cfg.round = round;
        let opt = |v: i16| u8::try_from(v).ok();
        Self::new(
            spi_channel,
            opt(cs_pin),
            dc_pin,
            opt(rst_pin),
            opt(bl_pin),
            cfg,
        )
    }

    /// 同步 RST/BL 控制引脚电平（可在 GPIO 更新后或 SPI 传输前调用）。
    pub fn sync_control_pins(&mut self, mut read_pin: impl FnMut(u8) -> bool) {
        if let Some(rst) = self.rst_pin {
            self.display.set_reset_pin(read_pin(rst));
        }
        if let Some(bl) = self.bl_pin {
            self.display.set_backlight(read_pin(bl));
        }
    }

    /// 在 SPI 写出一个字节时调用；仅当片选有效（未接 CS 或 CS 为低）时喂给控制器。
    pub fn on_spi_tx_byte(&mut self, byte: u8, mut read_pin: impl FnMut(u8) -> bool) {
        if let Some(rst) = self.rst_pin {
            self.display.set_reset_pin(read_pin(rst));
        }
        if let Some(bl) = self.bl_pin {
            self.display.set_backlight(read_pin(bl));
        }
        if let Some(cs) = self.cs_pin {
            if read_pin(cs) {
                return;
            }
        }
        let dc_is_data = read_pin(self.dc_pin);
        self.display.write_spi_byte(dc_is_data, byte);
    }
}

/// 屏幕脏矩形区域（物理面板坐标）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TftDirtyRect {
    pub x: u16,
    pub y: u16,
    pub width: u16,
    pub height: u16,
}

impl TftDirtyRect {
    fn union_point(&mut self, px: u16, py: u16) {
        let x0 = self.x.min(px);
        let y0 = self.y.min(py);
        let x1 = (self.x + self.width).max(px + 1);
        let y1 = (self.y + self.height).max(py + 1);
        self.x = x0;
        self.y = y0;
        self.width = x1 - x0;
        self.height = y1 - y0;
    }

    /// 打包脏矩形二进制帧：`[x, y, width, height]` (u16 LE, 8B) + RGBA8888 像素数据。
    pub fn encode_rgba_frame(&self, rgba: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + rgba.len());
        out.extend_from_slice(&self.x.to_le_bytes());
        out.extend_from_slice(&self.y.to_le_bytes());
        out.extend_from_slice(&self.width.to_le_bytes());
        out.extend_from_slice(&self.height.to_le_bytes());
        out.extend_from_slice(rgba);
        out
    }
}

// 常用 MIPI-DCS 命令常量
const CMD_NOP: u8 = 0x00;
const CMD_SWRESET: u8 = 0x01;
const CMD_SLPIN: u8 = 0x10;
const CMD_SLPOUT: u8 = 0x11;
const CMD_NORON: u8 = 0x13;
const CMD_INVOFF: u8 = 0x20;
const CMD_INVON: u8 = 0x21;
const CMD_DISPOFF: u8 = 0x28;
const CMD_DISPON: u8 = 0x29;
const CMD_CASET: u8 = 0x2A;
const CMD_RASET: u8 = 0x2B;
const CMD_RAMWR: u8 = 0x2C;
const CMD_VSCRDEF: u8 = 0x33;
const CMD_MADCTL: u8 = 0x36;
const CMD_VSCRSADD: u8 = 0x37;
const CMD_COLMOD: u8 = 0x3A;

// MADCTL 位掩码
const MADCTL_MY: u8 = 0x80;
const MADCTL_MX: u8 = 0x40;
const MADCTL_MV: u8 = 0x20;
const MADCTL_BGR: u8 = 0x08;

/// MIPI-DCS 彩色 TFT LCD 状态机与 RGB565 显存。
#[derive(Clone, Debug)]
pub struct MipiDcsDisplay {
    config: TftConfig,
    /// RGB565 物理面板显存（大端逻辑颜色：r5[15:11] g6[10:5] b5[4:0]）。
    framebuffer: Vec<u16>,
    /// 当前正在接收参数的命令。
    active_cmd: u8,
    /// 命令参数接收缓冲（支持最长 6 字节的 VSCRDEF）。
    param_buf: [u8; 6],
    param_len: usize,
    /// 像素字节拼接缓冲（RGB565 为 2 字节，RGB666 为 3 字节）。
    pixel_buf: [u8; 3],
    pixel_len: usize,
    /// 逻辑窗口（未扣偏移）。
    col_start: u16,
    col_end: u16,
    row_start: u16,
    row_end: u16,
    /// 当前写入游标（逻辑窗口坐标）。
    cursor_x: u16,
    cursor_y: u16,
    /// 控制器状态寄存器。
    madctl: u8,
    colmod: u8,
    sleeping: bool,
    display_on: bool,
    inverted: bool,
    backlight: bool,
    reset_active: bool,
    /// 垂直硬件滚动区域定义（VSCRDEF: TFA/VSA）与起始地址（VSCRSADD）。
    vscroll_tfa: u16,
    vscroll_vsa: u16,
    vscroll_start: u16,
    /// 脏矩形与版本计数。
    dirty: Option<TftDirtyRect>,
    revision: u64,
}

impl MipiDcsDisplay {
    pub fn new(config: TftConfig) -> Self {
        let len = config.pixel_count().max(1);
        let mut disp = Self {
            config,
            framebuffer: vec![0; len],
            active_cmd: CMD_NOP,
            param_buf: [0; 6],
            param_len: 0,
            pixel_buf: [0; 3],
            pixel_len: 0,
            col_start: config.x_offset,
            col_end: config
                .x_offset
                .saturating_add(config.width.saturating_sub(1)),
            row_start: config.y_offset,
            row_end: config
                .y_offset
                .saturating_add(config.height.saturating_sub(1)),
            cursor_x: config.x_offset,
            cursor_y: config.y_offset,
            madctl: if config.bgr_default { MADCTL_BGR } else { 0 },
            colmod: 0x55, // 默认 RGB565
            sleeping: true,
            display_on: false,
            inverted: config.invert_default,
            backlight: true,
            reset_active: false,
            vscroll_tfa: 0,
            vscroll_vsa: config.height,
            vscroll_start: 0,
            dirty: None,
            revision: 0,
        };
        disp.mark_full_dirty();
        disp
    }

    pub fn config(&self) -> &TftConfig {
        &self.config
    }

    pub fn width(&self) -> u16 {
        self.config.width
    }

    pub fn height(&self) -> u16 {
        self.config.height
    }

    pub fn is_display_on(&self) -> bool {
        self.display_on && !self.sleeping
    }

    pub fn is_sleeping(&self) -> bool {
        self.sleeping
    }

    pub fn is_inverted(&self) -> bool {
        self.inverted
    }

    pub fn madctl(&self) -> u8 {
        self.madctl
    }

    pub fn colmod(&self) -> u8 {
        self.colmod
    }

    pub fn backlight(&self) -> bool {
        self.backlight
    }

    pub fn set_backlight(&mut self, on: bool) {
        if self.backlight != on {
            self.backlight = on;
            self.mark_full_dirty();
        }
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn framebuffer(&self) -> &[u16] {
        &self.framebuffer
    }

    /// 硬件 RST 引脚（低电平复位）。
    pub fn set_reset_pin(&mut self, level_high: bool) {
        let active = !level_high;
        if active && !self.reset_active {
            self.reset();
        }
        self.reset_active = active;
    }

    /// 软件或硬件复位，保留显存内容但恢复控制器默认状态。
    pub fn reset(&mut self) {
        self.active_cmd = CMD_NOP;
        self.param_len = 0;
        self.pixel_len = 0;
        self.col_start = self.config.x_offset;
        self.col_end = self
            .config
            .x_offset
            .saturating_add(self.config.width.saturating_sub(1));
        self.row_start = self.config.y_offset;
        self.row_end = self
            .config
            .y_offset
            .saturating_add(self.config.height.saturating_sub(1));
        self.cursor_x = self.col_start;
        self.cursor_y = self.row_start;
        self.madctl = if self.config.bgr_default {
            MADCTL_BGR
        } else {
            0
        };
        self.colmod = 0x55;
        self.sleeping = true;
        self.display_on = false;
        self.inverted = self.config.invert_default;
        self.vscroll_tfa = 0;
        self.vscroll_vsa = self.config.height;
        self.vscroll_start = 0;
        self.mark_full_dirty();
    }

    /// 清空显存为指定 RGB565 颜色。
    pub fn clear(&mut self, rgb565: u16) {
        self.framebuffer.fill(rgb565);
        self.mark_full_dirty();
    }

    /// SPI 单字节写入入口（根据 D/C 引脚区分命令/数据）。
    pub fn write_spi_byte(&mut self, dc_is_data: bool, byte: u8) {
        if self.reset_active {
            return;
        }
        if dc_is_data {
            self.write_data(byte);
        } else {
            self.write_cmd(byte);
        }
    }

    /// 写入 8-bit MIPI-DCS 命令。
    pub fn write_cmd(&mut self, cmd: u8) {
        if self.reset_active {
            return;
        }
        self.active_cmd = cmd;
        self.param_len = 0;
        self.pixel_len = 0;
        match cmd {
            CMD_SWRESET => self.reset(),
            CMD_SLPIN => {
                if !self.sleeping {
                    self.sleeping = true;
                    self.mark_full_dirty();
                }
            }
            CMD_SLPOUT => {
                if self.sleeping {
                    self.sleeping = false;
                    self.mark_full_dirty();
                }
            }
            CMD_NORON => {
                if self.vscroll_start != 0
                    || self.vscroll_tfa != 0
                    || self.vscroll_vsa != self.config.height
                {
                    self.vscroll_tfa = 0;
                    self.vscroll_vsa = self.config.height;
                    self.vscroll_start = 0;
                    self.mark_full_dirty();
                }
            }
            CMD_INVOFF => {
                if self.inverted {
                    self.inverted = false;
                    self.mark_full_dirty();
                }
            }
            CMD_INVON => {
                if !self.inverted {
                    self.inverted = true;
                    self.mark_full_dirty();
                }
            }
            CMD_DISPOFF => {
                if self.display_on {
                    self.display_on = false;
                    self.mark_full_dirty();
                }
            }
            CMD_DISPON => {
                if !self.display_on {
                    self.display_on = true;
                    self.mark_full_dirty();
                }
            }
            CMD_RAMWR => {
                self.cursor_x = self.col_start;
                self.cursor_y = self.row_start;
            }
            _ => {}
        }
    }

    /// 写入 8-bit 数据字节（命令参数或像素数据）。
    pub fn write_data(&mut self, byte: u8) {
        if self.reset_active {
            return;
        }
        match self.active_cmd {
            CMD_RAMWR => self.push_pixel_byte(byte),
            CMD_CASET => {
                if self.param_len < 4 {
                    self.param_buf[self.param_len] = byte;
                    self.param_len += 1;
                    if self.param_len == 4 {
                        let start = u16::from_be_bytes([self.param_buf[0], self.param_buf[1]]);
                        let end = u16::from_be_bytes([self.param_buf[2], self.param_buf[3]]);
                        self.col_start = start.min(end);
                        self.col_end = end.max(start);
                        self.cursor_x = self.col_start;
                    }
                }
            }
            CMD_RASET => {
                if self.param_len < 4 {
                    self.param_buf[self.param_len] = byte;
                    self.param_len += 1;
                    if self.param_len == 4 {
                        let start = u16::from_be_bytes([self.param_buf[0], self.param_buf[1]]);
                        let end = u16::from_be_bytes([self.param_buf[2], self.param_buf[3]]);
                        self.row_start = start.min(end);
                        self.row_end = end.max(start);
                        self.cursor_y = self.row_start;
                    }
                }
            }
            CMD_MADCTL if self.param_len == 0 => {
                self.param_len = 1;
                if self.madctl != byte {
                    self.madctl = byte;
                    self.mark_full_dirty();
                }
            }
            CMD_VSCRDEF => {
                if self.param_len < 6 {
                    self.param_buf[self.param_len] = byte;
                    self.param_len += 1;
                    if self.param_len == 6 {
                        let tfa = u16::from_be_bytes([self.param_buf[0], self.param_buf[1]]);
                        let vsa = u16::from_be_bytes([self.param_buf[2], self.param_buf[3]]);
                        self.vscroll_tfa = tfa.min(self.config.height);
                        self.vscroll_vsa =
                            vsa.min(self.config.height.saturating_sub(self.vscroll_tfa));
                        self.mark_full_dirty();
                    }
                }
            }
            CMD_VSCRSADD => {
                if self.param_len < 2 {
                    self.param_buf[self.param_len] = byte;
                    self.param_len += 1;
                    if self.param_len == 2 {
                        let vsp = u16::from_be_bytes([self.param_buf[0], self.param_buf[1]]);
                        if self.vscroll_start != vsp {
                            self.vscroll_start = vsp;
                            self.mark_full_dirty();
                        }
                    }
                }
            }
            CMD_COLMOD if self.param_len == 0 => {
                self.param_len = 1;
                self.colmod = byte;
            }
            _ => {}
        }
    }

    /// 写入 16-bit 数据字（适用于 8080/FSMC 16 位并口快速绘图）。
    pub fn write_data16(&mut self, word: u16) {
        if self.reset_active {
            return;
        }
        if self.active_cmd == CMD_RAMWR {
            self.write_rgb565_pixel(word);
        } else {
            self.write_data((word & 0xFF) as u8);
        }
    }

    fn push_pixel_byte(&mut self, byte: u8) {
        let is_rgb666 = (self.colmod & 0x07) == 0x06;
        if is_rgb666 {
            self.pixel_buf[self.pixel_len] = byte;
            self.pixel_len += 1;
            if self.pixel_len == 3 {
                let r5 = (self.pixel_buf[0] >> 3) as u16;
                let g6 = (self.pixel_buf[1] >> 2) as u16;
                let b5 = (self.pixel_buf[2] >> 3) as u16;
                self.pixel_len = 0;
                self.write_rgb565_pixel((r5 << 11) | (g6 << 5) | b5);
            }
        } else {
            self.pixel_buf[self.pixel_len] = byte;
            self.pixel_len += 1;
            if self.pixel_len == 2 {
                let word = u16::from_be_bytes([self.pixel_buf[0], self.pixel_buf[1]]);
                self.pixel_len = 0;
                self.write_rgb565_pixel(word);
            }
        }
    }

    fn write_rgb565_pixel(&mut self, rgb565: u16) {
        if let Some((px, py)) = self.map_cursor_to_panel(self.cursor_x, self.cursor_y) {
            let idx = py as usize * self.config.width as usize + px as usize;
            if idx < self.framebuffer.len() && self.framebuffer[idx] != rgb565 {
                self.framebuffer[idx] = rgb565;
                let tfa = self.vscroll_tfa;
                let vsa = self.vscroll_vsa;
                let vsp = self.vscroll_start;
                let dirty_y = if vsp != 0 && vsa > 0 && py >= tfa && py < tfa.saturating_add(vsa) {
                    let rel = (py - tfa) as usize;
                    let vsa_u = vsa as usize;
                    let scroll_off = (vsp.saturating_sub(tfa) as usize) % vsa_u;
                    tfa + ((rel + vsa_u - scroll_off) % vsa_u) as u16
                } else {
                    py
                };
                self.mark_pixel_dirty(px, dirty_y);
            }
        }
        if self.cursor_x < self.col_end {
            self.cursor_x += 1;
        } else {
            self.cursor_x = self.col_start;
            if self.cursor_y < self.row_end {
                self.cursor_y += 1;
            } else {
                self.cursor_y = self.row_start;
            }
        }
    }

    fn map_cursor_to_panel(&self, raw_x: u16, raw_y: u16) -> Option<(u16, u16)> {
        let w = self.config.width;
        let h = self.config.height;
        let mv = (self.madctl & MADCTL_MV) != 0;
        let mx = (self.madctl & MADCTL_MX) != 0;
        let my = (self.madctl & MADCTL_MY) != 0;
        let (ox, oy) = if mv {
            (self.config.y_offset, self.config.x_offset)
        } else {
            (self.config.x_offset, self.config.y_offset)
        };
        let x0 = raw_x.checked_sub(ox)?;
        let y0 = raw_y.checked_sub(oy)?;

        let (lx, ly) = if mv { (y0, x0) } else { (x0, y0) };
        if lx >= w || ly >= h {
            return None;
        }
        let px = if mx { w - 1 - lx } else { lx };
        let py = if my { h - 1 - ly } else { ly };
        Some((px, py))
    }

    fn mark_pixel_dirty(&mut self, px: u16, py: u16) {
        self.revision = self.revision.wrapping_add(1);
        match &mut self.dirty {
            Some(rect) => rect.union_point(px, py),
            None => {
                self.dirty = Some(TftDirtyRect {
                    x: px,
                    y: py,
                    width: 1,
                    height: 1,
                });
            }
        }
    }

    fn mark_full_dirty(&mut self) {
        self.revision = self.revision.wrapping_add(1);
        self.dirty = Some(TftDirtyRect {
            x: 0,
            y: 0,
            width: self.config.width,
            height: self.config.height,
        });
    }

    /// 获取并清除当前脏矩形对应的 RGBA8888 像素数据；无更新返回 `None`。
    pub fn take_dirty_rgba(&mut self) -> Option<(TftDirtyRect, Vec<u8>)> {
        let rect = self.dirty.take()?;
        let data = self.render_region_rgba(rect);
        Some((rect, data))
    }

    /// 渲染全屏为 RGBA8888 字节数组（用于初始加载或 3D CanvasTexture 全量刷新）。
    pub fn render_rgba(&self) -> Vec<u8> {
        self.render_region_rgba(TftDirtyRect {
            x: 0,
            y: 0,
            width: self.config.width,
            height: self.config.height,
        })
    }

    /// 渲染指定矩形为 RGBA8888 字节数组。
    pub fn render_region_rgba(&self, rect: TftDirtyRect) -> Vec<u8> {
        let w = self.config.width as usize;
        let h = self.config.height as usize;
        let rx = (rect.x as usize).min(w);
        let ry = (rect.y as usize).min(h);
        let rw = (rect.width as usize).min(w - rx);
        let rh = (rect.height as usize).min(h - ry);
        let mut out = vec![0u8; rw * rh * 4];

        let visible = self.display_on && !self.sleeping && self.backlight;
        let bgr = (self.madctl & MADCTL_BGR) != 0;
        let cx = w as f32 * 0.5;
        let cy = h as f32 * 0.5;
        let r2 = (cx.min(cy)) * (cx.min(cy));

        let tfa = self.vscroll_tfa as usize;
        let vsa = self.vscroll_vsa as usize;
        let vsp = self.vscroll_start as usize;

        for dy in 0..rh {
            let py = ry + dy;
            let src_y = if vsp != 0 && vsa > 0 && py >= tfa && py < tfa + vsa {
                let rel = py - tfa;
                let scroll_off = vsp.saturating_sub(tfa) % vsa;
                (tfa + (rel + scroll_off) % vsa).min(h - 1)
            } else {
                py
            };
            for dx in 0..rw {
                let px = rx + dx;
                let o = (dy * rw + dx) * 4;
                if self.config.round {
                    let fx = px as f32 + 0.5 - cx;
                    let fy = py as f32 + 0.5 - cy;
                    if fx * fx + fy * fy > r2 {
                        out[o + 3] = 0;
                        continue;
                    }
                }
                if !visible {
                    out[o] = 10;
                    out[o + 1] = 14;
                    out[o + 2] = 20;
                    out[o + 3] = 255;
                    continue;
                }
                let raw = self.framebuffer[src_y * w + px];
                let c = if self.inverted { !raw } else { raw };
                let (r5, g6, b5) = if bgr {
                    (c & 0x1F, (c >> 5) & 0x3F, (c >> 11) & 0x1F)
                } else {
                    ((c >> 11) & 0x1F, (c >> 5) & 0x3F, c & 0x1F)
                };
                out[o] = ((r5 << 3) | (r5 >> 2)) as u8;
                out[o + 1] = ((g6 << 2) | (g6 >> 4)) as u8;
                out[o + 2] = ((b5 << 3) | (b5 >> 2)) as u8;
                out[o + 3] = 255;
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn st7789_window_ramwr_and_dirty_rect() {
        let mut cfg = TftController::St7789.default_config();
        cfg.width = 16;
        cfg.height = 16;
        cfg.invert_default = false;
        let mut disp = MipiDcsDisplay::new(cfg);

        // 尚未唤醒/开显示时，渲染为暗屏
        let off = disp.render_rgba();
        assert_eq!(&off[0..4], &[10, 14, 20, 255]);

        disp.write_spi_byte(false, CMD_SLPOUT);
        disp.write_spi_byte(false, CMD_DISPON);
        let _ = disp.take_dirty_rgba();

        // 设置窗口 (2, 3) -> (3, 4)，写入纯红 RGB565 (0xF800)
        disp.write_spi_byte(false, CMD_CASET);
        for b in [0, 2, 0, 3] {
            disp.write_spi_byte(true, b);
        }
        disp.write_spi_byte(false, CMD_RASET);
        for b in [0, 3, 0, 4] {
            disp.write_spi_byte(true, b);
        }
        disp.write_spi_byte(false, CMD_RAMWR);
        for _ in 0..4 {
            disp.write_spi_byte(true, 0xF8);
            disp.write_spi_byte(true, 0x00);
        }

        let (rect, rgba) = disp.take_dirty_rgba().expect("expected dirty rect");
        assert_eq!(
            rect,
            TftDirtyRect {
                x: 2,
                y: 3,
                width: 2,
                height: 2
            }
        );
        assert_eq!(rgba.len(), 16);
        assert_eq!(&rgba[0..4], &[255, 0, 0, 255]);
        assert!(disp.take_dirty_rgba().is_none());
    }

    #[test]
    fn madctl_bgr_and_invert_and_rgb666() {
        let mut cfg = TftController::Ili9341.default_config();
        cfg.width = 4;
        cfg.height = 4;
        cfg.bgr_default = false;
        let mut disp = MipiDcsDisplay::new(cfg);

        disp.write_cmd(CMD_SLPOUT);
        disp.write_cmd(CMD_DISPON);
        disp.write_cmd(CMD_COLMOD);
        disp.write_data(0x66); // RGB666 3B/px
        disp.write_cmd(CMD_CASET);
        for b in [0, 0, 0, 0] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_RASET);
        for b in [0, 0, 0, 0] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_RAMWR);
        // 纯蓝 R=0, G=0, B=255
        disp.write_data(0x00);
        disp.write_data(0x00);
        disp.write_data(0xFC);

        let full = disp.render_rgba();
        assert_eq!(&full[0..4], &[0, 0, 255, 255]);

        // 开启 BGR 交换 -> 蓝变成红
        disp.write_cmd(CMD_MADCTL);
        disp.write_data(MADCTL_BGR);
        let bgr = disp.render_rgba();
        assert_eq!(&bgr[0..4], &[255, 0, 0, 255]);

        // 开启反色 -> 红变成青
        disp.write_cmd(CMD_INVON);
        let inv = disp.render_rgba();
        assert_eq!(&inv[0..4], &[0, 255, 255, 255]);
    }

    #[test]
    fn gc9a01_round_mask_clears_corners() {
        let mut cfg = TftController::Gc9a01.default_config();
        cfg.width = 16;
        cfg.height = 16;
        let mut disp = MipiDcsDisplay::new(cfg);
        disp.write_cmd(CMD_SLPOUT);
        disp.write_cmd(CMD_DISPON);
        disp.clear(0xFFFF);

        let rgba = disp.render_rgba();
        // 左上角 (0, 0) 必须在圆外 -> alpha == 0
        assert_eq!(rgba[3], 0);
        // 中心 (8, 8) 在圆内 -> alpha == 255
        let center_idx = (8 * 16 + 8) * 4;
        assert_eq!(rgba[center_idx + 3], 255);
    }

    #[test]
    fn hardware_reset_and_16bit_ramwr() {
        let mut cfg = TftController::St7735.default_config();
        cfg.width = 8;
        cfg.height = 8;
        cfg.bgr_default = false;
        let mut disp = MipiDcsDisplay::new(cfg);

        disp.write_cmd(CMD_SLPOUT);
        disp.write_cmd(CMD_DISPON);
        assert!(disp.is_display_on());

        disp.write_cmd(CMD_CASET);
        for b in [0, 0, 0, 1] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_RASET);
        for b in [0, 0, 0, 0] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_RAMWR);
        disp.write_data16(0x07E0); // 纯绿
        assert_eq!(disp.framebuffer()[0], 0x07E0);

        disp.set_reset_pin(false);
        assert!(!disp.is_display_on());
        disp.write_cmd(CMD_DISPON); // 复位期间忽略命令
        assert!(!disp.is_display_on());
        disp.set_reset_pin(true);
        disp.write_cmd(CMD_SLPOUT);
        disp.write_cmd(CMD_DISPON);
        assert!(disp.is_display_on());
    }

    #[test]
    fn vscroll_shifts_visible_rows_without_copying_framebuffer() {
        let mut cfg = TftController::St7789.default_config();
        cfg.width = 4;
        cfg.height = 8;
        cfg.invert_default = false;
        let mut disp = MipiDcsDisplay::new(cfg);
        disp.write_cmd(CMD_SLPOUT);
        disp.write_cmd(CMD_DISPON);

        // 在第 2 行写入纯红 (0xF800)
        disp.write_cmd(CMD_CASET);
        for b in [0, 0, 0, 3] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_RASET);
        for b in [0, 2, 0, 2] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_RAMWR);
        for _ in 0..4 {
            disp.write_data16(0xF800);
        }

        // 定义滚动区 TFA=0, VSA=8, BFA=0，滚动起始行 VSP=2 -> 原第 2 行出现在视觉第 0 行
        disp.write_cmd(CMD_VSCRDEF);
        for b in [0, 0, 0, 8, 0, 0] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_VSCRSADD);
        disp.write_data(0);
        disp.write_data(2);

        let rgba = disp.render_rgba();
        assert_eq!(&rgba[0..4], &[255, 0, 0, 255]);

        // NORON 恢复正常显示
        disp.write_cmd(CMD_NORON);
        let rgba2 = disp.render_rgba();
        assert_eq!(&rgba2[0..4], &[0, 0, 0, 255]);
        assert_eq!(&rgba2[2 * 4 * 4..2 * 4 * 4 + 4], &[255, 0, 0, 255]);
    }

    #[test]
    fn from_raw_params_handles_fallback_dimensions_and_optional_pins() {
        let fallback =
            SpiTftBinding::from_raw_params("unknown", 8, 12, 10, 20, true, 1, 5, -1, 256, 255);
        let default_cfg = TftController::St7789.default_config();
        assert_eq!(fallback.display.config().controller, TftController::St7789);
        assert_eq!(fallback.display.width(), default_cfg.width);
        assert_eq!(fallback.display.height(), default_cfg.height);
        assert_eq!(fallback.display.config().x_offset, 10);
        assert_eq!(fallback.display.config().y_offset, 20);
        assert!(fallback.display.config().round);
        assert_eq!(fallback.spi_channel, 1);
        assert_eq!(fallback.dc_pin, 5);
        assert_eq!(fallback.cs_pin, None);
        assert_eq!(fallback.rst_pin, None);
        assert_eq!(fallback.bl_pin, Some(255));

        let custom =
            SpiTftBinding::from_raw_params("ili9341", 320, 240, 0, 0, false, 2, 3, 0, 4, -5);
        assert_eq!(custom.display.config().controller, TftController::Ili9341);
        assert_eq!(custom.display.width(), 320);
        assert_eq!(custom.display.height(), 240);
        assert_eq!(custom.cs_pin, Some(0));
        assert_eq!(custom.rst_pin, Some(4));
        assert_eq!(custom.bl_pin, None);
    }

    #[test]
    fn dirty_rect_encode_rgba_frame_writes_le_header_and_payload() {
        let rect = TftDirtyRect {
            x: 0x0102,
            y: 0x0304,
            width: 2,
            height: 1,
        };
        let rgba = [10, 20, 30, 255, 40, 50, 60, 128];
        let encoded = rect.encode_rgba_frame(&rgba);
        assert_eq!(
            encoded,
            vec![
                0x02, 0x01, // x
                0x04, 0x03, // y
                0x02, 0x00, // width
                0x01, 0x00, // height
                10, 20, 30, 255, 40, 50, 60, 128,
            ]
        );
    }

    #[test]
    fn new_initializes_window_with_offsets_and_vscroll_marks_screen_row_dirty() {
        let cfg = TftConfig {
            controller: TftController::St7735,
            width: 4,
            height: 8,
            x_offset: 2,
            y_offset: 3,
            round: false,
            bgr_default: false,
            invert_default: false,
        };
        let mut disp = MipiDcsDisplay::new(cfg);
        disp.write_cmd(CMD_SLPOUT);
        disp.write_cmd(CMD_DISPON);
        // Write a pixel immediately after new() without issuing CASET/RASET.
        disp.write_cmd(CMD_RAMWR);
        disp.write_data16(0x07E0);
        let rgba = disp.render_rgba();
        assert_eq!(&rgba[0..4], &[0, 255, 0, 255]);

        // Scroll VSA=8 with VSP=2 -> framebuffer row 2 is shown at visual row 0.
        disp.write_cmd(CMD_VSCRDEF);
        for b in [0, 0, 0, 8, 0, 0] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_VSCRSADD);
        disp.write_data(0);
        disp.write_data(2);
        let _ = disp.take_dirty_rgba();

        disp.write_cmd(CMD_CASET);
        for b in [0, 2, 0, 5] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_RASET);
        for b in [0, 5, 0, 5] {
            disp.write_data(b);
        }
        disp.write_cmd(CMD_RAMWR);
        disp.write_data16(0xF800);
        let (rect, dirty_rgba) = disp.take_dirty_rgba().expect("expected dirty rect");
        assert_eq!(rect.y, 0);
        assert_eq!(&dirty_rgba[0..4], &[255, 0, 0, 255]);
    }
}
