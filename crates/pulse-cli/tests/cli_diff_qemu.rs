//! `pulse-cli diff-qemu` 集成测试：用宿主 qemu-system-arm 作为 32 位内核的外部参考。
//! 未安装 QEMU 时整组测试直接通过（CI 的 rust job 不保证有 QEMU，diff-test job 可单独安装）。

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

fn qemu_available() -> bool {
    Command::new("qemu-system-arm")
        .arg("--version")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn corpus(name: &str) -> PathBuf {
    repo_root()
        .join("tests")
        .join("firmware")
        .join("diff")
        .join(name)
}

#[test]
fn diff_qemu_matches_qemu_for_cortex_m3_and_m4f() {
    if !qemu_available() {
        eprintln!("skip: qemu-system-arm not installed");
        return;
    }

    let m3 = Command::new(cli_bin())
        .args([
            "diff-qemu",
            corpus("cortexm_alu.elf").to_str().unwrap(),
            "--mcu",
            "stm32f103c8t6",
            "--max-steps",
            "500",
        ])
        .output()
        .unwrap();
    assert!(
        m3.status.success(),
        "m3 diff-qemu stderr:\n{}",
        String::from_utf8_lossy(&m3.stderr)
    );
    let stdout = String::from_utf8_lossy(&m3.stdout);
    assert!(stdout.contains("PASS: 500"), "m3 stdout:\n{stdout}");

    let m4f = Command::new(cli_bin())
        .args([
            "diff-qemu",
            corpus("cortexm4f_fpu.elf").to_str().unwrap(),
            "--mcu",
            "stm32f407zet6",
            "--max-steps",
            "400",
        ])
        .output()
        .unwrap();
    assert!(
        m4f.status.success(),
        "m4f diff-qemu stderr:\n{}",
        String::from_utf8_lossy(&m4f.stderr)
    );
    let stdout = String::from_utf8_lossy(&m4f.stdout);
    assert!(stdout.contains("PASS: 400"), "m4f stdout:\n{stdout}");
}

#[test]
fn diff_qemu_rejects_unsupported_mcu_with_exit_code_2() {
    let out = Command::new(cli_bin())
        .args([
            "diff-qemu",
            corpus("cortexm_alu.elf").to_str().unwrap(),
            "--mcu",
            "stc89c52rc",
        ])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("Cortex-M") || stderr.contains("未知 MCU"),
        "stderr:\n{stderr}"
    );

    let out = Command::new(cli_bin())
        .args([
            "diff-qemu",
            corpus("cortexm_alu.elf").to_str().unwrap(),
            "--mcu",
            "stm32l476rgt6",
        ])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(stderr.contains("QEMU"), "stderr:\n{stderr}");
}
