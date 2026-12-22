//! 零外部依赖数字摄像头图像源（`ColorBarCamera` / `StaticRgb565Camera` / P6 PPM 解析）
//! 与虚拟 OV2640 / OV7670 SCCB (I2C) 从机实现。

use crate::ext_bus::CameraSource;
use crate::i2c_bus::I2cSlave;

/// 8 竖条 SMPTE 标准彩条 RGB565 配色
const COLOR_BARS_RGB565: [u16; 8] = [
    0xFFFF, // White
    0xFFE0, // Yellow
    0x07FF, // Cyan
    0x07E0, // Green
    0xF81F, // Magenta
    0xF800, // Red
    0x001F, // Blue
    0x0000, // Black
];

/// 内置 8 竖条 RGB565 彩条摄像头测试源
#[derive(Debug, Clone)]
pub struct ColorBarCamera {
    width: u16,
    height: u16,
    frame_idx: u32,
}

impl ColorBarCamera {
    pub fn new(width: u16, height: u16) -> Self {
        Self {
            width: width.clamp(8, 2048),
            height: height.clamp(1, 2048),
            frame_idx: 0,
        }
    }
}

impl CameraSource for ColorBarCamera {
    fn name(&self) -> &str {
        "color-bar-camera"
    }

    fn width(&self) -> u16 {
        self.width
    }

    fn height(&self) -> u16 {
        self.height
    }

    fn next_frame_rgb565(&mut self) -> Option<Vec<u16>> {
        self.frame_idx = self.frame_idx.wrapping_add(1);
        let w = self.width as usize;
        let h = self.height as usize;
        let mut pixels = Vec::with_capacity(w * h);
        for _y in 0..h {
            for x in 0..w {
                let bar = (x * 8) / w.max(1);
                pixels.push(COLOR_BARS_RGB565[bar.min(7)]);
            }
        }
        Some(pixels)
    }

    fn set_resolution(&mut self, width: u16, height: u16) {
        self.width = width.clamp(8, 2048);
        self.height = height.clamp(1, 2048);
    }

    fn state_summary(&self) -> String {
        format!("{}x{};frames={}", self.width, self.height, self.frame_idx)
    }
}

/// 静态 RGB565 图像源（如由 P6 PPM 载入）
#[derive(Debug, Clone)]
pub struct StaticRgb565Camera {
    name: String,
    width: u16,
    height: u16,
    pixels: Vec<u16>,
    frames_emitted: u32,
}

impl StaticRgb565Camera {
    pub fn new(name: impl Into<String>, width: u16, height: u16, pixels: Vec<u16>) -> Self {
        Self {
            name: name.into(),
            width,
            height,
            pixels,
            frames_emitted: 0,
        }
    }
}

impl CameraSource for StaticRgb565Camera {
    fn name(&self) -> &str {
        &self.name
    }

    fn width(&self) -> u16 {
        self.width
    }

    fn height(&self) -> u16 {
        self.height
    }

    fn next_frame_rgb565(&mut self) -> Option<Vec<u16>> {
        self.frames_emitted = self.frames_emitted.wrapping_add(1);
        Some(self.pixels.clone())
    }

    fn state_summary(&self) -> String {
        format!(
            "{}x{};frames={}",
            self.width, self.height, self.frames_emitted
        )
    }
}

/// 零依赖二进制 P6 PPM 解析器，直接转换为 RGB565 像素数组
pub fn parse_ppm_p6_to_rgb565(bytes: &[u8]) -> Result<(u16, u16, Vec<u16>), String> {
    let mut pos = 0usize;
    let mut tokens: Vec<&str> = Vec::with_capacity(4);
    while tokens.len() < 4 {
        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos < bytes.len() && bytes[pos] == b'#' {
            while pos < bytes.len() && bytes[pos] != b'\n' {
                pos += 1;
            }
            continue;
        }
        let start = pos;
        while pos < bytes.len() && !bytes[pos].is_ascii_whitespace() && bytes[pos] != b'#' {
            pos += 1;
        }
        if start == pos {
            return Err("Invalid PPM header: unexpected EOF".to_string());
        }
        let tok = std::str::from_utf8(&bytes[start..pos])
            .map_err(|_| "Invalid UTF-8 in PPM header".to_string())?;
        tokens.push(tok);
    }
    if tokens[0] != "P6" {
        return Err(format!(
            "Unsupported PPM magic '{}': expected P6",
            tokens[0]
        ));
    }
    let width = tokens[1]
        .parse::<u16>()
        .map_err(|_| format!("Invalid PPM width '{}'", tokens[1]))?;
    let height = tokens[2]
        .parse::<u16>()
        .map_err(|_| format!("Invalid PPM height '{}'", tokens[2]))?;
    let maxval = tokens[3]
        .parse::<u32>()
        .map_err(|_| format!("Invalid PPM maxval '{}'", tokens[3]))?;
    if width == 0 || height == 0 || maxval != 255 {
        return Err("PPM requires non-zero dimensions and maxval=255".to_string());
    }
    if pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
        pos += 1;
    }
    let expected = (width as usize) * (height as usize) * 3;
    let rgb = &bytes[pos..];
    if rgb.len() < expected {
        return Err(format!(
            "Truncated PPM pixel data: got {} bytes, expected {expected}",
            rgb.len()
        ));
    }
    let mut out = Vec::with_capacity((width as usize) * (height as usize));
    for px in rgb[..expected].as_chunks::<3>().0 {
        let r = (px[0] as u16) >> 3;
        let g = (px[1] as u16) >> 2;
        let b = (px[2] as u16) >> 3;
        out.push((r << 11) | (g << 5) | b);
    }
    Ok((width, height, out))
}

/// 虚拟 SCCB (I2C) 摄像头传感器型号
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CameraSensorModel {
    Ov2640,
    Ov7670,
}

/// 虚拟 OV2640 / OV7670 SCCB (I2C) 从机，支持芯片 ID 探测、OV2640 双 Bank 切换与软复位
#[derive(Debug, Clone)]
pub struct SccbCameraSlave {
    pub model: CameraSensorModel,
    addr7: u8,
    banks: [[u8; 256]; 2],
    active_bank: usize,
    reg_ptr: u8,
    write_idx: usize,
}

impl SccbCameraSlave {
    pub fn new_ov2640() -> Self {
        let mut dev = Self {
            model: CameraSensorModel::Ov2640,
            addr7: 0x30,
            banks: [[0; 256]; 2],
            active_bank: 1, // Sensor bank default
            reg_ptr: 0,
            write_idx: 0,
        };
        dev.reset_registers();
        dev
    }

    pub fn new_ov7670() -> Self {
        let mut dev = Self {
            model: CameraSensorModel::Ov7670,
            addr7: 0x21,
            banks: [[0; 256]; 2],
            active_bank: 0,
            reg_ptr: 0,
            write_idx: 0,
        };
        dev.reset_registers();
        dev
    }

    fn reset_registers(&mut self) {
        self.banks = [[0; 256]; 2];
        match self.model {
            CameraSensorModel::Ov2640 => {
                // Bank 0: DSP
                self.banks[0][0xDA] = 0x08; // IMAGE_MODE: RGB565
                self.banks[0][0x5A] = 0x50; // OUTW
                self.banks[0][0x5B] = 0x3C; // OUTH
                self.banks[0][0x5C] = 0x00;
                self.banks[0][0xFF] = 0x00;
                // Bank 1: Sensor
                self.banks[1][0x0A] = 0x26; // PIDH
                self.banks[1][0x0B] = 0x42; // PIDL
                self.banks[1][0x1C] = 0x7F; // MIDH
                self.banks[1][0x1D] = 0xA2; // MIDL
                self.banks[1][0x12] = 0x00; // COM7
                self.banks[1][0xFF] = 0x01;
            }
            CameraSensorModel::Ov7670 => {
                self.banks[0][0x0A] = 0x76; // PID
                self.banks[0][0x0B] = 0x73; // VER
                self.banks[0][0x1C] = 0x7F; // MIDH
                self.banks[0][0x1D] = 0xA2; // MIDL
                self.banks[0][0x12] = 0x00; // COM7
                self.banks[0][0x40] = 0xD0; // COM15: RGB565
                self.active_bank = 0;
            }
        }
    }
}

impl I2cSlave for SccbCameraSlave {
    fn name(&self) -> &str {
        match self.model {
            CameraSensorModel::Ov2640 => "ov2640-sccb",
            CameraSensorModel::Ov7670 => "ov7670-sccb",
        }
    }

    fn addr7(&self) -> u8 {
        self.addr7
    }

    fn reset_protocol(&mut self) {
        self.write_idx = 0;
    }

    fn begin_write(&mut self) {
        self.write_idx = 0;
    }

    fn write_byte(&mut self, byte: u8) {
        if self.write_idx == 0 {
            self.reg_ptr = byte;
        } else {
            let reg = self.reg_ptr;
            if self.model == CameraSensorModel::Ov2640 && reg == 0xFF {
                self.active_bank = (byte & 1) as usize;
                self.banks[0][0xFF] = self.active_bank as u8;
                self.banks[1][0xFF] = self.active_bank as u8;
            } else if reg == 0x12
                && (byte & 0x80) != 0
                && (self.model == CameraSensorModel::Ov7670 || self.active_bank == 1)
            {
                // COM7 bit 7: soft reset
                self.reset_registers();
            } else {
                self.banks[self.active_bank][reg as usize] = byte;
            }
            self.reg_ptr = self.reg_ptr.wrapping_add(1);
        }
        self.write_idx += 1;
    }

    fn read_byte(&mut self) -> u8 {
        let reg = self.reg_ptr;
        let val = if self.model == CameraSensorModel::Ov2640 && reg == 0xFF {
            self.active_bank as u8
        } else {
            self.banks[self.active_bank][reg as usize]
        };
        self.reg_ptr = self.reg_ptr.wrapping_add(1);
        val
    }

    fn state_summary(&self) -> String {
        format!(
            "model={:?};addr=0x{:02X};bank={}",
            self.model, self.addr7, self.active_bank
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn color_bar_camera_generates_eight_rgb565_bars() {
        let mut cam = ColorBarCamera::new(16, 2);
        let frame = cam.next_frame_rgb565().unwrap();
        assert_eq!(frame.len(), 32);
        for (bar, &expected) in COLOR_BARS_RGB565.iter().enumerate() {
            assert_eq!(frame[bar * 2], expected);
            assert_eq!(frame[bar * 2 + 1], expected);
            assert_eq!(frame[16 + bar * 2], expected);
        }
    }

    #[test]
    fn parse_ppm_p6_rgb565_converts_pixels() {
        let mut ppm = b"P6\n# color test\n2 1\n255\n".to_vec();
        ppm.extend_from_slice(&[255, 0, 0, 0, 255, 0]);
        let (w, h, px) = parse_ppm_p6_to_rgb565(&ppm).unwrap();
        assert_eq!((w, h), (2, 1));
        assert_eq!(px, vec![0xF800, 0x07E0]);
    }

    #[test]
    fn ov2640_and_ov7670_sccb_id_probe_bank_select_and_reset() {
        let mut ov2640 = SccbCameraSlave::new_ov2640();
        assert_eq!(ov2640.addr7(), 0x30);
        // Select sensor bank (1) and read PIDH/PIDL
        ov2640.begin_write();
        ov2640.write_byte(0xFF);
        ov2640.write_byte(0x01);
        ov2640.begin_write();
        ov2640.write_byte(0x0A);
        assert_eq!(ov2640.read_byte(), 0x26);
        assert_eq!(ov2640.read_byte(), 0x42);
        // Switch to DSP bank (0) and read/modify 0xDA
        ov2640.begin_write();
        ov2640.write_byte(0xFF);
        ov2640.write_byte(0x00);
        ov2640.begin_write();
        ov2640.write_byte(0xDA);
        assert_eq!(ov2640.read_byte(), 0x08);
        ov2640.begin_write();
        ov2640.write_byte(0xDA);
        ov2640.write_byte(0x10);
        // Soft reset via Sensor bank COM7 (0x12 = 0x80)
        ov2640.begin_write();
        ov2640.write_byte(0xFF);
        ov2640.write_byte(0x01);
        ov2640.begin_write();
        ov2640.write_byte(0x12);
        ov2640.write_byte(0x80);
        ov2640.begin_write();
        ov2640.write_byte(0xFF);
        ov2640.write_byte(0x00);
        ov2640.begin_write();
        ov2640.write_byte(0xDA);
        assert_eq!(ov2640.read_byte(), 0x08);

        let mut ov7670 = SccbCameraSlave::new_ov7670();
        assert_eq!(ov7670.addr7(), 0x21);
        ov7670.begin_write();
        ov7670.write_byte(0x0A);
        assert_eq!(ov7670.read_byte(), 0x76);
        assert_eq!(ov7670.read_byte(), 0x73);
    }
}
