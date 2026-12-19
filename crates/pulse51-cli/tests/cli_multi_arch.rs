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
    env!("CARGO_BIN_EXE_pulse51-cli")
}

#[test]
fn mcus_lists_all_architectures() {
    let out = Command::new(cli_bin()).arg("mcus").output().unwrap();
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    for id in [
        "stc89c52rc",
        "stm32f030",
        "stm32f103c8t6",
        "esp32-c3",
        "esp32-devkitc-v4",
    ] {
        assert!(stdout.contains(id), "missing profile {id} in:\n{stdout}");
    }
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
