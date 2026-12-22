//! 零外部依赖 CAN 总线桥接（Linux SocketCAN 与跨平台 UDP 虚拟总线）。

use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};

use pulse_sim::ext_bus::{CanBusFrame, CanNode};

const CAN_EFF_FLAG: u32 = 0x8000_0000;
const CAN_RTR_FLAG: u32 = 0x4000_0000;
const CAN_SFF_MASK: u32 = 0x0000_07FF;
const CAN_EFF_MASK: u32 = 0x1FFF_FFFF;

/// 按 Linux SocketCAN `struct can_frame`（16 字节）编码
pub(crate) fn encode_can_frame_16(frame: &CanBusFrame) -> [u8; 16] {
    let mut raw_id = if frame.extended {
        (frame.id & CAN_EFF_MASK) | CAN_EFF_FLAG
    } else {
        frame.id & CAN_SFF_MASK
    };
    if frame.rtr {
        raw_id |= CAN_RTR_FLAG;
    }
    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&raw_id.to_le_bytes());
    out[4] = frame.dlc.min(8);
    out[8..16].copy_from_slice(&frame.data);
    out
}

/// 按 Linux SocketCAN `struct can_frame`（16 字节）解码
pub(crate) fn decode_can_frame_16(buf: &[u8]) -> Option<CanBusFrame> {
    if buf.len() < 16 {
        return None;
    }
    let raw_id = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
    let extended = (raw_id & CAN_EFF_FLAG) != 0;
    let rtr = (raw_id & CAN_RTR_FLAG) != 0;
    let id = if extended {
        raw_id & CAN_EFF_MASK
    } else {
        raw_id & CAN_SFF_MASK
    };
    let dlc = buf[4].min(8);
    let mut data = [0u8; 8];
    data.copy_from_slice(&buf[8..16]);
    Some(CanBusFrame {
        id,
        extended,
        rtr,
        dlc,
        data,
    })
}

enum CanTransport {
    Udp {
        socket: UdpSocket,
        peer: Option<SocketAddr>,
    },
    #[cfg(target_os = "linux")]
    SocketCan { fd: i32 },
}

pub(crate) struct CanBridgeNode {
    name: String,
    transport: CanTransport,
}

impl CanBridgeNode {
    pub fn new_udp(bind_addr: &str, peer_addr: Option<&str>) -> Result<Self, String> {
        let socket = UdpSocket::bind(bind_addr)
            .map_err(|e| format!("Failed binding CAN UDP socket on {bind_addr}: {e}"))?;
        let local = socket
            .local_addr()
            .map_err(|e| format!("Failed reading CAN UDP local addr: {e}"))?;
        socket
            .set_nonblocking(true)
            .map_err(|e| format!("Failed setting CAN UDP non-blocking: {e}"))?;
        let peer = match peer_addr {
            Some(raw) if !raw.trim().is_empty() => Some(
                raw.trim()
                    .parse::<SocketAddr>()
                    .map_err(|e| format!("Invalid CAN UDP peer address '{raw}': {e}"))?,
            ),
            _ => None,
        };
        let label = match peer {
            Some(p) => format!("udp:{local}->{p}"),
            None => format!("udp:{local}"),
        };
        eprintln!("CAN UDP bridge ready ({label})");
        Ok(Self {
            name: label,
            transport: CanTransport::Udp { socket, peer },
        })
    }

    #[cfg(test)]
    pub fn local_udp_addr(&self) -> Option<SocketAddr> {
        match &self.transport {
            CanTransport::Udp { socket, .. } => socket.local_addr().ok(),
            #[cfg(target_os = "linux")]
            CanTransport::SocketCan { .. } => None,
        }
    }

    #[cfg(target_os = "linux")]
    pub fn new_socketcan(iface: &str) -> Result<Self, String> {
        use std::ffi::CString;

        #[repr(C)]
        struct SockAddrCan {
            can_family: u16,
            can_ifindex: i32,
            rx_id: u32,
            tx_id: u32,
        }

        extern "C" {
            fn socket(domain: i32, ty: i32, protocol: i32) -> i32;
            fn if_nametoindex(ifname: *const std::ffi::c_char) -> u32;
            fn bind(fd: i32, addr: *const SockAddrCan, addrlen: u32) -> i32;
            fn fcntl(fd: i32, cmd: i32, ...) -> i32;
            fn close(fd: i32) -> i32;
        }

        const AF_CAN: i32 = 29;
        const SOCK_RAW: i32 = 3;
        const CAN_RAW: i32 = 1;
        const F_GETFL: i32 = 3;
        const F_SETFL: i32 = 4;
        const O_NONBLOCK: i32 = 0x800;

        let c_name = CString::new(iface.trim())
            .map_err(|_| format!("Invalid SocketCAN interface name '{iface}'"))?;
        unsafe {
            let ifindex = if_nametoindex(c_name.as_ptr());
            if ifindex == 0 {
                return Err(format!("SocketCAN interface '{iface}' not found"));
            }
            let fd = socket(AF_CAN, SOCK_RAW, CAN_RAW);
            if fd < 0 {
                return Err(format!(
                    "socket(AF_CAN) failed: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let addr = SockAddrCan {
                can_family: AF_CAN as u16,
                can_ifindex: ifindex as i32,
                rx_id: 0,
                tx_id: 0,
            };
            if bind(fd, &addr, std::mem::size_of::<SockAddrCan>() as u32) < 0 {
                let err = std::io::Error::last_os_error();
                close(fd);
                return Err(format!("bind(SocketCAN {iface}) failed: {err}"));
            }
            let flags = fcntl(fd, F_GETFL);
            if flags >= 0 {
                let _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK);
            }
            let label = format!("socketcan:{iface}");
            eprintln!("CAN SocketCAN bridge ready ({label})");
            Ok(Self {
                name: label,
                transport: CanTransport::SocketCan { fd },
            })
        }
    }

    #[cfg(not(target_os = "linux"))]
    pub fn new_socketcan(_iface: &str) -> Result<Self, String> {
        Err("--can-if (SocketCAN) is only supported on Linux; use --can-udp <BIND>[,<PEER>] instead".into())
    }
}

impl CanNode for CanBridgeNode {
    fn name(&self) -> &str {
        &self.name
    }

    fn on_tx(&mut self, frame: &CanBusFrame) {
        let raw = encode_can_frame_16(frame);
        match &mut self.transport {
            CanTransport::Udp { socket, peer } => {
                if let Some(target) = *peer {
                    let _ = socket.send_to(&raw, target);
                }
            }
            #[cfg(target_os = "linux")]
            CanTransport::SocketCan { fd } => {
                extern "C" {
                    fn write(fd: i32, buf: *const std::ffi::c_void, count: usize) -> isize;
                }
                unsafe {
                    let _ = write(*fd, raw.as_ptr().cast(), raw.len());
                }
            }
        }
    }

    fn poll_rx(&mut self) -> Option<CanBusFrame> {
        let mut buf = [0u8; 16];
        match &mut self.transport {
            CanTransport::Udp { socket, peer } => match socket.recv_from(&mut buf) {
                Ok((n, src)) if n >= 16 => {
                    if peer.is_none() {
                        *peer = Some(src);
                    }
                    decode_can_frame_16(&buf)
                }
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => None,
                _ => None,
            },
            #[cfg(target_os = "linux")]
            CanTransport::SocketCan { fd } => {
                extern "C" {
                    fn read(fd: i32, buf: *mut std::ffi::c_void, count: usize) -> isize;
                }
                let n = unsafe { read(*fd, buf.as_mut_ptr().cast(), buf.len()) };
                if n >= 16 {
                    decode_can_frame_16(&buf)
                } else {
                    None
                }
            }
        }
    }

    fn state_summary(&self) -> String {
        self.name.clone()
    }
}

#[cfg(target_os = "linux")]
impl Drop for CanBridgeNode {
    fn drop(&mut self) {
        if let CanTransport::SocketCan { fd } = self.transport {
            extern "C" {
                fn close(fd: i32) -> i32;
            }
            unsafe {
                close(fd);
            }
        }
    }
}

pub(crate) fn parse_can_udp_spec(raw: &str) -> (&str, Option<&str>) {
    match raw.split_once(',') {
        Some((bind, peer)) => (bind.trim(), Some(peer.trim())),
        None => (raw.trim(), None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_decodes_std_ext_and_rtr_frames() {
        let cases = [
            CanBusFrame {
                id: 0x123,
                extended: false,
                rtr: false,
                dlc: 4,
                data: [1, 2, 3, 4, 0, 0, 0, 0],
            },
            CanBusFrame {
                id: 0x18FF_50E5,
                extended: true,
                rtr: false,
                dlc: 8,
                data: [0xDE, 0xAD, 0xBE, 0xEF, 0x11, 0x22, 0x33, 0x44],
            },
            CanBusFrame {
                id: 0x321,
                extended: false,
                rtr: true,
                dlc: 0,
                data: [0; 8],
            },
        ];
        for frame in cases {
            let wire = encode_can_frame_16(&frame);
            assert_eq!(decode_can_frame_16(&wire), Some(frame));
        }
    }

    #[test]
    fn dual_node_udp_loopback_delivers_frames() {
        let mut node_b = CanBridgeNode::new_udp("127.0.0.1:0", None).unwrap();
        let addr_b = node_b.local_udp_addr().unwrap().to_string();
        let mut node_a = CanBridgeNode::new_udp("127.0.0.1:0", Some(&addr_b)).unwrap();

        let tx = CanBusFrame {
            id: 0x246,
            extended: false,
            rtr: false,
            dlc: 3,
            data: [0xAA, 0xBB, 0xCC, 0, 0, 0, 0, 0],
        };
        node_a.on_tx(&tx);

        let mut received = None;
        for _ in 0..20 {
            if let Some(f) = node_b.poll_rx() {
                received = Some(f);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        assert_eq!(received, Some(tx));

        // Node B learned A's address automatically and replies
        let reply = CanBusFrame {
            id: 0x247,
            extended: false,
            rtr: false,
            dlc: 2,
            data: [0x55, 0x66, 0, 0, 0, 0, 0, 0],
        };
        node_b.on_tx(&reply);

        let mut back = None;
        for _ in 0..20 {
            if let Some(f) = node_a.poll_rx() {
                back = Some(f);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        assert_eq!(back, Some(reply));
    }
}
