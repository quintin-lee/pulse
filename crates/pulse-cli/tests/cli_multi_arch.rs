use std::path::PathBuf;
use std::process::Command;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("workspace root")
        .to_path_buf()
}

fn cli_bin() -> &'static str {
    env!("CARGO_BIN_EXE_pulse-cli")
}

#[test]
fn mcus_lists_all_architectures() {
    let out = Command::new(cli_bin()).arg("mcus").output().unwrap();
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    for id in [
        "stc89c52rc",
        "stm32c031c6t6",
        "stm32f030",
        "stm32g071rbt6",
        "stm32f103c8t6",
        "stm32l476rgt6",
        "stm32h743vit6",
        "stm32wb55rgv6",
        "esp32-c3",
        "esp32-devkitc-v4",
        "esp32-s3-devkitc",
    ] {
        assert!(stdout.contains(id), "missing profile {id} in:\n{stdout}");
    }
    assert!(
        stdout.contains("FLASH_BASE"),
        "missing FLASH_BASE column:\n{stdout}"
    );
    assert!(stdout.contains("WIFI"), "missing WIFI column:\n{stdout}");
    // Verify dynamic alignment: every line has identical character width
    let line_widths: Vec<usize> = stdout.lines().map(|l| l.chars().count()).collect();
    assert!(line_widths.len() > 2);
    assert!(
        line_widths.iter().all(|&w| w == line_widths[0]),
        "table columns misaligned: {line_widths:?}\n{stdout}"
    );
}

#[test]
fn mcus_supports_filters_json_and_detail() {
    let arch_out = Command::new(cli_bin())
        .args(["mcus", "--arch", "arm-cm"])
        .output()
        .unwrap();
    assert!(arch_out.status.success());
    let arch_stdout = String::from_utf8_lossy(&arch_out.stdout);
    assert!(arch_stdout.contains("stm32f030"));
    assert!(arch_stdout.contains("stm32f103c8t6"));
    assert!(arch_stdout.contains("stm32c031c6t6"));
    assert!(arch_stdout.contains("stm32g071rbt6"));
    assert!(arch_stdout.contains("stm32l476rgt6"));
    assert!(arch_stdout.contains("stm32h743vit6"));
    assert!(arch_stdout.contains("stm32wb55rgv6"));
    assert!(!arch_stdout.contains("stc89c52rc"));
    assert!(!arch_stdout.contains("esp32-c3"));

    let eng_out = Command::new(cli_bin())
        .args(["mcus", "--engine", "qemu", "--json"])
        .output()
        .unwrap();
    assert!(eng_out.status.success());
    let eng_stdout = String::from_utf8_lossy(&eng_out.stdout);
    assert!(eng_stdout.trim().starts_with('['));
    assert!(eng_stdout.trim().ends_with(']'));
    assert!(eng_stdout.contains("\"id\":\"esp32-devkitc-v4\""));
    assert!(eng_stdout.contains("\"supportsWifi\":true"));
    assert!(!eng_stdout.contains("stc89c52rc"));

    let detail_out = Command::new(cli_bin())
        .args(["mcus", "esp32-c3"])
        .output()
        .unwrap();
    assert!(detail_out.status.success());
    let detail_stdout = String::from_utf8_lossy(&detail_out.stdout);
    assert!(detail_stdout.contains("ID:             esp32-c3"));
    assert!(detail_stdout.contains("Architecture:   riscv32"));
    assert!(detail_stdout.contains("Flash Base:"));
    assert!(detail_stdout.contains("Wi-Fi Support:  no"));

    let unknown_out = Command::new(cli_bin())
        .args(["mcus", "does-not-exist"])
        .output()
        .unwrap();
    assert!(!unknown_out.status.success());
}

#[test]
fn run_stm32f030_example_prints_uart_and_regs() {
    let fw = repo_root().join("examples/firmware/stm32f030_blink_uart.bin");
    let out = Command::new(cli_bin())
        .args([
            "run",
            fw.to_str().unwrap(),
            "--mcu",
            "stm32f030",
            "--max-cycles",
            "200000",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("Hello STM32F030!"), "stdout:\n{stdout}");
    assert!(stdout.contains("=== Final State ==="), "stdout:\n{stdout}");
    assert!(stdout.contains("xPSR="), "stdout:\n{stdout}");
}

#[test]
fn run_esp32c3_example_prints_uart_regs_and_gpio() {
    let fw = repo_root().join("examples/firmware/esp32c3_oled_rgb_adc.bin");
    let out = Command::new(cli_bin())
        .args([
            "run",
            fw.to_str().unwrap(),
            "--mcu",
            "esp32-c3",
            "--max-cycles",
            "200000",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        stdout.contains("Hello ESP32-C3 RV32IMC!"),
        "stdout:\n{stdout}"
    );
    assert!(stdout.contains("=== GPIO Levels"), "stdout:\n{stdout}");
    assert!(stdout.contains("mstatus="), "stdout:\n{stdout}");
}

#[test]
fn disasm_stm32_and_esp32c3_binaries() {
    let stm_fw = repo_root().join("examples/firmware/stm32f103_bluepill_oled_pwm.bin");
    let out1 = Command::new(cli_bin())
        .args([
            "disasm",
            stm_fw.to_str().unwrap(),
            "08000008",
            "8",
            "--mcu",
            "stm32f103c8t6",
        ])
        .output()
        .unwrap();
    assert!(
        out1.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out1.stderr)
    );
    let s1 = String::from_utf8_lossy(&out1.stdout);
    assert!(s1.contains("stm32f103c8t6"), "stdout:\n{s1}");
    assert!(s1.contains("08000008"), "stdout:\n{s1}");

    let rv_fw = repo_root().join("examples/firmware/esp32c3_oled_rgb_adc.bin");
    let out2 = Command::new(cli_bin())
        .args(["disasm", rv_fw.to_str().unwrap(), "--mcu", "esp32-c3"])
        .output()
        .unwrap();
    assert!(
        out2.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out2.stderr)
    );
    let s2 = String::from_utf8_lossy(&out2.stdout);
    assert!(s2.contains("esp32-c3"), "stdout:\n{s2}");
    assert!(s2.contains("42000000"), "stdout:\n{s2}");
}

#[test]
fn run_8051_example_remains_compatible() {
    let fw = repo_root().join("examples/firmware/marquee_uart.hex");
    let out = Command::new(cli_bin())
        .args(["run", fw.to_str().unwrap(), "--max-cycles", "50000"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("=== Port Levels ==="), "stdout:\n{stdout}");
}

#[test]
fn rejects_qemu_profile_with_clear_message() {
    let fw = repo_root().join("examples/firmware/esp32c3_oled_rgb_adc.bin");
    let out = Command::new(cli_bin())
        .args(["run", fw.to_str().unwrap(), "--mcu", "esp32-devkitc-v4"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(stderr.contains("QEMU"), "stderr:\n{stderr}");
}

#[test]
fn exits_cleanly_on_broken_pipe() {
    use std::io::Read;
    use std::process::Stdio;
    let fw = repo_root().join("examples/firmware/esp32c3_oled_rgb_adc.bin");
    let mut child = Command::new(cli_bin())
        .args([
            "run",
            fw.to_str().unwrap(),
            "--mcu",
            "esp32-c3",
            "--max-cycles",
            "20000",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // 立刻关闭 stdout 读端触发 BrokenPipe
    drop(child.stdout.take());
    let mut stderr = String::new();
    if let Some(mut err) = child.stderr.take() {
        err.read_to_string(&mut stderr).unwrap();
    }
    let status = child.wait().unwrap();
    assert!(status.success(), "status={status:?}, stderr:\n{stderr}");
    assert!(
        !stderr.contains("Broken pipe") && !stderr.contains("panicked"),
        "stderr:\n{stderr}"
    );
}

#[test]
fn run_tft_firmware_exports_ppm_screenshot() {
    let fw = repo_root().join("examples/firmware/stm32_st7789_bars.bin");
    let out_ppm = std::env::temp_dir().join(format!("pulse_cli_tft_{}.ppm", std::process::id()));
    let _ = std::fs::remove_file(&out_ppm);

    let out = Command::new(cli_bin())
        .args([
            "run",
            fw.to_str().unwrap(),
            "--mcu",
            "stm32f103c8t6",
            "--tft",
            "st7789",
            "--screenshot",
            out_ppm.to_str().unwrap(),
            "--max-cycles",
            "2000000",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("TFT Screenshot:"), "stdout:\n{stdout}");

    let raw = std::fs::read(&out_ppm).expect("ppm file written");
    let _ = std::fs::remove_file(&out_ppm);
    let header = b"P6\n240 240\n255\n";
    assert!(raw.starts_with(header));
    assert_eq!(raw.len(), header.len() + 240 * 240 * 3);
    assert!(raw[header.len()..].iter().any(|&b| b != 0));
}

#[test]
fn debug_mcs51_auto_cdb_source_stepping_and_inspect() {
    let fw = repo_root().join("apps/web/src/examples/bin/blink_led.ihx");
    let out = Command::new(cli_bin())
        .args([
            "debug",
            fw.to_str().unwrap(),
            "--cmd",
            "si; n; regs; dasm; x iram 0 16; l; bt; globals; q",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("CDB (auto):"), "stdout:\n{stdout}");
    assert!(stdout.contains("PC="), "stdout:\n{stdout}");
    assert!(stdout.contains("A="), "stdout:\n{stdout}");
    assert!(stdout.contains("blink_led.c"), "stdout:\n{stdout}");
    assert!(stdout.contains("IRAM @ 0x0000"), "stdout:\n{stdout}");
}

#[test]
fn run_and_debug_accept_declarative_json_plugin() {
    let plugin_path =
        std::env::temp_dir().join(format!("pulse_cli_plugin_test_{}.json", std::process::id()));
    std::fs::write(
        &plugin_path,
        r#"{"kind":"i2c","name":"cli_sensor","addr":"0x76","regs":{"0xD0":"0x60"}}"#,
    )
    .unwrap();

    let fw = repo_root().join("examples/firmware/stm32f030_blink_uart.bin");
    let run_out = Command::new(cli_bin())
        .args([
            "run",
            fw.to_str().unwrap(),
            "--mcu",
            "stm32f030",
            "--plugin",
            plugin_path.to_str().unwrap(),
            "--max-cycles",
            "1000",
        ])
        .output()
        .unwrap();
    let run_stderr = String::from_utf8_lossy(&run_out.stderr);
    assert!(run_out.status.success(), "stderr: {run_stderr}");
    assert!(run_stderr.contains("cli_sensor"), "stderr: {run_stderr}");

    let dbg_out = Command::new(cli_bin())
        .args([
            "debug",
            fw.to_str().unwrap(),
            "--mcu",
            "stm32f030",
            "--plugin",
            plugin_path.to_str().unwrap(),
            "--cmd",
            "plugin list; plugin clear; plugin list; q",
        ])
        .output()
        .unwrap();
    let dbg_stdout = String::from_utf8_lossy(&dbg_out.stdout);
    let _ = std::fs::remove_file(&plugin_path);
    assert!(
        dbg_out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&dbg_out.stderr)
    );
    assert!(dbg_stdout.contains("cli_sensor"), "stdout:\n{dbg_stdout}");
    assert!(dbg_stdout.contains("Plugins: []"), "stdout:\n{dbg_stdout}");
}

#[test]
fn debug_stm32f030_breakpoint_and_continue() {
    use std::io::Write;
    use std::process::Stdio;

    let fw = repo_root().join("examples/firmware/stm32f030_blink_uart.bin");
    let mut child = Command::new(cli_bin())
        .args(["debug", fw.to_str().unwrap(), "--mcu", "stm32f030"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();

    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"si 2\nregs\nc 200000\nuart\nq\n")
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("xPSR="), "stdout:\n{stdout}");
    assert!(stdout.contains("Hello STM32F030!"), "stdout:\n{stdout}");
}

#[test]
fn debug_esp32c3_step_and_continue() {
    let fw = repo_root().join("examples/firmware/esp32c3_oled_rgb_adc.bin");
    let out = Command::new(cli_bin())
        .args([
            "debug",
            fw.to_str().unwrap(),
            "--mcu",
            "esp32-c3",
            "--cmd",
            "si 3; regs; dasm 4; c 200000; uart; q",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("mstatus="), "stdout:\n{stdout}");
    assert!(
        stdout.contains("Hello ESP32-C3 RV32IMC!"),
        "stdout:\n{stdout}"
    );
}

#[test]
fn run_and_disasm_new_five_stm32_families() {
    let cases = [
        ("stm32c031c6t6", "c031_ioport_vtor_uart.bin", "C0"),
        ("stm32g071rbt6", "g071_ucpd_dac_tim15.bin", "G0"),
        ("stm32l476rgt6", "l476_fpu_sram2_lpuart.bin", "L4"),
        ("stm32h743vit6", "h743_axi_itcm_fpu_eth.bin", "H7"),
        ("stm32wb55rgv6", "wb55_ipcc_hsem_lpuart.bin", "WB"),
    ];
    for (mcu, file, expected_uart) in cases {
        let fw = repo_root().join("tests/firmware/stm32/bin").join(file);
        let run_out = Command::new(cli_bin())
            .args([
                "run",
                fw.to_str().unwrap(),
                "--mcu",
                mcu,
                "--max-cycles",
                "200000",
            ])
            .output()
            .unwrap();
        assert!(
            run_out.status.success(),
            "{mcu} stderr: {}",
            String::from_utf8_lossy(&run_out.stderr)
        );
        let stdout = String::from_utf8_lossy(&run_out.stdout);
        assert!(
            stdout.contains(expected_uart),
            "{mcu} expected UART '{expected_uart}' in:\n{stdout}"
        );
        assert!(stdout.contains("xPSR="), "{mcu} stdout:\n{stdout}");

        let dis_out = Command::new(cli_bin())
            .args([
                "disasm",
                fw.to_str().unwrap(),
                "08000008",
                "8",
                "--mcu",
                mcu,
            ])
            .output()
            .unwrap();
        assert!(
            dis_out.status.success(),
            "{mcu} disasm stderr: {}",
            String::from_utf8_lossy(&dis_out.stderr)
        );
        let dstdout = String::from_utf8_lossy(&dis_out.stdout);
        assert!(dstdout.contains(mcu), "{mcu} disasm stdout:\n{dstdout}");
    }
}
