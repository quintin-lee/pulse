use std::fmt;
use std::net::TcpListener;

use pulse_core::events::{EventKind, EventV2};
use serde::{Deserialize, Serialize};

use crate::error::QemuBridgeError;
use crate::qmp::QmpClient;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostForwardRule {
    #[serde(default = "default_proto")]
    pub protocol: String,
    pub host_port: u16,
    pub guest_port: u16,
}

fn default_proto() -> String {
    "tcp".to_string()
}

impl HostForwardRule {
    pub fn format_label(&self) -> String {
        format!(
            "{}:127.0.0.1:{}->{}",
            self.protocol, self.host_port, self.guest_port
        )
    }

    pub fn qemu_nic_option(&self) -> String {
        let proto = if self.protocol.eq_ignore_ascii_case("udp") {
            "udp"
        } else {
            "tcp"
        };
        format!(
            "hostfwd={proto}:127.0.0.1:{}-:{}",
            self.host_port, self.guest_port
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QemuOptions {
    #[serde(default = "default_true")]
    pub enable_wifi_shim: bool,
    #[serde(default)]
    pub allow_internet: bool,
    #[serde(default)]
    pub port_forwards: Vec<HostForwardRule>,
}

fn default_true() -> bool {
    true
}

impl Default for QemuOptions {
    fn default() -> Self {
        Self {
            enable_wifi_shim: true,
            allow_internet: false,
            port_forwards: Vec::new(),
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiControlRequest {
    pub action: String,
    #[serde(default)]
    pub ssid: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub link_up: Option<bool>,
    #[serde(default)]
    pub latency_ms: Option<u32>,
    #[serde(default)]
    pub hostfwd: Option<HostForwardRule>,
}

impl fmt::Debug for WifiControlRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WifiControlRequest")
            .field("action", &self.action)
            .field("ssid", &self.ssid)
            .field("password", &self.password.as_ref().map(|_| "[REDACTED]"))
            .field("link_up", &self.link_up)
            .field("latency_ms", &self.latency_ms)
            .field("hostfwd", &self.hostfwd)
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiControlResponse {
    pub connected: bool,
    pub guest_ip: String,
    pub active_forwards: Vec<String>,
}

#[derive(Clone)]
pub struct VirtualWifiController {
    pub ap_ssid: String,
    ap_password: String,
    pub link_up: bool,
    pub connected: bool,
    pub guest_ip: [u8; 4],
    pub latency_ms: u32,
    pub rx_packets: u32,
    pub tx_packets: u32,
    pub active_forwards: Vec<HostForwardRule>,
}

impl fmt::Debug for VirtualWifiController {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VirtualWifiController")
            .field("ap_ssid", &self.ap_ssid)
            .field("ap_password", &"[REDACTED]")
            .field("link_up", &self.link_up)
            .field("connected", &self.connected)
            .field("guest_ip", &self.guest_ip_string())
            .field("latency_ms", &self.latency_ms)
            .field("active_forwards", &self.active_forwards)
            .finish()
    }
}

impl Default for VirtualWifiController {
    fn default() -> Self {
        Self {
            ap_ssid: "PulseLab-2.4G".to_string(),
            ap_password: String::new(),
            link_up: true,
            connected: false,
            guest_ip: [10, 0, 2, 15],
            latency_ms: 15,
            rx_packets: 0,
            tx_packets: 0,
            active_forwards: Vec::new(),
        }
    }
}

impl VirtualWifiController {
    pub fn guest_ip_string(&self) -> String {
        format!(
            "{}.{}.{}.{}",
            self.guest_ip[0], self.guest_ip[1], self.guest_ip[2], self.guest_ip[3]
        )
    }

    pub fn active_forward_labels(&self) -> Vec<String> {
        self.active_forwards
            .iter()
            .map(HostForwardRule::format_label)
            .collect()
    }

    pub fn response(&self) -> WifiControlResponse {
        WifiControlResponse {
            connected: self.connected && self.link_up,
            guest_ip: self.guest_ip_string(),
            active_forwards: self.active_forward_labels(),
        }
    }

    /// 检查 `127.0.0.1:port` 是否可用，若被占用最多自动递增 `+1` 尝试 3 次
    pub fn allocate_local_port(requested: u16) -> Result<u16, QemuBridgeError> {
        for offset in 0..=3u16 {
            let Some(candidate) = requested.checked_add(offset) else {
                break;
            };
            if candidate == 0 {
                continue;
            }
            if TcpListener::bind(("127.0.0.1", candidate)).is_ok() {
                return Ok(candidate);
            }
        }
        Err(QemuBridgeError::HostPortInUse {
            port: requested,
            detail: "连续尝试 +0..+3 端口均被占用".to_string(),
        })
    }

    pub fn apply_control(
        &mut self,
        req: &WifiControlRequest,
        qmp: Option<&mut QmpClient>,
    ) -> Result<WifiControlResponse, QemuBridgeError> {
        match req.action.trim().to_ascii_lowercase().as_str() {
            "configure_ap" => {
                if let Some(ssid) = &req.ssid {
                    let trimmed = ssid.trim();
                    if !trimmed.is_empty() && trimmed.len() <= 32 {
                        self.ap_ssid = trimmed.to_string();
                    }
                }
                if let Some(pw) = &req.password {
                    self.ap_password = pw.clone();
                }
                if let Some(link) = req.link_up {
                    self.link_up = link;
                    if !link {
                        self.connected = false;
                    }
                }
                if let Some(lat) = req.latency_ms {
                    self.latency_ms = lat.min(5000);
                }
            }
            "toggle_link" => {
                let next = req.link_up.unwrap_or(!self.link_up);
                self.link_up = next;
                if !next {
                    self.connected = false;
                }
            }
            "add_hostfwd" => {
                let rule = req.hostfwd.as_ref().ok_or_else(|| {
                    QemuBridgeError::Io("add_hostfwd 缺少 hostfwd 参数".to_string())
                })?;
                let allocated_port = if qmp.is_some() {
                    Self::allocate_local_port(rule.host_port)?
                } else {
                    rule.host_port
                };
                let proto = if rule.protocol.eq_ignore_ascii_case("udp") {
                    "udp".to_string()
                } else {
                    "tcp".to_string()
                };
                let final_rule = HostForwardRule {
                    protocol: proto.clone(),
                    host_port: allocated_port,
                    guest_port: rule.guest_port,
                };
                if let Some(client) = qmp {
                    client.hostfwd_add(&proto, final_rule.host_port, final_rule.guest_port)?;
                }
                self.active_forwards
                    .retain(|r| r.host_port != final_rule.host_port);
                self.active_forwards.push(final_rule);
            }
            "remove_hostfwd" => {
                let rule = req.hostfwd.as_ref().ok_or_else(|| {
                    QemuBridgeError::Io("remove_hostfwd 缺少 hostfwd 参数".to_string())
                })?;
                if let Some(client) = qmp {
                    let _ = client.hostfwd_remove(&rule.protocol, rule.host_port);
                }
                self.active_forwards
                    .retain(|r| r.host_port != rule.host_port || r.guest_port != rule.guest_port);
            }
            other => {
                return Err(QemuBridgeError::Io(format!(
                    "未知 wifi_control 操作: {other}"
                )));
            }
        }
        Ok(self.response())
    }

    /// 处理 QEMU UART1 `pulse_wifi_shim` 发出的协议行并返回应答行与 Wire v2 事件
    pub fn handle_shim_line(&mut self, line: &str) -> (Vec<String>, Option<EventV2>) {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("PULSE_WIFI") else {
            return (Vec::new(), None);
        };
        let parts: Vec<&str> = rest.split_whitespace().collect();
        match parts.first().copied().unwrap_or("") {
            "SCAN" => {
                self.rx_packets = self.rx_packets.saturating_add(1);
                self.tx_packets = self.tx_packets.saturating_add(1);
                if self.link_up {
                    (
                        vec![
                            format!("+SCAN:{},-42,WPA2", self.ap_ssid),
                            "+SCAN_DONE".to_string(),
                        ],
                        Some(EventV2 {
                            cycle_offset: 0,
                            kind: EventKind::WifiEvent,
                            channel: 0,
                            pin_or_sub: 3, // SCAN
                            value: 1,
                        }),
                    )
                } else {
                    (
                        vec!["+SCAN_DONE".to_string()],
                        Some(EventV2 {
                            cycle_offset: 0,
                            kind: EventKind::WifiEvent,
                            channel: 0,
                            pin_or_sub: 3,
                            value: 0,
                        }),
                    )
                }
            }
            "CONNECT" => {
                self.rx_packets = self.rx_packets.saturating_add(1);
                let ssid = parts.get(1).copied().unwrap_or("");
                let pw = parts.get(2).copied().unwrap_or("");
                let ssid_ok = ssid == self.ap_ssid;
                let pw_ok = self.ap_password.is_empty() || pw == self.ap_password;
                if self.link_up && ssid_ok && pw_ok {
                    self.connected = true;
                    self.tx_packets = self.tx_packets.saturating_add(1);
                    let ip_u32 = u32::from_be_bytes(self.guest_ip);
                    (
                        vec![format!("+CONNECTED {}", self.guest_ip_string())],
                        Some(EventV2 {
                            cycle_offset: 0,
                            kind: EventKind::WifiEvent,
                            channel: 0,
                            pin_or_sub: 1, // CONNECTED
                            value: ip_u32,
                        }),
                    )
                } else {
                    self.connected = false;
                    self.tx_packets = self.tx_packets.saturating_add(1);
                    (
                        vec!["+AUTH_FAIL".to_string()],
                        Some(EventV2 {
                            cycle_offset: 0,
                            kind: EventKind::WifiEvent,
                            channel: 0,
                            pin_or_sub: 2, // AUTH_FAIL
                            value: 0,
                        }),
                    )
                }
            }
            "DISCONNECT" => {
                self.connected = false;
                self.rx_packets = self.rx_packets.saturating_add(1);
                self.tx_packets = self.tx_packets.saturating_add(1);
                (
                    vec!["+DISCONNECTED".to_string()],
                    Some(EventV2 {
                        cycle_offset: 0,
                        kind: EventKind::WifiEvent,
                        channel: 0,
                        pin_or_sub: 0, // DISCONNECTED
                        value: 0,
                    }),
                )
            }
            "STATUS" => {
                self.rx_packets = self.rx_packets.saturating_add(1);
                self.tx_packets = self.tx_packets.saturating_add(1);
                let conn = u8::from(self.connected && self.link_up);
                let link = u8::from(self.link_up);
                (
                    vec![format!(
                        "+STATUS connected={conn} link={link} ip={} rssi=-42 latency={}",
                        self.guest_ip_string(),
                        self.latency_ms
                    )],
                    None,
                )
            }
            _ => (vec!["+ERR unknown_cmd".to_string()], None),
        }
    }
}
