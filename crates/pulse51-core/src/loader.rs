#[derive(Debug, PartialEq, Eq)]
pub enum HexError {
    InvalidFormat(usize),
    BadChecksum(usize),
    AddressOverflow(usize),
}

pub fn load_intel_hex(hex: &str, rom: &mut [u8; 65536]) -> Result<usize, HexError> {
    let mut loaded_bytes = 0usize;
    let mut base = 0u32; // 高位基础地址：type 02 为 (seg << 4)，type 04 为 linear base

    for (line_no, raw_line) in hex.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let bytes = line.as_bytes();
        if bytes[0] != b':' || bytes.len() < 11 || (bytes.len() - 1) % 2 != 0 {
            return Err(HexError::InvalidFormat(line_no + 1));
        }

        let parse_u8 = |idx: usize| -> Result<u8, HexError> {
            let hi = hex_nibble(bytes[idx]).ok_or(HexError::InvalidFormat(line_no + 1))?;
            let lo = hex_nibble(bytes[idx + 1]).ok_or(HexError::InvalidFormat(line_no + 1))?;
            Ok((hi << 4) | lo)
        };

        let count = parse_u8(1)? as usize;
        let addr_hi = parse_u8(3)? as u32;
        let addr_lo = parse_u8(5)? as u32;
        let rec_type = parse_u8(7)?;

        if bytes.len() != 11 + count * 2 {
            return Err(HexError::InvalidFormat(line_no + 1));
        }

        let mut sum = (count as u8)
            .wrapping_add(addr_hi as u8)
            .wrapping_add(addr_lo as u8)
            .wrapping_add(rec_type);

        match rec_type {
            0x00 => {
                let offset = (addr_hi << 8) + addr_lo;
                let Some(full) = base.checked_add(offset) else {
                    return Err(HexError::AddressOverflow(line_no + 1));
                };
                let Some(end) = full.checked_add(count as u32) else {
                    return Err(HexError::AddressOverflow(line_no + 1));
                };
                if end > rom.len() as u32 {
                    return Err(HexError::AddressOverflow(line_no + 1));
                }
                for i in 0..count {
                    let b = parse_u8(9 + i * 2)?;
                    sum = sum.wrapping_add(b);
                    rom[(full + i as u32) as usize] = b;
                }
                loaded_bytes += count;
            }
            0x01 => {
                let checksum = parse_u8(9 + count * 2)?;
                if sum.wrapping_add(checksum) != 0 {
                    return Err(HexError::BadChecksum(line_no + 1));
                }
                break;
            }
            0x02 => {
                // 扩展段地址：count 必须为 2，数据为 16 位段号，base = seg << 4
                if count != 2 {
                    return Err(HexError::InvalidFormat(line_no + 1));
                }
                let seg_hi = parse_u8(9)? as u32;
                let seg_lo = parse_u8(11)? as u32;
                sum = sum.wrapping_add(seg_hi as u8).wrapping_add(seg_lo as u8);
                let seg = (seg_hi << 8) | seg_lo;
                if seg >= 4096 {
                    return Err(HexError::AddressOverflow(line_no + 1));
                }
                base = seg << 4;
            }
            0x04 => {
                // 扩展线性地址：count 必须为 2，数据为 32 位地址的高 16 位，base = lin << 16
                if count != 2 {
                    return Err(HexError::InvalidFormat(line_no + 1));
                }
                let lin_hi = parse_u8(9)? as u32;
                let lin_lo = parse_u8(11)? as u32;
                sum = sum.wrapping_add(lin_hi as u8).wrapping_add(lin_lo as u8);
                let lin = (lin_hi << 8) | lin_lo;
                base = lin << 16;
            }
            _ => {
                for i in 0..count {
                    sum = sum.wrapping_add(parse_u8(9 + i * 2)?);
                }
            }
        }

        let checksum = parse_u8(9 + count * 2)?;
        if sum.wrapping_add(checksum) != 0 {
            return Err(HexError::BadChecksum(line_no + 1));
        }
    }

    Ok(loaded_bytes)
}

#[inline(always)]
fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_hex_line(bytes: &[u8], rec_type: u8, addr: u16) -> String {
        let count = bytes.len() as u8;
        let mut sum = count
            .wrapping_add((addr >> 8) as u8)
            .wrapping_add((addr & 0xFF) as u8)
            .wrapping_add(rec_type);
        for &b in bytes {
            sum = sum.wrapping_add(b);
        }
        let checksum = sum.wrapping_neg();
        let mut s = format!(
            ":{:02X}{:04X}{:02X}",
            count,
            addr,
            rec_type
        );
        for &b in bytes {
            s.push_str(&format!("{:02X}", b));
        }
        s.push_str(&format!("{:02X}", checksum));
        s
    }

    #[test]
    fn load_basic_data() {
        let mut rom = [0u8; 65536];
        let hex = make_hex_line(&[0x12, 0x34, 0x56], 0x00, 0x0100);
        let hex = format!("{}\n", hex);
        let n = load_intel_hex(&hex, &mut rom).unwrap();
        assert_eq!(n, 3);
        assert_eq!(rom[0x0100], 0x12);
        assert_eq!(rom[0x0101], 0x34);
        assert_eq!(rom[0x0102], 0x56);
    }

    #[test]
    fn load_extended_segment() {
        let mut rom = [0u8; 65536];
        // Type 02: segment 0x0040 → base = 0x400
        let seg_line = make_hex_line(&[0x00, 0x40], 0x02, 0x0000);
        let data_line = make_hex_line(&[0xAA], 0x00, 0x0000);
        let eof = make_hex_line(&[], 0x01, 0x0000);
        let hex = format!("{}\n{}\n{}\n", seg_line, data_line, eof);
        let n = load_intel_hex(&hex, &mut rom).unwrap();
        assert_eq!(n, 1);
        assert_eq!(rom[0x400], 0xAA);
    }

    #[test]
    fn load_linear_address() {
        let mut rom = [0u8; 65536];
        // Type 04: linear base high-16 = 0x0000 (0..64KB) -> base = 0x0000_0000
        let lin_line = make_hex_line(&[0x00, 0x00], 0x04, 0x0000);
        let data_line = make_hex_line(&[0xBB], 0x00, 0x0010);
        let eof = make_hex_line(&[], 0x01, 0x0000);
        let hex = format!("{}\n{}\n{}\n", lin_line, data_line, eof);
        let n = load_intel_hex(&hex, &mut rom).unwrap();
        assert_eq!(n, 1);
        assert_eq!(rom[0x10], 0xBB);
    }

    #[test]
    fn bad_checksum_rejected() {
        let mut rom = [0u8; 65536];
        let bad = ":0100000042FF".to_string(); // wrong checksum
        let result = load_intel_hex(&bad, &mut rom);
        assert!(result.is_err());
    }

    #[test]
    fn address_overflow_rejected() {
        let mut rom = [0u8; 65536];
        // Type 04: base high-16 = 0x0001 -> 0x0001_0000 超出 64K 范围
        let lin = make_hex_line(&[0x00, 0x01], 0x04, 0x0000);
        let data = make_hex_line(&[0x42], 0x00, 0x0000);
        let hex = format!("{}\n{}\n", lin, data);
        let result = load_intel_hex(&hex, &mut rom);
        assert_eq!(result, Err(HexError::AddressOverflow(2)));
    }

    #[test]
    fn linear_base_boundary_ok() {
        let mut rom = [0u8; 65536];
        // Type 04: high-16 = 0x0000，数据 2 字节落在 0xFFFE..=0xFFFF 刚好填满 64K 末尾
        let lin = make_hex_line(&[0x00, 0x00], 0x04, 0x0000);
        let data = make_hex_line(&[0x42, 0x43], 0x00, 0xFFFE);
        let eof = make_hex_line(&[], 0x01, 0x0000);
        let hex = format!("{}\n{}\n{}\n", lin, data, eof);
        let n = load_intel_hex(&hex, &mut rom).unwrap();
        assert_eq!(n, 2);
        assert_eq!(rom[0xFFFE], 0x42);
        assert_eq!(rom[0xFFFF], 0x43);
    }
}
