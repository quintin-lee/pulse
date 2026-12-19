use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QemuBridgeError {
    UnsupportedInWeb(String),
    InvalidFirmwareFormat(String),
    QemuNotInstalled(String),
    HostPortInUse {
        port: u16,
        detail: String,
    },
    BootTimeout {
        timeout_ms: u64,
        stderr_tail: String,
    },
    QemuCrashed {
        code: Option<i32>,
        stderr_tail: String,
    },
    GdbSyncError(String),
    Io(String),
}

impl QemuBridgeError {
    pub const fn code(&self) -> u16 {
        match self {
            QemuBridgeError::UnsupportedInWeb(_) => 4001,
            QemuBridgeError::InvalidFirmwareFormat(_) => 4002,
            QemuBridgeError::QemuNotInstalled(_) => 4041,
            QemuBridgeError::HostPortInUse { .. } => 4091,
            QemuBridgeError::BootTimeout { .. } => 5003,
            QemuBridgeError::QemuCrashed { .. } => 5004,
            QemuBridgeError::GdbSyncError(_) => 5005,
            QemuBridgeError::Io(_) => 5000,
        }
    }

    pub const fn name(&self) -> &'static str {
        match self {
            QemuBridgeError::UnsupportedInWeb(_) => "UNSUPPORTED_IN_WEB",
            QemuBridgeError::InvalidFirmwareFormat(_) => "INVALID_FIRMWARE_FMT",
            QemuBridgeError::QemuNotInstalled(_) => "QEMU_NOT_INSTALLED",
            QemuBridgeError::HostPortInUse { .. } => "HOST_PORT_IN_USE",
            QemuBridgeError::BootTimeout { .. } => "QEMU_BOOT_TIMEOUT",
            QemuBridgeError::QemuCrashed { .. } => "QEMU_CRASHED",
            QemuBridgeError::GdbSyncError(_) => "GDB_SYNC_ERROR",
            QemuBridgeError::Io(_) => "BRIDGE_IO_ERROR",
        }
    }
}

impl fmt::Display for QemuBridgeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}:{}] ", self.code(), self.name())?;
        match self {
            QemuBridgeError::UnsupportedInWeb(msg) => f.write_str(msg),
            QemuBridgeError::InvalidFirmwareFormat(msg) => f.write_str(msg),
            QemuBridgeError::QemuNotInstalled(msg) => f.write_str(msg),
            QemuBridgeError::HostPortInUse { port, detail } => {
                write!(f, "宿主机端口 {port} 已被占用: {detail}")
            }
            QemuBridgeError::BootTimeout {
                timeout_ms,
                stderr_tail,
            } => {
                if stderr_tail.is_empty() {
                    write!(f, "QEMU 启动握手超时 ({timeout_ms}ms)")
                } else {
                    write!(f, "QEMU 启动握手超时 ({timeout_ms}ms): {stderr_tail}")
                }
            }
            QemuBridgeError::QemuCrashed { code, stderr_tail } => {
                write!(f, "QEMU 进程异常退出 (exit={code:?})")?;
                if !stderr_tail.is_empty() {
                    write!(f, ": {stderr_tail}")?;
                }
                Ok(())
            }
            QemuBridgeError::GdbSyncError(msg) => f.write_str(msg),
            QemuBridgeError::Io(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for QemuBridgeError {}

impl From<std::io::Error> for QemuBridgeError {
    fn from(err: std::io::Error) -> Self {
        QemuBridgeError::Io(err.to_string())
    }
}
