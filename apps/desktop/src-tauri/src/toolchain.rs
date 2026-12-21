use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use pulse_sim::{McuArch, McuProfile, RuntimeEngine};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainInfoDto {
    pub arch: String,
    pub compiler: String,
    pub available: bool,
    pub version: Option<String>,
    pub install_hint: String,
}

pub enum CompiledArtifact {
    IntelHex {
        src: PathBuf,
        output_path: PathBuf,
        hex: String,
        cdb: String,
        log: String,
        toolchain: String,
    },
    Elf {
        src: PathBuf,
        output_path: PathBuf,
        elf_bytes: Vec<u8>,
        log: String,
        toolchain: String,
    },
}

fn terminate_child(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        extern "C" {
            fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
        }
        // 在 wait() 回收子进程前向整个进程组发送 SIGKILL，避免 PID/PGID 被复用
        if let Ok(pgid) = std::ffi::c_int::try_from(child.id()) {
            if pgid > 0 {
                const SIGKILL: std::ffi::c_int = 9;
                unsafe {
                    kill(-pgid, SIGKILL);
                }
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// 运行外部命令并在超时后强制结束子进程（Unix 下终止整个进程组），同时后台线程排空 stdout/stderr 避免管道写满死锁
pub fn run_command_with_timeout(
    cmd: &mut std::process::Command,
    timeout: Duration,
    tool_label: &str,
) -> Result<std::process::Output, String> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法执行 {tool_label}（请确认已安装并在 PATH 中）: {e}"))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    terminate_child(&mut child);
                    // 超时分支丢弃输出并直接 drop 线程句柄，避免脱离进程组的孙进程仍持有管道写端导致阻塞
                    drop(stdout_handle);
                    drop(stderr_handle);
                    return Err(format!(
                        "{tool_label} 执行超时（超过 {} 秒）",
                        timeout.as_secs()
                    ));
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(e) => {
                terminate_child(&mut child);
                drop(stdout_handle);
                drop(stderr_handle);
                return Err(format!("等待 {tool_label} 退出失败: {e}"));
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

fn probe_compiler_version(bin: &str) -> Option<String> {
    let mut cmd = std::process::Command::new(bin);
    cmd.arg("--version");
    let out = run_command_with_timeout(&mut cmd, Duration::from_secs(3), bin).ok()?;
    if !out.status.success() {
        return None;
    }
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(ToString::to_string)
}

fn find_riscv_gcc() -> Option<(&'static str, String)> {
    for bin in [
        "riscv32-esp-elf-gcc",
        "riscv32-unknown-elf-gcc",
        "riscv64-unknown-elf-gcc",
    ] {
        if let Some(ver) = probe_compiler_version(bin) {
            return Some((bin, ver));
        }
    }
    None
}

/// 探测宿主机上可用的多架构 C 编译器工具链
pub fn detect_toolchains() -> Vec<ToolchainInfoDto> {
    let sdcc_ver = probe_compiler_version("sdcc");
    let arm_ver = probe_compiler_version("arm-none-eabi-gcc");
    let rv = find_riscv_gcc();

    vec![
        ToolchainInfoDto {
            arch: "mcs51".into(),
            compiler: "sdcc".into(),
            available: sdcc_ver.is_some(),
            version: sdcc_ver,
            install_hint: "安装 sdcc（如 apt install sdcc / pacman -S sdcc / brew install sdcc）"
                .into(),
        },
        ToolchainInfoDto {
            arch: "arm-cm".into(),
            compiler: "arm-none-eabi-gcc".into(),
            available: arm_ver.is_some(),
            version: arm_ver,
            install_hint:
                "安装 ARM GCC（如 apt install gcc-arm-none-eabi / pacman -S arm-none-eabi-gcc）"
                    .into(),
        },
        ToolchainInfoDto {
            arch: "riscv32".into(),
            compiler: rv
                .as_ref()
                .map(|(b, _)| (*b).to_string())
                .unwrap_or_else(|| "riscv32-esp-elf-gcc".into()),
            available: rv.is_some(),
            version: rv.map(|(_, v)| v),
            install_hint:
                "安装 riscv32-esp-elf-gcc 或 riscv32-unknown-elf-gcc / riscv64-unknown-elf-gcc"
                    .into(),
        },
    ]
}

fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
                return PathBuf::from(format!(r"\\{stripped}"));
            }
            if let Some(stripped) = s.strip_prefix(r"\\?\") {
                return PathBuf::from(stripped);
            }
        }
    }
    path
}

fn prepare_build_paths(c_path: &str) -> Result<(PathBuf, PathBuf, String), String> {
    let src = strip_windows_verbatim_prefix(
        PathBuf::from(c_path)
            .canonicalize()
            .map_err(|e| format!("无法定位源文件 {c_path}: {e}"))?,
    );
    if !src
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("c"))
    {
        return Err("仅支持编译 .c 源文件".into());
    }
    let out_dir = src.parent().ok_or("无效源文件路径")?.join(".pulse-build");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("main")
        .to_string();
    Ok((src, out_dir, stem))
}

pub fn generate_arm_linker_script(profile: &McuProfile) -> String {
    let flash_kb = (profile.rom_size / 1024).max(16);
    let ram_kb = (profile.iram_size / 1024).max(4);
    format!(
        r#"MEMORY
{{
  FLASH (rx)  : ORIGIN = {:#010X}, LENGTH = {flash_kb}K
  RAM   (rwx) : ORIGIN = {:#010X}, LENGTH = {ram_kb}K
}}

_estack = ORIGIN(RAM) + LENGTH(RAM);

SECTIONS
{{
  .isr_vector : {{
    KEEP(*(.isr_vector))
  }} > FLASH

  .text : ALIGN(4) {{
    *(.text*)
    *(.rodata*)
    _etext = .;
  }} > FLASH

  _sidata = LOADADDR(.data);
  .data : ALIGN(4) {{
    _sdata = .;
    *(.data*)
    _edata = .;
  }} > RAM AT > FLASH

  .bss (NOLOAD) : ALIGN(4) {{
    _sbss = .;
    *(.bss*)
    *(COMMON)
    _ebss = .;
  }} > RAM
}}
"#,
        profile.flash_base, profile.ram_base
    )
}

pub fn generate_arm_startup_c() -> &'static str {
    r#"#include <stdint.h>

extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
extern int main(void);

void Default_Handler(void) { while (1) {} }
void NMI_Handler(void) __attribute__((weak, alias("Default_Handler")));
void HardFault_Handler(void) __attribute__((weak, alias("Default_Handler")));
void MemManage_Handler(void) __attribute__((weak, alias("Default_Handler")));
void BusFault_Handler(void) __attribute__((weak, alias("Default_Handler")));
void UsageFault_Handler(void) __attribute__((weak, alias("Default_Handler")));
void SVC_Handler(void) __attribute__((weak, alias("Default_Handler")));
void PendSV_Handler(void) __attribute__((weak, alias("Default_Handler")));
void SysTick_Handler(void) __attribute__((weak, alias("Default_Handler")));

void Reset_Handler(void) {
  uint32_t *src = &_sidata;
  uint32_t *dst = &_sdata;
  while (dst < &_edata) { *dst++ = *src++; }
  dst = &_sbss;
  while (dst < &_ebss) { *dst++ = 0; }
  (void)main();
  while (1) {}
}

__attribute__((section(".isr_vector"), used))
const void *g_vectors[98] = {
  (const void *)&_estack,
  (const void *)Reset_Handler,
  (const void *)NMI_Handler,
  (const void *)HardFault_Handler,
  (const void *)MemManage_Handler,
  (const void *)BusFault_Handler,
  (const void *)UsageFault_Handler,
  0, 0, 0, 0,
  (const void *)SVC_Handler,
  0, 0,
  (const void *)PendSV_Handler,
  (const void *)SysTick_Handler,
  [16 ... 97] = (const void *)Default_Handler,
};
"#
}

pub fn generate_riscv_linker_script(profile: &McuProfile) -> String {
    let flash_kb = (profile.rom_size / 1024).max(64);
    let ram_kb = (profile.iram_size / 1024).max(16);
    format!(
        r#"ENTRY(_start)
MEMORY
{{
  IROM (rx)  : ORIGIN = {:#010X}, LENGTH = {flash_kb}K
  DRAM (rwx) : ORIGIN = {:#010X}, LENGTH = {ram_kb}K
}}

_estack = ORIGIN(DRAM) + LENGTH(DRAM);

SECTIONS
{{
  .text : ALIGN(4) {{
    KEEP(*(.text.init))
    *(.text*)
    *(.rodata*)
    _etext = .;
  }} > IROM

  _sidata = LOADADDR(.data);
  .data : ALIGN(4) {{
    _sdata = .;
    *(.data*)
    *(.sdata*)
    _edata = .;
  }} > DRAM AT > IROM
  PROVIDE(__global_pointer$ = _sdata + 0x800);

  .bss (NOLOAD) : ALIGN(4) {{
    _sbss = .;
    *(.bss*)
    *(.sbss*)
    *(COMMON)
    _ebss = .;
  }} > DRAM
}}
"#,
        profile.flash_base, profile.ram_base
    )
}

pub fn generate_riscv_startup_s() -> &'static str {
    r#"  .section .text.init
  .global _start
_start:
  .option push
  .option norelax
  la gp, __global_pointer$
  .option pop
  la sp, _estack
  la t0, _sidata
  la t1, _sdata
  la t2, _edata
1:
  bgeu t1, t2, 2f
  lw t3, 0(t0)
  sw t3, 0(t1)
  addi t0, t0, 4
  addi t1, t1, 4
  j 1b
2:
  la t1, _sbss
  la t2, _ebss
3:
  bgeu t1, t2, 4f
  sw zero, 0(t1)
  addi t1, t1, 4
  j 3b
4:
  call main
5:
  j 5b
"#
}

pub fn compile_with_sdcc_artifact(c_path: &str) -> Result<CompiledArtifact, String> {
    let (src, out_dir, stem) = prepare_build_paths(c_path)?;
    let ihx_path = out_dir.join(format!("{stem}.ihx"));
    let cdb_path = out_dir.join(format!("{stem}.cdb"));

    let mut cmd = std::process::Command::new("sdcc");
    cmd.args(["-mmcs51", "--debug", "--model-small", "-o"])
        .arg(&ihx_path)
        .arg(&src);
    let out = run_command_with_timeout(&mut cmd, Duration::from_secs(30), "sdcc")?;
    let log = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !out.status.success() {
        return Err(if log.trim().is_empty() {
            "sdcc 编译失败".into()
        } else {
            log
        });
    }

    let hex = std::fs::read_to_string(&ihx_path).map_err(|e| e.to_string())?;
    let cdb = std::fs::read_to_string(&cdb_path).unwrap_or_default();
    Ok(CompiledArtifact::IntelHex {
        src,
        output_path: ihx_path,
        hex,
        cdb,
        log,
        toolchain: "sdcc".into(),
    })
}

fn compile_with_arm_gcc(c_path: &str, profile: &McuProfile) -> Result<CompiledArtifact, String> {
    let (src, out_dir, stem) = prepare_build_paths(c_path)?;
    let ld_path = out_dir.join("pulse_arm.ld");
    let startup_path = out_dir.join("pulse_arm_startup.c");
    let elf_path = out_dir.join(format!("{stem}.elf"));
    std::fs::write(&ld_path, generate_arm_linker_script(profile))
        .map_err(|e| format!("写入链接脚本失败: {e}"))?;
    let startup_src = if profile.family == "STM32F4" {
        generate_arm_startup_c().replace(
            "  (void)main();",
            "  (*(volatile uint32_t *)0xE000ED88u) |= (0xFu << 20); /* Enable CP10/CP11 FPU */\n  __asm__ volatile (\"dsb; isb\");\n  (void)main();",
        )
    } else {
        generate_arm_startup_c().to_string()
    };
    std::fs::write(&startup_path, startup_src).map_err(|e| format!("写入启动文件失败: {e}"))?;

    let mcpu = match profile.family {
        "STM32F4" => "cortex-m4",
        "STM32F1" => "cortex-m3",
        _ => "cortex-m0",
    };

    let mut cmd = std::process::Command::new("arm-none-eabi-gcc");
    cmd.args([&format!("-mcpu={mcpu}"), "-mthumb"]);
    if profile.family == "STM32F4" {
        cmd.args(["-mfpu=fpv4-sp-d16", "-mfloat-abi=hard"]);
    }
    cmd.args([
        "-g",
        "-O1",
        "-ffreestanding",
        "-ffunction-sections",
        "-fdata-sections",
        "-nostdlib",
        "-Wl,--gc-sections",
        "-T",
    ])
    .arg(&ld_path)
    .arg(&startup_path)
    .arg(&src)
    .arg("-o")
    .arg(&elf_path)
    .arg("-lgcc");

    let out = run_command_with_timeout(&mut cmd, Duration::from_secs(30), "arm-none-eabi-gcc")?;
    let log = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !out.status.success() {
        return Err(if log.trim().is_empty() {
            "arm-none-eabi-gcc 编译失败".into()
        } else {
            log
        });
    }

    let elf_bytes = std::fs::read(&elf_path).map_err(|e| e.to_string())?;
    Ok(CompiledArtifact::Elf {
        src,
        output_path: elf_path,
        elf_bytes,
        log,
        toolchain: "arm-none-eabi-gcc".into(),
    })
}

fn compile_with_riscv_gcc(c_path: &str, profile: &McuProfile) -> Result<CompiledArtifact, String> {
    let (gcc_bin, _) = find_riscv_gcc().ok_or_else(|| {
        "未找到 RISC-V GCC（需要 riscv32-esp-elf-gcc、riscv32-unknown-elf-gcc 或 riscv64-unknown-elf-gcc）"
            .to_string()
    })?;
    let (src, out_dir, stem) = prepare_build_paths(c_path)?;
    let ld_path = out_dir.join("pulse_rv32.ld");
    let startup_path = out_dir.join("pulse_rv32_startup.S");
    let elf_path = out_dir.join(format!("{stem}.elf"));
    std::fs::write(&ld_path, generate_riscv_linker_script(profile))
        .map_err(|e| format!("写入链接脚本失败: {e}"))?;
    std::fs::write(&startup_path, generate_riscv_startup_s())
        .map_err(|e| format!("写入启动文件失败: {e}"))?;

    let mut cmd = std::process::Command::new(gcc_bin);
    cmd.args([
        "-march=rv32imc",
        "-mabi=ilp32",
        "-g",
        "-O1",
        "-ffreestanding",
        "-ffunction-sections",
        "-fdata-sections",
        "-nostdlib",
        "-Wl,--gc-sections",
        "-T",
    ])
    .arg(&ld_path)
    .arg(&startup_path)
    .arg(&src)
    .arg("-o")
    .arg(&elf_path)
    .arg("-lgcc");

    let out = run_command_with_timeout(&mut cmd, Duration::from_secs(30), gcc_bin)?;
    let log = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !out.status.success() {
        return Err(if log.trim().is_empty() {
            format!("{gcc_bin} 编译失败")
        } else {
            log
        });
    }

    let elf_bytes = std::fs::read(&elf_path).map_err(|e| e.to_string())?;
    Ok(CompiledArtifact::Elf {
        src,
        output_path: elf_path,
        elf_bytes,
        log,
        toolchain: gcc_bin.into(),
    })
}

/// 按当前激活 MCU 档案选择对应编译器编译 `.c` 源码
pub fn compile_c_for_profile(
    c_path: &str,
    profile: &McuProfile,
) -> Result<CompiledArtifact, String> {
    if profile.runtime_engine == RuntimeEngine::Qemu || profile.arch == McuArch::Xtensa {
        return Err(format!(
            "{} 为 ESP-IDF / QEMU 型号，请使用 `idf.py build` 构建后通过“加载固件”导入 .elf 或 flasher_args 镜像",
            profile.name
        ));
    }
    match profile.arch {
        McuArch::Mcs51 => compile_with_sdcc_artifact(c_path),
        McuArch::ArmCortexM => compile_with_arm_gcc(c_path, profile),
        McuArch::Riscv32 => compile_with_riscv_gcc(c_path, profile),
        McuArch::Xtensa => unreachable!(),
    }
}

pub fn toolchain_label_for_profile(profile: &McuProfile) -> &'static str {
    match profile.arch {
        McuArch::Mcs51 => "sdcc",
        McuArch::ArmCortexM => "arm-none-eabi-gcc",
        McuArch::Riscv32 => "riscv32-gcc",
        McuArch::Xtensa => "idf.py",
    }
}

/// 将外部文件（或子目录路径）安全解析到当前工程根目录内，阻止路径穿越
pub fn resolve_safe_source_file(
    raw_name: &str,
    root: Option<&Path>,
    c_source: Option<&Path>,
) -> Option<PathBuf> {
    let p = Path::new(raw_name);
    if p.is_absolute() {
        let canon = p.canonicalize().ok()?;
        if let Some(cs) = c_source.and_then(|s| s.canonicalize().ok()) {
            if canon == cs {
                return Some(canon);
            }
        }
        if let Some(r) = root.and_then(|d| d.canonicalize().ok()) {
            if canon.starts_with(&r) && canon.is_file() {
                return Some(canon);
            }
        }
        return None;
    }

    let dir = root?;
    let canon_root = dir.canonicalize().ok()?;
    // 若包含上级目录引用，回退到纯基名并校验仍在 root 下
    let has_parent = p
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir));
    let candidate = if has_parent {
        dir.join(p.file_name()?)
    } else {
        dir.join(p)
    };
    let canon = candidate.canonicalize().ok()?;
    (canon.starts_with(&canon_root) && canon.is_file()).then_some(canon)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_sim::find_mcu_profile;

    #[test]
    fn generates_valid_arm_and_riscv_linker_and_startup_artifacts() {
        let f0 = find_mcu_profile("stm32f030").unwrap();
        let arm_ld = generate_arm_linker_script(f0);
        assert!(arm_ld.contains("0x08000000"));
        assert!(arm_ld.contains("0x20000000"));
        assert!(generate_arm_startup_c().contains("Reset_Handler"));

        let c3 = find_mcu_profile("esp32-c3").unwrap();
        let rv_ld = generate_riscv_linker_script(c3);
        assert!(rv_ld.contains("0x42000000"));
        assert!(rv_ld.contains("0x3FC80000"));
        assert!(generate_riscv_startup_s().contains("_start:"));
    }

    #[test]
    fn detect_toolchains_returns_all_supported_arches() {
        let list = detect_toolchains();
        let arches: Vec<&str> = list.iter().map(|t| t.arch.as_str()).collect();
        assert_eq!(arches, vec!["mcs51", "arm-cm", "riscv32"]);
    }

    #[test]
    fn qemu_arch_compile_returns_idf_guidance() {
        let esp = find_mcu_profile("esp32-devkitc-v4").unwrap();
        let err = compile_c_for_profile("main.c", esp)
            .err()
            .expect("QEMU arch must guide user to idf.py");
        assert!(err.contains("idf.py build"), "err={err}");
    }

    #[test]
    fn tft_demo_firmware_compiles_and_renders_expected_pixels() {
        use pulse_sim::display::{SpiTftBinding, TftController};
        use pulse_sim::{FirmwareImage, Simulator};

        if probe_compiler_version("arm-none-eabi-gcc").is_none() {
            return;
        }
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .expect("repo root");

        let px = |rgba: &[u8], w: usize, x: usize, y: usize| -> [u8; 4] {
            let o = (y * w + x) * 4;
            [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]]
        };

        let tmp_dir = std::env::temp_dir().join(format!("pulse-tft-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&tmp_dir);

        let compile_elf = |rel: &str, mcu: &str| -> Vec<u8> {
            let profile = find_mcu_profile(mcu).unwrap();
            let src_path = repo_root.join(rel);
            let dst_path = tmp_dir.join(src_path.file_name().unwrap());
            std::fs::copy(&src_path, &dst_path).unwrap();
            match compile_c_for_profile(dst_path.to_str().unwrap(), profile)
                .unwrap_or_else(|e| panic!("compile {rel} failed: {e}"))
            {
                CompiledArtifact::Elf { elf_bytes, .. } => elf_bytes,
                CompiledArtifact::IntelHex { .. } => panic!("expected ELF for {rel}"),
            }
        };

        // 1. STM32F103 + ST7789 (240x240) 8 色竖彩条
        {
            let elf = compile_elf("examples/firmware/stm32_st7789_bars.c", "stm32f103c8t6");
            let mut sim = Simulator::new();
            sim.select_mcu("stm32f103c8t6").unwrap();
            sim.load_firmware(FirmwareImage::Elf(&elf)).unwrap();
            sim.attach_tft(SpiTftBinding::new(
                1,
                Some(4),
                3,
                Some(2),
                Some(1),
                TftController::St7789.default_config(),
            ));
            sim.run_frame(8_000_000);
            let rgba = sim.tft_render_rgba().expect("st7789 frame");
            assert_eq!(px(&rgba, 240, 15, 120), [255, 0, 0, 255], "bar 0 red");
            assert_eq!(px(&rgba, 240, 105, 120), [0, 255, 0, 255], "bar 3 green");
            assert_eq!(px(&rgba, 240, 165, 120), [0, 0, 255, 255], "bar 5 blue");
            assert_eq!(
                px(&rgba, 240, 225, 120),
                [255, 255, 255, 255],
                "bar 7 white"
            );
        }

        // 2. STM32F407 + ILI9341 (240x320) FSMC 8080 16-bit
        {
            let elf = compile_elf(
                "examples/firmware/stm32f407_ili9341_fsmc.c",
                "stm32f407zet6",
            );
            let mut sim = Simulator::new();
            sim.select_mcu("stm32f407zet6").unwrap();
            sim.load_firmware(FirmwareImage::Elf(&elf)).unwrap();
            sim.attach_tft(SpiTftBinding::new(
                0,
                None,
                0,
                None,
                None,
                TftController::Ili9341.default_config(),
            ));
            sim.run_frame(8_000_000);
            let rgba = sim.tft_render_rgba().expect("ili9341 frame");
            assert_eq!(px(&rgba, 240, 30, 70), [255, 0, 0, 255], "red swatch");
            assert_eq!(px(&rgba, 240, 140, 70), [0, 255, 0, 255], "green swatch");
            assert_eq!(px(&rgba, 240, 30, 150), [0, 0, 255, 255], "blue swatch");
            assert_eq!(
                px(&rgba, 240, 140, 150),
                [255, 255, 0, 255],
                "yellow swatch"
            );
        }

        // 3. STM32F030 + ST7735 (128x160) 2D RGB565 渐变
        {
            let elf = compile_elf("examples/firmware/stm32f0_st7735_gradient.c", "stm32f030");
            let mut sim = Simulator::new();
            sim.select_mcu("stm32f030").unwrap();
            sim.load_firmware(FirmwareImage::Elf(&elf)).unwrap();
            sim.attach_tft(SpiTftBinding::new(
                1,
                Some(4),
                3,
                Some(2),
                None,
                TftController::St7735.default_config(),
            ));
            sim.run_frame(8_000_000);
            let rgba = sim.tft_render_rgba().expect("st7735 frame");
            assert_eq!(px(&rgba, 128, 0, 0), [0, 0, 255, 255], "top-left blue");
            assert_eq!(px(&rgba, 128, 127, 0), [255, 0, 0, 255], "top-right red");
            assert_eq!(
                px(&rgba, 128, 0, 159),
                [0, 255, 255, 255],
                "bottom-left cyan"
            );
            assert_eq!(
                px(&rgba, 128, 127, 159),
                [255, 255, 0, 255],
                "bottom-right yellow"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
