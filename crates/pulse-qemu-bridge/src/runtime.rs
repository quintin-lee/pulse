use std::path::{Path, PathBuf};

use pulse_core::arch::McuArch;
use serde::{Deserialize, Serialize};

use crate::error::QemuBridgeError;
use crate::sha256::verify_file_sha256;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QemuRuntimeStatus {
    pub installed: bool,
    pub xtensa_path: Option<String>,
    pub riscv_path: Option<String>,
    pub search_dirs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QemuDownloadManifest {
    pub tag: String,
    pub url: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Default)]
pub struct QemuRuntimeManager {
    app_data_dir: Option<PathBuf>,
    custom_xtensa: Option<PathBuf>,
    custom_riscv: Option<PathBuf>,
}

impl QemuRuntimeManager {
    pub fn new(app_data_dir: Option<PathBuf>) -> Self {
        Self {
            app_data_dir,
            custom_xtensa: None,
            custom_riscv: None,
        }
    }

    pub fn set_custom_binary(&mut self, path: PathBuf) -> Result<(), QemuBridgeError> {
        if !path.is_file() {
            return Err(QemuBridgeError::QemuNotInstalled(format!(
                "指定的 QEMU 可执行文件不存在: {}",
                path.display()
            )));
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if name.contains("riscv") {
            self.custom_riscv = Some(path);
        } else {
            self.custom_xtensa = Some(path);
        }
        Ok(())
    }

    pub fn runtime_bin_dir(&self) -> Option<PathBuf> {
        self.app_data_dir
            .as_ref()
            .map(|d| d.join("runtimes").join("qemu").join("bin"))
    }

    pub fn find_binary(&self, arch: McuArch) -> Option<PathBuf> {
        let (exe_names, custom, env_key) = match arch {
            McuArch::Xtensa => (
                &["qemu-system-xtensa", "qemu-system-xtensa.exe"][..],
                self.custom_xtensa.as_ref(),
                "PULSE_QEMU_XTENSA",
            ),
            McuArch::Riscv32 => (
                &["qemu-system-riscv32", "qemu-system-riscv32.exe"][..],
                self.custom_riscv.as_ref(),
                "PULSE_QEMU_RISCV32",
            ),
            _ => return None,
        };

        if let Some(p) = custom.filter(|p| p.is_file()) {
            return Some(p.clone());
        }
        if let Ok(env_path) = std::env::var(env_key) {
            let p = PathBuf::from(env_path);
            if p.is_file() {
                return Some(p);
            }
        }
        if let Some(bin_dir) = self.runtime_bin_dir() {
            for name in exe_names {
                let candidate = bin_dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        if let Ok(path_var) = std::env::var("PATH") {
            for dir in std::env::split_paths(&path_var) {
                for name in exe_names {
                    let candidate = dir.join(name);
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }
        None
    }

    pub fn status(&self) -> QemuRuntimeStatus {
        let xtensa_path = self
            .find_binary(McuArch::Xtensa)
            .map(|p| p.to_string_lossy().into_owned());
        let riscv_path = self
            .find_binary(McuArch::Riscv32)
            .map(|p| p.to_string_lossy().into_owned());
        let mut search_dirs = Vec::new();
        if let Some(dir) = self.runtime_bin_dir() {
            search_dirs.push(dir.to_string_lossy().into_owned());
        }
        if let Ok(path_var) = std::env::var("PATH") {
            for dir in std::env::split_paths(&path_var).take(6) {
                search_dirs.push(dir.to_string_lossy().into_owned());
            }
        }
        QemuRuntimeStatus {
            installed: xtensa_path.is_some() || riscv_path.is_some(),
            xtensa_path,
            riscv_path,
            search_dirs,
        }
    }

    pub fn validate_download_url(url: &str) -> Result<(), QemuBridgeError> {
        if !url.starts_with("https://") {
            return Err(QemuBridgeError::Io(
                "QEMU 运行时下载 URL 必须使用 HTTPS".to_string(),
            ));
        }
        Ok(())
    }

    /// 校验归档 SHA-256，不匹配时立刻删除临时文件并返回错误
    pub fn verify_and_stage_archive(
        tmp_archive: &Path,
        expected_sha256: &str,
    ) -> Result<(), QemuBridgeError> {
        let ok = verify_file_sha256(tmp_archive, expected_sha256)?;
        if !ok {
            let _ = std::fs::remove_file(tmp_archive);
            return Err(QemuBridgeError::Io(
                "QEMU 下载包 SHA-256 校验失败，已删除临时文件".to_string(),
            ));
        }
        Ok(())
    }
}
