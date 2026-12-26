use super::dcs::MipiDcsDisplay;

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

    /// 按控制器名与目标架构构造默认引脚绑定。
    ///
    /// 供 CLI / MCP / 适配层共用，避免同一套默认引脚规则在多个面各自维护：
    /// - ESP32-C3：SPI2，DC=2，CS=7，RST=3，BL=10（GC9A01 为 CS=10、BL=1）
    /// - 其他（STM32 / 8051）：SPI1，DC=3，CS=4，RST=2，BL=1
    pub fn default_for(controller: &str, arch: crate::arch::McuArch) -> Result<Self, String> {
        let ctrl = TftController::parse(controller).ok_or_else(|| {
            format!(
                "Unsupported TFT controller '{controller}' (expected st7789|ili9341|st7735|gc9a01)"
            )
        })?;
        let cfg = ctrl.default_config();
        let binding = match (arch, ctrl) {
            (crate::arch::McuArch::Riscv32, TftController::Gc9a01) => {
                Self::new(2, Some(10), 2, Some(3), Some(1), cfg)
            }
            (crate::arch::McuArch::Riscv32, _) => Self::new(2, Some(7), 2, Some(3), Some(10), cfg),
            _ => Self::new(1, Some(4), 3, Some(2), Some(1), cfg),
        };
        Ok(binding)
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
    pub(super) fn union_point(&mut self, px: u16, py: u16) {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_for_pins_follow_arch_and_controller() {
        use crate::arch::McuArch;

        // STM32: SPI1, DC=3, CS=4, RST=2, BL=1
        let stm = SpiTftBinding::default_for("st7789", McuArch::ArmCortexM).unwrap();
        assert_eq!(stm.spi_channel, 1);
        assert_eq!(stm.cs_pin, Some(4));
        assert_eq!(stm.dc_pin, 3);
        assert_eq!(stm.rst_pin, Some(2));
        assert_eq!(stm.bl_pin, Some(1));

        // ESP32-C3 普通控制器: SPI2, CS=7, BL=10
        let esp = SpiTftBinding::default_for("ili9341", McuArch::Riscv32).unwrap();
        assert_eq!(esp.spi_channel, 2);
        assert_eq!(esp.cs_pin, Some(7));
        assert_eq!(esp.dc_pin, 2);
        assert_eq!(esp.rst_pin, Some(3));
        assert_eq!(esp.bl_pin, Some(10));

        // ESP32-C3 GC9A01 圆形表盘：CS=10、BL=1
        let gc9 = SpiTftBinding::default_for("gc9a01", McuArch::Riscv32).unwrap();
        assert_eq!(gc9.cs_pin, Some(10));
        assert_eq!(gc9.bl_pin, Some(1));
        assert_eq!(gc9.display.width(), 240);

        assert!(SpiTftBinding::default_for("bogus", McuArch::ArmCortexM).is_err());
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
}
