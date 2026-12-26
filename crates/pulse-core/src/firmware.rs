use core::fmt;

use crate::arch::McuArch;

#[derive(Debug, PartialEq, Eq)]
pub enum HexError {
    InvalidFormat(usize),
    BadChecksum(usize),
    AddressOverflow(usize),
}

/// 统一固件载荷枚举，屏蔽 Intel HEX / ELF / 原始二进制 / ESP Flash 镜像格式差异
#[derive(Debug, Clone, Copy)]
pub enum FirmwareImage<'a> {
    IntelHex(&'a str),
    Elf(&'a [u8]),
    RawBin { data: &'a [u8], base_addr: u32 },
    EspFlashImage(&'a [u8]),
}

impl<'a> FirmwareImage<'a> {
    /// 按格式名统一构造固件载荷，避免 WASM / 桌面端重复分发与 UTF-8 校验
    pub fn from_bytes(format: &str, data: &'a [u8], base_addr: u32) -> Result<Self, String> {
        match format.trim().to_ascii_lowercase().as_str() {
            "ihx" | "hex" => {
                let s =
                    core::str::from_utf8(data).map_err(|e| format!("HEX UTF-8 解码失败: {e}"))?;
                Ok(FirmwareImage::IntelHex(s))
            }
            "elf" => Ok(FirmwareImage::Elf(data)),
            "bin" => Ok(FirmwareImage::RawBin { data, base_addr }),
            "esp-flash" => Ok(FirmwareImage::EspFlashImage(data)),
            other => Err(format!("不支持的固件格式: {other}")),
        }
    }

    /// 按文件名扩展名与内容魔数推断固件格式（供 CLI / MCP / 桌面端等从路径加载固件的适配层复用）。
    ///
    /// 判定顺序：`.elf` 或 `\x7FELF` 魔数 → ELF；`.hex/.ihx/.ihex` → Intel HEX；
    /// RISC-V 目标的 ESP `0xE9` 镜像头 → ESP Flash；其余视为原始二进制，基址取 `base_addr`
    /// 或 `profile.flash_base`。
    pub fn from_path_bytes(
        path: &std::path::Path,
        data: &'a [u8],
        profile: &crate::arch::McuProfile,
        base_addr: Option<u32>,
    ) -> Result<Self, String> {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if ext == "elf" || data.starts_with(b"\x7FELF") {
            return Ok(FirmwareImage::Elf(data));
        }
        if matches!(ext.as_str(), "hex" | "ihx" | "ihex") {
            let text = core::str::from_utf8(data)
                .map_err(|e| format!("HEX file is not valid UTF-8: {e}"))?;
            return Ok(FirmwareImage::IntelHex(text));
        }
        if profile.arch == McuArch::Riscv32
            && (data.first().copied() == Some(0xE9) || data.get(0x10000).copied() == Some(0xE9))
        {
            return Ok(FirmwareImage::EspFlashImage(data));
        }
        let base = base_addr.unwrap_or(profile.flash_base);
        Ok(FirmwareImage::RawBin {
            data,
            base_addr: base,
        })
    }
}

/// 固件解析与加载错误
#[derive(Debug, PartialEq, Eq)]
pub enum FirmwareError {
    Hex(HexError),
    InvalidFormat(String),
    UnsupportedFormat(&'static str),
    ArchMismatch {
        expected: McuArch,
        detected: &'static str,
    },
    AddressOverflow(u32),
}

impl From<HexError> for FirmwareError {
    fn from(value: HexError) -> Self {
        FirmwareError::Hex(value)
    }
}

impl fmt::Display for FirmwareError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FirmwareError::Hex(e) => write!(f, "Intel HEX error: {e:?}"),
            FirmwareError::InvalidFormat(msg) => write!(f, "Invalid firmware format: {msg}"),
            FirmwareError::UnsupportedFormat(fmt_name) => {
                write!(f, "Unsupported firmware format for target MCU: {fmt_name}")
            }
            FirmwareError::ArchMismatch { expected, detected } => write!(
                f,
                "Firmware architecture mismatch: expected {}, got {detected}",
                expected.as_str()
            ),
            FirmwareError::AddressOverflow(addr) => {
                write!(f, "Firmware address out of range: 0x{addr:08X}")
            }
        }
    }
}

pub fn load_intel_hex(hex: &str, rom: &mut [u8; 65536]) -> Result<usize, HexError> {
    load_intel_hex_into_region(hex, 0, rom)
}

/// 将 Intel HEX 记录加载到起始地址为 `base_addr` 的线性区域（支持 32-bit Flash 地址空间）
pub fn load_intel_hex_into_region(
    hex: &str,
    base_addr: u32,
    buf: &mut [u8],
) -> Result<usize, HexError> {
    let mut loaded_bytes = 0usize;
    let mut base = 0u32; // 高位基础地址：type 02 为 (seg << 4)，type 04 为 linear base
    let region_end = (base_addr as u64).saturating_add(buf.len() as u64);

    for (line_no, raw_line) in hex.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let bytes = line.as_bytes();
        if bytes[0] != b':' || bytes.len() < 11 || (bytes.len() - 1) % 2 != 0 {
            return Err(HexError::InvalidFormat(line_no + 1));
        }

        let parse_u8 = |idx: usize| -> Result<u8, HexError> {
            let hi = hex_nibble(bytes[idx]).ok_or(HexError::InvalidFormat(line_no + 1))?;
            let lo = hex_nibble(bytes[idx + 1]).ok_or(HexError::InvalidFormat(line_no + 1))?;
            Ok((hi << 4) | lo)
        };

        let count = parse_u8(1)? as usize;
        let addr_hi = parse_u8(3)? as u32;
        let addr_lo = parse_u8(5)? as u32;
        let rec_type = parse_u8(7)?;

        if bytes.len() != 11 + count * 2 {
            return Err(HexError::InvalidFormat(line_no + 1));
        }

        let mut sum = (count as u8)
            .wrapping_add(addr_hi as u8)
            .wrapping_add(addr_lo as u8)
            .wrapping_add(rec_type);

        let mut pending_data: Option<(usize, usize, [u8; 255])> = None;
        let mut pending_base: Option<u32> = None;
        let mut is_eof = false;

        match rec_type {
            0x00 => {
                let offset = (addr_hi << 8) + addr_lo;
                let Some(full) = base.checked_add(offset) else {
                    return Err(HexError::AddressOverflow(line_no + 1));
                };
                let end = (full as u64).saturating_add(count as u64);
                if (full as u64) < (base_addr as u64) || end > region_end {
                    return Err(HexError::AddressOverflow(line_no + 1));
                }
                let local_start = (full - base_addr) as usize;
                let mut rec_data = [0u8; 255];
                for (i, slot) in rec_data.iter_mut().take(count).enumerate() {
                    let b = parse_u8(9 + i * 2)?;
                    sum = sum.wrapping_add(b);
                    *slot = b;
                }
                pending_data = Some((local_start, count, rec_data));
            }
            0x01 => {
                is_eof = true;
            }
            0x02 => {
                // 扩展段地址：count 必须为 2，数据为 16 位段号，base = seg << 4
                if count != 2 {
                    return Err(HexError::InvalidFormat(line_no + 1));
                }
                let seg_hi = parse_u8(9)? as u32;
                let seg_lo = parse_u8(11)? as u32;
                sum = sum.wrapping_add(seg_hi as u8).wrapping_add(seg_lo as u8);
                let seg = (seg_hi << 8) | seg_lo;
                pending_base = Some(seg << 4);
            }
            0x04 => {
                // 扩展线性地址：count 必须为 2，数据为 32 位地址的高 16 位，base = lin << 16
                if count != 2 {
                    return Err(HexError::InvalidFormat(line_no + 1));
                }
                let lin_hi = parse_u8(9)? as u32;
                let lin_lo = parse_u8(11)? as u32;
                sum = sum.wrapping_add(lin_hi as u8).wrapping_add(lin_lo as u8);
                let lin = (lin_hi << 8) | lin_lo;
                pending_base = Some(lin << 16);
            }
            _ => {
                for i in 0..count {
                    sum = sum.wrapping_add(parse_u8(9 + i * 2)?);
                }
            }
        }

        let checksum = parse_u8(9 + count * 2)?;
        if sum.wrapping_add(checksum) != 0 {
            return Err(HexError::BadChecksum(line_no + 1));
        }

        if let Some((local_start, len, rec_data)) = pending_data {
            buf[local_start..local_start + len].copy_from_slice(&rec_data[..len]);
            loaded_bytes += len;
        }
        if let Some(next_base) = pending_base {
            base = next_base;
        }
        if is_eof {
            break;
        }
    }

    Ok(loaded_bytes)
}

#[inline(always)]
fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_hex_line(bytes: &[u8], rec_type: u8, addr: u16) -> String {
        let count = bytes.len() as u8;
        let mut sum = count
            .wrapping_add((addr >> 8) as u8)
            .wrapping_add((addr & 0xFF) as u8)
            .wrapping_add(rec_type);
        for &b in bytes {
            sum = sum.wrapping_add(b);
        }
        let checksum = sum.wrapping_neg();
        let mut s = format!(":{:02X}{:04X}{:02X}", count, addr, rec_type);
        for &b in bytes {
            s.push_str(&format!("{:02X}", b));
        }
        s.push_str(&format!("{:02X}", checksum));
        s
    }

    #[test]
    fn load_basic_data() {
        let mut rom = [0u8; 65536];
        let hex = make_hex_line(&[0x12, 0x34, 0x56], 0x00, 0x0100);
        let hex = format!("{}\n", hex);
        let n = load_intel_hex(&hex, &mut rom).unwrap();
        assert_eq!(n, 3);
        assert_eq!(rom[0x0100], 0x12);
        assert_eq!(rom[0x0101], 0x34);
        assert_eq!(rom[0x0102], 0x56);
    }

    #[test]
    fn load_extended_segment() {
        let mut rom = [0u8; 65536];
        let seg_line = make_hex_line(&[0x00, 0x40], 0x02, 0x0000);
        let data_line = make_hex_line(&[0xAA], 0x00, 0x0000);
        let eof = make_hex_line(&[], 0x01, 0x0000);
        let hex = format!("{}\n{}\n{}\n", seg_line, data_line, eof);
        let n = load_intel_hex(&hex, &mut rom).unwrap();
        assert_eq!(n, 1);
        assert_eq!(rom[0x400], 0xAA);
    }

    #[test]
    fn load_linear_address() {
        let mut rom = [0u8; 65536];
        let lin_line = make_hex_line(&[0x00, 0x00], 0x04, 0x0000);
        let data_line = make_hex_line(&[0xBB], 0x00, 0x0010);
        let eof = make_hex_line(&[], 0x01, 0x0000);
        let hex = format!("{}\n{}\n{}\n", lin_line, data_line, eof);
        let n = load_intel_hex(&hex, &mut rom).unwrap();
        assert_eq!(n, 1);
        assert_eq!(rom[0x10], 0xBB);
    }

    #[test]
    fn load_32bit_flash_region() {
        let mut flash = vec![0u8; 1024];
        let lin = make_hex_line(&[0x08, 0x00], 0x04, 0x0000);
        let data = make_hex_line(&[0xDE, 0xAD, 0xBE, 0xEF], 0x00, 0x0100);
        let eof = make_hex_line(&[], 0x01, 0x0000);
        let hex = format!("{lin}\n{data}\n{eof}\n");
        let n = load_intel_hex_into_region(&hex, 0x0800_0000, &mut flash).unwrap();
        assert_eq!(n, 4);
        assert_eq!(&flash[0x100..0x104], &[0xDE, 0xAD, 0xBE, 0xEF]);
    }

    #[test]
    fn bad_checksum_rejected() {
        let mut rom = [0u8; 65536];
        let bad = ":0100000042FF".to_string();
        let result = load_intel_hex(&bad, &mut rom);
        assert!(result.is_err());
    }

    #[test]
    fn address_overflow_rejected() {
        let mut rom = [0u8; 65536];
        let lin = make_hex_line(&[0x00, 0x01], 0x04, 0x0000);
        let data = make_hex_line(&[0x42], 0x00, 0x0000);
        let hex = format!("{}\n{}\n", lin, data);
        let result = load_intel_hex(&hex, &mut rom);
        assert_eq!(result, Err(HexError::AddressOverflow(2)));
    }

    #[test]
    fn linear_base_boundary_ok() {
        let mut rom = [0u8; 65536];
        let lin = make_hex_line(&[0x00, 0x00], 0x04, 0x0000);
        let data = make_hex_line(&[0x42, 0x43], 0x00, 0xFFFE);
        let eof = make_hex_line(&[], 0x01, 0x0000);
        let hex = format!("{}\n{}\n{}\n", lin, data, eof);
        let n = load_intel_hex(&hex, &mut rom).unwrap();
        assert_eq!(n, 2);
        assert_eq!(rom[0xFFFE], 0x42);
        assert_eq!(rom[0xFFFF], 0x43);
    }

    #[test]
    fn firmware_image_from_bytes_dispatches_all_formats() {
        assert!(matches!(
            FirmwareImage::from_bytes("ihx", b":00000001FF", 0),
            Ok(FirmwareImage::IntelHex(":00000001FF"))
        ));
        assert!(matches!(
            FirmwareImage::from_bytes("  HEX ", b":00000001FF", 0),
            Ok(FirmwareImage::IntelHex(":00000001FF"))
        ));
        assert!(matches!(
            FirmwareImage::from_bytes("elf", b"\x7fELF", 0),
            Ok(FirmwareImage::Elf(b"\x7fELF"))
        ));
        assert!(matches!(
            FirmwareImage::from_bytes("bin", &[1, 2, 3], 0x0800_0000),
            Ok(FirmwareImage::RawBin {
                data: &[1, 2, 3],
                base_addr: 0x0800_0000
            })
        ));
        assert!(matches!(
            FirmwareImage::from_bytes("esp-flash", &[0xE9, 0x01], 0),
            Ok(FirmwareImage::EspFlashImage(&[0xE9, 0x01]))
        ));
        assert!(FirmwareImage::from_bytes("hex", &[0xFF, 0xFE], 0)
            .unwrap_err()
            .contains("UTF-8"));
        assert!(FirmwareImage::from_bytes("uf2", &[], 0)
            .unwrap_err()
            .contains("uf2"));
    }

    #[test]
    fn from_path_bytes_infers_format_from_extension_magic_and_arch() {
        use crate::arch::{
            ArchFeatures, ArmCmFeatures, ClockMode, McuArch, McuProfile, RuntimeEngine,
        };
        use std::path::Path;

        static ARM: McuProfile = McuProfile {
            id: "test-arm",
            name: "test-arm",
            vendor: "test",
            arch: McuArch::ArmCortexM,
            runtime_engine: RuntimeEngine::RustNative,
            family: "STM32F1",
            description: "test",
            default_clock_hz: 72_000_000,
            clock_mode: ClockMode::T1,
            flash_base: 0x0800_0000,
            ram_base: 0x2000_0000,
            rom_size: 64 * 1024,
            iram_size: 20 * 1024,
            xram_size: 0,
            has_external_bus: false,
            port_count: 3,
            pin_count: 48,
            irq_count: 60,
            supports_wifi: false,
            features: ArchFeatures::ArmCm(ArmCmFeatures {
                has_fpu: false,
                has_dma: false,
                has_ccm_ram: false,
                has_iwdg: false,
                caps: 0,
            }),
            extra_sfrs: &[],
        };
        static RV: McuProfile = McuProfile {
            id: "test-rv",
            arch: McuArch::Riscv32,
            ..ARM
        };

        let p = Path::new("fw.elf");
        assert!(matches!(
            FirmwareImage::from_path_bytes(p, b"\x7FELF...", &ARM, None),
            Ok(FirmwareImage::Elf(_))
        ));
        // 扩展名不是 .elf 但魔数为 ELF 也走 ELF
        assert!(matches!(
            FirmwareImage::from_path_bytes(Path::new("fw.bin"), b"\x7FELF...", &ARM, None),
            Ok(FirmwareImage::Elf(_))
        ));
        // HEX 扩展名需要合法 UTF-8
        assert!(matches!(
            FirmwareImage::from_path_bytes(Path::new("fw.hex"), b":00000001FF", &ARM, None),
            Ok(FirmwareImage::IntelHex(":00000001FF"))
        ));
        assert!(
            FirmwareImage::from_path_bytes(Path::new("fw.ihx"), &[0xFF, 0xFE], &ARM, None)
                .unwrap_err()
                .contains("UTF-8")
        );
        // RISC-V 的 0xE9 镜像头 -> EspFlashImage
        assert!(matches!(
            FirmwareImage::from_path_bytes(Path::new("fw.bin"), &[0xE9, 0x01], &RV, None),
            Ok(FirmwareImage::EspFlashImage(_))
        ));
        // 同样的 0xE9 字节在 ARM 上仍按 RawBin，基址取 profile.flash_base 或显式值
        assert!(matches!(
            FirmwareImage::from_path_bytes(Path::new("fw.bin"), &[0xE9, 0x01], &ARM, None),
            Ok(FirmwareImage::RawBin {
                base_addr: 0x0800_0000,
                ..
            })
        ));
        assert!(matches!(
            FirmwareImage::from_path_bytes(
                Path::new("fw.bin"),
                &[1, 2, 3],
                &ARM,
                Some(0x0800_1000)
            ),
            Ok(FirmwareImage::RawBin {
                base_addr: 0x0800_1000,
                ..
            })
        ));
    }

    #[test]
    fn bad_checksum_does_not_mutate_destination_buffer() {
        let mut rom = [0xAAu8; 65536];
        let mut bad = make_hex_line(&[0x11, 0x22, 0x33], 0x00, 0x0004);
        // Flip the final checksum hex nibble
        let last = bad.pop().unwrap();
        bad.push(if last == '0' { '1' } else { '0' });
        assert_eq!(
            load_intel_hex(&bad, &mut rom),
            Err(HexError::BadChecksum(1))
        );
        assert_eq!(&rom[4..7], &[0xAA, 0xAA, 0xAA]);
    }
}
