//! 零外部依赖虚拟串口桥接（TCP 字节流与 Unix PTY 伪终端）。

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};

pub(crate) enum UartBridge {
    Tcp {
        listener: TcpListener,
        client: Option<TcpStream>,
        address: String,
    },
    #[cfg(unix)]
    Pty { master_fd: i32, slave_path: String },
}

impl UartBridge {
    pub fn new_tcp(bind_addr: &str) -> Result<Self, String> {
        let listener = TcpListener::bind(bind_addr)
            .map_err(|e| format!("Failed to bind UART TCP bridge on {bind_addr}: {e}"))?;
        let local = listener
            .local_addr()
            .map_err(|e| format!("Failed reading UART TCP local addr: {e}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("Failed setting UART TCP non-blocking: {e}"))?;
        let address = local.to_string();
        eprintln!("UART TCP bridge listening on {address}");
        Ok(Self::Tcp {
            listener,
            client: None,
            address,
        })
    }

    pub fn display_endpoint(&self) -> String {
        match self {
            Self::Tcp { address, .. } => format!("tcp://{address}"),
            #[cfg(unix)]
            Self::Pty { slave_path, .. } => slave_path.clone(),
        }
    }

    #[cfg(unix)]
    pub fn new_pty() -> Result<Self, String> {
        use std::ffi::CStr;
        use std::process::Command;

        extern "C" {
            fn posix_openpt(flags: i32) -> i32;
            fn grantpt(fd: i32) -> i32;
            fn unlockpt(fd: i32) -> i32;
            fn ptsname(fd: i32) -> *const std::ffi::c_char;
            fn fcntl(fd: i32, cmd: i32, ...) -> i32;
            fn close(fd: i32) -> i32;
        }

        #[cfg(target_os = "linux")]
        const O_RDWR: i32 = 2;
        #[cfg(target_os = "linux")]
        const O_NOCTTY: i32 = 0x100;
        #[cfg(target_os = "linux")]
        const O_NONBLOCK: i32 = 0x800;
        #[cfg(target_os = "macos")]
        const O_RDWR: i32 = 2;
        #[cfg(target_os = "macos")]
        const O_NOCTTY: i32 = 0x20000;
        #[cfg(target_os = "macos")]
        const O_NONBLOCK: i32 = 0x4;
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        const O_RDWR: i32 = 2;
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        const O_NOCTTY: i32 = 0x100;
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        const O_NONBLOCK: i32 = 0x800;

        const F_GETFL: i32 = 3;
        const F_SETFL: i32 = 4;

        unsafe {
            let fd = posix_openpt(O_RDWR | O_NOCTTY);
            if fd < 0 {
                return Err(format!(
                    "posix_openpt failed: {}",
                    std::io::Error::last_os_error()
                ));
            }
            if grantpt(fd) != 0 || unlockpt(fd) != 0 {
                let err = std::io::Error::last_os_error();
                close(fd);
                return Err(format!("grantpt/unlockpt failed: {err}"));
            }
            let ptr = ptsname(fd);
            if ptr.is_null() {
                close(fd);
                return Err("ptsname returned null".into());
            }
            let slave_path = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            let flags = fcntl(fd, F_GETFL);
            if flags >= 0 {
                let _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK);
            }
            // Best-effort raw mode via stty so ABI-specific termios struct layout is avoided
            let _ = Command::new("stty")
                .args(["-F", &slave_path, "raw", "-echo"])
                .status();
            eprintln!("UART PTY bridge ready at {slave_path}");
            Ok(Self::Pty {
                master_fd: fd,
                slave_path,
            })
        }
    }

    #[cfg(not(unix))]
    pub fn new_pty() -> Result<Self, String> {
        Err("--uart-pty is only supported on Unix; use --uart-tcp <HOST:PORT> instead".into())
    }

    /// 非阻塞读取宿主侧写入的串口 RX 字节
    pub fn poll_rx(&mut self) -> Vec<u8> {
        let mut out = Vec::new();
        let mut buf = [0u8; 256];
        match self {
            Self::Tcp {
                listener, client, ..
            } => {
                if client.is_none() {
                    if let Ok((stream, _)) = listener.accept() {
                        let _ = stream.set_nonblocking(true);
                        let _ = stream.set_nodelay(true);
                        *client = Some(stream);
                    }
                }
                let mut drop_client = false;
                if let Some(stream) = client.as_mut() {
                    loop {
                        match stream.read(&mut buf) {
                            Ok(0) => {
                                drop_client = true;
                                break;
                            }
                            Ok(n) => {
                                out.extend_from_slice(&buf[..n]);
                                if n < buf.len() || out.len() >= 4096 {
                                    break;
                                }
                            }
                            Err(e)
                                if matches!(
                                    e.kind(),
                                    ErrorKind::WouldBlock | ErrorKind::TimedOut
                                ) =>
                            {
                                break;
                            }
                            Err(_) => {
                                drop_client = true;
                                break;
                            }
                        }
                    }
                }
                if drop_client {
                    *client = None;
                }
            }
            #[cfg(unix)]
            Self::Pty { master_fd, .. } => {
                extern "C" {
                    fn read(fd: i32, buf: *mut std::ffi::c_void, count: usize) -> isize;
                }
                loop {
                    let n = unsafe { read(*master_fd, buf.as_mut_ptr().cast(), buf.len()) };
                    if n > 0 {
                        let n = n as usize;
                        out.extend_from_slice(&buf[..n]);
                        if n < buf.len() || out.len() >= 4096 {
                            break;
                        }
                    } else {
                        break;
                    }
                }
            }
        }
        out
    }

    /// 向宿主侧推送 MCU UART TX 字节
    pub fn send_tx(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        match self {
            Self::Tcp {
                listener, client, ..
            } => {
                if client.is_none() {
                    if let Ok((stream, _)) = listener.accept() {
                        let _ = stream.set_nonblocking(true);
                        let _ = stream.set_nodelay(true);
                        *client = Some(stream);
                    }
                }
                let mut drop_client = false;
                if let Some(stream) = client.as_mut() {
                    if let Err(e) = stream.write_all(bytes).and_then(|_| stream.flush()) {
                        if !matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) {
                            drop_client = true;
                        }
                    }
                }
                if drop_client {
                    *client = None;
                }
            }
            #[cfg(unix)]
            Self::Pty { master_fd, .. } => {
                extern "C" {
                    fn write(fd: i32, buf: *const std::ffi::c_void, count: usize) -> isize;
                }
                let mut off = 0usize;
                while off < bytes.len() {
                    let written = unsafe {
                        write(*master_fd, bytes[off..].as_ptr().cast(), bytes.len() - off)
                    };
                    if written > 0 {
                        off += written as usize;
                    } else {
                        break;
                    }
                }
            }
        }
    }
}

#[cfg(unix)]
impl Drop for UartBridge {
    fn drop(&mut self) {
        if let Self::Pty { master_fd, .. } = self {
            extern "C" {
                fn close(fd: i32) -> i32;
            }
            unsafe {
                close(*master_fd);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn tcp_bridge_roundtrip_and_reconnect() {
        let mut bridge = UartBridge::new_tcp("127.0.0.1:0").unwrap();
        let addr = bridge
            .display_endpoint()
            .strip_prefix("tcp://")
            .unwrap()
            .to_string();

        // Client 1 connects, sends RX, receives TX, disconnects
        let mut c1 = TcpStream::connect(&addr).unwrap();
        c1.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        c1.write_all(b"PING").unwrap();
        c1.flush().unwrap();

        let mut got = Vec::new();
        for _ in 0..20 {
            got.extend_from_slice(&bridge.poll_rx());
            if got.len() >= 4 {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(got, b"PING");

        bridge.send_tx(b"PONG");
        let mut reply = [0u8; 4];
        c1.read_exact(&mut reply).unwrap();
        assert_eq!(&reply, b"PONG");
        drop(c1);

        // Allow disconnect detection then reconnect Client 2
        for _ in 0..10 {
            let _ = bridge.poll_rx();
            std::thread::sleep(Duration::from_millis(2));
        }
        let mut c2 = TcpStream::connect(&addr).unwrap();
        c2.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        bridge.send_tx(b"HI2");
        let mut reply2 = [0u8; 3];
        c2.read_exact(&mut reply2).unwrap();
        assert_eq!(&reply2, b"HI2");
    }

    #[cfg(unix)]
    #[test]
    fn pty_bridge_creates_slave_path_when_available() {
        match UartBridge::new_pty() {
            Ok(bridge) => {
                assert!(bridge.display_endpoint().starts_with("/dev/"));
            }
            Err(e) => {
                // Restricted containers may disallow /dev/ptmx
                eprintln!("Skipping PTY test in restricted environment: {e}");
            }
        }
    }
}
