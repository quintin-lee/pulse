//! 零外部依赖虚拟局域网协议应答器（ARP / ICMPv4 Echo / DHCP Discover→Offer & Request→Ack）。

use std::collections::VecDeque;

use crate::ext_bus::EthBackend;

const DEFAULT_GATEWAY_MAC: [u8; 6] = [0x02, 0x50, 0x55, 0x4C, 0x53, 0x01];
const DEFAULT_GATEWAY_IP: [u8; 4] = [192, 168, 1, 1];
const DEFAULT_SUBNET_MASK: [u8; 4] = [255, 255, 255, 0];
const DEFAULT_CLIENT_IP: [u8; 4] = [192, 168, 1, 100];
const DEFAULT_LEASE_SECS: u32 = 3600;
const DHCP_MAGIC_COOKIE: [u8; 4] = [99, 130, 83, 99];

fn internet_checksum_sum(data: &[u8]) -> u32 {
    let mut sum = 0u32;
    let (chunks, rem) = data.as_chunks::<2>();
    for &c in chunks {
        sum += u16::from_be_bytes(c) as u32;
    }
    if let Some(&last) = rem.first() {
        sum += (last as u32) << 8;
    }
    sum
}

fn finish_checksum(mut sum: u32) -> u16 {
    while (sum >> 16) != 0 {
        sum = (sum & 0xFFFF) + (sum >> 16);
    }
    !(sum as u16)
}

fn ipv4_checksum(header: &[u8]) -> u16 {
    finish_checksum(internet_checksum_sum(header))
}

fn udp_ipv4_checksum(src_ip: [u8; 4], dst_ip: [u8; 4], udp_segment: &[u8]) -> u16 {
    let mut sum = internet_checksum_sum(&src_ip);
    sum += internet_checksum_sum(&dst_ip);
    sum += 17u32; // IPPROTO_UDP
    sum += udp_segment.len() as u32;
    sum += internet_checksum_sum(udp_segment);
    let ck = finish_checksum(sum);
    if ck == 0 {
        0xFFFF // RFC 768
    } else {
        ck
    }
}

/// 零依赖虚拟 LAN 协议应答器，用于让 lwIP/smoltcp 等固件开箱即用完成 ARP、Ping 与 DHCP。
#[derive(Debug, Clone)]
pub struct VirtualLanResponder {
    pub gateway_mac: [u8; 6],
    pub gateway_ip: [u8; 4],
    pub subnet_mask: [u8; 4],
    pub client_ip: [u8; 4],
    pub lease_secs: u32,
    rx_queue: VecDeque<Vec<u8>>,
    tx_count: u64,
    rx_count: u64,
}

impl Default for VirtualLanResponder {
    fn default() -> Self {
        Self::new_default()
    }
}

impl VirtualLanResponder {
    pub fn new_default() -> Self {
        Self::new(
            DEFAULT_GATEWAY_MAC,
            DEFAULT_GATEWAY_IP,
            DEFAULT_SUBNET_MASK,
            DEFAULT_CLIENT_IP,
        )
    }

    pub fn new(
        gateway_mac: [u8; 6],
        gateway_ip: [u8; 4],
        subnet_mask: [u8; 4],
        client_ip: [u8; 4],
    ) -> Self {
        Self {
            gateway_mac,
            gateway_ip,
            subnet_mask,
            client_ip,
            lease_secs: DEFAULT_LEASE_SECS,
            rx_queue: VecDeque::new(),
            tx_count: 0,
            rx_count: 0,
        }
    }

    fn parse_l2(frame: &[u8]) -> Option<(&[u8], u16, usize)> {
        if frame.len() < 14 {
            return None;
        }
        let src_mac = &frame[6..12];
        let mut et = u16::from_be_bytes([frame[12], frame[13]]);
        let mut l3 = 14usize;
        if et == 0x8100 {
            if frame.len() < 18 {
                return None;
            }
            et = u16::from_be_bytes([frame[16], frame[17]]);
            l3 = 18;
        }
        Some((src_mac, et, l3))
    }

    fn handle_arp(&mut self, arp: &[u8], l2_src: &[u8]) {
        if arp.len() < 28 {
            return;
        }
        let htype = u16::from_be_bytes([arp[0], arp[1]]);
        let ptype = u16::from_be_bytes([arp[2], arp[3]]);
        let hlen = arp[4];
        let plen = arp[5];
        let oper = u16::from_be_bytes([arp[6], arp[7]]);
        if htype != 1 || ptype != 0x0800 || hlen != 6 || plen != 4 || oper != 1 {
            return;
        }
        let tpa = &arp[24..28];
        if tpa != self.gateway_ip {
            return;
        }
        let sha = &arp[8..14];
        let spa = &arp[14..18];

        let mut reply = vec![0u8; 60];
        reply[0..6].copy_from_slice(l2_src);
        reply[6..12].copy_from_slice(&self.gateway_mac);
        reply[12..14].copy_from_slice(&0x0806u16.to_be_bytes());
        // ARP header
        reply[14..16].copy_from_slice(&1u16.to_be_bytes()); // HTYPE = Ethernet
        reply[16..18].copy_from_slice(&0x0800u16.to_be_bytes()); // PTYPE = IPv4
        reply[18] = 6;
        reply[19] = 4;
        reply[20..22].copy_from_slice(&2u16.to_be_bytes()); // OPER = Reply
        reply[22..28].copy_from_slice(&self.gateway_mac); // SHA
        reply[28..32].copy_from_slice(&self.gateway_ip); // SPA
        reply[32..38].copy_from_slice(sha); // THA
        reply[38..42].copy_from_slice(spa); // TPA
        self.push_rx(reply);
    }

    fn handle_ipv4(&mut self, ip: &[u8], l2_src: &[u8]) {
        if ip.len() < 20 || (ip[0] >> 4) != 4 {
            return;
        }
        let ihl = ((ip[0] & 0x0F) as usize) * 4;
        if ihl < 20 || ip.len() < ihl {
            return;
        }
        let total_len = u16::from_be_bytes([ip[2], ip[3]]) as usize;
        let ip_end = if total_len >= ihl {
            total_len.min(ip.len())
        } else {
            ip.len()
        };
        let proto = ip[9];
        let src_ip: [u8; 4] = ip[12..16].try_into().unwrap();
        let dst_ip: [u8; 4] = ip[16..20].try_into().unwrap();
        let payload = &ip[ihl..ip_end];

        match proto {
            1 if dst_ip == self.gateway_ip => {
                self.handle_icmp_echo(l2_src, src_ip, payload);
            }
            17 => {
                self.handle_udp(l2_src, src_ip, dst_ip, payload);
            }
            _ => {}
        }
    }

    fn handle_icmp_echo(&mut self, l2_src: &[u8], src_ip: [u8; 4], icmp: &[u8]) {
        if icmp.len() < 8 || icmp[0] != 8 || icmp[1] != 0 {
            return;
        }
        let ip_total_len = 20 + icmp.len();
        let frame_len = (14 + ip_total_len).max(60);
        let mut reply = vec![0u8; frame_len];
        // Ethernet header
        reply[0..6].copy_from_slice(l2_src);
        reply[6..12].copy_from_slice(&self.gateway_mac);
        reply[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
        // IPv4 header
        reply[14] = 0x45; // v4, IHL=5
        reply[15] = 0x00;
        reply[16..18].copy_from_slice(&(ip_total_len as u16).to_be_bytes());
        reply[22] = 64; // TTL
        reply[23] = 1; // ICMP
        reply[26..30].copy_from_slice(&self.gateway_ip);
        reply[30..34].copy_from_slice(&src_ip);
        let ip_ck = ipv4_checksum(&reply[14..34]);
        reply[24..26].copy_from_slice(&ip_ck.to_be_bytes());
        // ICMP Echo Reply (type=0, code=0)
        reply[34..34 + icmp.len()].copy_from_slice(icmp);
        reply[34] = 0;
        reply[35] = 0;
        reply[36] = 0;
        reply[37] = 0;
        let icmp_ck = finish_checksum(internet_checksum_sum(&reply[34..34 + icmp.len()]));
        reply[36..38].copy_from_slice(&icmp_ck.to_be_bytes());
        self.push_rx(reply);
    }

    fn handle_udp(&mut self, l2_src: &[u8], _src_ip: [u8; 4], _dst_ip: [u8; 4], udp: &[u8]) {
        if udp.len() < 8 {
            return;
        }
        let sport = u16::from_be_bytes([udp[0], udp[1]]);
        let dport = u16::from_be_bytes([udp[2], udp[3]]);
        if sport != 68 || dport != 67 {
            return;
        }
        let udp_len = (u16::from_be_bytes([udp[4], udp[5]]) as usize).min(udp.len());
        if udp_len < 8 + 240 {
            return;
        }
        let bootp = &udp[8..udp_len];
        if bootp[0] != 1 || bootp[236..240] != DHCP_MAGIC_COOKIE {
            return;
        }
        // Parse DHCP option 53 (Message Type)
        let mut msg_type = None;
        let mut pos = 240usize;
        while pos < bootp.len() {
            let opt = bootp[pos];
            if opt == 255 {
                break;
            }
            if opt == 0 {
                pos += 1;
                continue;
            }
            if pos + 1 >= bootp.len() {
                break;
            }
            let len = bootp[pos + 1] as usize;
            if pos + 2 + len > bootp.len() {
                break;
            }
            if opt == 53 && len == 1 {
                msg_type = Some(bootp[pos + 2]);
            }
            pos += 2 + len;
        }
        let reply_type = match msg_type {
            Some(1) => 2u8, // Discover -> Offer
            Some(3) => 5u8, // Request -> Ack
            _ => return,
        };

        let flags = u16::from_be_bytes([bootp[10], bootp[11]]);
        let broadcast = (flags & 0x8000) != 0;
        let (dst_mac, dst_ip) = if broadcast {
            ([0xFF; 6], [255, 255, 255, 255])
        } else {
            let mut mac = [0u8; 6];
            mac.copy_from_slice(l2_src);
            (mac, self.client_ip)
        };

        let mut resp_bootp = vec![0u8; 240];
        resp_bootp[0] = 2; // BOOTREPLY
        resp_bootp[1] = 1; // Ethernet
        resp_bootp[2] = 6; // HLEN
        resp_bootp[4..8].copy_from_slice(&bootp[4..8]); // xid
        resp_bootp[10..12].copy_from_slice(&bootp[10..12]); // flags
        resp_bootp[16..20].copy_from_slice(&self.client_ip); // yiaddr
        resp_bootp[20..24].copy_from_slice(&self.gateway_ip); // siaddr
        resp_bootp[28..44].copy_from_slice(&bootp[28..44]); // chaddr
        resp_bootp[236..240].copy_from_slice(&DHCP_MAGIC_COOKIE);

        // DHCP options
        resp_bootp.extend_from_slice(&[53, 1, reply_type]); // Message Type
        resp_bootp.extend_from_slice(&[54, 4]);
        resp_bootp.extend_from_slice(&self.gateway_ip); // Server ID
        resp_bootp.extend_from_slice(&[1, 4]);
        resp_bootp.extend_from_slice(&self.subnet_mask); // Subnet Mask
        resp_bootp.extend_from_slice(&[3, 4]);
        resp_bootp.extend_from_slice(&self.gateway_ip); // Router
        resp_bootp.extend_from_slice(&[51, 4]);
        resp_bootp.extend_from_slice(&self.lease_secs.to_be_bytes()); // Lease Time
        resp_bootp.push(255); // End

        let udp_seg_len = 8 + resp_bootp.len();
        let ip_total_len = 20 + udp_seg_len;
        let frame_len = (14 + ip_total_len).max(60);
        let mut reply = vec![0u8; frame_len];
        reply[0..6].copy_from_slice(&dst_mac);
        reply[6..12].copy_from_slice(&self.gateway_mac);
        reply[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
        // IPv4 header
        reply[14] = 0x45;
        reply[16..18].copy_from_slice(&(ip_total_len as u16).to_be_bytes());
        reply[22] = 64;
        reply[23] = 17; // UDP
        reply[26..30].copy_from_slice(&self.gateway_ip);
        reply[30..34].copy_from_slice(&dst_ip);
        let ip_ck = ipv4_checksum(&reply[14..34]);
        reply[24..26].copy_from_slice(&ip_ck.to_be_bytes());
        // UDP header
        reply[34..36].copy_from_slice(&67u16.to_be_bytes()); // sport
        reply[36..38].copy_from_slice(&68u16.to_be_bytes()); // dport
        reply[38..40].copy_from_slice(&(udp_seg_len as u16).to_be_bytes());
        reply[42..42 + resp_bootp.len()].copy_from_slice(&resp_bootp);
        let udp_ck = udp_ipv4_checksum(self.gateway_ip, dst_ip, &reply[34..34 + udp_seg_len]);
        reply[40..42].copy_from_slice(&udp_ck.to_be_bytes());
        self.push_rx(reply);
    }

    fn push_rx(&mut self, frame: Vec<u8>) {
        self.rx_count += 1;
        self.rx_queue.push_back(frame);
    }
}

impl EthBackend for VirtualLanResponder {
    fn name(&self) -> &str {
        "virtual-lan"
    }

    fn reset_protocol(&mut self) {
        self.rx_queue.clear();
    }

    fn send_frame(&mut self, frame: &[u8]) {
        self.tx_count += 1;
        let Some((src_mac, et, l3)) = Self::parse_l2(frame) else {
            return;
        };
        match et {
            0x0806 => self.handle_arp(&frame[l3..], src_mac),
            0x0800 => self.handle_ipv4(&frame[l3..], src_mac),
            _ => {}
        }
    }

    fn poll_rx_frame(&mut self) -> Option<Vec<u8>> {
        self.rx_queue.pop_front()
    }

    fn state_summary(&self) -> String {
        format!(
            "gw={}.{}.{}.{};client={}.{}.{}.{};tx={};rx={}",
            self.gateway_ip[0],
            self.gateway_ip[1],
            self.gateway_ip[2],
            self.gateway_ip[3],
            self.client_ip[0],
            self.client_ip[1],
            self.client_ip[2],
            self.client_ip[3],
            self.tx_count,
            self.rx_count
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_arp_request(src_mac: [u8; 6], src_ip: [u8; 4], target_ip: [u8; 4]) -> Vec<u8> {
        let mut f = vec![0u8; 60];
        f[0..6].copy_from_slice(&[0xFF; 6]);
        f[6..12].copy_from_slice(&src_mac);
        f[12..14].copy_from_slice(&0x0806u16.to_be_bytes());
        f[14..16].copy_from_slice(&1u16.to_be_bytes());
        f[16..18].copy_from_slice(&0x0800u16.to_be_bytes());
        f[18] = 6;
        f[19] = 4;
        f[20..22].copy_from_slice(&1u16.to_be_bytes());
        f[22..28].copy_from_slice(&src_mac);
        f[28..32].copy_from_slice(&src_ip);
        f[38..42].copy_from_slice(&target_ip);
        f
    }

    #[test]
    fn arp_request_gets_valid_reply() {
        let mut lan = VirtualLanResponder::new_default();
        let mcu_mac = [0x00, 0x11, 0x22, 0x33, 0x44, 0x55];
        let req = build_arp_request(mcu_mac, [192, 168, 1, 100], [192, 168, 1, 1]);
        lan.send_frame(&req);
        let reply = lan.poll_rx_frame().expect("expected ARP reply");
        assert_eq!(reply.len(), 60);
        assert_eq!(&reply[0..6], &mcu_mac);
        assert_eq!(&reply[6..12], &DEFAULT_GATEWAY_MAC);
        assert_eq!(u16::from_be_bytes([reply[12], reply[13]]), 0x0806);
        assert_eq!(u16::from_be_bytes([reply[20], reply[21]]), 2); // reply
        assert_eq!(&reply[22..28], &DEFAULT_GATEWAY_MAC);
        assert_eq!(&reply[28..32], &DEFAULT_GATEWAY_IP);
        assert_eq!(&reply[32..38], &mcu_mac);
        assert_eq!(&reply[38..42], &[192, 168, 1, 100]);

        // Request for another IP is ignored
        let other = build_arp_request(mcu_mac, [192, 168, 1, 100], [192, 168, 1, 99]);
        lan.send_frame(&other);
        assert!(lan.poll_rx_frame().is_none());
    }

    #[test]
    fn icmp_echo_request_gets_valid_reply_with_checksums() {
        let mut lan = VirtualLanResponder::new_default();
        let mcu_mac = [0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0x01];
        let mcu_ip = [192, 168, 1, 100];
        let payload = b"pulse-ping";
        let icmp_len = 8 + payload.len();
        let ip_len = 20 + icmp_len;
        let mut req = vec![0u8; 14 + ip_len];
        req[0..6].copy_from_slice(&DEFAULT_GATEWAY_MAC);
        req[6..12].copy_from_slice(&mcu_mac);
        req[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
        req[14] = 0x45;
        req[16..18].copy_from_slice(&(ip_len as u16).to_be_bytes());
        req[22] = 64;
        req[23] = 1;
        req[26..30].copy_from_slice(&mcu_ip);
        req[30..34].copy_from_slice(&DEFAULT_GATEWAY_IP);
        let ip_ck = ipv4_checksum(&req[14..34]);
        req[24..26].copy_from_slice(&ip_ck.to_be_bytes());
        req[34] = 8; // Echo Request
        req[38..40].copy_from_slice(&0x1234u16.to_be_bytes()); // ID
        req[40..42].copy_from_slice(&0x0007u16.to_be_bytes()); // Seq
        req[42..42 + payload.len()].copy_from_slice(payload);
        let ic_ck = finish_checksum(internet_checksum_sum(&req[34..34 + icmp_len]));
        req[36..38].copy_from_slice(&ic_ck.to_be_bytes());

        lan.send_frame(&req);
        let reply = lan.poll_rx_frame().expect("expected ICMP echo reply");
        assert_eq!(&reply[0..6], &mcu_mac);
        assert_eq!(&reply[26..30], &DEFAULT_GATEWAY_IP);
        assert_eq!(&reply[30..34], &mcu_ip);
        assert_eq!(reply[34], 0); // Echo Reply
        assert_eq!(&reply[38..40], &0x1234u16.to_be_bytes());
        assert_eq!(&reply[40..42], &0x0007u16.to_be_bytes());
        assert_eq!(&reply[42..42 + payload.len()], payload);
        // Valid Internet checksums fold to 0
        assert_eq!(finish_checksum(internet_checksum_sum(&reply[14..34])), 0);
        assert_eq!(
            finish_checksum(internet_checksum_sum(&reply[34..34 + icmp_len])),
            0
        );
    }

    fn build_dhcp_frame(src_mac: [u8; 6], msg_type: u8, broadcast_flag: bool) -> Vec<u8> {
        let mut bootp = vec![0u8; 244];
        bootp[0] = 1; // BOOTREQUEST
        bootp[1] = 1;
        bootp[2] = 6;
        bootp[4..8].copy_from_slice(&0xDEAD_BEEFu32.to_be_bytes());
        if broadcast_flag {
            bootp[10..12].copy_from_slice(&0x8000u16.to_be_bytes());
        }
        bootp[28..34].copy_from_slice(&src_mac);
        bootp[236..240].copy_from_slice(&DHCP_MAGIC_COOKIE);
        bootp[240..244].copy_from_slice(&[53, 1, msg_type, 255]);
        let udp_len = 8 + bootp.len();
        let ip_len = 20 + udp_len;
        let mut f = vec![0u8; 14 + ip_len];
        f[0..6].copy_from_slice(&[0xFF; 6]);
        f[6..12].copy_from_slice(&src_mac);
        f[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
        f[14] = 0x45;
        f[16..18].copy_from_slice(&(ip_len as u16).to_be_bytes());
        f[22] = 64;
        f[23] = 17;
        f[30..34].copy_from_slice(&[255, 255, 255, 255]);
        let ip_ck = ipv4_checksum(&f[14..34]);
        f[24..26].copy_from_slice(&ip_ck.to_be_bytes());
        f[34..36].copy_from_slice(&68u16.to_be_bytes());
        f[36..38].copy_from_slice(&67u16.to_be_bytes());
        f[38..40].copy_from_slice(&(udp_len as u16).to_be_bytes());
        f[42..42 + bootp.len()].copy_from_slice(&bootp);
        f
    }

    #[test]
    fn dhcp_discover_offer_and_request_ack() {
        let mut lan = VirtualLanResponder::new_default();
        let mac = [0x02, 0x00, 0x00, 0x00, 0x00, 0x42];

        // Discover (broadcast flag set) -> Offer (broadcast)
        lan.send_frame(&build_dhcp_frame(mac, 1, true));
        let offer = lan.poll_rx_frame().expect("expected DHCP offer");
        assert_eq!(&offer[0..6], &[0xFF; 6]);
        assert_eq!(&offer[30..34], &[255, 255, 255, 255]);
        assert_eq!(u16::from_be_bytes([offer[34], offer[35]]), 67);
        assert_eq!(u16::from_be_bytes([offer[36], offer[37]]), 68);
        assert_eq!(offer[42], 2); // BOOTREPLY
        assert_eq!(&offer[42 + 4..42 + 8], &0xDEAD_BEEFu32.to_be_bytes());
        assert_eq!(&offer[42 + 16..42 + 20], &DEFAULT_CLIENT_IP);
        assert_eq!(&offer[42 + 240..42 + 243], &[53, 1, 2]); // Offer
        assert_eq!(finish_checksum(internet_checksum_sum(&offer[14..34])), 0);
        let udp_len = u16::from_be_bytes([offer[38], offer[39]]) as usize;
        let mut sum = internet_checksum_sum(&offer[26..34]);
        sum += 17 + udp_len as u32;
        sum += internet_checksum_sum(&offer[34..34 + udp_len]);
        assert_eq!(finish_checksum(sum), 0);

        // Request (unicast flag) -> Ack (unicast to client)
        lan.send_frame(&build_dhcp_frame(mac, 3, false));
        let ack = lan.poll_rx_frame().expect("expected DHCP ack");
        assert_eq!(&ack[0..6], &mac);
        assert_eq!(&ack[30..34], &DEFAULT_CLIENT_IP);
        assert_eq!(&ack[42 + 240..42 + 243], &[53, 1, 5]); // Ack
    }
}
