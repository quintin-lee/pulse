use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use pulse_core::arch::McuArch;
use pulse_debug::elf::ElfImage;
use serde::Deserialize;

use crate::error::QemuBridgeError;

const DEFAULT_BOOTLOADER_OFFSET: usize = 0x1000;
const DEFAULT_PART_TABLE_OFFSET: usize = 0x8000;
const DEFAULT_APP_OFFSET: usize = 0x10000;
const EFUSE_SIZE_BYTES: usize = 1024;

#[derive(Debug, Clone)]
pub enum FlashPrepared {
    SpiFlashImage {
        flash_bin: Vec<u8>,
        elf_bytes: Option<Vec<u8>>,
        entry_pc: Option<u32>,
    },
}

#[derive(Debug, Deserialize)]
struct FlasherArgs {
    #[serde(default)]
    flash_files: BTreeMap<String, String>,
}

pub struct FlashImageBuilder;

impl FlashImageBuilder {
    pub fn build_from_bytes(
        expected_arch: McuArch,
        chip_flash_bytes: usize,
        format_hint: &str,
        bytes: &[u8],
    ) -> Result<FlashPrepared, QemuBridgeError> {
        let flash_size = chip_flash_bytes.max(4 * 1024 * 1024);
        let fmt = format_hint.trim().to_ascii_lowercase();
        match fmt.as_str() {
            "esp-flash" => {
                if bytes.is_empty() || bytes.len() > flash_size {
                    return Err(QemuBridgeError::InvalidFirmwareFormat(format!(
                        "esp-flash 镜像大小非法: {} B (芯片上限 {} B)",
                        bytes.len(),
                        flash_size
                    )));
                }
                let mut flash_bin = vec![0xFFu8; flash_size];
                flash_bin[..bytes.len()].copy_from_slice(bytes);
                Ok(FlashPrepared::SpiFlashImage {
                    flash_bin,
                    elf_bytes: None,
                    entry_pc: None,
                })
            }
            "elf" => {
                let img = ElfImage::parse(bytes).map_err(|e| {
                    QemuBridgeError::InvalidFirmwareFormat(format!("ELF 解析失败: {e}"))
                })?;
                img.machine.validate_for(expected_arch).map_err(|_| {
                    QemuBridgeError::InvalidFirmwareFormat(format!(
                        "固件架构与当前 MCU ({}) 不匹配，检测到 {}",
                        expected_arch.as_str(),
                        img.machine.as_str()
                    ))
                })?;
                let mut flash_bin = vec![0xFFu8; flash_size];
                Self::write_default_partition_table(&mut flash_bin);
                Self::write_stub_bootloader(&mut flash_bin, img.entry);
                Ok(FlashPrepared::SpiFlashImage {
                    flash_bin,
                    elf_bytes: Some(bytes.to_vec()),
                    entry_pc: Some(img.entry),
                })
            }
            "bin" => {
                if bytes.is_empty() || DEFAULT_APP_OFFSET + bytes.len() > flash_size {
                    return Err(QemuBridgeError::InvalidFirmwareFormat(format!(
                        "app.bin 大小超出 Flash 上限: {} B",
                        bytes.len()
                    )));
                }
                let mut flash_bin = vec![0xFFu8; flash_size];
                Self::write_default_partition_table(&mut flash_bin);
                Self::write_stub_bootloader(&mut flash_bin, 0);
                flash_bin[DEFAULT_APP_OFFSET..DEFAULT_APP_OFFSET + bytes.len()]
                    .copy_from_slice(bytes);
                Ok(FlashPrepared::SpiFlashImage {
                    flash_bin,
                    elf_bytes: None,
                    entry_pc: None,
                })
            }
            other => Err(QemuBridgeError::InvalidFirmwareFormat(format!(
                "QEMU 仅支持 elf / bin / esp-flash 固件格式，收到: {other}"
            ))),
        }
    }

    pub fn build_from_flasher_args(
        flasher_args_path: &Path,
        chip_flash_bytes: usize,
    ) -> Result<Vec<u8>, QemuBridgeError> {
        let base_dir = flasher_args_path.parent().ok_or_else(|| {
            QemuBridgeError::InvalidFirmwareFormat("flasher_args.json 缺少父目录".to_string())
        })?;
        let raw = std::fs::read_to_string(flasher_args_path)?;
        let parsed: FlasherArgs = serde_json::from_str(&raw).map_err(|e| {
            QemuBridgeError::InvalidFirmwareFormat(format!("flasher_args.json 解析失败: {e}"))
        })?;
        if parsed.flash_files.is_empty() {
            return Err(QemuBridgeError::InvalidFirmwareFormat(
                "flasher_args.json 未包含任何 flash_files".to_string(),
            ));
        }

        let flash_size = chip_flash_bytes.max(4 * 1024 * 1024);
        let mut flash_bin = vec![0xFFu8; flash_size];

        for (offset_hex, rel_path) in parsed.flash_files {
            let offset = parse_hex_offset(&offset_hex)?;
            let safe_path = resolve_safe_child(base_dir, &rel_path)?;
            let chunk = std::fs::read(&safe_path)?;
            let end = offset.checked_add(chunk.len()).ok_or_else(|| {
                QemuBridgeError::InvalidFirmwareFormat("flash 偏移溢出".to_string())
            })?;
            if end > flash_bin.len() {
                return Err(QemuBridgeError::InvalidFirmwareFormat(format!(
                    "分段 {rel_path} @ {offset_hex} 超出 Flash 上限"
                )));
            }
            flash_bin[offset..end].copy_from_slice(&chunk);
        }
        Ok(flash_bin)
    }

    pub fn write_blank_efuse(path: &Path) -> Result<(), QemuBridgeError> {
        std::fs::write(path, [0u8; EFUSE_SIZE_BYTES])?;
        Ok(())
    }

    /// 写入标准 ESP-IDF 极简分区表（factory app 起始 0x10000，末尾 0xEBEB 终止项）
    fn write_default_partition_table(flash_bin: &mut [u8]) {
        if flash_bin.len() < DEFAULT_PART_TABLE_OFFSET + 64 {
            return;
        }
        let mut entry = [0u8; 32];
        entry[0] = 0xAA;
        entry[1] = 0x50;
        entry[2] = 0x00; // type: app
        entry[3] = 0x00; // subtype: factory
        entry[4..8].copy_from_slice(&(DEFAULT_APP_OFFSET as u32).to_le_bytes());
        let app_size = (flash_bin.len() - DEFAULT_APP_OFFSET) as u32;
        entry[8..12].copy_from_slice(&app_size.to_le_bytes());
        entry[12..19].copy_from_slice(b"factory");
        flash_bin[DEFAULT_PART_TABLE_OFFSET..DEFAULT_PART_TABLE_OFFSET + 32]
            .copy_from_slice(&entry);

        let end = &mut flash_bin[DEFAULT_PART_TABLE_OFFSET + 32..DEFAULT_PART_TABLE_OFFSET + 64];
        end.fill(0xFF);
        end[0] = 0xEB;
        end[1] = 0xEB;
    }

    fn write_stub_bootloader(flash_bin: &mut [u8], entry: u32) {
        if flash_bin.len() < DEFAULT_BOOTLOADER_OFFSET + 24 {
            return;
        }
        // ESP image magic (0xE9), 0 segments marker header for metadata identification
        let hdr = &mut flash_bin[DEFAULT_BOOTLOADER_OFFSET..DEFAULT_BOOTLOADER_OFFSET + 24];
        hdr.fill(0);
        hdr[0] = 0xE9;
        hdr[1] = 0x00;
        hdr[4..8].copy_from_slice(&entry.to_le_bytes());
    }
}

fn parse_hex_offset(s: &str) -> Result<usize, QemuBridgeError> {
    let trimmed = s.trim();
    let hex = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);
    usize::from_str_radix(hex, 16)
        .map_err(|_| QemuBridgeError::InvalidFirmwareFormat(format!("无效 Flash 偏移: {trimmed}")))
}

fn resolve_safe_child(base_dir: &Path, rel: &str) -> Result<PathBuf, QemuBridgeError> {
    let p = Path::new(rel);
    if p.is_absolute() {
        return Err(QemuBridgeError::InvalidFirmwareFormat(format!(
            "不允许绝对路径分段: {rel}"
        )));
    }
    for comp in p.components() {
        if matches!(
            comp,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(QemuBridgeError::InvalidFirmwareFormat(format!(
                "不允许路径穿越分段: {rel}"
            )));
        }
    }
    Ok(base_dir.join(p))
}
