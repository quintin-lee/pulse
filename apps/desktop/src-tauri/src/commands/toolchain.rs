use std::path::PathBuf;

use pulse_sim::FirmwareImage;
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::commands::debug::SourceLocDto;
use crate::state::{lock_unpoisoned, SimState};
use crate::toolchain::{
    compile_c_for_profile, detect_toolchains, toolchain_label_for_profile, CompiledArtifact,
    ToolchainInfoDto,
};

#[derive(Serialize)]
pub struct CompileResult {
    ihx_path: String,
    cdb_loaded: bool,
    current_loc: Option<SourceLocDto>,
    /// 编译器 stdout + stderr（含警告）
    log: String,
    /// 使用的工具链标识（sdcc / arm-none-eabi-gcc / riscv32-gcc）
    toolchain: String,
}

#[tauri::command]
pub async fn sim_pick_file(
    title: String,
    filter_name: String,
    extensions: Vec<String>,
    app: AppHandle,
) -> Option<String> {
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let ext_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
    app.dialog()
        .file()
        .set_title(&title)
        .add_filter(&filter_name, &ext_refs)
        .pick_file(move |fp| {
            let path = fp
                .and_then(|p| p.into_path().ok())
                .map(|p| p.to_string_lossy().into_owned());
            let _ = tx.try_send(path);
        });
    rx.recv().await.flatten()
}

#[tauri::command]
pub fn sim_read_board_json(path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if p.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("json"))
        != Some(true)
    {
        return Err("仅支持 .json 板卡配置文件".into());
    }
    let meta = std::fs::metadata(&p).map_err(|e| format!("无法读取 {path}: {e}"))?;
    if meta.len() > 1024 * 1024 {
        return Err("board.json 超过 1 MiB".into());
    }
    std::fs::read_to_string(&p).map_err(|e| format!("读取 {path} 失败: {e}"))
}

#[tauri::command]

fn load_compiled_artifact(
    artifact: CompiledArtifact,
    state: &State<'_, SimState>,
) -> Result<CompileResult, String> {
    *lock_unpoisoned(&state.watcher) = None;
    let mut guard = lock_unpoisoned(&state.inner);
    let (src, output_path, log, toolchain) = match artifact {
        CompiledArtifact::IntelHex {
            src,
            output_path,
            hex,
            cdb,
            log,
            toolchain,
        } => {
            guard.sim.load_hex(&hex).map_err(|e| format!("{e:?}"))?;
            guard.sim.load_cdb(&cdb);
            (src, output_path, log, toolchain)
        }
        CompiledArtifact::Elf {
            src,
            output_path,
            elf_bytes,
            log,
            toolchain,
        } => {
            guard
                .sim
                .load_firmware(FirmwareImage::Elf(&elf_bytes))
                .map_err(|e| format!("ELF 加载失败: {e}"))?;
            (src, output_path, log, toolchain)
        }
    };
    guard.c_source = Some(src);

    let pc = guard.sim.pc();
    let current_loc = guard.sim.lookup_pc(pc).map(|l| SourceLocDto {
        file: l.file.clone(),
        line: l.line,
    });

    Ok(CompileResult {
        ihx_path: output_path.to_string_lossy().into_owned(),
        cdb_loaded: !guard.sim.debug_map().is_empty(),
        current_loc,
        log,
        toolchain,
    })
}

pub(crate) fn resolve_save_c_target(
    file_name: &str,
    file_path: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(p) = file_path {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.extension().and_then(|e| e.to_str()) != Some("c") {
                return Err("目标源码文件必须以 .c 结尾".into());
            }
            return Ok(path);
        }
    }

    let raw_base = std::path::Path::new(file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("scratch.c");
    let clean_name = if raw_base.ends_with(".c") && raw_base.len() > 2 {
        raw_base.to_string()
    } else {
        let stem = std::path::Path::new(raw_base)
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("scratch");
        format!("{stem}.c")
    };
    let dir = std::env::temp_dir().join("pulse-scratch");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建临时编译目录失败: {e}"))?;
    Ok(dir.join(clean_name))
}

/// 探测宿主机上已安装的多架构 C 编译器工具链
#[tauri::command]
pub async fn sim_detect_toolchains() -> Vec<ToolchainInfoDto> {
    tauri::async_runtime::spawn_blocking(detect_toolchains)
        .await
        .unwrap_or_default()
}

/// 按当前激活 MCU 架构调用本地编译器编译 C 文件，并自动加载固件与调试映射
#[tauri::command]
pub async fn sim_compile_and_load_c(
    c_path: String,
    state: State<'_, SimState>,
) -> Result<CompileResult, String> {
    let profile = lock_unpoisoned(&state.inner).sim.profile();
    let label = toolchain_label_for_profile(profile);
    let artifact =
        tauri::async_runtime::spawn_blocking(move || compile_c_for_profile(&c_path, profile))
            .await
            .map_err(|e| format!("{label} 编译任务异常中止: {e}"))??;
    load_compiled_artifact(artifact, &state)
}

/// 保存编辑器中的 C 源码并立即调用对应架构编译器编译加载
#[tauri::command]
pub async fn sim_save_and_compile_c(
    file_name: String,
    content: String,
    file_path: Option<String>,
    state: State<'_, SimState>,
) -> Result<CompileResult, String> {
    let profile = lock_unpoisoned(&state.inner).sim.profile();
    let label = toolchain_label_for_profile(profile);
    let artifact = tauri::async_runtime::spawn_blocking(move || {
        let target = resolve_save_c_target(&file_name, file_path.as_deref())?;
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建源码目录失败: {e}"))?;
        }
        std::fs::write(&target, content).map_err(|e| format!("保存 .c 文件失败: {e}"))?;
        let target_str = target.to_str().ok_or("无效的 .c 文件路径")?;
        compile_c_for_profile(target_str, profile)
    })
    .await
    .map_err(|e| format!("{label} 保存并编译任务异常中止: {e}"))??;
    load_compiled_artifact(artifact, &state)
}
