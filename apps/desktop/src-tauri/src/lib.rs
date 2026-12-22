mod commands;
mod gdb_server;
mod state;
mod toolchain;

use pulse_sim::Simulator;
use tauri::Manager;

use gdb_server::stop_gdb_server;
pub(crate) use state::{lock_unpoisoned, ActiveSession, SimInner, SimState};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SimState::new())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Ok(dir) = app.path().app_data_dir() {
                if let Some(st) = app.try_state::<SimState>() {
                    lock_unpoisoned(&st.inner).qemu_app_data_dir = Some(dir);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::sim::sim_load_firmware_bytes,
            commands::sim::sim_load_firmware,
            commands::toolchain::sim_pick_file,
            commands::sim::sim_list_mcu_profiles,
            commands::sim::sim_get_mcu_profile,
            commands::sim::sim_set_mcu_model,
            commands::sim::sim_set_clock_hz,
            commands::sim::sim_set_bus_devices,
            commands::sim::sim_set_bus_device_param,
            commands::sim::sim_get_bus_device_state,
            commands::sim::sim_load_declarative_plugin,
            commands::sim::sim_load_native_plugin,
            commands::sim::sim_list_plugins,
            commands::sim::sim_clear_plugins,
            commands::sim::sim_attach_tft,
            commands::sim::sim_detach_tft,
            commands::sim::sim_take_tft_dirty_frame,
            commands::sim::sim_set_cycle_accurate_timing,
            commands::sim::sim_get_cycle_accurate_timing,
            commands::sim::sim_configure_eth_lan,
            commands::sim::sim_configure_sd_image,
            commands::sim::sim_detach_sd_image,
            commands::sim::sim_export_sd_image,
            commands::sim::sim_configure_usb_host,
            commands::sim::sim_usb_host_write,
            commands::sim::sim_usb_host_take_rx,
            commands::sim::sim_configure_camera_bars,
            commands::sim::sim_configure_camera_ppm,
            commands::sim::sim_detach_camera,
            commands::sim::sim_dcmi_trigger_capture,
            commands::sim::sim_dcmi_preview_frame,
            commands::toolchain::sim_read_board_json,
            commands::sim::sim_run_frame,
            commands::sim::sim_step,
            commands::sim::sim_reset,
            commands::debug::sim_set_breakpoint,
            commands::sim::sim_set_port_in,
            commands::sim::sim_set_port_keypad_mask,
            commands::sim::sim_set_pin_input,
            commands::sim::sim_uart_rx,
            commands::debug::sim_disassemble,
            commands::toolchain::sim_compile_and_load_c,
            commands::toolchain::sim_save_and_compile_c,
            commands::toolchain::sim_detect_toolchains,
            commands::debug::sim_toggle_source_breakpoint,
            commands::debug::sim_lookup_pc,
            commands::debug::sim_step_source,
            commands::debug::sim_debug_info,
            commands::debug::sim_read_memory,
            commands::debug::sim_write_register_or_mem,
            commands::sim::sim_fetch_snapshot,
            commands::sim::sim_pause,
            commands::debug::sim_get_globals,
            commands::debug::sim_get_call_stack,
            commands::debug::sim_get_frame_locals,
            commands::debug::sim_load_cdb,
            commands::qemu::sim_wifi_control,
            commands::qemu::sim_qemu_status,
            commands::qemu::sim_qemu_manifest,
            commands::qemu::sim_qemu_download,
            commands::qemu::sim_qemu_download_cancel,
            commands::qemu::sim_set_qemu_path,
            commands::gdb::sim_gdb_server_start,
            commands::gdb::sim_gdb_server_stop,
            commands::gdb::sim_gdb_server_status,
        ])
        .build(tauri::generate_context!())
        .expect("构建 Pulse 桌面端失败")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(st) = app_handle.try_state::<SimState>() {
                    st.qemu_download_cancel
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                    *lock_unpoisoned(&st.watcher) = None;
                    if let Ok(mut slot) = st.gdb_server.lock() {
                        stop_gdb_server(&mut slot);
                    }
                    if let Ok(mut guard) = st.inner.lock() {
                        guard.sim = ActiveSession::Native(Box::new(Simulator::new()));
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    use pulse_qemu_bridge::WifiControlRequest;
    use pulse_sim::debug_map::SourceStepMode;
    use pulse_sim::McuArch;

    use crate::commands::debug::collect_debug_info;
    use crate::commands::toolchain::resolve_save_c_target;
    use crate::state::{switch_session_mcu, ActiveSession, SimInner};
    use crate::toolchain::{
        compile_with_sdcc_artifact, run_command_with_timeout, CompiledArtifact,
    };
    use pulse_sim::Simulator;

    struct SdccOutput {
        src: PathBuf,
        ihx_path: PathBuf,
        hex: String,
        cdb: String,
    }

    fn compile_with_sdcc(c_path: &str) -> Result<SdccOutput, String> {
        match compile_with_sdcc_artifact(c_path)? {
            CompiledArtifact::IntelHex {
                src,
                output_path,
                hex,
                cdb,
                ..
            } => Ok(SdccOutput {
                src,
                ihx_path: output_path,
                hex,
                cdb,
            }),
            CompiledArtifact::Elf { .. } => unreachable!(),
        }
    }

    fn fixture_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/firmware")
    }

    fn inner_with(cdb: &str, c_source: Option<PathBuf>) -> SimInner {
        let mut sim = Simulator::new();
        sim.load_cdb(cdb);
        SimInner {
            sim: ActiveSession::Native(Box::new(sim)),
            c_source,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        }
    }

    #[test]
    fn debug_info_reads_sources_next_to_c_file() {
        let dir = fixture_dir();
        let cdb = std::fs::read_to_string(dir.join("blink_debug.cdb")).unwrap();
        let info = collect_debug_info(&inner_with(&cdb, Some(dir.join("blink_debug.c"))));
        assert_eq!(info.files.len(), 1);
        let f = &info.files[0];
        assert_eq!(f.name, "blink_debug.c");
        assert!(f.text.as_deref().unwrap().contains("void main(void)"));
        assert!(f.lines.iter().any(|&(line, _)| line == 18));
    }

    #[test]
    fn debug_info_without_source_root_has_no_text() {
        let dir = fixture_dir();
        let cdb = std::fs::read_to_string(dir.join("blink_debug.cdb")).unwrap();
        let info = collect_debug_info(&inner_with(&cdb, None));
        assert!(info.files[0].text.is_none());
        assert!(!info.files[0].lines.is_empty());
    }

    #[test]
    fn debug_info_rejects_path_traversal_names() {
        let dir = fixture_dir();
        let cdb = "L:G$main$0$0:10\nL:XG$main$0$0:20\nL:C$../../Cargo.toml$1$0$0:10\n";
        let info = collect_debug_info(&inner_with(cdb, Some(dir.join("blink_debug.c"))));
        // 仅取基名 Cargo.toml，在 tests/firmware 下不存在 → 不读取
        assert!(info.files[0].text.is_none());
    }

    fn sdcc_available() -> bool {
        std::process::Command::new("sdcc")
            .arg("--version")
            .output()
            .is_ok()
    }

    /// 端到端：真实调用 sdcc 编译 → 加载 → 调试信息带源码；编译错误返回日志。未安装 sdcc 时跳过。
    #[test]
    fn compile_with_real_sdcc_and_collect_debug_info() {
        if !sdcc_available() {
            eprintln!("跳过：未找到 sdcc");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("pulse-desktop-test-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let c = tmp.join("blink_debug.c");
        std::fs::copy(fixture_dir().join("blink_debug.c"), &c).unwrap();

        let out = compile_with_sdcc(c.to_str().unwrap()).expect("sdcc 编译应成功");
        assert!(out
            .ihx_path
            .starts_with(tmp.join(".pulse-build").canonicalize().unwrap()));
        let mut inner = inner_with("", Some(out.src.clone()));
        assert!(inner.sim.load_hex(&out.hex).unwrap() > 0);
        inner.sim.load_cdb(&out.cdb);
        let info = collect_debug_info(&inner);
        assert_eq!(info.files[0].name, "blink_debug.c");
        assert!(info.files[0]
            .text
            .as_deref()
            .unwrap()
            .contains("delay(100)"));

        // 源码单步到 main
        inner.sim.step_source(SourceStepMode::Over, 100_000);
        let pc = inner.sim.pc();
        assert_eq!(inner.sim.lookup_pc(pc).map(|l| l.line), Some(14));

        // 编译错误返回 sdcc 诊断信息
        let bad = tmp.join("bad.c");
        std::fs::write(&bad, "void main(void) { P9 = 1; }\n").unwrap();
        let err = compile_with_sdcc(bad.to_str().unwrap())
            .err()
            .expect("应编译失败");
        assert!(err.contains("P9"), "错误日志应包含未定义标识符: {err}");
        assert!(compile_with_sdcc(tmp.join("x.txt").to_str().unwrap()).is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn run_command_with_timeout_kills_hung_process() {
        let mut fast = std::process::Command::new("sh");
        fast.args(["-c", "printf ok"]);
        let out = run_command_with_timeout(&mut fast, Duration::from_secs(2), "sh").unwrap();
        assert!(out.status.success());
        assert_eq!(out.stdout, b"ok");

        let start = Instant::now();
        let mut slow = std::process::Command::new("sh");
        // `; true` 阻止 bash 对单条命令做 exec 优化，确保在 bash/dash 下都覆盖孙进程与管道清理
        slow.args(["-c", "sleep 5; true"]);
        let err = run_command_with_timeout(&mut slow, Duration::from_millis(100), "mock-sdcc")
            .unwrap_err();
        assert!(err.contains("执行超时"), "unexpected err: {err}");
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn simulator_switch_mcu_and_mem_helpers() {
        let mut sim = Simulator::new();
        sim.write_register_or_mem(3, 0, 0x1234);
        assert_eq!(sim.pc(), 0x1234);

        sim.write_register_or_mem(0, 0x7F, 0xAB);
        sim.write_register_or_mem(0, 0xFFFF, 0xEF);
        sim.write_register_or_mem(1, 0x81, 0x42);
        sim.write_register_or_mem(1, 0x90, 0x55);
        sim.write_register_or_mem(1, 0xE0, 0x01);
        sim.write_register_or_mem(2, 0x0010, 0x3C);

        let frame = sim.take_frame();
        let dec = pulse_sim::wire_v2::decode_wire_v2(&frame).expect("Wire v2 decode");
        let regs = dec
            .tlvs
            .iter()
            .find(|t| t.raw_type == pulse_sim::wire_v2::TlvType::CoreRegsMcs51 as u8)
            .expect("CoreRegsMcs51 TLV")
            .payload;
        assert_eq!(regs[8 + 0x7F], 0xAB); // iram[0x7F]
        assert_eq!(regs[4 + 1], 0x55); // P1 latch
        assert_eq!(regs[264 + (0xD0 - 0x80)] & 0x01, 0x01); // PSW.P
        assert_eq!(sim.read_memory(1, 0x0010, 1), vec![0x3C]);

        let switched = sim.select_mcu("at89c51").expect("切换到 AT89C51");
        assert_eq!(switched.id, "at89c51");
        assert_eq!(sim.pc(), 0);
    }

    #[test]
    fn resolve_save_c_target_sanitizes_paths() {
        let scratch = resolve_save_c_target("../../evil/demo.c", None).unwrap();
        assert_eq!(scratch.file_name().and_then(|s| s.to_str()), Some("demo.c"));
        assert!(scratch.to_string_lossy().contains("pulse-scratch"));

        let renamed = resolve_save_c_target("main", None).unwrap();
        assert_eq!(renamed.file_name().and_then(|s| s.to_str()), Some("main.c"));

        let explicit_ok = resolve_save_c_target("a.c", Some("/tmp/pulse-explicit.c")).unwrap();
        assert_eq!(explicit_ok, PathBuf::from("/tmp/pulse-explicit.c"));

        assert!(resolve_save_c_target("a.c", Some("/tmp/not_c.txt")).is_err());
    }

    #[test]
    fn switch_session_mcu_esp32_and_wifi_control() {
        let mut inner = SimInner {
            sim: ActiveSession::Native(Box::new(Simulator::new())),
            c_source: None,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        };
        let esp = switch_session_mcu(&mut inner, "esp32-devkitc-v4").unwrap();
        assert_eq!(esp.arch, McuArch::Xtensa);
        assert!(matches!(inner.sim, ActiveSession::Qemu(_)));

        if let ActiveSession::Qemu(q) = &mut inner.sim {
            let res = q
                .wifi_control(&WifiControlRequest {
                    action: "configure_ap".into(),
                    ssid: Some("LabAP".into()),
                    password: None,
                    link_up: Some(true),
                    latency_ms: Some(10),
                    hostfwd: None,
                })
                .unwrap();
            assert_eq!(res.guest_ip, "10.0.2.15");
        }

        let stm = switch_session_mcu(&mut inner, "stm32f103c8t6").unwrap();
        assert_eq!(stm.arch, McuArch::ArmCortexM);
        assert!(matches!(inner.sim, ActiveSession::Native(_)));
    }
}
