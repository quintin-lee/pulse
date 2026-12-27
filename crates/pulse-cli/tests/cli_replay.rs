//! `pulse-cli replay` 集成测试：确定性回放与黄金基线比对（多架构）。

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

fn repo(rel: &str) -> String {
    repo_root().join(rel).to_string_lossy().into_owned()
}

#[test]
fn replay_is_deterministic_across_architectures() {
    let cases: &[(&str, &str, &str)] = &[
        ("stc89c52rc", "examples/firmware/marquee_uart.hex", "300000"),
        (
            "stm32f030",
            "examples/firmware/stm32f030_blink_uart.bin",
            "200000",
        ),
        (
            "stm32f407zet6",
            "examples/firmware/stm32f407_explorer_demo.bin",
            "200000",
        ),
        (
            "esp32-c3",
            "examples/firmware/esp32c3_oled_rgb_adc.bin",
            "200000",
        ),
    ];
    for (mcu, fw, cycles) in cases {
        let out = Command::new(cli_bin())
            .args([
                "replay",
                &repo(fw),
                "--mcu",
                mcu,
                "--max-cycles",
                cycles,
                "--repeat",
                "2",
            ])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{mcu} replay failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(stdout.contains("确定性回放一致"), "{mcu} stdout:\n{stdout}");
    }
}

#[test]
fn replay_matches_checked_in_golden_baselines() {
    // 每个基线文件记录的是对应 --max-cycles 下的帧序列，必须用相同参数重放
    let baselines: &[(&str, &str, &str, &str)] = &[
        (
            "stc89c52rc",
            "examples/firmware/marquee_uart.hex",
            "tests/firmware/replay/stc89c52rc_marquee.hex.txt",
            "300000",
        ),
        (
            "stm32f030",
            "examples/firmware/stm32f030_blink_uart.bin",
            "tests/firmware/replay/stm32f030_blink.bin.txt",
            "200000",
        ),
        (
            "stm32f407zet6",
            "examples/firmware/stm32f407_explorer_demo.bin",
            "tests/firmware/replay/stm32f407_explorer.bin.txt",
            "200000",
        ),
        (
            "esp32-c3",
            "examples/firmware/esp32c3_oled_rgb_adc.bin",
            "tests/firmware/replay/esp32c3_oled.bin.txt",
            "200000",
        ),
    ];
    for (mcu, fw, baseline, cycles) in baselines {
        let out = Command::new(cli_bin())
            .args([
                "replay",
                &repo(fw),
                "--mcu",
                mcu,
                "--max-cycles",
                cycles,
                "--baseline",
                &repo(baseline),
            ])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{mcu} baseline mismatch: {}\nstdout: {}",
            String::from_utf8_lossy(&out.stderr),
            String::from_utf8_lossy(&out.stdout)
        );
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.contains("回放指纹与基线一致"),
            "{mcu} stdout:\n{stdout}"
        );
    }
}

#[test]
fn replay_detects_a_tampered_baseline() {
    let tmp = std::env::temp_dir().join(format!("pulse-replay-bad-{}.txt", std::process::id()));
    std::fs::write(
        &tmp,
        "mcu_id stc89c52rc\n\
         frame_budget 100000\n\
         frame 0000000000000000 00000000 100000\n\
         frame 0000000000000001 00000000 200000\n\
         frame 0000000000000002 00000000 300000\n",
    )
    .unwrap();
    let out = Command::new(cli_bin())
        .args([
            "replay",
            &repo("examples/firmware/marquee_uart.hex"),
            "--mcu",
            "stc89c52rc",
            "--max-cycles",
            "300000",
            "--baseline",
            tmp.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    let _ = std::fs::remove_file(&tmp);
    assert!(!out.status.success(), "tampered baseline should fail");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("分叉") && stderr.contains("帧 0"),
        "stderr:\n{stderr}"
    );
}

#[test]
fn replay_rejects_unknown_mcu_and_bad_args() {
    let out = Command::new(cli_bin())
        .args([
            "replay",
            &repo("examples/firmware/marquee_uart.hex"),
            "--mcu",
            "no-such-mcu",
        ])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));

    let out = Command::new(cli_bin())
        .args([
            "replay",
            &repo("examples/firmware/marquee_uart.hex"),
            "--bogus",
        ])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
}
