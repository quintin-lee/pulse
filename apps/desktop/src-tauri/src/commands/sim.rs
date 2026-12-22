use std::path::PathBuf;
use std::sync::Arc;

use pulse_qemu_bridge::QemuOptions;
use pulse_sim::{FirmwareImage, McuArch, PinLevel, Simulator};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State};

use crate::gdb_server::stop_gdb_server;
use crate::state::{
    find_companion_c_source, load_companion_debug_info, load_firmware_by_format, lock_unpoisoned,
    start_hex_watcher, switch_session_mcu, ActiveSession, SessionMetaPayload, SimState,
};

#[tauri::command]
pub fn sim_load_firmware_bytes(
    format: String,
    data: Vec<u8>,
    base_addr: u32,
    state: State<'_, SimState>,
) -> Result<Response, String> {
    *lock_unpoisoned(&state.watcher) = None;
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.clear_debug_map();
    guard.c_source = None;
    guard.source_root = None;
    load_firmware_by_format(&mut *guard.sim, &format, &data, base_addr)?;
    Ok(Response::new(guard.sim.take_frame()))
}

/// 统一多架构本地路径固件加载契约（支持 modelId 切换、HEX 热重载与 `pulse://session-meta`）
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sim_load_firmware(
    model_id: Option<String>,
    format: String,
    path: String,
    base_addr: Option<u32>,
    auto_reload: Option<bool>,
    qemu_options: Option<QemuOptions>,
    app: AppHandle,
    state: State<'_, SimState>,
) -> Result<Response, String> {
    if model_id.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        stop_gdb_server(&mut lock_unpoisoned(&state.gdb_server));
    }
    let inner = Arc::clone(&state.inner);
    let is_hex = format.eq_ignore_ascii_case("ihx") || format.eq_ignore_ascii_case("hex");

    let (target, frame, meta) = tauri::async_runtime::spawn_blocking(move || {
        let target = PathBuf::from(&path)
            .canonicalize()
            .map_err(|e| format!("无法定位固件路径: {e}"))?;
        let bytes = std::fs::read(&target).map_err(|e| format!("读取固件失败: {e}"))?;

        let mut guard = lock_unpoisoned(&inner);
        if let Some(id) = model_id.as_deref().filter(|s| !s.trim().is_empty()) {
            switch_session_mcu(&mut guard, id)?;
        }
        if let (ActiveSession::Qemu(q), Some(opts)) = (&mut guard.sim, qemu_options) {
            q.set_qemu_options(opts);
        }
        guard.sim.clear_debug_map();
        guard.c_source = None;
        guard.source_root = None;
        let base = base_addr.unwrap_or_else(|| guard.sim.profile().flash_base);
        let flasher_args_hint = target
            .parent()
            .map(|d| d.join("flasher_args.json"))
            .filter(|p| p.is_file());
        let image_bytes = if let (ActiveSession::Qemu(q), Some(args_path)) =
            (&mut guard.sim, flasher_args_hint.as_deref())
        {
            let img = FirmwareImage::from_bytes(&format, &bytes, base)?;
            q.load_firmware_with_dir(img, Some(args_path))
                .map_err(|e| format!("{e}"))?
        } else {
            load_firmware_by_format(&mut *guard.sim, &format, &bytes, base)?
        };
        if is_hex {
            load_companion_debug_info(&mut guard, &target);
        } else if format.eq_ignore_ascii_case("elf") {
            guard.source_root = target.parent().map(|d| d.to_path_buf());
            guard.c_source = find_companion_c_source(&target);
        }
        let prof = guard.sim.profile();
        let debug_format = if guard.sim.debug_map().is_empty() {
            "none".to_string()
        } else if prof.arch == McuArch::Mcs51 {
            "cdb".to_string()
        } else {
            "dwarf".to_string()
        };
        let guest_ip = match &guard.sim {
            ActiveSession::Qemu(q) => q.guest_ip(),
            ActiveSession::Native(_) => None,
        };
        let meta = SessionMetaPayload {
            engine: prof.runtime_engine.as_str().to_string(),
            image_bytes,
            debug_format,
            guest_ip,
        };
        Ok::<_, String>((target, guard.sim.take_frame(), meta))
    })
    .await
    .map_err(|e| format!("固件加载任务异常中止: {e}"))??;

    *lock_unpoisoned(&state.watcher) = None;
    if is_hex && auto_reload.unwrap_or(false) {
        let watcher = start_hex_watcher(target, app.clone(), Arc::clone(&state.inner))?;
        *lock_unpoisoned(&state.watcher) = Some(watcher);
    }

    let _ = app.emit("pulse://session-meta", meta);
    Ok(Response::new(frame))
}

/// 列出全部内置 MCU 型号配置档案（JSON 数组）
#[tauri::command]
pub fn sim_list_mcu_profiles() -> String {
    Simulator::profiles_json()
}

/// 获取当前激活的 MCU 型号配置档案（JSON 对象）
#[tauri::command]
pub fn sim_get_mcu_profile(state: State<'_, SimState>) -> String {
    lock_unpoisoned(&state.inner).sim.profile_json()
}

/// 切换 MCU 型号（保留已加载固件并复位内核，返回激活档案 JSON）
#[tauri::command]
pub fn sim_set_mcu_model(model_id: String, state: State<'_, SimState>) -> Result<String, String> {
    stop_gdb_server(&mut lock_unpoisoned(&state.gdb_server));
    *lock_unpoisoned(&state.watcher) = None;
    let mut guard = lock_unpoisoned(&state.inner);
    let profile = switch_session_mcu(&mut guard, &model_id)?;
    guard.c_source = None;
    guard.source_root = None;
    Ok(profile.to_json())
}

#[tauri::command]
pub fn sim_set_clock_hz(hz: u32, state: State<'_, SimState>) {
    lock_unpoisoned(&state.inner).sim.set_clock_hz(hz);
}

/// 替换全部外部总线器件：换行分隔，行序即器件索引；空串 = 卸载
#[tauri::command]
pub fn sim_set_bus_devices(spec: String, state: State<'_, SimState>) {
    lock_unpoisoned(&state.inner).sim.set_bus_devices(&spec);
}

/// 设置外部总线器件参数
#[tauri::command]
pub fn sim_set_bus_device_param(index: usize, key: String, value: f64, state: State<'_, SimState>) {
    lock_unpoisoned(&state.inner)
        .sim
        .set_bus_device_param(index, &key, value);
}

/// 查询外部总线器件状态串
#[tauri::command]
pub fn sim_get_bus_device_state(index: usize, state: State<'_, SimState>) -> String {
    lock_unpoisoned(&state.inner).sim.bus_device_state(index)
}

/// 运行时加载声明式 JSON 外设插件
#[tauri::command]
pub fn sim_load_declarative_plugin(
    manifest_json: String,
    state: State<'_, SimState>,
) -> Result<String, String> {
    lock_unpoisoned(&state.inner)
        .sim
        .load_declarative_plugin(&manifest_json)
}

/// 运行时加载原生 C-ABI v1 动态库外设插件（.so / .dylib / .dll）
#[tauri::command]
pub fn sim_load_native_plugin(
    path: String,
    spec: String,
    state: State<'_, SimState>,
) -> Result<String, String> {
    lock_unpoisoned(&state.inner)
        .sim
        .load_native_plugin(&path, &spec)
}

/// 查询当前已挂载的外设插件 JSON 列表
#[tauri::command]
pub fn sim_list_plugins(state: State<'_, SimState>) -> String {
    lock_unpoisoned(&state.inner).sim.list_loaded_plugins_json()
}

/// 清空全部动态挂载的外设插件
#[tauri::command]
pub fn sim_clear_plugins(state: State<'_, SimState>) {
    lock_unpoisoned(&state.inner).sim.clear_plugins();
}

/// 绑定 SPI 彩色 TFT 显示屏（cs_pin/rst_pin/bl_pin < 0 表示未连接）
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn sim_attach_tft(
    controller: String,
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
    state: State<'_, SimState>,
) {
    lock_unpoisoned(&state.inner).sim.attach_tft(
        pulse_sim::display::SpiTftBinding::from_raw_params(
            &controller,
            width,
            height,
            x_offset,
            y_offset,
            round,
            spi_channel,
            dc_pin,
            cs_pin,
            rst_pin,
            bl_pin,
        ),
    );
}

/// 解绑当前 TFT 显示屏
#[tauri::command]
pub fn sim_detach_tft(state: State<'_, SimState>) {
    lock_unpoisoned(&state.inner).sim.detach_tft();
}

/// 取出当前 TFT 脏矩形 RGBA 帧：8 字节头 [x, y, w, h] (u16 LE) + RGBA8888；无变化返回空数组
#[tauri::command]
pub fn sim_take_tft_dirty_frame(state: State<'_, SimState>) -> Response {
    let frame = lock_unpoisoned(&state.inner)
        .sim
        .take_tft_dirty_rgba()
        .map(|(rect, rgba)| rect.encode_rgba_frame(&rgba))
        .unwrap_or_default();
    Response::new(frame)
}

#[tauri::command]
pub fn sim_run_frame(budget: u64, state: State<'_, SimState>) -> Response {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.run_frame(budget);
    Response::new(guard.sim.take_frame())
}

#[tauri::command]
pub fn sim_step(state: State<'_, SimState>) -> Response {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.step();
    Response::new(guard.sim.take_frame())
}

#[tauri::command]
pub fn sim_reset(state: State<'_, SimState>) -> Response {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.reset();
    Response::new(guard.sim.take_frame())
}

#[tauri::command]
pub fn sim_set_port_in(port: u8, value: u8, state: State<'_, SimState>) {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.set_port_external_in(port, value);
}

#[tauri::command]
pub fn sim_set_port_keypad_mask(port: u8, mask: u16, state: State<'_, SimState>) {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.set_port_keypad_mask(port, mask);
}

#[tauri::command]
pub fn sim_set_pin_input(pin_id: u16, level: u8, analog_mv: u16, state: State<'_, SimState>) {
    let mut guard = lock_unpoisoned(&state.inner);
    guard
        .sim
        .set_pin_input(pin_id, PinLevel::from_raw(level, analog_mv));
}

#[tauri::command]
pub fn sim_uart_rx(bytes: Vec<u8>, state: State<'_, SimState>) -> usize {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.uart_rx_bytes(&bytes)
}

/// 按需读取当前完整帧快照（零周期推进，不清除事件状态）
#[tauri::command]
pub fn sim_fetch_snapshot(state: State<'_, SimState>) -> Response {
    let mut guard = lock_unpoisoned(&state.inner);
    Response::new(guard.sim.peek_frame())
}

/// 暂停异步仿真会话（如 QEMU），返回暂停后最新寄存器与 GPIO 快照
#[tauri::command]
pub fn sim_pause(state: State<'_, SimState>) -> Response {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.pause();
    Response::new(guard.sim.take_frame())
}

#[tauri::command]
pub fn sim_set_cycle_accurate_timing(enabled: bool, state: State<'_, SimState>) {
    lock_unpoisoned(&state.inner)
        .sim
        .set_cycle_accurate_timing(enabled);
}

#[tauri::command]
pub fn sim_get_cycle_accurate_timing(state: State<'_, SimState>) -> bool {
    lock_unpoisoned(&state.inner).sim.cycle_accurate_timing()
}

#[tauri::command]
pub fn sim_configure_eth_lan(enabled: bool, state: State<'_, SimState>) -> Result<String, String> {
    lock_unpoisoned(&state.inner).sim.configure_eth_lan(enabled)
}

#[tauri::command]
pub fn sim_configure_sd_image(data: Vec<u8>, state: State<'_, SimState>) -> Result<String, String> {
    lock_unpoisoned(&state.inner)
        .sim
        .configure_sd_image(Some(data))
}

#[tauri::command]
pub fn sim_detach_sd_image(state: State<'_, SimState>) {
    let _ = lock_unpoisoned(&state.inner).sim.configure_sd_image(None);
}

#[tauri::command]
pub fn sim_export_sd_image(state: State<'_, SimState>) -> Response {
    let bytes = lock_unpoisoned(&state.inner)
        .sim
        .export_sd_image()
        .unwrap_or_default();
    Response::new(bytes)
}

#[tauri::command]
pub fn sim_configure_usb_host(mode: String, state: State<'_, SimState>) -> Result<String, String> {
    lock_unpoisoned(&state.inner).sim.configure_usb_host(&mode)
}

#[tauri::command]
pub fn sim_usb_host_write(data: Vec<u8>, state: State<'_, SimState>) {
    lock_unpoisoned(&state.inner).sim.usb_host_write(&data);
}

#[tauri::command]
pub fn sim_usb_host_take_rx(state: State<'_, SimState>) -> Response {
    Response::new(lock_unpoisoned(&state.inner).sim.usb_host_take_rx())
}

#[tauri::command]
pub fn sim_configure_camera_bars(
    width: u16,
    height: u16,
    sensor: String,
    state: State<'_, SimState>,
) -> Result<String, String> {
    lock_unpoisoned(&state.inner)
        .sim
        .configure_camera_bars(width, height, &sensor)
}

#[tauri::command]
pub fn sim_configure_camera_ppm(
    ppm_bytes: Vec<u8>,
    sensor: String,
    state: State<'_, SimState>,
) -> Result<String, String> {
    lock_unpoisoned(&state.inner)
        .sim
        .configure_camera_ppm(&ppm_bytes, &sensor)
}

#[tauri::command]
pub fn sim_detach_camera(state: State<'_, SimState>) {
    lock_unpoisoned(&state.inner).sim.detach_camera();
}

#[tauri::command]
pub fn sim_dcmi_trigger_capture(state: State<'_, SimState>) -> bool {
    lock_unpoisoned(&state.inner).sim.dcmi_trigger_capture()
}

#[tauri::command]
pub fn sim_dcmi_preview_frame(state: State<'_, SimState>) -> Response {
    Response::new(lock_unpoisoned(&state.inner).sim.dcmi_preview_frame())
}
