//! 跨语言守卫：前端 SVD 面板与积木 C 代码生成器里的外设基址必须被 Rust 内核路由表实际映射。
//!
//! 前端在 `apps/web/src/backend/svd/*.ts`（SVD 面板）与 `apps/web/src/blocks/codegen/armCm.ts`
//! （积木生成的 C 代码）各保存了一份 STM32 外设地址，Rust 侧的
//! `Stm32Peripherals::decode_addr` 才是真正的地址路由。两边手工同步，任何一边漏改都会
//! 让 SVD 面板展示不存在的寄存器，或让生成的代码写到被静默忽略的地址。

use std::path::PathBuf;

use pulse_core::arch::McuProfile;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("workspace root")
        .to_path_buf()
}

fn read(rel: &str) -> String {
    let path = repo_root().join(rel);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("reading {}: {e}", path.display()))
}

/// 提取文件里所有形如 `baseAddr: 0x4002_3800` 的基址及其偏移
fn extract_base_addrs(src: &str) -> Vec<(u32, usize)> {
    let mut out = Vec::new();
    let needle = "baseAddr: 0x";
    let mut cursor = 0usize;
    while let Some(rel) = src[cursor..].find(needle) {
        let start = cursor + rel + needle.len();
        let mut end = start;
        while end < src.len()
            && (src.as_bytes()[end].is_ascii_alphanumeric() || src.as_bytes()[end] == b'_')
        {
            end += 1;
        }
        let raw = src[start..end].replace('_', "");
        if let Ok(v) = u32::from_str_radix(&raw, 16) {
            out.push((v, start));
        }
        cursor = end;
    }
    out
}

/// `baseAddr` 前面最近的 `id: "..."`，便于失败报告可读
fn nearest_id(src: &str, base_pos: usize) -> String {
    let head = &src[..base_pos];
    match head.rfind("id: \"") {
        Some(idx) => {
            let rest = &head[idx + 5..];
            rest.find('"')
                .map(|e| rest[..e].to_string())
                .unwrap_or_default()
        }
        None => String::new(),
    }
}

/// 某型号的 Rust 内核路由表能映射的地址集合，通过构造 `ArmCmMcu` 再对 `maps_address` 采样？
/// 不采样：`decode_addr` 是纯地址区间判断，`maps_address` 对单地址的询问即可。
fn assert_all_mapped(label: &str, profile: &'static McuProfile, file: &str) -> usize {
    let mcu = pulse_arm_cm::ArmCmMcu::with_profile(profile);
    let src_file = read(file);
    let entries = extract_base_addrs(&src_file);
    assert!(!entries.is_empty(), "{file} 未提取到任何 baseAddr");

    let mut checked = 0usize;
    let mut missing = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for (addr, pos) in entries {
        if addr < 0x4000_0000 || !seen.insert(addr) {
            continue;
        }
        checked += 1;
        if !mcu.periph.maps_address(addr) {
            missing.push(format!(
                "{label} {file}: {} baseAddr=0x{addr:08X} 未被 Rust decode_addr 映射",
                nearest_id(&src_file, pos)
            ));
        }
    }
    assert!(
        missing.is_empty(),
        "{} 个地址未被内核映射:\n{}",
        missing.len(),
        missing.join("\n")
    );
    checked
}

#[test]
fn f4_svd_addresses_are_mapped_by_core() {
    let n = assert_all_mapped(
        "F4",
        &pulse_arm_cm::profiles::PROFILE_STM32F407ZET6,
        "apps/web/src/backend/svd/stm32f4.ts",
    );
    assert!(n >= 20, "checked only {n} F4 addresses");
}

#[test]
fn f1_svd_addresses_are_mapped_by_core() {
    let n = assert_all_mapped(
        "F1",
        &pulse_arm_cm::profiles::PROFILE_STM32F103C8T6,
        "apps/web/src/backend/svd/stm32f1.ts",
    );
    assert!(n >= 8, "checked only {n} F1 addresses");
}

#[test]
fn f0_svd_addresses_are_mapped_by_core() {
    let n = assert_all_mapped(
        "F0",
        &pulse_arm_cm::profiles::PROFILE_STM32F030,
        "apps/web/src/backend/svd/stm32f0.ts",
    );
    assert!(n >= 4, "checked only {n} F0 addresses");
}

#[test]
fn shared_svd_addresses_are_mapped_by_core() {
    // 共享组被 F0/F1/F4 等家族共用；以 F1 为基准验证（共享组不含 F4-only 外设）
    let n = assert_all_mapped(
        "shared",
        &pulse_arm_cm::profiles::PROFILE_STM32F103C8T6,
        "apps/web/src/backend/svd/stm32Shared.ts",
    );
    assert!(n >= 8, "checked only {n} shared addresses");
}

#[test]
fn modern_family_svd_addresses_are_mapped_by_core() {
    // C0/G0/L4/H7/WB 的 SVD 组通过 stm32Builders 构造，baseAddr 以字面量出现在各家族文件
    let cases: &[(&str, &'static McuProfile, &[u32])] = &[
        (
            "C0",
            &pulse_arm_cm::profiles::PROFILE_STM32C031C6T6,
            &[0x4002_1000, 0x5000_0000, 0x4002_1800],
        ),
        (
            "G0",
            &pulse_arm_cm::profiles::PROFILE_STM32G071RBT6,
            &[0x5000_0000, 0x4000_A000],
        ),
        (
            "L4",
            &pulse_arm_cm::profiles::PROFILE_STM32L476RGT6,
            &[0x4800_0000, 0x4000_8000],
        ),
        (
            "H7",
            &pulse_arm_cm::profiles::PROFILE_STM32H743VIT6,
            &[0x5802_0000],
        ),
        (
            "WB",
            &pulse_arm_cm::profiles::PROFILE_STM32WB55RGV6,
            &[0x5800_0C00, 0x5800_1400],
        ),
    ];
    for (label, profile, addrs) in cases {
        let mcu = pulse_arm_cm::ArmCmMcu::with_profile(profile);
        for &addr in *addrs {
            assert!(
                mcu.periph.maps_address(addr),
                "{label} 地址 0x{addr:08X} 未被 {} 的内核映射",
                profile.id
            );
        }
    }
}

/// 解析 `FAMILY_REGS` 里某族的某个字段（如 `gpioBase: 0x40010800`）
fn family_field(block: &str, key_name: &str) -> Option<u32> {
    let pos = block.find(&format!("{key_name}: "))?;
    let after = block[pos + key_name.len() + 2..].trim_start();
    let after = after.strip_prefix("0x").unwrap_or(after);
    let hex: String = after
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    u32::from_str_radix(&hex.replace('_', ""), 16).ok()
}

#[test]
fn block_codegen_arm_cm_addresses_are_mapped_by_core() {
    // apps/web/src/blocks/codegen/armCm.ts 的 FAMILY_REGS 会把这些地址写进生成的 C 代码
    let src = read("apps/web/src/blocks/codegen/armCm.ts");
    let cases: &[(&str, &'static McuProfile)] = &[
        ("F1", &pulse_arm_cm::profiles::PROFILE_STM32F103C8T6),
        ("F4", &pulse_arm_cm::profiles::PROFILE_STM32F407ZET6),
        ("F0", &pulse_arm_cm::profiles::PROFILE_STM32F030),
        ("C0", &pulse_arm_cm::profiles::PROFILE_STM32C031C6T6),
        ("G0", &pulse_arm_cm::profiles::PROFILE_STM32G071RBT6),
        ("L4", &pulse_arm_cm::profiles::PROFILE_STM32L476RGT6),
        ("H7", &pulse_arm_cm::profiles::PROFILE_STM32H743VIT6),
        ("WB", &pulse_arm_cm::profiles::PROFILE_STM32WB55RGV6),
    ];

    for (key, profile) in cases {
        let start = src
            .find(&format!("\n  {key}: {{"))
            .unwrap_or_else(|| panic!("armCm.ts 未找到族 {key}"));
        let rest = &src[start..];
        let end = rest.find("\n  },").unwrap_or(rest.len());
        let block = &rest[..end];

        let mcu = pulse_arm_cm::ArmCmMcu::with_profile(profile);
        let mut found = 0usize;
        for key_name in ["gpioBase", "rccGpioReg", "usart1Base"] {
            let Some(addr) = family_field(block, key_name) else {
                continue;
            };
            found += 1;
            assert!(
                mcu.periph.maps_address(addr),
                "armCm.ts {key} {key_name}=0x{addr:08X} 未被 {} 的内核映射",
                profile.id
            );
        }
        assert!(found >= 2, "armCm.ts 族 {key} 未找到预期地址字段");
    }
}
