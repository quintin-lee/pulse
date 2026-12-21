//! 零外部依赖的 GDB Remote Serial Protocol (RSP) 底层编解码工具。
//!
//! 供桌面端 `gdb_server.rs` 与 `pulse-qemu-bridge/src/gdb.rs` 共用：
//! - 校验和计算与 `$payload#xx` 帧拼装；
//! - 接收端两字节十六进制校验和验证；
//! - 通用小写十六进制字节流编解码。

use core::fmt::Write as _;

/// 计算 RSP 校验和（包体内所有字节模 256 求和）
#[inline]
pub fn checksum(payload: &[u8]) -> u8 {
    payload.iter().fold(0u8, |acc, &b| acc.wrapping_add(b))
}

/// 将 RSP 负载包装为 `$payload#xx` 线缆格式
pub fn format_packet(payload: &str) -> String {
    format!("${payload}#{:02x}", checksum(payload.as_bytes()))
}

/// 校验收到的 RSP 包体与其后两字节 ASCII 十六进制校验和是否匹配
pub fn verify_checksum(payload: &[u8], hex_hi: u8, hex_lo: u8) -> bool {
    let bytes = [hex_hi, hex_lo];
    let Ok(hex_str) = core::str::from_utf8(&bytes) else {
        return false;
    };
    let Ok(expected) = u8::from_str_radix(hex_str, 16) else {
        return false;
    };
    checksum(payload) == expected
}

/// 将字节切片编码为小写十六进制字符串
pub fn encode_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// 解码偶数长度十六进制字符串为字节数组；非法字符或奇数长度返回 `None`
pub fn decode_hex(hex: &str) -> Option<Vec<u8>> {
    if !hex.is_ascii() || !hex.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    for i in (0..hex.len()).step_by(2) {
        let b = u8::from_str_radix(&hex[i..i + 2], 16).ok()?;
        out.push(b);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rsp_checksum_and_packet_framing() {
        assert_eq!(checksum(b"OK"), b'O'.wrapping_add(b'K'));
        assert_eq!(format_packet("OK"), "$OK#9a");
        assert_eq!(format_packet("c"), "$c#63");
        assert!(verify_checksum(b"OK", b'9', b'a'));
        assert!(verify_checksum(b"OK", b'9', b'A'));
        assert!(!verify_checksum(b"OK", b'0', b'0'));
        assert!(!verify_checksum(b"OK", b'z', b'z'));
        assert!(!verify_checksum(b"OK", 0xFF, b'a'));
    }

    #[test]
    fn rsp_hex_roundtrip_and_invalid_inputs() {
        let sample = [0x00, 0x0A, 0x55, 0xDE, 0xAD, 0xBE, 0xEF];
        let encoded = encode_hex(&sample);
        assert_eq!(encoded, "000a55deadbeef");
        assert_eq!(decode_hex(&encoded).as_deref(), Some(&sample[..]));
        assert_eq!(decode_hex("ABC"), None);
        assert_eq!(decode_hex("zz"), None);
        assert_eq!(decode_hex("aéa"), None);
        assert_eq!(decode_hex("中文"), None);
        assert_eq!(decode_hex(""), Some(Vec::new()));
    }
}
