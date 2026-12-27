mod target;

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use pulse_sim::gdb_rsp::{format_packet, verify_checksum};
use pulse_sim::{RuntimeEngine, SimSession, Simulator, WatchpointHit, WatchpointKind};

use target::{handle_command, run_continue};

const MAX_RSP_PAYLOAD: usize = 64 * 1024;

/// 供 GDB RSP Server 访问的目标会话抽象（同时适配纯 `Simulator` 与桌面端 `SimInner`）
pub trait GdbTarget: Send + 'static {
    fn session(&self) -> &dyn SimSession;
    fn session_mut(&mut self) -> &mut dyn SimSession;
}

impl GdbTarget for Simulator {
    fn session(&self) -> &dyn SimSession {
        self
    }

    fn session_mut(&mut self) -> &mut dyn SimSession {
        self
    }
}

pub type UartTxSink = Arc<dyn Fn(&[u8]) + Send + Sync>;
pub type UartRxPoll = Arc<dyn Fn() -> Vec<u8> + Send + Sync>;

/// GDB RSP Server 启动配置
#[derive(Clone)]
pub struct GdbServerConfig {
    pub bind_addr: String,
    pub exit_after_disconnect: bool,
    pub uart_tx_sink: Option<UartTxSink>,
    pub uart_rx_poll: Option<UartRxPoll>,
}

impl Default for GdbServerConfig {
    fn default() -> Self {
        Self {
            bind_addr: "127.0.0.1:3333".to_string(),
            exit_after_disconnect: false,
            uart_tx_sink: None,
            uart_rx_poll: None,
        }
    }
}

impl GdbServerConfig {
    pub fn with_port(port: u16) -> Self {
        Self {
            bind_addr: format!("127.0.0.1:{port}"),
            ..Self::default()
        }
    }
}

/// GDB RSP Server 运行状态
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GdbServerStatus {
    pub running: bool,
    pub port: u16,
    pub address: String,
    pub arch: String,
    pub client_connected: bool,
}

pub struct GdbServerHandle {
    pub port: u16,
    pub address: String,
    pub arch: String,
    stop_flag: Arc<AtomicBool>,
    client_connected: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl GdbServerHandle {
    pub fn status(&self) -> GdbServerStatus {
        GdbServerStatus {
            running: !self.stop_flag.load(Ordering::Relaxed),
            port: self.port,
            address: self.address.clone(),
            arch: self.arch.clone(),
            client_connected: self.client_connected.load(Ordering::Relaxed),
        }
    }

    pub fn stop(&self) {
        self.stop_flag.store(true, Ordering::Relaxed);
    }

    pub fn join(&mut self) {
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }

    pub fn wait_until_stopped(mut self) {
        self.join();
    }
}

impl Drop for GdbServerHandle {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

pub fn stop_gdb_server(slot: &mut Option<GdbServerHandle>) {
    if let Some(mut handle) = slot.take() {
        handle.stop();
        handle.join();
    }
}

#[inline]
pub(crate) fn lock_unpoisoned<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn start_gdb_server<T: GdbTarget>(
    target: Arc<Mutex<T>>,
    config: GdbServerConfig,
) -> Result<GdbServerHandle, String> {
    let arch = {
        let guard = lock_unpoisoned(&target);
        let prof = guard.session().profile();
        if prof.runtime_engine == RuntimeEngine::Qemu {
            return Err(format!(
                "当前芯片 {} 由 QEMU 托管内部调试通道，本地 GDB RSP Server 仅支持纯 Rust 内核（8051 / STM32 / ESP32-C3）",
                prof.name
            ));
        }
        prof.arch.as_str().to_string()
    };

    let listener = TcpListener::bind(&config.bind_addr)
        .map_err(|e| format!("无法绑定 {}: {e}", config.bind_addr))?;
    let local_addr = listener
        .local_addr()
        .map_err(|e| format!("读取监听地址失败: {e}"))?;
    let actual_port = local_addr.port();
    let display_addr = local_addr.to_string();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("设置非阻塞监听失败: {e}"))?;

    let stop_flag = Arc::new(AtomicBool::new(false));
    let client_connected = Arc::new(AtomicBool::new(false));
    let stop_clone = Arc::clone(&stop_flag);
    let conn_clone = Arc::clone(&client_connected);
    let exit_after_disconnect = config.exit_after_disconnect;
    let uart_tx_sink = config.uart_tx_sink;
    let uart_rx_poll = config.uart_rx_poll;

    let join = thread::Builder::new()
        .name("pulse-gdb-rsp".into())
        .spawn(move || {
            accept_loop(
                listener,
                target,
                stop_clone,
                conn_clone,
                exit_after_disconnect,
                uart_tx_sink,
                uart_rx_poll,
            );
        })
        .map_err(|e| format!("启动 GDB 服务线程失败: {e}"))?;

    Ok(GdbServerHandle {
        port: actual_port,
        address: display_addr,
        arch,
        stop_flag,
        client_connected,
        join: Some(join),
    })
}

fn accept_loop<T: GdbTarget>(
    listener: TcpListener,
    target: Arc<Mutex<T>>,
    stop_flag: Arc<AtomicBool>,
    client_connected: Arc<AtomicBool>,
    exit_after_disconnect: bool,
    uart_tx_sink: Option<UartTxSink>,
    uart_rx_poll: Option<UartRxPoll>,
) {
    while !stop_flag.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _)) => {
                client_connected.store(true, Ordering::Relaxed);
                serve_client(
                    stream,
                    &target,
                    &stop_flag,
                    uart_tx_sink.as_ref(),
                    uart_rx_poll.as_ref(),
                );
                client_connected.store(false, Ordering::Relaxed);
                if exit_after_disconnect {
                    break;
                }
            }
            Err(e)
                if matches!(
                    e.kind(),
                    ErrorKind::WouldBlock
                        | ErrorKind::Interrupted
                        | ErrorKind::ConnectionAborted
                        | ErrorKind::ConnectionReset
                        | ErrorKind::TimedOut
                ) =>
            {
                thread::sleep(Duration::from_millis(50));
            }
            Err(_) => break,
        }
    }
    stop_flag.store(true, Ordering::Relaxed);
}

fn serve_client<T: GdbTarget>(
    mut stream: TcpStream,
    target: &Arc<Mutex<T>>,
    stop_flag: &Arc<AtomicBool>,
    uart_tx_sink: Option<&UartTxSink>,
    uart_rx_poll: Option<&UartRxPoll>,
) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(50)));
    let mut no_ack = false;
    let mut pushback: Option<u8> = None;

    while !stop_flag.load(Ordering::Relaxed) {
        match read_rsp_packet(&mut stream, stop_flag, &mut pushback) {
            PacketRead::Closed => break,
            PacketRead::CtrlC => {
                let _ = send_rsp_packet(&mut stream, "S02", no_ack, &mut pushback);
            }
            PacketRead::BadChecksum => {
                if !no_ack {
                    let _ = stream.write_all(b"-");
                }
            }
            PacketRead::Packet(cmd) => {
                if !no_ack {
                    let _ = stream.write_all(b"+");
                }
                if cmd == "QStartNoAckMode" {
                    let _ = send_rsp_packet(&mut stream, "OK", no_ack, &mut pushback);
                    no_ack = true;
                    continue;
                }
                if cmd == "D" {
                    let _ = send_rsp_packet(&mut stream, "OK", no_ack, &mut pushback);
                    break;
                }
                if cmd == "k" {
                    break;
                }
                if cmd == "c"
                    || cmd == "vCont;c"
                    || cmd.starts_with("vCont;c:")
                    || cmd == "vCont;C"
                    || cmd.starts_with("vCont;C:")
                {
                    let Some(reply) = run_continue(
                        &mut stream,
                        target,
                        stop_flag,
                        &mut pushback,
                        uart_tx_sink,
                        uart_rx_poll,
                    ) else {
                        break;
                    };
                    if send_rsp_packet(&mut stream, &reply, no_ack, &mut pushback).is_err() {
                        break;
                    }
                    continue;
                }
                let reply = handle_command(&cmd, target, uart_tx_sink);
                if send_rsp_packet(&mut stream, &reply, no_ack, &mut pushback).is_err() {
                    break;
                }
            }
        }
    }
}

enum PacketRead {
    Packet(String),
    CtrlC,
    BadChecksum,
    Closed,
}

fn read_byte(
    stream: &mut TcpStream,
    stop_flag: &Arc<AtomicBool>,
    pushback: &mut Option<u8>,
) -> Option<u8> {
    if let Some(b) = pushback.take() {
        return Some(b);
    }
    let mut b = [0u8; 1];
    while !stop_flag.load(Ordering::Relaxed) {
        match stream.read(&mut b) {
            Ok(0) => return None,
            Ok(_) => return Some(b[0]),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => continue,
            Err(_) => return None,
        }
    }
    None
}

fn read_rsp_packet(
    stream: &mut TcpStream,
    stop_flag: &Arc<AtomicBool>,
    pushback: &mut Option<u8>,
) -> PacketRead {
    loop {
        let Some(first) = read_byte(stream, stop_flag, pushback) else {
            return PacketRead::Closed;
        };
        if first == 0x03 {
            return PacketRead::CtrlC;
        }
        if first != b'$' {
            continue;
        }

        let mut payload = Vec::with_capacity(64);
        let mut overflow = false;
        loop {
            let Some(b) = read_byte(stream, stop_flag, pushback) else {
                return PacketRead::Closed;
            };
            if b == b'#' {
                break;
            }
            if payload.len() < MAX_RSP_PAYLOAD {
                payload.push(b);
            } else {
                overflow = true;
            }
        }

        let Some(c1) = read_byte(stream, stop_flag, pushback) else {
            return PacketRead::Closed;
        };
        let Some(c2) = read_byte(stream, stop_flag, pushback) else {
            return PacketRead::Closed;
        };
        if overflow || !verify_checksum(&payload, c1, c2) {
            return PacketRead::BadChecksum;
        }
        return PacketRead::Packet(String::from_utf8_lossy(&payload).into_owned());
    }
}

fn send_rsp_packet(
    stream: &mut TcpStream,
    payload: &str,
    no_ack: bool,
    pushback: &mut Option<u8>,
) -> std::io::Result<()> {
    let frame = format_packet(payload);
    let max_attempts = if no_ack { 1 } else { 3 };
    for attempt in 0..max_attempts {
        stream.write_all(frame.as_bytes())?;
        stream.flush()?;
        if no_ack {
            break;
        }
        let mut ack = [0u8; 1];
        match stream.read(&mut ack) {
            Ok(1) if ack[0] == b'+' => break,
            Ok(1) if ack[0] == b'-' && attempt + 1 < max_attempts => continue,
            Ok(1) if ack[0] != b'-' => {
                *pushback = Some(ack[0]);
                break;
            }
            _ => break,
        }
    }
    Ok(())
}

pub(crate) fn format_watchpoint_stop(hit: WatchpointHit) -> String {
    let tag = match hit.kind {
        WatchpointKind::Write => "watch",
        WatchpointKind::Read => "rwatch",
        WatchpointKind::Access => "awatch",
    };
    format!("T05{tag}:{:x};", hit.addr)
}

pub(crate) fn parse_watchpoint_packet(cmd: &str) -> Option<(WatchpointKind, bool, &str)> {
    if let Some(r) = cmd.strip_prefix("Z2,") {
        Some((WatchpointKind::Write, true, r))
    } else if let Some(r) = cmd.strip_prefix("Z3,") {
        Some((WatchpointKind::Read, true, r))
    } else if let Some(r) = cmd.strip_prefix("Z4,") {
        Some((WatchpointKind::Access, true, r))
    } else if let Some(r) = cmd.strip_prefix("z2,") {
        Some((WatchpointKind::Write, false, r))
    } else if let Some(r) = cmd.strip_prefix("z3,") {
        Some((WatchpointKind::Read, false, r))
    } else if let Some(r) = cmd.strip_prefix("z4,") {
        Some((WatchpointKind::Access, false, r))
    } else {
        None
    }
}

pub use target::parse_pin_name;

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_sim::gdb_rsp::{decode_hex, encode_hex};
    use pulse_sim::{FirmwareImage, McuArch};
    use std::path::PathBuf;

    fn send_raw_and_read_rsp(stream: &mut TcpStream, cmd: &[u8]) -> String {
        let csum: u8 = cmd.iter().fold(0u8, |a, &b| a.wrapping_add(b));
        let mut pkt = Vec::with_capacity(cmd.len() + 4);
        pkt.push(b'$');
        pkt.extend_from_slice(cmd);
        pkt.extend_from_slice(format!("#{csum:02x}").as_bytes());
        stream.write_all(&pkt).unwrap();
        stream.flush().unwrap();

        let mut buf = [0u8; 1];
        loop {
            stream.read_exact(&mut buf).unwrap();
            if buf[0] == b'$' {
                break;
            }
        }
        let mut body = Vec::new();
        loop {
            stream.read_exact(&mut buf).unwrap();
            if buf[0] == b'#' {
                break;
            }
            body.push(buf[0]);
        }
        let mut cs = [0u8; 2];
        stream.read_exact(&mut cs).unwrap();
        stream.write_all(b"+").unwrap();
        stream.flush().unwrap();
        String::from_utf8(body).unwrap()
    }

    fn send_and_read_rsp(stream: &mut TcpStream, cmd: &str) -> String {
        send_raw_and_read_rsp(stream, cmd.as_bytes())
    }

    #[test]
    fn parse_pin_name_all_arches() {
        assert_eq!(parse_pin_name(McuArch::Mcs51, "P0.0"), Some(0));
        assert_eq!(parse_pin_name(McuArch::Mcs51, "p3.2"), Some(26));
        assert_eq!(parse_pin_name(McuArch::Mcs51, "P4.0"), None);

        assert_eq!(parse_pin_name(McuArch::ArmCortexM, "PA0"), Some(0));
        assert_eq!(parse_pin_name(McuArch::ArmCortexM, "pb12"), Some(28));
        assert_eq!(parse_pin_name(McuArch::ArmCortexM, "PI15"), Some(143));
        assert_eq!(parse_pin_name(McuArch::ArmCortexM, "PA16"), None);

        assert_eq!(parse_pin_name(McuArch::Riscv32, "GPIO0"), Some(0));
        assert_eq!(parse_pin_name(McuArch::Riscv32, "io21"), Some(21));
        assert_eq!(parse_pin_name(McuArch::Riscv32, "GPIO22"), None);
    }

    #[test]
    fn gdb_rsp_arm_cm_monitor_commands_and_once_exit() {
        let fw_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../examples/firmware/stm32f030_blink_uart.bin");
        let bin = std::fs::read(fw_path).unwrap();

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("stm32f030").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();
        let entry_pc = sim.pc();

        let uart_buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
        let uart_capture = Arc::clone(&uart_buf);
        let cfg = GdbServerConfig {
            bind_addr: "127.0.0.1:0".into(),
            exit_after_disconnect: true,
            uart_tx_sink: Some(Arc::new(move |bytes| {
                lock_unpoisoned(&uart_capture).extend_from_slice(bytes);
            })),
            uart_rx_poll: None,
        };

        let target = Arc::new(Mutex::new(sim));
        let handle = start_gdb_server(Arc::clone(&target), cfg).unwrap();
        let port = handle.port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        assert_eq!(send_and_read_rsp(&mut client, "?"), "S05");
        let mcu_hex = send_and_read_rsp(&mut client, &format!("qRcmd,{}", encode_hex(b"mcu")));
        let mcu_msg = String::from_utf8(decode_hex(&mcu_hex).unwrap()).unwrap();
        assert!(mcu_msg.contains("stm32f030") || mcu_msg.contains("STM32F030"));

        let pin_hex =
            send_and_read_rsp(&mut client, &format!("qRcmd,{}", encode_hex(b"pin PA0 1")));
        let pin_msg = String::from_utf8(decode_hex(&pin_hex).unwrap()).unwrap();
        assert!(pin_msg.contains("OK: PA0=1"));

        let bad_pin_hex =
            send_and_read_rsp(&mut client, &format!("qRcmd,{}", encode_hex(b"pin PZ9 1")));
        let bad_pin_msg = String::from_utf8(decode_hex(&bad_pin_hex).unwrap()).unwrap();
        assert!(bad_pin_msg.contains("Invalid pin"));

        assert_eq!(send_and_read_rsp(&mut client, "s"), "S05");
        let rst_hex =
            send_and_read_rsp(&mut client, &format!("qRcmd,{}", encode_hex(b"reset halt")));
        let rst_msg = String::from_utf8(decode_hex(&rst_hex).unwrap()).unwrap();
        assert!(rst_msg.contains("Target reset"));
        assert_eq!(lock_unpoisoned(&target).pc(), entry_pc);

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        handle.wait_until_stopped();
    }

    #[test]
    fn gdb_rsp_mcs51_write_watchpoint_reports_t05_watch() {
        // MOV A,#0x10; MOV 0x30,A; SJMP -2 —— 第三条指令写 0x30 命中写观察点
        let mut sim = Simulator::new();
        sim.load_hex(":060000007410F53080FED3\n:00000001FF\n")
            .unwrap();

        let cfg = GdbServerConfig {
            bind_addr: "127.0.0.1:0".into(),
            exit_after_disconnect: true,
            uart_tx_sink: None,
            uart_rx_poll: None,
        };
        let target = Arc::new(Mutex::new(sim));
        let handle = start_gdb_server(Arc::clone(&target), cfg).unwrap();
        let port = handle.port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        // 8051 已支持硬件观察点：Z2 插入成功（此前返回空串）
        assert_eq!(send_and_read_rsp(&mut client, "Z2,30,1"), "OK");
        assert_eq!(send_and_read_rsp(&mut client, "c"), "T05watch:30;");
        // 取指与 ACC 写不误报后，移除观察点运行至固件自旋
        assert_eq!(send_and_read_rsp(&mut client, "z2,30,1"), "OK");

        // 单步路径：在 MOV 0x30,A 前重新布点，si 应立即报告命中
        assert_eq!(send_and_read_rsp(&mut client, "Z2,30,1"), "OK");
        {
            let mut guard = lock_unpoisoned(&target);
            guard.write_register_or_mem(3, 0, 0x0002); // PC 指向 MOV 0x30,A，单步一条即命中
        }
        assert_eq!(send_and_read_rsp(&mut client, "s"), "T05watch:30;");

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        handle.wait_until_stopped();
    }

    #[test]
    fn gdb_rsp_mcs51_and_uart_sink_forward() {
        let fw_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../examples/firmware/marquee_uart.hex");
        let hex = std::fs::read_to_string(fw_path).unwrap();

        let mut sim = Simulator::new();
        sim.load_hex(&hex).unwrap();

        let uart_buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
        let uart_capture = Arc::clone(&uart_buf);
        let cfg = GdbServerConfig {
            bind_addr: "127.0.0.1:0".into(),
            exit_after_disconnect: true,
            uart_tx_sink: Some(Arc::new(move |bytes| {
                lock_unpoisoned(&uart_capture).extend_from_slice(bytes);
            })),
            uart_rx_poll: None,
        };

        let target = Arc::new(Mutex::new(sim));
        let handle = start_gdb_server(Arc::clone(&target), cfg).unwrap();
        let port = handle.port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        let regs = send_and_read_rsp(&mut client, "g");
        assert_eq!(regs.len(), 20); // 10 bytes = 20 hex chars
        let xml = send_and_read_rsp(&mut client, "qXfer:features:read:target.xml:0,fff");
        assert!(xml.contains("org.pulse.mcs51"));

        // Run briefly then interrupt via Ctrl-C (0x03)
        let pkt = format_packet("c");
        client.write_all(pkt.as_bytes()).unwrap();
        client.flush().unwrap();
        thread::sleep(Duration::from_millis(80));
        client.write_all(&[0x03]).unwrap();
        client.flush().unwrap();

        let mut buf = [0u8; 1];
        loop {
            client.read_exact(&mut buf).unwrap();
            if buf[0] == b'$' {
                break;
            }
        }
        let mut body = Vec::new();
        loop {
            client.read_exact(&mut buf).unwrap();
            if buf[0] == b'#' {
                break;
            }
            body.push(buf[0]);
        }
        let mut cs = [0u8; 2];
        client.read_exact(&mut cs).unwrap();
        assert_eq!(String::from_utf8(body).unwrap(), "S02");

        client.write_all(b"+").unwrap();
        let _ = send_and_read_rsp(&mut client, "D");
        drop(client);
        handle.wait_until_stopped();

        assert!(
            !lock_unpoisoned(&uart_buf).is_empty(),
            "expected UART TX bytes to be forwarded to uart_tx_sink"
        );
    }
}
