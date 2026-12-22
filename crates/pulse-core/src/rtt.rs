//! 零外部依赖 SEGGER RTT (`_SEGGER_RTT`) 控制块扫描与 Up/Down 环形缓冲读写。

const RTT_MAGIC: &[u8; 16] = b"SEGGER RTT\0\0\0\0\0\0";
const RTT_HEADER_SIZE: u32 = 24;
const RTT_DESC_SIZE: u32 = 24;
const MAX_RTT_BUFFERS: u32 = 16;
const MAX_RTT_BUF_SIZE: u32 = 65536;
const SCAN_CHUNK: u32 = 4096;

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> Option<u32> {
    let s = bytes.get(off..off + 4)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

/// SEGGER RTT 监控器：支持按符号地址直连或按 RAM 范围扫描 `"SEGGER RTT\0"` 控制块
#[derive(Debug, Clone)]
pub struct RttMonitor {
    cb_addr: Option<u32>,
    scan_base: u32,
    scan_len: u32,
}

impl RttMonitor {
    pub fn new(scan_base: u32, scan_len: u32) -> Self {
        Self {
            cb_addr: None,
            scan_base,
            scan_len,
        }
    }

    pub fn at_address(addr: u32) -> Self {
        Self {
            cb_addr: Some(addr),
            scan_base: 0,
            scan_len: 0,
        }
    }

    pub fn control_block_addr(&self) -> Option<u32> {
        self.cb_addr
    }

    fn is_valid_cb(cb: &[u8]) -> Option<(u32, u32)> {
        if cb.len() < RTT_HEADER_SIZE as usize {
            return None;
        }
        if &cb[0..16] != RTT_MAGIC {
            return None;
        }
        let max_up = read_u32_le(cb, 16)?;
        let max_down = read_u32_le(cb, 20)?;
        if max_up > 0 && max_up <= MAX_RTT_BUFFERS && max_down <= MAX_RTT_BUFFERS {
            Some((max_up, max_down))
        } else {
            None
        }
    }

    /// 定位 `_SEGGER_RTT` 控制块地址（已找到则校验后缓存返回）
    pub fn locate(&mut self, read_mem: &impl Fn(u32, u32) -> Vec<u8>) -> Option<u32> {
        if let Some(addr) = self.cb_addr {
            let hdr = read_mem(addr, RTT_HEADER_SIZE);
            if Self::is_valid_cb(&hdr).is_some() {
                return Some(addr);
            }
            return None;
        }
        if self.scan_len < RTT_HEADER_SIZE {
            return None;
        }
        let mut off = 0u32;
        while off < self.scan_len {
            let rem = self.scan_len - off;
            let len = rem.min(SCAN_CHUNK + RTT_HEADER_SIZE);
            let chunk = read_mem(self.scan_base.wrapping_add(off), len);
            if chunk.len() < RTT_HEADER_SIZE as usize {
                break;
            }
            let max_pos = chunk.len() - RTT_HEADER_SIZE as usize;
            let mut pos = 0usize;
            while pos <= max_pos {
                if Self::is_valid_cb(&chunk[pos..pos + RTT_HEADER_SIZE as usize]).is_some() {
                    let found = self.scan_base.wrapping_add(off).wrapping_add(pos as u32);
                    self.cb_addr = Some(found);
                    return Some(found);
                }
                pos += 4;
            }
            if rem <= SCAN_CHUNK {
                break;
            }
            off = off.saturating_add(SCAN_CHUNK);
        }
        None
    }

    /// 排空 Up Buffer 0 中尚未读取的字节并推进 `RdOff`
    pub fn poll_up0(
        &mut self,
        read_mem: &impl Fn(u32, u32) -> Vec<u8>,
        write_u32: &mut impl FnMut(u32, u32),
    ) -> Vec<u8> {
        let Some(cb) = self.locate(read_mem) else {
            return Vec::new();
        };
        let desc_addr = cb.wrapping_add(RTT_HEADER_SIZE);
        let desc = read_mem(desc_addr, RTT_DESC_SIZE);
        if desc.len() < RTT_DESC_SIZE as usize {
            return Vec::new();
        }
        let Some(p_buf) = read_u32_le(&desc, 4) else {
            return Vec::new();
        };
        let Some(size) = read_u32_le(&desc, 8) else {
            return Vec::new();
        };
        let Some(wr) = read_u32_le(&desc, 12) else {
            return Vec::new();
        };
        let Some(rd) = read_u32_le(&desc, 16) else {
            return Vec::new();
        };
        if p_buf == 0
            || size == 0
            || size > MAX_RTT_BUF_SIZE
            || wr >= size
            || rd >= size
            || wr == rd
        {
            return Vec::new();
        }

        let out = if wr > rd {
            read_mem(p_buf.wrapping_add(rd), wr - rd)
        } else {
            let mut part = read_mem(p_buf.wrapping_add(rd), size - rd);
            if wr > 0 {
                part.extend_from_slice(&read_mem(p_buf, wr));
            }
            part
        };
        write_u32(desc_addr.wrapping_add(16), wr);
        out
    }

    /// 向 Down Buffer 0 写入宿主输入字节（不覆盖未读数据），返回实际写入字节数
    pub fn write_down0(
        &mut self,
        data: &[u8],
        read_mem: &impl Fn(u32, u32) -> Vec<u8>,
        write_byte: &mut impl FnMut(u32, u8),
        write_u32: &mut impl FnMut(u32, u32),
    ) -> usize {
        if data.is_empty() {
            return 0;
        }
        let Some(cb) = self.locate(read_mem) else {
            return 0;
        };
        let hdr = read_mem(cb, RTT_HEADER_SIZE);
        let Some((max_up, max_down)) = Self::is_valid_cb(&hdr) else {
            return 0;
        };
        if max_down == 0 {
            return 0;
        }
        let desc_addr = cb
            .wrapping_add(RTT_HEADER_SIZE)
            .wrapping_add(max_up * RTT_DESC_SIZE);
        let desc = read_mem(desc_addr, RTT_DESC_SIZE);
        if desc.len() < RTT_DESC_SIZE as usize {
            return 0;
        }
        let (Some(p_buf), Some(size), Some(mut wr), Some(rd)) = (
            read_u32_le(&desc, 4),
            read_u32_le(&desc, 8),
            read_u32_le(&desc, 12),
            read_u32_le(&desc, 16),
        ) else {
            return 0;
        };
        if p_buf == 0 || size <= 1 || size > MAX_RTT_BUF_SIZE || wr >= size || rd >= size {
            return 0;
        }

        let avail = if wr >= rd {
            (size - (wr - rd) - 1) as usize
        } else {
            (rd - wr - 1) as usize
        };
        let to_write = data.len().min(avail);
        for &b in &data[..to_write] {
            write_byte(p_buf.wrapping_add(wr), b);
            wr = (wr + 1) % size;
        }
        if to_write > 0 {
            write_u32(desc_addr.wrapping_add(12), wr);
        }
        to_write
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn write_u32(mem: &mut [u8], off: usize, v: u32) {
        mem[off..off + 4].copy_from_slice(&v.to_le_bytes());
    }

    #[test]
    fn locates_cb_and_polls_wrapped_up0_and_writes_down0() {
        let base = 0x2000_0000u32;
        let mem = RefCell::new(vec![0u8; 512]);
        {
            let mut m = mem.borrow_mut();
            // Place _SEGGER_RTT at offset 0x40 (4-byte aligned)
            let cb = 0x40usize;
            m[cb..cb + 16].copy_from_slice(RTT_MAGIC);
            write_u32(&mut m, cb + 16, 1); // max_up
            write_u32(&mut m, cb + 20, 1); // max_down

            // Up buffer 0 @ cb + 24, backing buf @ 0x100, size = 8
            let up = cb + 24;
            write_u32(&mut m, up + 4, base + 0x100);
            write_u32(&mut m, up + 8, 8);
            // Wrapped content: rd=5, wr=2 -> "abcde"
            m[0x100 + 5..0x100 + 8].copy_from_slice(b"abc");
            m[0x100..0x100 + 2].copy_from_slice(b"de");
            write_u32(&mut m, up + 12, 2); // wr
            write_u32(&mut m, up + 16, 5); // rd

            // Down buffer 0 @ cb + 48, backing buf @ 0x120, size = 8
            let down = cb + 48;
            write_u32(&mut m, down + 4, base + 0x120);
            write_u32(&mut m, down + 8, 8);
            write_u32(&mut m, down + 12, 6); // wr
            write_u32(&mut m, down + 16, 2); // rd -> free = 8 - 4 - 1 = 3 bytes
        }

        let reader = |addr: u32, len: u32| -> Vec<u8> {
            let m = mem.borrow();
            let Some(off) = addr.checked_sub(base) else {
                return Vec::new();
            };
            let s = off as usize;
            if s >= m.len() {
                return Vec::new();
            }
            let e = s.saturating_add(len as usize).min(m.len());
            m[s..e].to_vec()
        };

        let mut mon = RttMonitor::new(base, 512);
        assert_eq!(mon.locate(&reader), Some(base + 0x40));

        let mut wu32 = |addr: u32, val: u32| {
            let mut m = mem.borrow_mut();
            let off = (addr - base) as usize;
            write_u32(&mut m, off, val);
        };
        let out = mon.poll_up0(&reader, &mut wu32);
        assert_eq!(out, b"abcde");
        // Second poll sees rd == wr
        assert!(mon.poll_up0(&reader, &mut wu32).is_empty());

        let mut wb = |addr: u32, b: u8| {
            let mut m = mem.borrow_mut();
            m[(addr - base) as usize] = b;
        };
        let written = mon.write_down0(b"WXYZ", &reader, &mut wb, &mut wu32);
        assert_eq!(written, 3);
        let m = mem.borrow();
        assert_eq!(m[0x120 + 6], b'W');
        assert_eq!(m[0x120 + 7], b'X');
        assert_eq!(m[0x120], b'Y');
        assert_eq!(read_u32_le(&m, 0x40 + 48 + 12), Some(1));
    }
}
