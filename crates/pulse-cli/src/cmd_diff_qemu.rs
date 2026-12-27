//! 32 位内核外部参考差分：`pulse-cli diff-qemu <fw.elf> [--mcu ID] [--max-steps N]`。
//!
//! 8051 有 `s51`/`ucsim_51` 做逐指令 oracle；32 位内核此前只有自写断言。这里复用宿主上的
//! 上游 `qemu-system-arm`（`netduino2` = Cortex-M3 / `netduinoplus2` = Cortex-M4F，Flash 均映射
//! 在 0x0800_0000，SRAM 在 0x2000_0000，与 Pulse 的 STM32 profile 一致），通过 GDB RSP
//! 逐指令单步并读取寄存器包，与 Pulse 同一条指令序列比对 `r0..r15` 与 NZCV/T 标志位。

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{self, Child, Command, Stdio};
use std::time::{Duration, Instant};

use pulse_sim::gdb_rsp::{decode_hex, expand_rle, format_packet, verify_checksum};
use pulse_sim::wire_v2::{decode_wire_v2, TlvType};
use pulse_sim::{find_mcu_profile, FirmwareImage, McuArch, Simulator};

const XPSR_COMPARE_MASK: u32 = 0xF900_0000; // NZCV + T

struct Config {
    firmware: PathBuf,
    mcu: String,
    max_steps: usize,
    qemu: Option<String>,
    machine: Option<String>,
}

fn parse_args(args: &[String]) -> Result<Config, String> {
    let mut firmware: Option<PathBuf> = None;
    let mut mcu = "stm32f103c8t6".to_string();
    let mut max_steps = 400usize;
    let mut qemu = None;
    let mut machine = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mcu" => {
                i += 1;
                mcu = args.get(i).ok_or("Missing value for --mcu")?.clone();
            }
            "--max-steps" => {
                i += 1;
                let raw = args.get(i).ok_or("Missing value for --max-steps")?;
                max_steps = raw
                    .parse()
                    .map_err(|_| format!("Invalid --max-steps: {raw}"))?;
            }
            "--qemu" => {
                i += 1;
                qemu = Some(args.get(i).ok_or("Missing value for --qemu")?.clone());
            }
            "--machine" => {
                i += 1;
                machine = Some(args.get(i).ok_or("Missing value for --machine")?.clone());
            }
            other if other.starts_with("--") => {
                return Err(format!("Unknown option: {other}"));
            }
            path => {
                if firmware.is_some() {
                    return Err(format!("Unexpected extra argument: {path}"));
                }
                firmware = Some(PathBuf::from(path));
            }
        }
        i += 1;
    }

    let firmware = firmware.ok_or("Missing firmware path (.elf)")?;
    Ok(Config {
        firmware,
        mcu,
        max_steps,
        qemu,
        machine,
    })
}

/// Pulse profile → QEMU 机器名（两者都要求 Flash@0x0800_0000 / SRAM@0x2000_0000）
fn qemu_machine_for(profile_id: &str, override_machine: Option<&str>) -> Result<String, String> {
    if let Some(m) = override_machine {
        return Ok(m.to_string());
    }
    let key = profile_id.trim().to_ascii_lowercase();
    match key.as_str() {
        "stm32f103c8t6" | "stm32f103zet6" => Ok("netduino2".to_string()),
        "stm32f407zet6" | "stm32f401ccu6" | "stm32f411ceu6" => Ok("netduinoplus2".to_string()),
        _ => Err(format!(
            "MCU 型号 {profile_id} 暂无内置 QEMU 参考机器（仅 Cortex-M3/M4F 的 STM32 映射到 \
             netduino2/netduinoplus2）；可用 --machine 显式指定一个 Flash@0x0800_0000 的机器"
        )),
    }
}

struct QemuGuard {
    child: Child,
}

impl Drop for QemuGuard {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct ArmGdbStub {
    stream: TcpStream,
}

impl ArmGdbStub {
    fn connect(port: u16, deadline: Instant) -> Result<Self, String> {
        loop {
            match TcpStream::connect_timeout(
                &format!("127.0.0.1:{port}").parse().unwrap(),
                Duration::from_millis(200),
            ) {
                Ok(stream) => {
                    // 不加 TCP_NODELAY 时小包会陷入 40ms 的 Nagle + delayed-ACK 陷阱，
                    // 每步两次往返会让 400 步的单步耗时到几十秒。
                    let _ = stream.set_nodelay(true);
                    stream
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .map_err(|e| format!("set_read_timeout: {e}"))?;
                    stream
                        .set_write_timeout(Some(Duration::from_secs(5)))
                        .map_err(|e| format!("set_write_timeout: {e}"))?;
                    return Ok(Self { stream });
                }
                Err(_) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(e) => {
                    return Err(format!("连接 QEMU GDB stub 失败 (127.0.0.1:{port}): {e}"));
                }
            }
        }
    }

    fn read_packet(&mut self) -> Result<String, String> {
        let mut buf: Vec<u8> = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            self.stream
                .read_exact(&mut byte)
                .map_err(|e| format!("读取 RSP 包失败: {e}"))?;
            match byte[0] {
                b'+' | b'-' => continue,
                b'$' => break,
                _ => continue,
            }
        }
        let mut checksum_bytes = [0u8; 2];
        loop {
            self.stream
                .read_exact(&mut byte)
                .map_err(|e| format!("读取 RSP 包体失败: {e}"))?;
            if byte[0] == b'#' {
                self.stream
                    .read_exact(&mut checksum_bytes)
                    .map_err(|e| format!("读取 RSP 校验和失败: {e}"))?;
                break;
            }
            buf.push(byte[0]);
        }
        if !verify_checksum(&buf, checksum_bytes[0], checksum_bytes[1]) {
            let _ = self.stream.write_all(b"-");
            return Err("QEMU RSP 校验和错误".to_string());
        }
        let _ = self.stream.write_all(b"+");
        let _ = self.stream.flush();
        let text = String::from_utf8_lossy(&buf).into_owned();
        Ok(expand_rle(&text))
    }

    fn exchange(&mut self, payload: &str) -> Result<String, String> {
        self.stream
            .write_all(format_packet(payload).as_bytes())
            .map_err(|e| format!("写入 RSP 请求失败: {e}"))?;
        self.stream
            .flush()
            .map_err(|e| format!("刷新 RSP 请求失败: {e}"))?;
        self.read_packet()
    }

    /// 单步一条指令
    fn step(&mut self) -> Result<(), String> {
        let reply = self.exchange("s")?;
        // 停在断点/信号时首个字节是 'T' 或 'S'
        if !reply.starts_with('T') && !reply.starts_with('S') {
            return Err(format!("QEMU 单步返回意外响应: {reply}"));
        }
        Ok(())
    }

    /// 读取 ARM `g` 包的前 16 个通用寄存器 + xPSR
    fn read_regs(&mut self) -> Result<[u32; 17], String> {
        let body = self.exchange("g")?;
        let bytes = decode_hex(&body).ok_or_else(|| format!("非法 g 包十六进制: {body}"))?;
        if bytes.len() < 17 * 4 {
            return Err(format!("QEMU g 包过短: {} 字节", bytes.len()));
        }
        let mut regs = [0u32; 17];
        for (i, slot) in regs.iter_mut().enumerate() {
            let off = i * 4;
            *slot =
                u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]);
        }
        Ok(regs)
    }
}

struct QemuSession {
    _guard: QemuGuard,
    stub: ArmGdbStub,
}

fn spawn_qemu(qemu_bin: &str, machine: &str, elf: &Path) -> Result<(QemuSession, String), String> {
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("分配本地端口失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("读取本地端口失败: {e}"))?
        .port();
    drop(listener);

    let child = Command::new(qemu_bin)
        .args([
            "-M", machine, "-display", "none", "-monitor", "none", "-serial", "none", "-kernel",
        ])
        .arg(elf)
        .args(["-gdb", &format!("tcp:127.0.0.1:{port}"), "-S"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 {qemu_bin} 失败: {e}"))?;

    let guard = QemuGuard { child };
    let deadline = Instant::now() + Duration::from_secs(5);
    let stub = ArmGdbStub::connect(port, deadline)?;
    Ok((
        QemuSession {
            _guard: guard,
            stub,
        },
        format!("{qemu_bin} -M {machine}"),
    ))
}

fn find_qemu(explicit: Option<&str>) -> Option<String> {
    if let Some(p) = explicit {
        return Some(p.to_string());
    }
    let candidates = ["qemu-system-arm"];
    for c in candidates {
        if Command::new(c)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
        {
            return Some(c.to_string());
        }
    }
    None
}

// ───────────────────────── Pulse 侧寄存器读取 ─────────────────────────

fn pulse_arm_regs(sim: &mut Simulator) -> Result<[u32; 17], String> {
    let frame = sim.take_frame();
    let dec = decode_wire_v2(&frame).map_err(|e| format!("解码 Pulse Wire v2 帧失败: {e}"))?;
    let tlv = dec
        .tlvs
        .iter()
        .find(|t| t.raw_type == TlvType::CoreRegsArmCm as u8)
        .ok_or("Pulse 帧缺少 CoreRegsArmCm TLV")?;
    if tlv.payload.len() < 17 * 4 {
        return Err(format!(
            "CoreRegsArmCm TLV 过短: {} 字节",
            tlv.payload.len()
        ));
    }
    let mut regs = [0u32; 17];
    for (i, slot) in regs.iter_mut().enumerate() {
        let off = i * 4;
        *slot = u32::from_le_bytes([
            tlv.payload[off],
            tlv.payload[off + 1],
            tlv.payload[off + 2],
            tlv.payload[off + 3],
        ]);
    }
    Ok(regs)
}

pub(crate) fn cmd_diff_qemu(args: &[String]) -> ! {
    let cfg = match parse_args(args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("diff-qemu: {e}");
            eprintln!(
                "Usage: pulse-cli diff-qemu <fw.elf> [--mcu ID] [--max-steps N] [--machine NAME] [--qemu PATH]"
            );
            process::exit(2);
        }
    };

    let Some(pulse_profile) = find_mcu_profile(&cfg.mcu) else {
        eprintln!("diff-qemu: 未知 MCU 型号 {}", cfg.mcu);
        process::exit(2);
    };
    if pulse_profile.arch != McuArch::ArmCortexM {
        eprintln!(
            "diff-qemu: 目前仅支持 ARM Cortex-M 型号的外部参考差分（{} 为 {}）",
            pulse_profile.id,
            pulse_profile.arch.as_str()
        );
        process::exit(2);
    }
    let machine = match qemu_machine_for(pulse_profile.id, cfg.machine.as_deref()) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("diff-qemu: {e}");
            process::exit(2);
        }
    };
    let Some(qemu_bin) = find_qemu(cfg.qemu.as_deref()) else {
        eprintln!(
            "diff-qemu: 未找到 qemu-system-arm，无法建立外部参考；请安装 qemu-system-arm 或 --qemu PATH"
        );
        process::exit(2);
    };

    let elf_bytes = match std::fs::read(&cfg.firmware) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("diff-qemu: 读取 {} 失败: {e}", cfg.firmware.display());
            process::exit(1);
        }
    };

    let mut sim = match Simulator::try_with_profile(pulse_profile) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("diff-qemu: {e}");
            process::exit(2);
        }
    };
    if let Err(e) = sim.load_firmware(FirmwareImage::Elf(&elf_bytes)) {
        eprintln!("diff-qemu: Pulse 加载 ELF 失败: {e}");
        process::exit(1);
    }

    let (mut qemu, qemu_desc) = match spawn_qemu(&qemu_bin, &machine, &cfg.firmware) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("diff-qemu: {e}");
            process::exit(2);
        }
    };

    let ref_regs = match qemu.stub.read_regs() {
        Ok(r) => r,
        Err(e) => {
            eprintln!("diff-qemu: 读取 QEMU 初始寄存器失败: {e}");
            process::exit(1);
        }
    };
    // 复位后 xPSR 的 NZCV 属于架构未规定值（QEMU 复位时置 Z，Pulse 清 0）。QEMU 会
    // 忽略对 CPSR 的写入，因此改为把 Pulse 的初始 xPSR 对齐到 QEMU 读出的值。
    sim.write_register_or_mem(0, 16, ref_regs[16]);
    let pulse_initial = match pulse_arm_regs(&mut sim) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("diff-qemu: {e}");
            process::exit(1);
        }
    };
    if (ref_regs[16] & XPSR_COMPARE_MASK) != (pulse_initial[16] & XPSR_COMPARE_MASK) {
        eprintln!(
            "diff-qemu: 无法对齐初始 xPSR: QEMU=0x{:08X} Pulse=0x{:08X}",
            ref_regs[16] & XPSR_COMPARE_MASK,
            pulse_initial[16] & XPSR_COMPARE_MASK
        );
        process::exit(1);
    }
    if ref_regs[13] != pulse_initial[13] || ref_regs[15] != pulse_initial[15] {
        eprintln!(
            "diff-qemu: 复位状态不一致: QEMU pc=0x{:08X} sp=0x{:08X} vs Pulse pc=0x{:08X} sp=0x{:08X}",
            ref_regs[15], ref_regs[13], pulse_initial[15], pulse_initial[13]
        );
        process::exit(1);
    }

    for step in 1..=cfg.max_steps {
        if let Err(e) = qemu.stub.step() {
            eprintln!("diff-qemu: QEMU 第 {step} 步失败: {e}");
            process::exit(1);
        }
        let ref_regs = match qemu.stub.read_regs() {
            Ok(r) => r,
            Err(e) => {
                eprintln!("diff-qemu: 读取 QEMU 第 {step} 步寄存器失败: {e}");
                process::exit(1);
            }
        };
        sim.step();
        let pulse_regs = match pulse_arm_regs(&mut sim) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("diff-qemu: {e}");
                process::exit(1);
            }
        };

        let mut mismatch = Vec::new();
        for i in 0..16 {
            if i == 15 {
                // PC：QEMU 可能带 Thumb 位
                if (ref_regs[i] & !1) != (pulse_regs[i] & !1) {
                    mismatch.push(format!(
                        "r{}: qemu=0x{:08X} pulse=0x{:08X}",
                        i, ref_regs[i], pulse_regs[i]
                    ));
                }
            } else if ref_regs[i] != pulse_regs[i] {
                mismatch.push(format!(
                    "r{}: qemu=0x{:08X} pulse=0x{:08X}",
                    i, ref_regs[i], pulse_regs[i]
                ));
            }
        }
        if (ref_regs[16] & XPSR_COMPARE_MASK) != (pulse_regs[16] & XPSR_COMPARE_MASK) {
            mismatch.push(format!(
                "xpsr: qemu=0x{:08X} pulse=0x{:08X}",
                ref_regs[16] & XPSR_COMPARE_MASK,
                pulse_regs[16] & XPSR_COMPARE_MASK
            ));
        }

        if !mismatch.is_empty() {
            eprintln!(
                "FAIL: 第 {step} 步指令后寄存器不一致 (pc=0x{:08X}, {qemu_desc})",
                ref_regs[15] & !1
            );
            for m in mismatch {
                eprintln!("  {m}");
            }
            let tsv = sim.disassemble(ref_regs[15] & !1, 1);
            if !tsv.trim().is_empty() {
                eprintln!(
                    "  pulse disasm @0x{:08X}: {}",
                    ref_regs[15] & !1,
                    tsv.trim()
                );
            }
            process::exit(1);
        }
    }

    outln!(
        "PASS: {} 条指令寄存器与标志位与 QEMU 完全一致 ({}, mcu={})",
        cfg.max_steps,
        qemu_desc,
        pulse_profile.id
    );
    process::exit(0);
}
