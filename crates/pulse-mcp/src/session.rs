//! 多会话仿真管理器与工作区路径穿越防护。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use pulse_sim::display::SpiTftBinding;
use pulse_sim::rtt::RttMonitor;
use pulse_sim::{FirmwareImage, McuProfile, RuntimeEngine, Simulator};

pub const MAX_SESSIONS: usize = 16;

pub struct McpSession {
    pub sim: Simulator,
    pub profile: &'static McuProfile,
    pub uart_tx: Vec<u8>,
    pub semihost_out: Vec<u8>,
    pub rtt_out: Vec<u8>,
    pub rtt_mon: Option<RttMonitor>,
    pub tft_dims: Option<(u16, u16)>,
}

pub struct CreateSessionParams<'a> {
    pub mcu_id: &'a str,
    pub fw_path: &'a Path,
    pub base_addr: Option<u32>,
    pub semihosting: bool,
    pub rtt: bool,
    pub tft_spec: Option<&'a str>,
    pub plugins: &'a [String],
}

pub struct SessionManager {
    workspace_root: PathBuf,
    allow_any_path: bool,
    next_id: u64,
    sessions: BTreeMap<String, McpSession>,
}

impl SessionManager {
    pub fn new(workspace_root: PathBuf, allow_any_path: bool) -> Self {
        let canonical = fs::canonicalize(&workspace_root).unwrap_or(workspace_root);
        Self {
            workspace_root: canonical,
            allow_any_path,
            next_id: 1,
            sessions: BTreeMap::new(),
        }
    }

    /// 规范化并校验路径不超过允许的工作区边界（防 `..` 与符号链接逃逸）
    pub fn resolve_path(&self, raw: &str, must_exist: bool) -> Result<PathBuf, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("Path cannot be empty".into());
        }
        let candidate = {
            let p = PathBuf::from(trimmed);
            if p.is_absolute() {
                p
            } else {
                self.workspace_root.join(p)
            }
        };

        let resolved = if must_exist {
            fs::canonicalize(&candidate)
                .map_err(|e| format!("Cannot resolve path '{}': {e}", candidate.display()))?
        } else {
            let mut normalized = PathBuf::new();
            for comp in candidate.components() {
                match comp {
                    Component::ParentDir => {
                        normalized.pop();
                    }
                    Component::CurDir => {}
                    other => normalized.push(other),
                }
            }
            if let Some(parent) = normalized.parent() {
                if let Ok(canon_parent) = fs::canonicalize(parent) {
                    if let Some(name) = normalized.file_name() {
                        canon_parent.join(name)
                    } else {
                        canon_parent
                    }
                } else {
                    normalized
                }
            } else {
                normalized
            }
        };

        if !self.allow_any_path && !resolved.starts_with(&self.workspace_root) {
            return Err(format!(
                "Access denied: path '{}' is outside workspace root '{}'",
                resolved.display(),
                self.workspace_root.display()
            ));
        }
        Ok(resolved)
    }

    pub fn create_session(
        &mut self,
        params: CreateSessionParams<'_>,
    ) -> Result<(String, usize), String> {
        let CreateSessionParams {
            mcu_id,
            fw_path,
            base_addr,
            semihosting,
            rtt,
            tft_spec,
            plugins,
        } = params;
        if self.sessions.len() >= MAX_SESSIONS {
            return Err(format!(
                "Maximum concurrent sessions reached ({MAX_SESSIONS})"
            ));
        }
        let profile = pulse_sim::find_mcu_profile(mcu_id)
            .ok_or_else(|| format!("Unknown MCU model: {mcu_id}"))?;
        if profile.runtime_engine == RuntimeEngine::Qemu {
            return Err(format!(
                "Model '{}' requires QEMU desktop runtime and is not supported in pulse-mcp",
                profile.id
            ));
        }

        let mut sim = Simulator::try_with_profile(profile)?;
        for raw_plugin in plugins {
            let (p_str, spec) = split_plugin_spec(raw_plugin);
            let p_path = self.resolve_path(p_str, true)?;
            if p_path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("json"))
            {
                let text = fs::read_to_string(&p_path)
                    .map_err(|e| format!("Failed reading plugin {}: {e}", p_path.display()))?;
                sim.load_declarative_plugin(&text)?;
            } else {
                let p_lossy = p_path.to_string_lossy().into_owned();
                sim.load_native_plugin(&p_lossy, spec)?;
            }
        }

        let mut tft_dims = None;
        if let Some(ctrl_name) = tft_spec {
            let binding = SpiTftBinding::default_for(ctrl_name, profile.arch)?;
            tft_dims = Some((binding.display.width(), binding.display.height()));
            sim.attach_tft(binding);
        }

        let bytes = fs::read(fw_path)
            .map_err(|e| format!("Failed reading firmware {}: {e}", fw_path.display()))?;
        let image = FirmwareImage::from_path_bytes(fw_path, &bytes, profile, base_addr)?;
        let loaded = sim
            .load_firmware(image)
            .map_err(|e| format!("Failed loading firmware: {e}"))?;

        if semihosting {
            sim.set_semihosting(true);
        }
        let rtt_mon = if rtt {
            let sym_addr = sim
                .debug_map()
                .globals
                .iter()
                .find(|g| g.name == "_SEGGER_RTT")
                .map(|g| g.addr);
            Some(match sym_addr {
                Some(addr) => RttMonitor::at_address(addr),
                None => RttMonitor::new(profile.ram_base, profile.iram_size as u32),
            })
        } else {
            None
        };

        let id = format!("s{}", self.next_id);
        self.next_id += 1;
        self.sessions.insert(
            id.clone(),
            McpSession {
                sim,
                profile,
                uart_tx: Vec::new(),
                semihost_out: Vec::new(),
                rtt_out: Vec::new(),
                rtt_mon,
                tft_dims,
            },
        );
        Ok((id, loaded))
    }

    pub fn get(&self, id: &str) -> Result<&McpSession, String> {
        self.sessions
            .get(id)
            .ok_or_else(|| format!("Unknown session_id: {id}"))
    }

    pub fn get_mut(&mut self, id: &str) -> Result<&mut McpSession, String> {
        self.sessions
            .get_mut(id)
            .ok_or_else(|| format!("Unknown session_id: {id}"))
    }

    pub fn close(&mut self, id: &str) -> bool {
        self.sessions.remove(id).is_some()
    }
}

fn split_plugin_spec(raw: &str) -> (&str, &str) {
    pulse_sim::plugin::split_plugin_spec(raw)
}

pub fn write_ppm_rgb(path: &Path, width: u16, height: u16, rgba: &[u8]) -> Result<usize, String> {
    let expected = (width as usize) * (height as usize) * 4;
    if rgba.len() < expected {
        return Err(format!(
            "Invalid RGBA buffer size: got {}, expected {expected}",
            rgba.len()
        ));
    }
    let mut out = format!("P6\n{width} {height}\n255\n").into_bytes();
    out.reserve((width as usize) * (height as usize) * 3);
    let mut non_black = 0usize;
    for px in rgba[..expected].as_chunks::<4>().0 {
        if px[0] != 0 || px[1] != 0 || px[2] != 0 {
            non_black += 1;
        }
        out.extend_from_slice(&px[0..3]);
    }
    fs::write(path, out).map_err(|e| format!("Failed writing PPM {}: {e}", path.display()))?;
    Ok(non_black)
}
