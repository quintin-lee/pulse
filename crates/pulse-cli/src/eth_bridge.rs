//! 零外部依赖以太网 L2 UDP 帧桥接（跨平台点对点 / 虚拟交换机互连）。

use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};

use pulse_sim::ext_bus::EthBackend;

pub(crate) struct EthUdpBridge {
    name: String,
    socket: UdpSocket,
    peer: Option<SocketAddr>,
}

impl EthUdpBridge {
    pub fn new_udp(bind_addr: &str, peer_addr: Option<&str>) -> Result<Self, String> {
        let socket = UdpSocket::bind(bind_addr)
            .map_err(|e| format!("Failed binding ETH UDP socket on {bind_addr}: {e}"))?;
        let local = socket
            .local_addr()
            .map_err(|e| format!("Failed reading ETH UDP local addr: {e}"))?;
        socket
            .set_nonblocking(true)
            .map_err(|e| format!("Failed setting ETH UDP non-blocking: {e}"))?;
        let peer = match peer_addr {
            Some(raw) if !raw.trim().is_empty() => Some(
                raw.trim()
                    .parse::<SocketAddr>()
                    .map_err(|e| format!("Invalid ETH UDP peer address '{raw}': {e}"))?,
            ),
            _ => None,
        };
        let label = match peer {
            Some(p) => format!("eth-udp:{local}->{p}"),
            None => format!("eth-udp:{local}"),
        };
        eprintln!("ETH UDP bridge ready ({label})");
        Ok(Self {
            name: label,
            socket,
            peer,
        })
    }

    #[cfg(test)]
    pub fn local_addr(&self) -> Option<SocketAddr> {
        self.socket.local_addr().ok()
    }
}

impl EthBackend for EthUdpBridge {
    fn name(&self) -> &str {
        &self.name
    }

    fn send_frame(&mut self, frame: &[u8]) {
        if frame.len() < 14 {
            return;
        }
        if let Some(target) = self.peer {
            let _ = self.socket.send_to(frame, target);
        }
    }

    fn poll_rx_frame(&mut self) -> Option<Vec<u8>> {
        let mut buf = [0u8; 2048];
        match self.socket.recv_from(&mut buf) {
            Ok((n, src)) if n >= 14 => {
                if self.peer.is_none() {
                    self.peer = Some(src);
                }
                Some(buf[..n].to_vec())
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => None,
            _ => None,
        }
    }

    fn state_summary(&self) -> String {
        self.name.clone()
    }
}

pub(crate) fn parse_eth_udp_spec(raw: &str) -> (&str, Option<&str>) {
    match raw.split_once(',') {
        Some((bind, peer)) => (bind.trim(), Some(peer.trim())),
        None => (raw.trim(), None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dual_node_eth_udp_loopback() {
        let mut node_b = EthUdpBridge::new_udp("127.0.0.1:0", None).unwrap();
        let addr_b = node_b.local_addr().unwrap().to_string();
        let mut node_a = EthUdpBridge::new_udp("127.0.0.1:0", Some(&addr_b)).unwrap();

        let tx = vec![
            0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x02, 0x11, 0x22, 0x33, 0x44, 0x55, 0x08, 0x06,
            0x00, 0x01,
        ];
        node_a.send_frame(&tx);

        let mut received = None;
        for _ in 0..20 {
            if let Some(f) = node_b.poll_rx_frame() {
                received = Some(f);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        assert_eq!(received, Some(tx));

        // Node B learned A's address automatically and replies
        let reply = vec![
            0x02, 0x11, 0x22, 0x33, 0x44, 0x55, 0x02, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0x08, 0x00,
            0x45, 0x00,
        ];
        node_b.send_frame(&reply);

        let mut back = None;
        for _ in 0..20 {
            if let Some(f) = node_a.poll_rx_frame() {
                back = Some(f);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        assert_eq!(back, Some(reply));
    }
}
