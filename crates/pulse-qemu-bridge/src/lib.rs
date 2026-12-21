pub mod error;
pub mod flash;
pub mod gdb;
mod process;
pub mod qmp;
pub mod runtime;
pub mod session;
pub mod sha256;
pub mod wifi;

pub use error::QemuBridgeError;
pub use flash::{FlashImageBuilder, FlashPrepared};
pub use gdb::{GdbRspClient, Riscv32RegsSnapshot, XtensaRegsSnapshot};
pub use qmp::QmpClient;
pub use runtime::{
    QemuDownloadManifest, QemuDownloadProgress, QemuRuntimeManager, QemuRuntimeStatus,
};
pub use session::QemuSession;
pub use sha256::{file_sha256_hex, sha256_bytes, sha256_hex, verify_file_sha256};
pub use wifi::{
    HostForwardRule, QemuOptions, VirtualWifiController, WifiControlRequest, WifiControlResponse,
};

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_core::arch::McuArch;
    use pulse_core::wire::decode_wire_v2;
    use pulse_core::SimSession;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn sha256_known_vectors_and_tampered_archive_cleanup() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let tmp = std::env::temp_dir().join(format!("pulse-sha-test-{}.bin", std::process::id()));
        std::fs::write(&tmp, b"hello-qemu").unwrap();
        let good = sha256_hex(b"hello-qemu");
        assert!(QemuRuntimeManager::verify_and_stage_archive(&tmp, &good).is_ok());
        assert!(tmp.exists());

        // 错误签名校验失败并自动删除临时文件
        assert!(QemuRuntimeManager::verify_and_stage_archive(&tmp, "0000").is_err());
        assert!(!tmp.exists());
        assert!(
            QemuRuntimeManager::validate_download_url("http://evil.example/qemu.tar.xz").is_err()
        );
        assert!(QemuRuntimeManager::validate_download_url(
            "https://github.com/espressif/qemu.tar.xz"
        )
        .is_ok());

        let manifest = QemuRuntimeManager::recommended_manifest();
        assert!(manifest
            .release_page
            .starts_with("https://github.com/espressif/qemu/"));
        if manifest.supported {
            assert!(QemuRuntimeManager::validate_download_url(&manifest.url).is_ok());
        }
        assert!(
            QemuRuntimeManager::validate_archive_member_paths(["bin/qemu-system-xtensa"]).is_ok()
        );
        assert!(QemuRuntimeManager::validate_archive_member_paths(["../etc/passwd"]).is_err());
        assert!(QemuRuntimeManager::validate_archive_member_paths(["/usr/bin/qemu"]).is_err());
    }

    #[test]
    fn flash_builder_validates_elf_arch_and_flasher_args_security() {
        // ARM ELF 加载到 Xtensa 目标时应报 4002 INVALID_FIRMWARE_FMT
        let mut arm_elf = vec![0u8; 52];
        arm_elf[0..4].copy_from_slice(b"\x7FELF");
        arm_elf[4] = 1;
        arm_elf[5] = 1;
        arm_elf[16..18].copy_from_slice(&2u16.to_le_bytes());
        arm_elf[18..20].copy_from_slice(&40u16.to_le_bytes()); // EM_ARM
        let err =
            FlashImageBuilder::build_from_bytes(McuArch::Xtensa, 4 * 1024 * 1024, "elf", &arm_elf)
                .unwrap_err();
        assert_eq!(err.code(), 4002);

        // Xtensa ELF 成功生成 4MB 镜像与分区表
        let mut xtensa_elf = arm_elf;
        xtensa_elf[18..20].copy_from_slice(&94u16.to_le_bytes()); // EM_XTENSA
        xtensa_elf[24..28].copy_from_slice(&0x400D_1000u32.to_le_bytes());
        let prepared = FlashImageBuilder::build_from_bytes(
            McuArch::Xtensa,
            4 * 1024 * 1024,
            "elf",
            &xtensa_elf,
        )
        .unwrap();
        let FlashPrepared::SpiFlashImage {
            flash_bin,
            entry_pc,
            ..
        } = prepared;
        assert_eq!(flash_bin.len(), 4 * 1024 * 1024);
        assert_eq!(entry_pc, Some(0x400D_1000));
        assert_eq!(&flash_bin[0x8000..0x8002], &[0xAA, 0x50]);

        // flasher_args.json 阻止路径穿越
        let dir = std::env::temp_dir().join(format!("pulse-flash-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let args_path = dir.join("flasher_args.json");
        std::fs::write(
            &args_path,
            r#"{"flash_files":{"0x1000":"../../etc/passwd"}}"#,
        )
        .unwrap();
        let trav_err =
            FlashImageBuilder::build_from_flasher_args(&args_path, 4 * 1024 * 1024).unwrap_err();
        assert_eq!(trav_err.code(), 4002);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mock_qmp_and_gdb_rsp_roundtrip_with_retry() {
        // Mock QMP server
        let qmp_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let qmp_addr = qmp_listener.local_addr().unwrap();
        let qmp_srv = thread::spawn(move || {
            let (mut sock, _) = qmp_listener.accept().unwrap();
            writeln!(
                sock,
                r#"{{"QMP":{{"version":{{"qemu":{{"micro":0,"minor":2,"major":9}}}}}}}}"#
            )
            .unwrap();
            let mut reader = BufReader::new(sock.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap() > 0 {
                if line.contains("query-status") {
                    writeln!(sock, r#"{{"return":{{"running":true}}}}"#).unwrap();
                } else {
                    writeln!(sock, r#"{{"event":"RESUME"}}"#).unwrap();
                    writeln!(sock, r#"{{"return":{{}}}}"#).unwrap();
                }
                line.clear();
            }
        });

        let mut qmp = QmpClient::connect_with_timeout(qmp_addr, Duration::from_secs(2)).unwrap();
        assert!(qmp.query_running().unwrap());
        qmp.hostfwd_add("tcp", 8080, 80).unwrap();
        qmp.quit().unwrap();
        drop(qmp);
        qmp_srv.join().unwrap();

        // Mock GDB RSP server (tests NAK retry once + Xtensa g packet + breakpoint)
        let gdb_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let gdb_addr = gdb_listener.local_addr().unwrap();
        let gdb_srv = thread::spawn(move || {
            let (mut sock, _) = gdb_listener.accept().unwrap();
            let mut buf = [0u8; 256];
            let mut first = true;
            loop {
                let n = match sock.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                let s = String::from_utf8_lossy(&buf[..n]);
                if s.contains("$g#") {
                    if first {
                        first = false;
                        sock.write_all(b"-").unwrap(); // force 1 retry
                        continue;
                    }
                    let mut raw = Vec::new();
                    for i in 0..16u32 {
                        raw.extend_from_slice(&(0x100 + i).to_le_bytes());
                    }
                    raw.extend_from_slice(&0x400D_1234u32.to_le_bytes()); // pc
                    raw.extend_from_slice(&0x0004_0020u32.to_le_bytes()); // ps
                    raw.extend_from_slice(&7u32.to_le_bytes()); // sar
                    let hex: String = raw.iter().map(|b| format!("{b:02x}")).collect();
                    let csum: u8 = hex.bytes().fold(0u8, |a, b| a.wrapping_add(b));
                    sock.write_all(format!("+${hex}#{csum:02x}").as_bytes())
                        .unwrap();
                } else if s.contains("$Z0,") {
                    let csum: u8 = b"OK".iter().fold(0u8, |a, &b| a.wrapping_add(b));
                    sock.write_all(format!("+$OK#{csum:02x}").as_bytes())
                        .unwrap();
                }
            }
        });

        let mut gdb = GdbRspClient::connect_with_timeout(gdb_addr, Duration::from_secs(2)).unwrap();
        let regs = gdb.read_xtensa_regs().unwrap();
        assert_eq!(regs.a[0], 0x100);
        assert_eq!(regs.a[15], 0x10F);
        assert_eq!(regs.pc, 0x400D_1234);
        assert_eq!(regs.ps, 0x0004_0020);
        assert_eq!(regs.sar, 7);
        gdb.set_sw_breakpoint(0x400D_1234, true).unwrap();
        drop(gdb);
        gdb_srv.join().unwrap();
    }

    #[test]
    fn virtual_wifi_controller_protocol_and_secret_redaction() {
        let req = WifiControlRequest {
            action: "configure_ap".into(),
            ssid: Some("LabNet".into()),
            password: Some("super-secret-pass".into()),
            link_up: Some(true),
            latency_ms: Some(25),
            hostfwd: None,
        };
        assert!(!format!("{req:?}").contains("super-secret-pass"));

        let mut ctrl = VirtualWifiController::default();
        ctrl.apply_control(&req, None).unwrap();
        assert!(!format!("{ctrl:?}").contains("super-secret-pass"));

        let (scan_out, scan_ev) = ctrl.handle_shim_line("PULSE_WIFI SCAN\n");
        assert!(scan_out.iter().any(|l| l.contains("LabNet")));
        assert!(scan_ev.is_some());

        let (bad_out, bad_ev) = ctrl.handle_shim_line("PULSE_WIFI CONNECT LabNet wrong\n");
        assert_eq!(bad_out, vec!["+AUTH_FAIL"]);
        assert_eq!(bad_ev.unwrap().pin_or_sub, 2);

        let (ok_out, ok_ev) =
            ctrl.handle_shim_line("PULSE_WIFI CONNECT LabNet super-secret-pass\n");
        assert_eq!(ok_out, vec!["+CONNECTED 10.0.2.15"]);
        assert_eq!(ok_ev.unwrap().pin_or_sub, 1);

        // Busy port returns +1 auto fallback or 4091
        let busy = TcpListener::bind("127.0.0.1:0").unwrap();
        let busy_port = busy.local_addr().unwrap().port();
        let picked = VirtualWifiController::allocate_local_port(busy_port).unwrap();
        assert_ne!(picked, busy_port);
    }

    #[test]
    fn qemu_session_wire_v2_frame_without_binary_is_safe() {
        use pulse_core::arch::{
            ArchFeatures, ClockMode, McuProfile, RuntimeEngine, XtensaFeatures,
        };
        static TEST_ESP32: McuProfile = McuProfile {
            id: "esp32-devkitc-v4",
            name: "ESP32 Test",
            vendor: "Espressif",
            arch: McuArch::Xtensa,
            runtime_engine: RuntimeEngine::Qemu,
            family: "ESP32",
            description: "Test profile",
            default_clock_hz: 240_000_000,
            clock_mode: ClockMode::T1,
            flash_base: 0x3F40_0000,
            ram_base: 0x3FFB_0000,
            rom_size: 4 * 1024 * 1024,
            iram_size: 520 * 1024,
            xram_size: 0,
            has_external_bus: false,
            port_count: 5,
            pin_count: 40,
            irq_count: 32,
            supports_wifi: true,
            features: ArchFeatures::Xtensa(XtensaFeatures {
                dual_core: true,
                has_openeth: true,
                has_psram: false,
            }),
            extra_sfrs: &[],
        };
        let mut session = QemuSession::new(&TEST_ESP32, None, None);
        let frame = session.take_frame();
        let dec = decode_wire_v2(&frame).unwrap();
        assert_eq!(dec.header.arch_id, McuArch::Xtensa.arch_id());
        assert_eq!(
            dec.tlvs[0].raw_type,
            pulse_core::wire::TlvType::CoreRegsXtensa as u8
        );
        assert_eq!(dec.tlvs[0].payload.len(), 76);
        assert_eq!(
            dec.tlvs[2].raw_type,
            pulse_core::wire::TlvType::NetStatus as u8
        );
        assert_eq!(dec.tlvs[2].payload.len(), 16);
    }

    #[test]
    fn riscv32_manifest_and_esp_machine_selection() {
        use pulse_core::arch::{
            ArchFeatures, ClockMode, McuProfile, RuntimeEngine, XtensaFeatures,
        };
        let rv_manifest = QemuRuntimeManager::recommended_manifest_for_arch(McuArch::Riscv32);
        let xt_manifest = QemuRuntimeManager::recommended_manifest_for_arch(McuArch::Xtensa);
        assert!(rv_manifest
            .release_page
            .starts_with("https://github.com/espressif/qemu/"));
        if rv_manifest.supported {
            assert!(rv_manifest.filename.starts_with("qemu-riscv32-softmmu-"));
            assert!(rv_manifest.url.ends_with(&rv_manifest.filename));
            assert!(QemuRuntimeManager::validate_download_url(&rv_manifest.url).is_ok());
        }
        if xt_manifest.supported {
            assert!(xt_manifest.filename.starts_with("qemu-xtensa-softmmu-"));
        }

        const BASE_FEATURES: ArchFeatures = ArchFeatures::Xtensa(XtensaFeatures {
            dual_core: true,
            has_openeth: true,
            has_psram: false,
        });
        let mk = |id: &'static str, arch: McuArch| McuProfile {
            id,
            name: id,
            vendor: "Espressif",
            arch,
            runtime_engine: RuntimeEngine::Qemu,
            family: "ESP32",
            description: "Test",
            default_clock_hz: 160_000_000,
            clock_mode: ClockMode::T1,
            flash_base: 0x4200_0000,
            ram_base: 0x3FC8_0000,
            rom_size: 4 * 1024 * 1024,
            iram_size: 400 * 1024,
            xram_size: 0,
            has_external_bus: false,
            port_count: 3,
            pin_count: 22,
            irq_count: 32,
            supports_wifi: true,
            features: BASE_FEATURES,
            extra_sfrs: &[],
        };
        assert_eq!(
            session::select_esp_machine(&mk("esp32-c3", McuArch::Riscv32)),
            "esp32c3"
        );
        assert_eq!(
            session::select_esp_machine(&mk("esp32-s3-devkitc", McuArch::Xtensa)),
            "esp32s3"
        );
        assert_eq!(
            session::select_esp_machine(&mk("esp32-devkitc-v4", McuArch::Xtensa)),
            "esp32"
        );
        assert_eq!(
            session::gpio_regs_for_profile(&mk("esp32-c3", McuArch::Riscv32)),
            (0x6000_4004, 0x6000_4020, 0x6000_403C)
        );
        assert_eq!(
            session::gpio_regs_for_profile(&mk("esp32-devkitc-v4", McuArch::Xtensa)),
            (0x3FF4_4004, 0x3FF4_4020, 0x3FF4_403C)
        );
    }

    #[test]
    fn riscv32_regs_snapshot_parses_and_encodes_tlv() {
        let mut g_bytes = vec![0u8; 33 * 4];
        g_bytes[4..8].copy_from_slice(&0x1234_5678u32.to_le_bytes()); // x1 (ra)
        g_bytes[8..12].copy_from_slice(&0x3FCE_0000u32.to_le_bytes()); // x2 (sp)
        g_bytes[32 * 4..33 * 4].copy_from_slice(&0x4000_0000u32.to_le_bytes()); // pc

        let snap = Riscv32RegsSnapshot::from_gdb_g_bytes(&g_bytes);
        assert_eq!(snap.x[1], 0x1234_5678);
        assert_eq!(snap.x[2], 0x3FCE_0000);
        assert_eq!(snap.pc, 0x4000_0000);

        let tlv = snap.encode_tlv();
        assert_eq!(tlv.len(), 144);
        assert_eq!(
            u32::from_le_bytes(tlv[4..8].try_into().unwrap()),
            0x1234_5678
        );
        assert_eq!(
            u32::from_le_bytes(tlv[128..132].try_into().unwrap()),
            0x4000_0000
        );
    }

    #[test]
    fn extract_and_install_archive_preserves_existing_binary() {
        let base =
            std::env::temp_dir().join(format!("pulse-qemu-merge-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let runtime_root = base.join("runtime");
        let dst_bin = runtime_root.join("bin");
        std::fs::create_dir_all(&dst_bin).unwrap();
        std::fs::write(dst_bin.join("qemu-system-xtensa"), b"xtensa-stub").unwrap();

        let src_pkg = base.join("src").join("qemu");
        std::fs::create_dir_all(src_pkg.join("bin")).unwrap();
        std::fs::create_dir_all(src_pkg.join("share")).unwrap();
        std::fs::write(
            src_pkg.join("bin").join("qemu-system-riscv32"),
            b"riscv-stub",
        )
        .unwrap();
        std::fs::write(src_pkg.join("share").join("rom.bin"), b"rom").unwrap();

        let archive = base.join("rv.tar");
        let status = std::process::Command::new("tar")
            .args(["-cf"])
            .arg(&archive)
            .arg("-C")
            .arg(base.join("src"))
            .arg("qemu")
            .status()
            .expect("tar must be available");
        assert!(status.success());

        QemuRuntimeManager::extract_and_install_archive(&archive, &runtime_root).unwrap();
        assert_eq!(
            std::fs::read(dst_bin.join("qemu-system-xtensa")).unwrap(),
            b"xtensa-stub"
        );
        assert_eq!(
            std::fs::read(dst_bin.join("qemu-system-riscv32")).unwrap(),
            b"riscv-stub"
        );
        assert_eq!(
            std::fs::read(runtime_root.join("share").join("rom.bin")).unwrap(),
            b"rom"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn live_esp32c3_qemu_session_boots_and_shuts_down() {
        use pulse_core::arch::{
            ArchFeatures, ClockMode, McuProfile, RuntimeEngine, XtensaFeatures,
        };
        use pulse_core::firmware::FirmwareImage;
        // 仅在宿主安装支持 esp32c3 的 Espressif qemu-system-riscv32 时运行端到端验证
        let mgr = QemuRuntimeManager::new(None);
        let Some(bin) = mgr.find_binary(McuArch::Riscv32) else {
            return;
        };

        static TEST_ESP32_C3: McuProfile = McuProfile {
            id: "esp32-c3",
            name: "ESP32-C3 Test",
            vendor: "Espressif",
            arch: McuArch::Riscv32,
            runtime_engine: RuntimeEngine::Qemu,
            family: "ESP32-C3",
            description: "Live QEMU test",
            default_clock_hz: 160_000_000,
            clock_mode: ClockMode::T1,
            flash_base: 0x4200_0000,
            ram_base: 0x3FC8_0000,
            rom_size: 4 * 1024 * 1024,
            iram_size: 400 * 1024,
            xram_size: 0,
            has_external_bus: false,
            port_count: 3,
            pin_count: 22,
            irq_count: 32,
            supports_wifi: true,
            features: ArchFeatures::Xtensa(XtensaFeatures {
                dual_core: true,
                has_openeth: true,
                has_psram: false,
            }),
            extra_sfrs: &[],
        };

        let mut session = QemuSession::new(&TEST_ESP32_C3, None, Some(bin));
        let flash = vec![0xFFu8; 4 * 1024 * 1024];
        let loaded = session
            .load_firmware(FirmwareImage::EspFlashImage(&flash))
            .expect("ESP32-C3 QEMU session should boot with -machine esp32c3");
        assert_eq!(loaded, 4 * 1024 * 1024);
        assert_eq!(session.last_status(), 3); // Halted at -S reset point
        assert_eq!(session.pc(), 0x4000_0000); // ESP32-C3 ROM reset vector
        let frame = session.take_frame();
        let dec = decode_wire_v2(&frame).unwrap();
        assert_eq!(dec.header.arch_id, McuArch::Riscv32.arch_id());
        assert_eq!(dec.header.pc, 0x4000_0000);
        assert_eq!(
            dec.tlvs[0].raw_type,
            pulse_core::wire::TlvType::CoreRegsRiscv32 as u8
        );
        assert_eq!(dec.tlvs[0].payload.len(), 144);
        assert_eq!(
            u32::from_le_bytes(dec.tlvs[0].payload[128..132].try_into().unwrap()),
            0x4000_0000
        );
        drop(session);
    }

    #[test]
    fn live_esp32_and_esp32s3_qemu_sessions_boot_and_shutdown() {
        use pulse_core::arch::{
            ArchFeatures, ClockMode, McuProfile, RuntimeEngine, XtensaFeatures,
        };
        use pulse_core::firmware::FirmwareImage;
        // 仅在宿主安装支持 esp32 的 Espressif qemu-system-xtensa 时运行端到端验证
        let mgr = QemuRuntimeManager::new(None);
        let Some(bin) = mgr.find_binary(McuArch::Xtensa) else {
            return;
        };

        static TEST_ESP32: McuProfile = McuProfile {
            id: "esp32",
            name: "ESP32 Test",
            vendor: "Espressif",
            arch: McuArch::Xtensa,
            runtime_engine: RuntimeEngine::Qemu,
            family: "ESP32",
            description: "Live QEMU test",
            default_clock_hz: 240_000_000,
            clock_mode: ClockMode::T1,
            flash_base: 0x400C_0000,
            ram_base: 0x3FFB_0000,
            rom_size: 4 * 1024 * 1024,
            iram_size: 520 * 1024,
            xram_size: 0,
            has_external_bus: false,
            port_count: 4,
            pin_count: 34,
            irq_count: 32,
            supports_wifi: true,
            features: ArchFeatures::Xtensa(XtensaFeatures {
                dual_core: true,
                has_openeth: true,
                has_psram: false,
            }),
            extra_sfrs: &[],
        };
        static TEST_ESP32_S3: McuProfile = McuProfile {
            id: "esp32-s3",
            name: "ESP32-S3 Test",
            vendor: "Espressif",
            arch: McuArch::Xtensa,
            runtime_engine: RuntimeEngine::Qemu,
            family: "ESP32-S3",
            description: "Live QEMU test",
            default_clock_hz: 240_000_000,
            clock_mode: ClockMode::T1,
            flash_base: 0x4200_0000,
            ram_base: 0x3FC8_8000,
            rom_size: 4 * 1024 * 1024,
            iram_size: 512 * 1024,
            xram_size: 0,
            has_external_bus: false,
            port_count: 4,
            pin_count: 45,
            irq_count: 32,
            supports_wifi: true,
            features: ArchFeatures::Xtensa(XtensaFeatures {
                dual_core: true,
                has_openeth: true,
                has_psram: false,
            }),
            extra_sfrs: &[],
        };

        let flash = vec![0xFFu8; 4 * 1024 * 1024];
        for profile in [&TEST_ESP32, &TEST_ESP32_S3] {
            let mut session = QemuSession::new(profile, None, Some(bin.clone()));
            let loaded = session
                .load_firmware(FirmwareImage::EspFlashImage(&flash))
                .unwrap_or_else(|e| panic!("{} QEMU session failed to boot: {e}", profile.id));
            assert_eq!(loaded, 4 * 1024 * 1024);
            assert_eq!(session.last_status(), 3); // Halted at -S reset point
            assert_eq!(session.pc(), 0x4000_0400, "{} reset PC", profile.id);
            let frame = session.take_frame();
            let dec = decode_wire_v2(&frame).unwrap();
            assert_eq!(dec.header.arch_id, McuArch::Xtensa.arch_id());
            assert_eq!(dec.header.pc, session.pc());
            assert_eq!(
                dec.tlvs[0].raw_type,
                pulse_core::wire::TlvType::CoreRegsXtensa as u8
            );
            assert_eq!(dec.tlvs[0].payload.len(), 76);
            assert_eq!(
                u32::from_le_bytes(dec.tlvs[0].payload[64..68].try_into().unwrap()),
                0x4000_0400
            );
            assert_eq!(
                u32::from_le_bytes(dec.tlvs[0].payload[68..72].try_into().unwrap()),
                0x1F
            );
            drop(session);
        }
    }

    #[test]
    fn xtensa_regs_snapshot_parses_espressif_g_packet() {
        let mut g_bytes = vec![0u8; 157 * 4];
        g_bytes[0..4].copy_from_slice(&0x4000_0400u32.to_le_bytes()); // pc
        g_bytes[4..8].copy_from_slice(&0x3FFB_0010u32.to_le_bytes()); // a0
        g_bytes[8..12].copy_from_slice(&0x3FFB_1234u32.to_le_bytes()); // a1
        g_bytes[68 * 4..69 * 4].copy_from_slice(&7u32.to_le_bytes()); // sar
        g_bytes[73 * 4..74 * 4].copy_from_slice(&0x1Fu32.to_le_bytes()); // ps

        let snap = XtensaRegsSnapshot::from_gdb_g_bytes(&g_bytes);
        assert_eq!(snap.pc, 0x4000_0400);
        assert_eq!(snap.a[0], 0x3FFB_0010);
        assert_eq!(snap.a[1], 0x3FFB_1234);
        assert_eq!(snap.sar, 7);
        assert_eq!(snap.ps, 0x1F);

        let tlv = snap.encode_tlv();
        assert_eq!(
            u32::from_le_bytes(tlv[64..68].try_into().unwrap()),
            0x4000_0400
        );
        assert_eq!(u32::from_le_bytes(tlv[68..72].try_into().unwrap()), 0x1F);
        assert_eq!(u32::from_le_bytes(tlv[72..76].try_into().unwrap()), 7);
    }

    #[test]
    fn qemu_machine_filter_rejects_upstream_without_esp_machines() {
        let upstream_xtensa = "\
Supported machines are:
kc705                kc705 EVB (dc232b)
virt                 virt machine (dc232b)
";
        let esp_xtensa = "\
Supported machines are:
esp32                Espressif ESP32 machine
esp32s3              Espressif ESP32-S3 machine
";
        let esp_riscv = "\
Supported machines are:
esp32c3              Espressif ESP32-C3 machine
virt                 RISC-V VirtIO board
";
        assert!(!runtime::output_supports_machine(upstream_xtensa, "esp32"));
        assert!(runtime::output_supports_machine(esp_xtensa, "esp32"));
        assert!(!runtime::output_supports_machine(esp_riscv, "esp32"));
        assert!(runtime::output_supports_machine(esp_riscv, "esp32c3"));
        assert_eq!(
            runtime::required_machine_for_arch(McuArch::Xtensa),
            Some("esp32")
        );
        assert_eq!(
            runtime::required_machine_for_arch(McuArch::Riscv32),
            Some("esp32c3")
        );
        assert_eq!(
            runtime::required_machine_for_arch(McuArch::ArmCortexM),
            None
        );
        // If host has upstream /usr/bin/qemu-system-xtensa without esp32, find_binary must reject it
        let sys_xtensa = std::path::Path::new("/usr/bin/qemu-system-xtensa");
        if sys_xtensa.is_file() {
            let mgr = QemuRuntimeManager::new(None);
            let found = mgr.find_binary(McuArch::Xtensa);
            if let Some(p) = found {
                let out = std::process::Command::new(&p)
                    .args(["-machine", "help"])
                    .output()
                    .unwrap();
                assert!(runtime::output_supports_machine(
                    &String::from_utf8_lossy(&out.stdout),
                    "esp32"
                ));
            }
        }
    }

    #[test]
    fn gpio_regs_select_correct_base_for_esp32_s3_and_c3() {
        use pulse_core::arch::{
            ArchFeatures, ClockMode, McuProfile, RuntimeEngine, XtensaFeatures,
        };
        const BASE_FEATURES: ArchFeatures = ArchFeatures::Xtensa(XtensaFeatures {
            dual_core: true,
            has_psram: false,
            has_openeth: true,
        });
        let mk = |id: &'static str, arch: McuArch| McuProfile {
            id,
            name: id,
            vendor: "Espressif",
            arch,
            runtime_engine: RuntimeEngine::Qemu,
            family: "ESP32",
            description: "Test",
            default_clock_hz: 240_000_000,
            clock_mode: ClockMode::T1,
            flash_base: 0x4200_0000,
            ram_base: 0x3FFB_0000,
            rom_size: 0,
            iram_size: 0,
            xram_size: 0,
            has_external_bus: false,
            port_count: 5,
            pin_count: 34,
            irq_count: 32,
            supports_wifi: true,
            features: BASE_FEATURES,
            extra_sfrs: &[],
        };
        assert_eq!(
            session::gpio_regs_for_profile(&mk("esp32-devkitc-v4", McuArch::Xtensa)).0,
            0x3FF4_4004
        );
        assert_eq!(
            session::gpio_regs_for_profile(&mk("esp32-s3-devkitc", McuArch::Xtensa)).0,
            0x6000_4004
        );
        assert_eq!(
            session::gpio_regs_for_profile(&mk("esp32c3-mini", McuArch::Riscv32)).0,
            0x6000_4004
        );
    }

    #[test]
    fn workdir_guard_cleans_up_on_drop_and_rejects_escaping_symlinks() {
        let dir = process::create_session_workdir().unwrap();
        assert!(dir.is_dir());
        {
            let _g = process::WorkDirGuard::new(dir.clone());
        }
        assert!(!dir.exists());

        #[cfg(unix)]
        {
            let root = process::create_session_workdir().unwrap();
            let _guard = process::WorkDirGuard::new(root.clone());
            let link = root.join("evil");
            std::os::unix::fs::symlink("../../etc/passwd", &link).unwrap();
            assert!(runtime::validate_staging_symlinks(&root, &root).is_err());
        }
    }
}
