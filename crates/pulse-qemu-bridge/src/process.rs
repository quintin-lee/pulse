use std::collections::VecDeque;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use pulse_core::events::{EventKind, EventV2, MAX_FRAME_EVENTS_V2};

use crate::error::QemuBridgeError;
use crate::gdb::GdbRspClient;
use crate::qmp::QmpClient;
use crate::wifi::VirtualWifiController;

pub(crate) const BOOT_TIMEOUT_MS: u64 = 3000;
pub(crate) const STDERR_RING_LIMIT: usize = 4096;

#[inline]
pub(crate) fn lock_unpoisoned<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) struct QemuProcess {
    pub(crate) child: Child,
    pub(crate) qmp: QmpClient,
    pub(crate) gdb: Mutex<GdbRspClient>,
    pub(crate) uart0_tx: Arc<Mutex<Option<TcpStream>>>,
    pub(crate) stop_flag: Arc<AtomicBool>,
    pub(crate) work_dir: PathBuf,
    pub(crate) running: bool,
    pub(crate) stderr_buf: Arc<Mutex<VecDeque<u8>>>,
}

impl Drop for QemuProcess {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        *lock_unpoisoned(&self.uart0_tx) = None;
        let _ = self.qmp.quit();
        kill_child_process(&mut self.child);
        let _ = std::fs::remove_dir_all(&self.work_dir);
    }
}

impl QemuProcess {
    pub(crate) fn shutdown(self) {
        drop(self);
    }

    pub(crate) fn stderr_tail(&self) -> String {
        read_stderr_tail(&self.stderr_buf)
    }
}

pub(crate) struct WorkDirGuard(Option<PathBuf>);

impl WorkDirGuard {
    pub(crate) fn new(dir: PathBuf) -> Self {
        Self(Some(dir))
    }

    pub(crate) fn path(&self) -> &PathBuf {
        self.0.as_ref().expect("work dir already taken")
    }

    pub(crate) fn take(mut self) -> PathBuf {
        self.0.take().expect("work dir already taken")
    }
}

impl Drop for WorkDirGuard {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

pub(crate) fn read_stderr_tail(ring: &Arc<Mutex<VecDeque<u8>>>) -> String {
    let guard = lock_unpoisoned(ring);
    let bytes: Vec<u8> = guard.iter().copied().collect();
    String::from_utf8_lossy(&bytes).into_owned()
}

pub(crate) fn alloc_ephemeral_port() -> Result<u16, QemuBridgeError> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    Ok(listener.local_addr()?.port())
}

pub(crate) fn create_session_workdir() -> Result<PathBuf, QemuBridgeError> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("pulse-qemu-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

#[cfg(unix)]
pub(crate) fn configure_process_group(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
}

#[cfg(not(unix))]
pub(crate) fn configure_process_group(_cmd: &mut Command) {}

pub(crate) fn kill_child_process(child: &mut Child) {
    #[cfg(unix)]
    {
        let pgid = format!("-{}", child.id());
        let _ = Command::new("kill").args(["-9", &pgid]).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub(crate) fn pump_stderr(mut stderr: impl Read, ring: Arc<Mutex<VecDeque<u8>>>) {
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

fn connect_until_stopped(addr: SocketAddr, stop_flag: &AtomicBool) -> Option<TcpStream> {
    loop {
        if stop_flag.load(Ordering::Relaxed) {
            return None;
        }
        if let Ok(s) = TcpStream::connect_timeout(&addr, Duration::from_millis(200)) {
            return Some(s);
        }
        thread::sleep(Duration::from_millis(25));
    }
}

pub(crate) fn spawn_uart0_pump(
    addr: SocketAddr,
    events: Arc<Mutex<Vec<EventV2>>>,
    uart0_tx: Arc<Mutex<Option<TcpStream>>>,
    stop_flag: Arc<AtomicBool>,
) {
    thread::spawn(move || {
        let Some(mut stream) = connect_until_stopped(addr, &stop_flag) else {
            return;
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

pub(crate) fn spawn_wifi_uart1_pump(
    addr: SocketAddr,
    wifi: Arc<Mutex<VirtualWifiController>>,
    events: Arc<Mutex<Vec<EventV2>>>,
    stop_flag: Arc<AtomicBool>,
) {
    thread::spawn(move || {
        let Some(stream) = connect_until_stopped(addr, &stop_flag) else {
            return;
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
