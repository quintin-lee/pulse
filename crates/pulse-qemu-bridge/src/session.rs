use std::collections::VecDeque;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use pulse_core::arch::{McuArch, McuProfile, PinLevel};
use pulse_core::debug_map::{DebugMap, MemSpace, SourceLoc, SourceStepMode};
use pulse_core::events::{EventKind, EventV2, MAX_FRAME_EVENTS_V2};
use pulse_core::firmware::{FirmwareError, FirmwareImage};
use pulse_core::machine::SimSession;
use pulse_core::wire::{TlvType, WireV2Builder};

use crate::error::QemuBridgeError;
use crate::flash::{FlashImageBuilder, FlashPrepared};
use crate::gdb::{GdbRspClient, Riscv32RegsSnapshot, XtensaRegsSnapshot};
use crate::qmp::QmpClient;
use crate::runtime::{QemuRuntimeManager, QemuRuntimeStatus};
use crate::wifi::{QemuOptions, VirtualWifiController, WifiControlRequest, WifiControlResponse};

const BOOT_TIMEOUT_MS: u64 = 3000;
const STDERR_RING_LIMIT: usize = 4096;

#[inline]
fn lock_unpoisoned<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ESP32 GPIO 外设基址寄存器偏移（用于 Level-1 暂停态/采样同步）
const ESP32_GPIO_OUT_REG: u32 = 0x3FF4_4004;
const ESP32_GPIO_ENABLE_REG: u32 = 0x3FF4_4020;
const ESP32_GPIO_IN_REG: u32 = 0x3FF4_403C;

// ESP32-C3 (RISC-V) GPIO 外设基址寄存器偏移
const ESP32C3_GPIO_OUT_REG: u32 = 0x6000_4004;
const ESP32C3_GPIO_ENABLE_REG: u32 = 0x6000_4020;
const ESP32C3_GPIO_IN_REG: u32 = 0x6000_403C;

pub(crate) fn select_esp_machine(profile: &McuProfile) -> &'static str {
    if profile.arch == McuArch::Riscv32 || profile.id.contains("c3") {
        "esp32c3"
    } else if profile.id.contains("s3") {
        "esp32s3"
    } else {
        "esp32"
    }
}

pub(crate) fn gpio_regs_for_profile(profile: &McuProfile) -> (u32, u32, u32) {
    if profile.arch == McuArch::Riscv32 || profile.id.contains("c3") {
        (
            ESP32C3_GPIO_OUT_REG,
            ESP32C3_GPIO_ENABLE_REG,
            ESP32C3_GPIO_IN_REG,
        )
    } else {
        (ESP32_GPIO_OUT_REG, ESP32_GPIO_ENABLE_REG, ESP32_GPIO_IN_REG)
    }
}

fn sync_regs_from_gdb(
    arch: McuArch,
    gdb: &mut GdbRspClient,
    last_xt: &mut XtensaRegsSnapshot,
    last_rv: &mut Riscv32RegsSnapshot,
) {
    if arch == McuArch::Riscv32 {
        if let Ok(regs) = gdb.read_riscv32_regs() {
            *last_rv = regs;
        }
    } else if let Ok(regs) = gdb.read_xtensa_regs() {
        *last_xt = regs;
    }
}

struct QemuProcess {
    child: Child,
    qmp: QmpClient,
    gdb: Mutex<GdbRspClient>,
    uart0_tx: Arc<Mutex<Option<TcpStream>>>,
    stop_flag: Arc<AtomicBool>,
    work_dir: PathBuf,
    running: bool,
    stderr_buf: Arc<Mutex<VecDeque<u8>>>,
}

impl QemuProcess {
    fn shutdown(mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        *lock_unpoisoned(&self.uart0_tx) = None;
        let _ = self.qmp.quit();
        kill_child_process(&mut self.child);
        let _ = std::fs::remove_dir_all(&self.work_dir);
    }

    fn stderr_tail(&self) -> String {
        let guard = lock_unpoisoned(&self.stderr_buf);
        let bytes: Vec<u8> = guard.iter().copied().collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

pub struct QemuSession {
    profile: &'static McuProfile,
    runtime: QemuRuntimeManager,
    options: QemuOptions,
    wifi: Arc<Mutex<VirtualWifiController>>,
    events: Arc<Mutex<Vec<EventV2>>>,
    process: Option<QemuProcess>,
    last_regs: XtensaRegsSnapshot,
    last_rv_regs: Riscv32RegsSnapshot,
    gpio_levels: [u8; 8],
    gpio_dirs: [u8; 8],
    gpio_inputs: [u8; 8],
    last_status: u8,
    total_cycles: u64,
    rom_bytes: usize,
    breakpoints: Vec<u32>,
    debug_map: DebugMap,
    start_instant: Instant,
}

impl QemuSession {
    pub fn new(
        profile: &'static McuProfile,
        app_data_dir: Option<PathBuf>,
        custom_qemu_path: Option<PathBuf>,
    ) -> Self {
        let mut runtime = QemuRuntimeManager::new(app_data_dir);
        if let Some(p) = custom_qemu_path {
            let _ = runtime.set_custom_binary(p);
        }
        Self {
            profile,
            runtime,
            options: QemuOptions::default(),
            wifi: Arc::new(Mutex::new(VirtualWifiController::default())),
            events: Arc::new(Mutex::new(Vec::new())),
            process: None,
            last_regs: XtensaRegsSnapshot::default(),
            last_rv_regs: Riscv32RegsSnapshot::default(),
            gpio_levels: [0; 8],
            gpio_dirs: [0; 8],
            gpio_inputs: [0xFF; 8],
            last_status: 3, // Halted until spawned
            total_cycles: 0,
            rom_bytes: 0,
            breakpoints: Vec::new(),
            debug_map: DebugMap::default(),
            start_instant: Instant::now(),
        }
    }

    pub fn set_qemu_options(&mut self, opts: QemuOptions) {
        let mut wifi = lock_unpoisoned(&self.wifi);
        wifi.active_forwards = opts.port_forwards.clone();
        self.options = opts;
    }

    pub fn runtime_status(&self) -> QemuRuntimeStatus {
        self.runtime.status()
    }

    pub fn set_custom_qemu_binary(
        &mut self,
        path: PathBuf,
    ) -> Result<QemuRuntimeStatus, QemuBridgeError> {
        self.runtime.set_custom_binary(path)?;
        Ok(self.runtime.status())
    }

    pub fn guest_ip(&self) -> Option<String> {
        let wifi = lock_unpoisoned(&self.wifi);
        if self.options.enable_wifi_shim {
            Some(wifi.guest_ip_string())
        } else {
            None
        }
    }

    pub fn wifi_control(
        &mut self,
        req: &WifiControlRequest,
    ) -> Result<WifiControlResponse, QemuBridgeError> {
        let mut wifi = lock_unpoisoned(&self.wifi);
        let qmp = self.process.as_mut().map(|p| &mut p.qmp);
        wifi.apply_control(req, qmp)
    }

    pub fn load_firmware_with_dir(
        &mut self,
        image: FirmwareImage<'_>,
        flasher_args_hint: Option<&Path>,
    ) -> Result<usize, QemuBridgeError> {
        self.stop_existing_process();

        let prepared = if let Some(args_path) = flasher_args_hint {
            let flash_bin =
                FlashImageBuilder::build_from_flasher_args(args_path, self.profile.rom_size)?;
            FlashPrepared::SpiFlashImage {
                flash_bin,
                elf_bytes: None,
                entry_pc: None,
            }
        } else {
            let (fmt, data) = match image {
                FirmwareImage::Elf(b) => ("elf", b),
                FirmwareImage::RawBin { data, .. } => ("bin", data),
                FirmwareImage::EspFlashImage(b) => ("esp-flash", b),
                FirmwareImage::IntelHex(_) => {
                    return Err(QemuBridgeError::InvalidFirmwareFormat(
                        "ESP32 QEMU 不支持 Intel HEX，请使用 .elf / .bin / flash.bin".to_string(),
                    ));
                }
            };
            FlashImageBuilder::build_from_bytes(
                self.profile.arch,
                self.profile.rom_size,
                fmt,
                data,
            )?
        };

        if let FirmwareImage::Elf(bytes) = image {
            if let Ok(map) = pulse_debug::parse_elf_debug_map(bytes) {
                if !map.is_empty() {
                    self.debug_map = map;
                }
            }
        }

        let Some(qemu_bin) = self.runtime.find_binary(self.profile.arch) else {
            let (exe, machine) = match self.profile.arch {
                McuArch::Riscv32 => ("qemu-system-riscv32", "esp32c3"),
                _ => ("qemu-system-xtensa", "esp32"),
            };
            return Err(QemuBridgeError::QemuNotInstalled(format!(
                "未检测到支持 {machine} 的 Espressif 定制版 {exe} (可通过环境变量或设置弹窗指定可执行文件路径)"
            )));
        };

        self.spawn_prepared(&qemu_bin, prepared)
    }

    fn stop_existing_process(&mut self) {
        if let Some(proc) = self.process.take() {
            proc.shutdown();
        }
        self.last_status = 3;
    }

    fn spawn_prepared(
        &mut self,
        qemu_bin: &Path,
        prepared: FlashPrepared,
    ) -> Result<usize, QemuBridgeError> {
        let work_dir = create_session_workdir()?;
        let flash_path = work_dir.join("flash.bin");
        let efuse_path = work_dir.join("efuse.bin");

        let (flash_bin, elf_bytes) = match prepared {
            FlashPrepared::SpiFlashImage {
                flash_bin,
                elf_bytes,
                ..
            } => (flash_bin, elf_bytes),
        };
        let loaded_len = flash_bin.len();
        std::fs::write(&flash_path, &flash_bin)?;
        FlashImageBuilder::write_blank_efuse(&efuse_path)?;

        let qmp_port = alloc_ephemeral_port()?;
        let gdb_port = alloc_ephemeral_port()?;
        let uart0_port = alloc_ephemeral_port()?;
        let uart1_port = alloc_ephemeral_port()?;

        let machine = select_esp_machine(self.profile);

        let mut nic_arg =
            "user,model=open_eth,id=net0,net=10.0.2.0/24,dhcpstart=10.0.2.15".to_string();
        if !self.options.allow_internet {
            nic_arg.push_str(",restrict=on");
        }
        let mut wifi = lock_unpoisoned(&self.wifi);
        let mut verified_forwards = Vec::new();
        for rule in &wifi.active_forwards {
            let port = VirtualWifiController::allocate_local_port(rule.host_port)?;
            let mut r = rule.clone();
            r.host_port = port;
            nic_arg.push(',');
            nic_arg.push_str(&r.qemu_nic_option());
            verified_forwards.push(r);
        }
        wifi.active_forwards = verified_forwards;
        drop(wifi);

        let mut args: Vec<String> = vec![
            "-machine".into(),
            machine.into(),
            "-nographic".into(),
            "-S".into(),
            "-drive".into(),
            format!("file={},if=mtd,format=raw", flash_path.display()),
            "-drive".into(),
            format!("file={},if=none,format=raw,id=efuse", efuse_path.display()),
            "-qmp".into(),
            format!("tcp:127.0.0.1:{qmp_port},server,nowait"),
            "-gdb".into(),
            format!("tcp:127.0.0.1:{gdb_port}"),
            "-serial".into(),
            format!("tcp:127.0.0.1:{uart0_port},server,nowait"),
            "-serial".into(),
            format!("tcp:127.0.0.1:{uart1_port},server,nowait"),
            "-nic".into(),
            nic_arg,
        ];

        if let Some(elf) = elf_bytes {
            let elf_path = work_dir.join("firmware.elf");
            std::fs::write(&elf_path, elf)?;
            args.push("-kernel".into());
            args.push(elf_path.to_string_lossy().into_owned());
        }

        let mut cmd = Command::new(qemu_bin);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        configure_process_group(&mut cmd);

        let mut child = cmd.spawn().map_err(|e| {
            let _ = std::fs::remove_dir_all(&work_dir);
            QemuBridgeError::Io(format!("启动 QEMU 失败: {e}"))
        })?;

        let stderr_buf = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_LIMIT)));
        if let Some(stderr) = child.stderr.take() {
            let ring = Arc::clone(&stderr_buf);
            thread::spawn(move || pump_stderr(stderr, ring));
        }

        let boot_budget = Duration::from_millis(BOOT_TIMEOUT_MS);
        let qmp = match QmpClient::connect_with_timeout(
            SocketAddr::from(([127, 0, 0, 1], qmp_port)),
            boot_budget,
        ) {
            Ok(q) => q,
            Err(_) => {
                let tail = {
                    let g = lock_unpoisoned(&stderr_buf);
                    String::from_utf8_lossy(&g.iter().copied().collect::<Vec<_>>()).into_owned()
                };
                kill_child_process(&mut child);
                let _ = std::fs::remove_dir_all(&work_dir);
                return Err(QemuBridgeError::BootTimeout {
                    timeout_ms: BOOT_TIMEOUT_MS,
                    stderr_tail: tail,
                });
            }
        };

        let mut gdb = match GdbRspClient::connect_with_timeout(
            SocketAddr::from(([127, 0, 0, 1], gdb_port)),
            boot_budget,
        ) {
            Ok(g) => g,
            Err(_) => {
                let tail = {
                    let g = lock_unpoisoned(&stderr_buf);
                    String::from_utf8_lossy(&g.iter().copied().collect::<Vec<_>>()).into_owned()
                };
                kill_child_process(&mut child);
                let _ = std::fs::remove_dir_all(&work_dir);
                return Err(QemuBridgeError::BootTimeout {
                    timeout_ms: BOOT_TIMEOUT_MS,
                    stderr_tail: tail,
                });
            }
        };

        let uart0_tx = Arc::new(Mutex::new(None));
        let stop_flag = Arc::new(AtomicBool::new(false));
        spawn_uart0_pump(
            SocketAddr::from(([127, 0, 0, 1], uart0_port)),
            Arc::clone(&self.events),
            Arc::clone(&uart0_tx),
            Arc::clone(&stop_flag),
        );
        if self.options.enable_wifi_shim {
            spawn_wifi_uart1_pump(
                SocketAddr::from(([127, 0, 0, 1], uart1_port)),
                Arc::clone(&self.wifi),
                Arc::clone(&self.events),
                Arc::clone(&stop_flag),
            );
        }

        sync_regs_from_gdb(
            self.profile.arch,
            &mut gdb,
            &mut self.last_regs,
            &mut self.last_rv_regs,
        );
        for &bp in &self.breakpoints {
            let _ = gdb.set_sw_breakpoint(bp, true);
        }

        self.process = Some(QemuProcess {
            child,
            qmp,
            gdb: Mutex::new(gdb),
            uart0_tx,
            stop_flag,
            work_dir,
            running: false,
            stderr_buf,
        });
        self.rom_bytes = loaded_len;
        self.last_status = 3; // Halted at -S reset point until Play
        self.total_cycles = 0;
        self.start_instant = Instant::now();
        Ok(loaded_len)
    }

    fn current_pc(&self) -> u32 {
        if self.profile.arch == McuArch::Riscv32 {
            self.last_rv_regs.pc
        } else {
            self.last_regs.pc
        }
    }

    fn sync_paused_state(&mut self) {
        let Some(proc) = self.process.as_mut() else {
            return;
        };
        let mut gdb = lock_unpoisoned(&proc.gdb);
        sync_regs_from_gdb(
            self.profile.arch,
            &mut gdb,
            &mut self.last_regs,
            &mut self.last_rv_regs,
        );
        // Level-1 GPIO MMIO 轮询（仅在暂停态通过 GDB 读寄存器，避免高频中断 TCG）
        let (out_reg, en_reg, in_reg) = gpio_regs_for_profile(self.profile);
        if let (Ok(out_b), Ok(en_b), Ok(in_b)) = (
            gdb.read_memory(out_reg, 4),
            gdb.read_memory(en_reg, 4),
            gdb.read_memory(in_reg, 4),
        ) {
            if out_b.len() == 4 && en_b.len() == 4 && in_b.len() == 4 {
                let out_w = u32::from_le_bytes([out_b[0], out_b[1], out_b[2], out_b[3]]);
                let en_w = u32::from_le_bytes([en_b[0], en_b[1], en_b[2], en_b[3]]);
                let in_w = u32::from_le_bytes([in_b[0], in_b[1], in_b[2], in_b[3]]);
                for byte_idx in 0..4 {
                    let shift = byte_idx * 8;
                    let dir = ((en_w >> shift) & 0xFF) as u8;
                    let out_byte = ((out_w >> shift) & 0xFF) as u8;
                    let in_byte = ((in_w >> shift) & 0xFF) as u8;
                    let level = (out_byte & dir) | (in_byte & !dir);
                    self.gpio_dirs[byte_idx] = dir;
                    self.gpio_levels[byte_idx] = level;
                }
            }
        }
    }

    fn build_frame_v2(&mut self, drain_events: bool) -> Vec<u8> {
        let mut builder = WireV2Builder::new(
            self.profile.arch,
            self.current_pc(),
            self.total_cycles,
            self.last_status,
            0,
            0,
        );
        if self.profile.arch == McuArch::Riscv32 {
            builder.push_tlv(TlvType::CoreRegsRiscv32, &self.last_rv_regs.encode_tlv());
        } else {
            builder.push_tlv(TlvType::CoreRegsXtensa, &self.last_regs.encode_tlv());
        }
        let bank_bytes = (self.profile.pin_count as usize).div_ceil(8).min(8);
        builder.push_gpio_snapshot(
            self.profile.pin_count,
            &self.gpio_levels[..bank_bytes],
            &self.gpio_dirs[..bank_bytes],
        );
        {
            let wifi = lock_unpoisoned(&self.wifi);
            builder.push_net_status(
                wifi.connected && wifi.link_up,
                wifi.link_up,
                wifi.guest_ip,
                wifi.rx_packets,
                wifi.tx_packets,
            );
        }
        if drain_events {
            let mut evs = lock_unpoisoned(&self.events);
            for ev in evs.drain(..) {
                builder.push_event(ev);
            }
        }
        builder.finish()
    }

    fn poll_child_exit(&mut self) -> Option<u8> {
        let proc = self.process.as_mut()?;
        if let Ok(Some(status)) = proc.child.try_wait() {
            let tail = proc.stderr_tail();
            let code = status.code();
            self.process.take();
            self.last_status = 4; // QemuDisconnected
            let mut evs = lock_unpoisoned(&self.events);
            if evs.len() < MAX_FRAME_EVENTS_V2 {
                evs.push(EventV2 {
                    cycle_offset: 0,
                    kind: EventKind::Fault,
                    channel: 0,
                    pin_or_sub: code.unwrap_or(-1) as u16,
                    value: tail.len() as u32,
                });
            }
            return Some(4);
        }
        None
    }
}

impl Drop for QemuSession {
    fn drop(&mut self) {
        self.stop_existing_process();
    }
}

impl SimSession for QemuSession {
    fn profile(&self) -> &'static McuProfile {
        self.profile
    }

    fn profile_json(&self) -> String {
        self.profile.to_json()
    }

    fn select_mcu(&mut self, _model_id: &str) -> Result<&'static McuProfile, String> {
        Err("QemuSession 不支持原地切换其他架构，请通过会话管理器重建".to_string())
    }

    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError> {
        self.load_firmware_with_dir(image, None)
            .map_err(|e| FirmwareError::InvalidFormat(e.to_string()))
    }

    fn reset(&mut self) {
        if let Some(proc) = self.process.as_mut() {
            let _ = proc.qmp.system_reset();
            let _ = proc.qmp.stop();
            proc.running = false;
            self.sync_paused_state();
        }
        self.total_cycles = 0;
        self.last_status = 3;
    }

    fn step(&mut self) -> u8 {
        if let Some(status) = self.poll_child_exit() {
            return status;
        }
        if let Some(proc) = self.process.as_mut() {
            if proc.running {
                let _ = proc.qmp.stop();
                proc.running = false;
            }
            let _ = lock_unpoisoned(&proc.gdb).step();
            self.sync_paused_state();
            self.total_cycles = self.total_cycles.saturating_add(1);
            self.last_status = 0;
        }
        self.last_status
    }

    fn run_frame(&mut self, budget: u64) -> u8 {
        if let Some(status) = self.poll_child_exit() {
            return status;
        }
        let stopped_hit = if let Some(proc) = self.process.as_mut() {
            if proc.running {
                match proc.qmp.query_running() {
                    Ok(false) => {
                        proc.running = false;
                        true
                    }
                    _ => false,
                }
            } else {
                if proc.qmp.cont().is_ok() {
                    proc.running = true;
                }
                false
            }
        } else {
            self.last_status = 4;
            return self.last_status;
        };
        if stopped_hit {
            self.sync_paused_state();
            let pc = self.current_pc();
            let mut evs = lock_unpoisoned(&self.events);
            if evs.len() < MAX_FRAME_EVENTS_V2 {
                evs.push(EventV2 {
                    cycle_offset: 0,
                    kind: EventKind::BreakpointHit,
                    channel: 0,
                    pin_or_sub: 0,
                    value: pc,
                });
            }
            self.last_status = 1;
            return 1;
        }
        self.total_cycles = self.total_cycles.saturating_add(budget);
        self.last_status = 0;
        self.last_status
    }

    fn step_source(&mut self, mode: SourceStepMode, max_ins: usize) -> u8 {
        if !self.debug_map.has_line_info() {
            return self.step();
        }
        let start_loc = self.debug_map.lookup_pc(self.current_pc()).cloned();
        let limit = max_ins.clamp(1, 256);
        for _ in 0..limit {
            let st = self.step();
            if st != 0 {
                return st;
            }
            let pc = self.current_pc();
            if self.breakpoints.contains(&pc) {
                self.last_status = 1;
                return 1;
            }
            if mode == SourceStepMode::Into || mode == SourceStepMode::Over {
                let cur = self.debug_map.lookup_pc(pc);
                if cur.is_some() && cur != start_loc.as_ref() {
                    return 0;
                }
            }
        }
        self.last_status
    }

    fn pause(&mut self) {
        let did_stop = if let Some(proc) = self.process.as_mut() {
            if proc.running {
                let _ = proc.qmp.stop();
                proc.running = false;
                true
            } else {
                false
            }
        } else {
            false
        };
        if did_stop {
            self.sync_paused_state();
            self.last_status = 3;
        }
    }

    fn take_frame(&mut self) -> Vec<u8> {
        self.build_frame_v2(true)
    }

    fn peek_frame(&mut self) -> Vec<u8> {
        self.build_frame_v2(false)
    }

    fn read_memory(&self, _space: u8, addr: u32, len: u32) -> Vec<u8> {
        let Some(proc) = self.process.as_ref() else {
            return Vec::new();
        };
        if proc.running {
            return Vec::new();
        }
        proc.gdb
            .lock()
            .unwrap()
            .read_memory(addr, len.min(4096))
            .unwrap_or_default()
    }

    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32) {
        if let Some(proc) = self.process.as_mut() {
            if space == 2 && !proc.running {
                let _ = lock_unpoisoned(&proc.gdb).write_memory(addr, &[value as u8]);
            }
        }
    }

    fn disassemble(&self, _start_pc: u32, _count: usize) -> String {
        let label = if self.profile.arch == McuArch::Riscv32 {
            "RISC-V"
        } else {
            "Xtensa"
        };
        format!("{:08X}\tQEMU JIT ({label})\t", self.current_pc())
    }

    fn load_cdb(&mut self, _cdb: &str) {}

    fn clear_debug_map(&mut self) {
        self.debug_map = DebugMap::default();
    }

    fn debug_map(&self) -> &DebugMap {
        &self.debug_map
    }

    fn debug_map_mut(&mut self) -> &mut DebugMap {
        &mut self.debug_map
    }

    fn lookup_pc(&self, pc: u32) -> Option<&SourceLoc> {
        self.debug_map.lookup_pc(pc)
    }

    fn toggle_source_breakpoint(&mut self, file: &str, line: u32, enabled: bool) -> Option<u32> {
        let addr = self.debug_map.addr_for_line(file, line)?;
        self.set_breakpoint(addr, enabled);
        Some(addr)
    }

    fn get_globals_tsv(&self) -> String {
        let mut out = String::new();
        for g in &self.debug_map.globals {
            let sp = match g.space {
                MemSpace::Iram => "iram",
                MemSpace::Xram => "xram",
                MemSpace::Code => "rom",
                MemSpace::Sram => "sram",
                MemSpace::Flash => "flash",
                MemSpace::Mmio => "mmio",
            };
            out.push_str(&format!("{}\t{}\t{:04X}\t{}\n", g.name, sp, g.addr, g.size));
        }
        out
    }

    fn set_breakpoint(&mut self, addr: u32, enabled: bool) {
        if enabled {
            if !self.breakpoints.contains(&addr) {
                self.breakpoints.push(addr);
            }
        } else {
            self.breakpoints.retain(|&b| b != addr);
        }
        if let Some(proc) = self.process.as_mut() {
            let _ = lock_unpoisoned(&proc.gdb).set_sw_breakpoint(addr, enabled);
        }
    }

    fn set_port_external_in(&mut self, port: u8, value: u8) {
        if let Some(slot) = self.gpio_inputs.get_mut(port as usize) {
            *slot = value;
        }
    }

    fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        let bank = (pin_id / 8) as usize;
        let bit = (pin_id % 8) as u8;
        if let Some(slot) = self.gpio_inputs.get_mut(bank) {
            match level {
                PinLevel::High => *slot |= 1 << bit,
                PinLevel::Low => *slot &= !(1 << bit),
                PinLevel::Floating | PinLevel::Analog(_) => {}
            }
        }
    }

    fn uart_rx_bytes(&mut self, bytes: &[u8]) -> usize {
        if bytes.is_empty() {
            return 0;
        }
        let Some(proc) = self.process.as_ref() else {
            return 0;
        };
        let mut guard = lock_unpoisoned(&proc.uart0_tx);
        let Some(stream) = guard.as_mut() else {
            return 0;
        };
        if stream.write_all(bytes).is_ok() && stream.flush().is_ok() {
            bytes.len()
        } else {
            *guard = None;
            0
        }
    }

    fn rom_bytes(&self) -> usize {
        self.rom_bytes
    }

    fn pc(&self) -> u32 {
        self.current_pc()
    }

    fn total_cycles(&self) -> u64 {
        self.total_cycles
    }

    fn last_status(&self) -> u8 {
        self.last_status
    }

    fn set_clock_hz(&mut self, _hz: u32) {}

    fn set_bus_devices(&mut self, _spec: &str) {}

    fn set_bus_device_param(&mut self, _index: usize, _key: &str, _value: f64) {}

    fn bus_device_state(&mut self, _index: usize) -> String {
        String::new()
    }

    fn is_async_session(&self) -> bool {
        true
    }
}

fn alloc_ephemeral_port() -> Result<u16, QemuBridgeError> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    Ok(listener.local_addr()?.port())
}

fn create_session_workdir() -> Result<PathBuf, QemuBridgeError> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("pulse-qemu-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

#[cfg(unix)]
fn configure_process_group(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
}

#[cfg(not(unix))]
fn configure_process_group(_cmd: &mut Command) {}

fn kill_child_process(child: &mut Child) {
    #[cfg(unix)]
    {
        let pgid = format!("-{}", child.id());
        let _ = Command::new("kill").args(["-9", &pgid]).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn pump_stderr(mut stderr: impl Read, ring: Arc<Mutex<VecDeque<u8>>>) {
    let mut buf = [0u8; 512];
    while let Ok(n) = stderr.read(&mut buf) {
        if n == 0 {
            break;
        }
        let mut guard = lock_unpoisoned(&ring);
        for &b in &buf[..n] {
            if guard.len() >= STDERR_RING_LIMIT {
                guard.pop_front();
            }
            guard.push_back(b);
        }
    }
}

fn spawn_uart0_pump(
    addr: SocketAddr,
    events: Arc<Mutex<Vec<EventV2>>>,
    uart0_tx: Arc<Mutex<Option<TcpStream>>>,
    stop_flag: Arc<AtomicBool>,
) {
    thread::spawn(move || {
        let mut stream = loop {
            if stop_flag.load(Ordering::Relaxed) {
                return;
            }
            if let Ok(s) = TcpStream::connect_timeout(&addr, Duration::from_millis(200)) {
                break s;
            }
            thread::sleep(Duration::from_millis(25));
        };
        let _ = stream.set_read_timeout(Some(Duration::from_millis(100)));
        if let Ok(writer) = stream.try_clone() {
            *lock_unpoisoned(&uart0_tx) = Some(writer);
        }
        let mut buf = [0u8; 256];
        while !stop_flag.load(Ordering::Relaxed) {
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let mut evs = lock_unpoisoned(&events);
                    for &byte in &buf[..n] {
                        if evs.len() >= MAX_FRAME_EVENTS_V2 {
                            break;
                        }
                        evs.push(EventV2 {
                            cycle_offset: 0,
                            kind: EventKind::UartTx,
                            channel: 0,
                            pin_or_sub: 0,
                            value: byte as u32,
                        });
                    }
                }
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                    continue
                }
                Err(_) => break,
            }
        }
        *lock_unpoisoned(&uart0_tx) = None;
    });
}

fn spawn_wifi_uart1_pump(
    addr: SocketAddr,
    wifi: Arc<Mutex<VirtualWifiController>>,
    events: Arc<Mutex<Vec<EventV2>>>,
    stop_flag: Arc<AtomicBool>,
) {
    thread::spawn(move || {
        let stream = loop {
            if stop_flag.load(Ordering::Relaxed) {
                return;
            }
            if let Ok(s) = TcpStream::connect_timeout(&addr, Duration::from_millis(200)) {
                break s;
            }
            thread::sleep(Duration::from_millis(25));
        };
        let _ = stream.set_read_timeout(Some(Duration::from_millis(100)));
        let Ok(mut writer) = stream.try_clone() else {
            return;
        };
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        while !stop_flag.load(Ordering::Relaxed) {
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    let (replies, maybe_ev) = {
                        let mut guard = lock_unpoisoned(&wifi);
                        guard.handle_shim_line(&line)
                    };
                    if let Some(ev) = maybe_ev {
                        let mut evs = lock_unpoisoned(&events);
                        if evs.len() < MAX_FRAME_EVENTS_V2 {
                            evs.push(ev);
                        }
                    }
                    for rep in replies {
                        let _ = writeln!(writer, "{rep}");
                    }
                    let _ = writer.flush();
                    line.clear();
                }
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                    continue
                }
                Err(_) => break,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_core::arch::{ArchFeatures, ClockMode, RuntimeEngine, XtensaFeatures};

    static TEST_ESP_PROFILE: McuProfile = McuProfile {
        id: "esp32-test",
        name: "ESP32 Test",
        vendor: "Espressif",
        arch: McuArch::Xtensa,
        runtime_engine: RuntimeEngine::Qemu,
        family: "ESP32",
        description: "",
        default_clock_hz: 240_000_000,
        clock_mode: ClockMode::T1,
        flash_base: 0x400D_0000,
        ram_base: 0x3FFB_0000,
        rom_size: 4 * 1024 * 1024,
        iram_size: 320 * 1024,
        xram_size: 0,
        has_external_bus: false,
        port_count: 1,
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

    #[test]
    fn uart0_pump_bridges_bidirectional_tx_and_rx() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let uart0_tx = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));
        spawn_uart0_pump(
            addr,
            Arc::clone(&events),
            Arc::clone(&uart0_tx),
            Arc::clone(&stop),
        );

        let (mut peer, _) = listener.accept().unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        peer.write_all(b"TX").unwrap();
        peer.flush().unwrap();

        let deadline = Instant::now() + Duration::from_secs(2);
        while uart0_tx.lock().unwrap().is_none() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        {
            let mut tx = uart0_tx.lock().unwrap();
            let s = tx.as_mut().expect("uart0_tx should be connected");
            s.write_all(b"RX").unwrap();
            s.flush().unwrap();
        }
        let mut rx_buf = [0u8; 2];
        peer.read_exact(&mut rx_buf).unwrap();
        assert_eq!(&rx_buf, b"RX");

        while events.lock().unwrap().len() < 2 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        let got: Vec<u8> = events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.kind == EventKind::UartTx)
            .map(|e| e.value as u8)
            .collect();
        assert_eq!(got, b"TX");

        let s = QemuSession::new(&TEST_ESP_PROFILE, None, None);
        assert!(s.read_memory(2, 0x3FFB_0000, 4).is_empty());
    }
}
