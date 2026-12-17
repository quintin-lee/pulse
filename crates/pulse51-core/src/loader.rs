#[derive(Debug, PartialEq, Eq)]
pub enum HexError {
    InvalidFormat(usize),
    BadChecksum(usize),
    AddressOverflow(usize),
}

pub fn load_intel_hex(hex: &str, rom: &mut [u8; 65536]) -> Result<usize, HexError> {
    let mut loaded_bytes = 0usize;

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
        let addr_hi = parse_u8(3)? as usize;
        let addr_lo = parse_u8(5)? as usize;
        let rec_type = parse_u8(7)?;

        if bytes.len() != 11 + count * 2 {
            return Err(HexError::InvalidFormat(line_no + 1));
        }

        let mut sum = (count as u8)
            .wrapping_add(addr_hi as u8)
            .wrapping_add(addr_lo as u8)
            .wrapping_add(rec_type);

        let base_addr = (addr_hi << 8) | addr_lo;

        match rec_type {
            0x00 => {
                if base_addr + count > rom.len() {
                    return Err(HexError::AddressOverflow(line_no + 1));
                }
                for i in 0..count {
                    let b = parse_u8(9 + i * 2)?;
                    sum = sum.wrapping_add(b);
                    rom[base_addr + i] = b;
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
