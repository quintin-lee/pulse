use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use pulse_core::arch::McuArch;
use serde::{Deserialize, Serialize};

use crate::error::QemuBridgeError;
use crate::sha256::verify_file_sha256;

const DEFAULT_QEMU_TAG: &str = "esp-develop-9.2.2-20260417";
const DEFAULT_QEMU_RELEASE_BASE: &str =
    "https://github.com/espressif/qemu/releases/download/esp-develop-9.2.2-20260417";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QemuRuntimeStatus {
    pub installed: bool,
    pub xtensa_path: Option<String>,
    pub riscv_path: Option<String>,
    pub search_dirs: Vec<String>,
    pub managed_bin_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QemuDownloadManifest {
    pub tag: String,
    pub url: String,
    pub sha256: String,
    pub filename: String,
    pub target_os: String,
    pub target_arch: String,
    pub supported: bool,
    pub release_page: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QemuDownloadProgress {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
    pub message: String,
}

#[derive(Debug, Clone, Default)]
pub struct QemuRuntimeManager {
    app_data_dir: Option<PathBuf>,
    custom_xtensa: Option<PathBuf>,
    custom_riscv: Option<PathBuf>,
}

pub(crate) fn required_machine_for_arch(arch: McuArch) -> Option<&'static str> {
    match arch {
        McuArch::Xtensa => Some("esp32"),
        McuArch::Riscv32 => Some("esp32c3"),
        _ => None,
    }
}

pub(crate) fn output_supports_machine(stdout: &str, machine: &str) -> bool {
    stdout
        .lines()
        .any(|line| line.split_whitespace().next() == Some(machine))
}

fn probe_supports_machine(path: &Path, machine: &'static str) -> bool {
    type CacheKey = (PathBuf, &'static str);
    type CacheVal = (u64, Option<SystemTime>, bool);
    static CACHE: OnceLock<Mutex<HashMap<CacheKey, CacheVal>>> = OnceLock::new();

    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(_) => return false,
    };
    let len = meta.len();
    let modified = meta.modified().ok();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (path.to_path_buf(), machine);

    if let Ok(guard) = cache.lock() {
        if let Some(&(c_len, c_mod, supported)) = guard.get(&key) {
            if c_len == len && c_mod == modified {
                return supported;
            }
        }
    }

    let supported = Command::new(path)
        .args(["-machine", "help"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map(|out| {
            out.status.success()
                && output_supports_machine(&String::from_utf8_lossy(&out.stdout), machine)
        })
        .unwrap_or(false);

    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, (len, modified, supported));
    }
    supported
}

impl QemuRuntimeManager {
    pub fn new(app_data_dir: Option<PathBuf>) -> Self {
        Self {
            app_data_dir,
            custom_xtensa: None,
            custom_riscv: None,
        }
    }

    pub fn set_app_data_dir(&mut self, dir: PathBuf) {
        self.app_data_dir = Some(dir);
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
        let arch = if name.contains("riscv") {
            McuArch::Riscv32
        } else {
            McuArch::Xtensa
        };
        if let Some(machine) = required_machine_for_arch(arch) {
            if !probe_supports_machine(&path, machine) {
                return Err(QemuBridgeError::QemuNotInstalled(format!(
                    "指定的 QEMU ({}) 不支持 {machine} 机型，请使用 Espressif 定制版 QEMU",
                    path.display()
                )));
            }
        }
        if arch == McuArch::Riscv32 {
            self.custom_riscv = Some(path);
        } else {
            self.custom_xtensa = Some(path);
        }
        Ok(())
    }

    pub fn runtime_root_dir(&self) -> Option<PathBuf> {
        self.app_data_dir
            .as_ref()
            .map(|d| d.join("runtimes").join("qemu"))
    }

    pub fn runtime_bin_dir(&self) -> Option<PathBuf> {
        self.runtime_root_dir().map(|d| d.join("bin"))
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

        let machine = required_machine_for_arch(arch)?;

        if let Some(p) = custom.filter(|p| p.is_file() && probe_supports_machine(p, machine)) {
            return Some(p.clone());
        }
        if let Ok(env_path) = std::env::var(env_key) {
            let p = PathBuf::from(env_path);
            if p.is_file() && probe_supports_machine(&p, machine) {
                return Some(p);
            }
        }
        if let Some(bin_dir) = self.runtime_bin_dir() {
            for name in exe_names {
                let candidate = bin_dir.join(name);
                if candidate.is_file() && probe_supports_machine(&candidate, machine) {
                    return Some(candidate);
                }
            }
        }
        if let Ok(path_var) = std::env::var("PATH") {
            for dir in std::env::split_paths(&path_var) {
                for name in exe_names {
                    let candidate = dir.join(name);
                    if candidate.is_file() && probe_supports_machine(&candidate, machine) {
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
        let managed_bin_dir = self
            .runtime_bin_dir()
            .map(|d| d.to_string_lossy().into_owned());
        QemuRuntimeStatus {
            installed: xtensa_path.is_some() || riscv_path.is_some(),
            xtensa_path,
            riscv_path,
            search_dirs,
            managed_bin_dir,
        }
    }

    /// 返回当前 OS/CPU 架构对应的官方 Espressif QEMU 预编译包清单（默认 Xtensa）
    pub fn recommended_manifest() -> QemuDownloadManifest {
        Self::recommended_manifest_for_arch(McuArch::Xtensa)
    }

    /// 返回指定目标架构在当前 OS/CPU 上的官方 Espressif QEMU 预编译包清单
    pub fn recommended_manifest_for_arch(arch: McuArch) -> QemuDownloadManifest {
        let os = std::env::consts::OS;
        let cpu = std::env::consts::ARCH;
        let prefix = match arch {
            McuArch::Riscv32 => "qemu-riscv32-softmmu",
            _ => "qemu-xtensa-softmmu",
        };
        let suffix = match (os, cpu) {
            ("linux", "x86_64") => Some("x86_64-linux-gnu.tar.xz"),
            ("linux", "aarch64") => Some("aarch64-linux-gnu.tar.xz"),
            ("macos", "aarch64") => Some("aarch64-apple-darwin.tar.xz"),
            ("macos", "x86_64") => Some("x86_64-apple-darwin.tar.xz"),
            ("windows", "x86_64") => Some("x86_64-w64-mingw32.tar.xz"),
            _ => None,
        };
        let release_page =
            format!("https://github.com/espressif/qemu/releases/tag/{DEFAULT_QEMU_TAG}");
        match suffix {
            Some(suf) => {
                let filename = format!("{prefix}-esp_develop_9.2.2_20260417-{suf}");
                QemuDownloadManifest {
                    tag: DEFAULT_QEMU_TAG.to_string(),
                    url: format!("{DEFAULT_QEMU_RELEASE_BASE}/{filename}"),
                    sha256: String::new(),
                    filename,
                    target_os: os.to_string(),
                    target_arch: cpu.to_string(),
                    supported: true,
                    release_page,
                }
            }
            None => QemuDownloadManifest {
                tag: DEFAULT_QEMU_TAG.to_string(),
                url: String::new(),
                sha256: String::new(),
                filename: String::new(),
                target_os: os.to_string(),
                target_arch: cpu.to_string(),
                supported: false,
                release_page,
            },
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

    /// 校验 tar 归档条目路径安全性，防止绝对路径或 `..` 路径穿越
    pub fn validate_archive_member_paths<'a>(
        members: impl IntoIterator<Item = &'a str>,
    ) -> Result<(), QemuBridgeError> {
        for raw in members {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.starts_with('/') || trimmed.starts_with('\\') {
                return Err(QemuBridgeError::Io(format!(
                    "QEMU 归档包含不安全的绝对路径: {trimmed}"
                )));
            }
            let p = Path::new(trimmed);
            for comp in p.components() {
                if matches!(comp, Component::ParentDir | Component::Prefix(_)) {
                    return Err(QemuBridgeError::Io(format!(
                        "QEMU 归档包含不安全的越界路径: {trimmed}"
                    )));
                }
            }
        }
        Ok(())
    }

    /// 使用系统 `tar` 安全校验并解压安装 QEMU 归档至 `runtimes/qemu` 目录
    pub fn extract_and_install_archive(
        archive_path: &Path,
        runtime_root: &Path,
    ) -> Result<PathBuf, QemuBridgeError> {
        let list_out = Command::new("tar")
            .args(["-tf"])
            .arg(archive_path)
            .output()
            .map_err(|e| QemuBridgeError::Io(format!("调用 tar 校验归档失败: {e}")))?;
        if !list_out.status.success() {
            let stderr = String::from_utf8_lossy(&list_out.stderr);
            return Err(QemuBridgeError::Io(format!(
                "tar 读取归档清单失败: {}",
                stderr.trim()
            )));
        }
        let listing = String::from_utf8_lossy(&list_out.stdout);
        Self::validate_archive_member_paths(listing.lines())?;

        let staging = runtime_root.join(format!(".staging-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&staging);
        std::fs::create_dir_all(&staging)
            .map_err(|e| QemuBridgeError::Io(format!("创建解压临时目录失败: {e}")))?;
        let _staging_guard = StagingGuard(staging.clone());

        let extract_res = Command::new("tar")
            .args(["-xf"])
            .arg(archive_path)
            .arg("-C")
            .arg(&staging)
            .output();
        match extract_res {
            Ok(out) if out.status.success() => {}
            Ok(out) => {
                return Err(QemuBridgeError::Io(format!(
                    "tar 解压 QEMU 归档失败: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                )));
            }
            Err(e) => {
                return Err(QemuBridgeError::Io(format!("调用 tar 解压失败: {e}")));
            }
        }

        validate_staging_symlinks(&staging, &staging)?;

        let found_bin = find_qemu_binary_recursive(&staging).ok_or_else(|| {
            QemuBridgeError::Io(
                "解压完成但未在归档中找到 qemu-system-xtensa 或 qemu-system-riscv32 可执行文件"
                    .into(),
            )
        })?;
        let src_bin_dir = found_bin.parent().unwrap_or(&staging).to_path_buf();
        let src_pkg_root = src_bin_dir
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| n.eq_ignore_ascii_case("bin"))
            .and_then(|_| src_bin_dir.parent())
            .unwrap_or(&src_bin_dir)
            .to_path_buf();

        // 合并安装而非清空目录，使 qemu-system-xtensa 与 qemu-system-riscv32 可共存
        let dst_bin_dir = runtime_root.join("bin");
        std::fs::create_dir_all(&dst_bin_dir)
            .map_err(|e| QemuBridgeError::Io(format!("创建 QEMU bin 目录失败: {e}")))?;
        copy_dir_contents(&src_bin_dir, &dst_bin_dir)?;

        // 同步合并同级 lib / share / libexec（Espressif QEMU 动态库与 firmware rom）
        for sub in ["lib", "libexec", "share"] {
            let s = src_pkg_root.join(sub);
            if s.is_dir() {
                let d = runtime_root.join(sub);
                std::fs::create_dir_all(&d)
                    .map_err(|e| QemuBridgeError::Io(format!("创建 {sub} 目录失败: {e}")))?;
                copy_dir_contents(&s, &d)?;
            }
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for name in ["qemu-system-xtensa", "qemu-system-riscv32"] {
                let exe = dst_bin_dir.join(name);
                if exe.is_file() {
                    if let Ok(meta) = std::fs::metadata(&exe) {
                        let mut perms = meta.permissions();
                        perms.set_mode(perms.mode() | 0o755);
                        let _ = std::fs::set_permissions(&exe, perms);
                    }
                }
            }
        }

        Ok(dst_bin_dir)
    }

    /// 下载并安装 QEMU 运行时（使用系统 `curl` + `tar`，零额外 Rust 依赖，支持取消与进度回调）
    pub fn download_and_install(
        &self,
        manifest: &QemuDownloadManifest,
        cancel_flag: &AtomicBool,
        mut on_progress: impl FnMut(QemuDownloadProgress),
    ) -> Result<QemuRuntimeStatus, QemuBridgeError> {
        if !manifest.supported || manifest.url.is_empty() {
            return Err(QemuBridgeError::Io(format!(
                "当前平台 ({}/{}) 暂无内置 QEMU 预编译包，请从 Release 页手动下载后指定路径",
                manifest.target_os, manifest.target_arch
            )));
        }
        Self::validate_download_url(&manifest.url)?;
        let runtime_root = self
            .runtime_root_dir()
            .ok_or_else(|| QemuBridgeError::Io("未能确定应用数据目录".into()))?;
        let dl_dir = runtime_root.join("downloads");
        std::fs::create_dir_all(&dl_dir)
            .map_err(|e| QemuBridgeError::Io(format!("创建下载目录失败: {e}")))?;

        let filename = if manifest.filename.trim().is_empty() {
            "qemu-runtime.tar.xz".to_string()
        } else {
            Path::new(&manifest.filename)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("qemu-runtime.tar.xz")
                .to_string()
        };
        let tmp_archive = dl_dir.join(format!("{filename}.part"));
        let _ = std::fs::remove_file(&tmp_archive);

        on_progress(QemuDownloadProgress {
            stage: "preparing".into(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: None,
            message: "正在查询远端文件信息…".into(),
        });

        let expected_sha = if manifest.sha256.trim().len() == 64 {
            Some(manifest.sha256.trim().to_ascii_lowercase())
        } else {
            fetch_github_release_asset_sha256(&manifest.tag, &filename)
        };
        let total_bytes = probe_content_length(&manifest.url);

        let mut child = Command::new("curl")
            .args([
                "-fsSL",
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "--retry",
                "2",
                "--connect-timeout",
                "15",
                "-o",
            ])
            .arg(&tmp_archive)
            .arg(&manifest.url)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                QemuBridgeError::Io(format!("启动 curl 下载失败（请确认已安装 curl）: {e}"))
            })?;

        loop {
            if cancel_flag.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&tmp_archive);
                return Err(QemuBridgeError::Io("已取消 QEMU 运行时下载".into()));
            }
            let downloaded = std::fs::metadata(&tmp_archive)
                .map(|m| m.len())
                .unwrap_or(0);
            let percent = total_bytes
                .filter(|&t| t > 0)
                .map(|t| ((downloaded.saturating_mul(100)) / t).min(99) as u8);
            on_progress(QemuDownloadProgress {
                stage: "downloading".into(),
                downloaded_bytes: downloaded,
                total_bytes,
                percent,
                message: format!(
                    "正在下载 {filename} ({:.1} MB{})",
                    downloaded as f64 / (1024.0 * 1024.0),
                    total_bytes
                        .map(|t| format!(" / {:.1} MB", t as f64 / (1024.0 * 1024.0)))
                        .unwrap_or_default()
                ),
            });

            match child.try_wait() {
                Ok(Some(status)) => {
                    if !status.success() {
                        let mut err_text = String::new();
                        if let Some(mut se) = child.stderr.take() {
                            use std::io::Read;
                            let _ = se.read_to_string(&mut err_text);
                        }
                        let _ = std::fs::remove_file(&tmp_archive);
                        return Err(QemuBridgeError::Io(format!(
                            "下载 QEMU 失败: {}",
                            err_text.trim()
                        )));
                    }
                    break;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(200)),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(&tmp_archive);
                    return Err(QemuBridgeError::Io(format!("监控下载进程失败: {e}")));
                }
            }
        }

        let final_bytes = std::fs::metadata(&tmp_archive)
            .map(|m| m.len())
            .unwrap_or(0);
        on_progress(QemuDownloadProgress {
            stage: "verifying".into(),
            downloaded_bytes: final_bytes,
            total_bytes: Some(final_bytes),
            percent: Some(99),
            message: "正在校验归档 SHA-256…".into(),
        });

        let digest_note = if let Some(expected) = expected_sha {
            Self::verify_and_stage_archive(&tmp_archive, &expected)?;
            format!("SHA-256 已通过校验 ({}…)", &expected[..12])
        } else {
            let _ = std::fs::remove_file(&tmp_archive);
            return Err(QemuBridgeError::Io(
                "未能获取官方 SHA-256 校验值，已拒绝安装未校验的 QEMU 归档（请手动下载后指定本地路径）"
                    .into(),
            ));
        };

        on_progress(QemuDownloadProgress {
            stage: "extracting".into(),
            downloaded_bytes: final_bytes,
            total_bytes: Some(final_bytes),
            percent: Some(99),
            message: format!("{digest_note}，正在安全解压安装…"),
        });

        let install_res = Self::extract_and_install_archive(&tmp_archive, &runtime_root);
        let _ = std::fs::remove_file(&tmp_archive);
        install_res?;

        let status = self.status();
        on_progress(QemuDownloadProgress {
            stage: "done".into(),
            downloaded_bytes: final_bytes,
            total_bytes: Some(final_bytes),
            percent: Some(100),
            message: "QEMU 运行时安装完成".into(),
        });
        Ok(status)
    }
}

struct StagingGuard(PathBuf);

impl Drop for StagingGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(crate) fn validate_staging_symlinks(root: &Path, dir: &Path) -> Result<(), QemuBridgeError> {
    let canon_root = std::fs::canonicalize(root)
        .map_err(|e| QemuBridgeError::Io(format!("规范化解压目录失败: {e}")))?;
    let entries = std::fs::read_dir(dir)
        .map_err(|e| QemuBridgeError::Io(format!("读取解压目录失败: {e}")))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|e| QemuBridgeError::Io(format!("读取元数据失败: {e}")))?;
        if meta.file_type().is_symlink() {
            let target = std::fs::read_link(&path)
                .map_err(|e| QemuBridgeError::Io(format!("读取符号链接失败: {e}")))?;
            if target.is_absolute() {
                return Err(QemuBridgeError::Io(format!(
                    "QEMU 归档包含绝对路径符号链接: {}",
                    target.display()
                )));
            }
            let parent = path.parent().unwrap_or(root);
            let joined = parent.join(&target);
            // Lexical normalize to catch escaping symlinks even if target doesn't exist yet
            let mut normalized = PathBuf::new();
            for comp in joined.components() {
                match comp {
                    Component::ParentDir => {
                        normalized.pop();
                    }
                    Component::CurDir => {}
                    other => normalized.push(other.as_os_str()),
                }
            }
            let resolved = std::fs::canonicalize(&joined).unwrap_or(normalized);
            if !resolved.starts_with(&canon_root) {
                return Err(QemuBridgeError::Io(format!(
                    "QEMU 归档包含越界符号链接: {} -> {}",
                    path.display(),
                    target.display()
                )));
            }
        } else if meta.is_dir() {
            validate_staging_symlinks(root, &path)?;
        }
    }
    Ok(())
}

fn find_qemu_binary_recursive(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            let name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            if name == "qemu-system-xtensa"
                || name == "qemu-system-xtensa.exe"
                || name == "qemu-system-riscv32"
                || name == "qemu-system-riscv32.exe"
            {
                return Some(p);
            }
        } else if p.is_dir() {
            if let Some(found) = find_qemu_binary_recursive(&p) {
                return Some(found);
            }
        }
    }
    None
}

fn copy_dir_contents(src: &Path, dst: &Path) -> Result<(), QemuBridgeError> {
    let entries = std::fs::read_dir(src)
        .map_err(|e| QemuBridgeError::Io(format!("读取目录 {} 失败: {e}", src.display())))?;
    for entry in entries.flatten() {
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let meta = std::fs::symlink_metadata(&from)
            .map_err(|e| QemuBridgeError::Io(format!("读取元数据失败: {e}")))?;
        if meta.file_type().is_symlink() {
            #[cfg(unix)]
            {
                let target = std::fs::read_link(&from)
                    .map_err(|e| QemuBridgeError::Io(format!("读取符号链接失败: {e}")))?;
                let _ = std::fs::remove_file(&to);
                std::os::unix::fs::symlink(target, &to)
                    .map_err(|e| QemuBridgeError::Io(format!("创建符号链接失败: {e}")))?;
            }
        } else if meta.is_dir() {
            std::fs::create_dir_all(&to)
                .map_err(|e| QemuBridgeError::Io(format!("创建子目录失败: {e}")))?;
            copy_dir_contents(&from, &to)?;
        } else {
            std::fs::copy(&from, &to)
                .map_err(|e| QemuBridgeError::Io(format!("复制文件失败: {e}")))?;
        }
    }
    Ok(())
}

fn probe_content_length(url: &str) -> Option<u64> {
    let out = Command::new("curl")
        .args([
            "-fsSLI",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-time",
            "8",
            url,
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut len = None;
    for line in text.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                if let Ok(n) = v.trim().parse::<u64>() {
                    if n > 0 {
                        len = Some(n);
                    }
                }
            }
        }
    }
    len
}

fn fetch_github_release_asset_sha256(tag: &str, filename: &str) -> Option<String> {
    let api_url = format!("https://api.github.com/repos/espressif/qemu/releases/tags/{tag}");
    let out = Command::new("curl")
        .args([
            "-fsSL",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-time",
            "8",
            "-H",
            "Accept: application/vnd.github+json",
            "-H",
            "User-Agent: pulse-sim",
            &api_url,
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    let assets = json.get("assets")?.as_array()?;
    for asset in assets {
        if asset.get("name").and_then(|n| n.as_str()) == Some(filename) {
            if let Some(digest) = asset.get("digest").and_then(|d| d.as_str()) {
                let hex = digest.strip_prefix("sha256:").unwrap_or(digest).trim();
                if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Some(hex.to_ascii_lowercase());
                }
            }
        }
    }
    None
}
