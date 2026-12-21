//! 零外部依赖的 MIPI-DCS 彩色 TFT LCD 控制器仿真内核。
//!
//! 统一支持 ST7789、ILI9341、ST7735、GC9A01 四款常见 SPI/8080 彩屏主控，
//! 通过参数表区分分辨率、默认偏移、圆形裁切与复位色彩模式。

mod config;
mod dcs;

pub use config::{SpiTftBinding, TftConfig, TftController, TftDirtyRect};
pub use dcs::MipiDcsDisplay;
