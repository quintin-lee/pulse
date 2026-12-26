use std::collections::BTreeMap;

use pulse_core::debug_map::{DebugMap, LocalVar, LocalVarLocation};

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    fn read_u8(&mut self) -> Option<u8> {
        let &b = self.buf.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    fn read_i8(&mut self) -> Option<i8> {
        self.read_u8().map(|b| b as i8)
    }

    fn read_u16(&mut self) -> Option<u16> {
        let s = self.buf.get(self.pos..self.pos + 2)?;
        self.pos += 2;
        Some(u16::from_le_bytes([s[0], s[1]]))
    }

    fn read_u32(&mut self) -> Option<u32> {
        let s = self.buf.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }

    fn read_bytes(&mut self, len: usize) -> Option<&'a [u8]> {
        let s = self.buf.get(self.pos..self.pos.checked_add(len)?)?;
        self.pos += len;
        Some(s)
    }

    fn read_cstr(&mut self) -> Option<String> {
        let tail = self.buf.get(self.pos..)?;
        let nul = tail.iter().position(|&b| b == 0)?;
        let s = String::from_utf8_lossy(&tail[..nul]).into_owned();
        self.pos += nul + 1;
        Some(s)
    }

    fn read_uleb128(&mut self) -> Option<u64> {
        let mut res = 0u64;
        let mut shift = 0u32;
        for _ in 0..10 {
            let b = self.read_u8()?;
            res |= ((b & 0x7F) as u64) << shift;
            if (b & 0x80) == 0 {
                return Some(res);
            }
            shift += 7;
        }
        None
    }

    fn read_sleb128(&mut self) -> Option<i64> {
        let mut res = 0i64;
        let mut shift = 0u32;
        for _ in 0..10 {
            let b = self.read_u8()?;
            res |= ((b & 0x7F) as i64) << shift;
            shift += 7;
            if (b & 0x80) == 0 {
                if shift < 64 && (b & 0x40) != 0 {
                    res |= !0i64 << shift;
                }
                return Some(res);
            }
        }
        None
    }
}

#[derive(Clone)]
struct FileEntry {
    dir_idx: usize,
    name: String,
}

#[derive(Clone, Copy)]
struct LineState {
    address: u32,
    file_idx: usize,
    line: u32,
    is_stmt: bool,
}

impl LineState {
    fn reset(default_is_stmt: bool) -> Self {
        Self {
            address: 0,
            file_idx: 1,
            line: 1,
            is_stmt: default_is_stmt,
        }
    }
}

fn resolve_file_path(
    dirs: &[String],
    files: &[FileEntry],
    file_idx: usize,
    v5: bool,
) -> Option<String> {
    let adjusted = if v5 {
        file_idx
    } else {
        file_idx.checked_sub(1)?
    };
    let entry = files.get(adjusted)?;
    if entry.name.is_empty() {
        return None;
    }
    if v5 {
        if let Some(dir) = dirs.get(entry.dir_idx).filter(|d| !d.is_empty()) {
            return Some(format!("{}/{}", dir.trim_end_matches('/'), entry.name));
        }
        return Some(entry.name.clone());
    }
    if entry.dir_idx == 0 {
        Some(entry.name.clone())
    } else if let Some(dir) = dirs.get(entry.dir_idx - 1).filter(|d| !d.is_empty()) {
        Some(format!("{}/{}", dir.trim_end_matches('/'), entry.name))
    } else {
        Some(entry.name.clone())
    }
}

#[derive(Clone, Copy, Default)]
struct DebugStrTables<'a> {
    debug_str: Option<&'a [u8]>,
    debug_line_str: Option<&'a [u8]>,
}

fn read_cstr_at(table: Option<&[u8]>, offset: u32) -> Option<String> {
    let tail = table?.get(offset as usize..)?;
    let nul = tail.iter().position(|&b| b == 0)?;
    Some(String::from_utf8_lossy(&tail[..nul]).into_owned())
}

/// `DW_FORM_indirect` 允许编码链，链长必须受限，否则特制输入可耗尽调用栈
const MAX_INDIRECT_FORM_DEPTH: usize = 16;

fn skip_v5_form(r: &mut Reader<'_>, form: u64, strs: DebugStrTables<'_>) -> Option<Option<String>> {
    let mut form = form;
    for _ in 0..MAX_INDIRECT_FORM_DEPTH {
        if form != 0x16 {
            return skip_v5_form_leaf(r, form, strs);
        }
        form = r.read_uleb128()?;
    }
    None
}

fn skip_v5_form_leaf(
    r: &mut Reader<'_>,
    form: u64,
    strs: DebugStrTables<'_>,
) -> Option<Option<String>> {
    match form {
        0x08 => Some(r.read_cstr()),
        0x0E => {
            let off = r.read_u32()?;
            Some(read_cstr_at(strs.debug_str, off))
        }
        0x1F => {
            let off = r.read_u32()?;
            Some(read_cstr_at(strs.debug_line_str, off))
        }
        0x0B | 0x0C | 0x25 => {
            let _ = r.read_u8()?;
            Some(None)
        }
        0x05 | 0x26 => {
            let _ = r.read_u16()?;
            Some(None)
        }
        0x1E => {
            let _ = r.read_bytes(16)?;
            Some(None)
        }
        0x06 | 0x17 | 0x28 => {
            let _ = r.read_u32()?;
            Some(None)
        }
        0x0F | 0x1A | 0x1B => {
            let _ = r.read_uleb128()?;
            Some(None)
        }
        0x07 => {
            let _ = r.read_bytes(8)?;
            Some(None)
        }
        0x27 | 0x2B => {
            // DW_FORM_strx3 / DW_FORM_addrx3
            let _ = r.read_bytes(3)?;
            Some(None)
        }
        0x29 => {
            // DW_FORM_addrx1
            let _ = r.read_u8()?;
            Some(None)
        }
        0x2A => {
            // DW_FORM_addrx2
            let _ = r.read_u16()?;
            Some(None)
        }
        0x2C => {
            // DW_FORM_addrx4
            let _ = r.read_u32()?;
            Some(None)
        }
        _ => None,
    }
}

fn decode_v5_table(
    r: &mut Reader<'_>,
    is_files: bool,
    strs: DebugStrTables<'_>,
) -> Option<(Vec<String>, Vec<FileEntry>)> {
    let fmt_count = r.read_u8()? as usize;
    let mut formats = Vec::with_capacity(fmt_count);
    for _ in 0..fmt_count {
        formats.push((r.read_uleb128()?, r.read_uleb128()?));
    }
    let count = r.read_uleb128()? as usize;
    // 每个表项至少消耗 formats.len() ≥ 1 个字节；无 format 描述符却声明表项必是损坏输入。
    // 不设此上限，count = u64::MAX 时会无限追加 FileEntry 导致 OOM。
    if formats.is_empty() || count > r.remaining() {
        return None;
    }
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    for _ in 0..count {
        let mut name = String::new();
        let mut dir_idx = 0usize;
        for &(content_type, form) in &formats {
            match (content_type, form) {
                (1, 0x08) => name = r.read_cstr()?,
                (2, 0x0B) => dir_idx = r.read_u8()? as usize,
                (2, 0x05) => dir_idx = r.read_u16()? as usize,
                (2, 0x06) => dir_idx = r.read_u32()? as usize,
                (2, 0x0F) => dir_idx = r.read_uleb128()? as usize,
                _ => {
                    if let Some(s) = skip_v5_form(r, form, strs)? {
                        if content_type == 1 {
                            name = s;
                        }
                    }
                }
            }
        }
        if is_files {
            files.push(FileEntry { dir_idx, name });
        } else {
            dirs.push(name);
        }
    }
    Some((dirs, files))
}

/// 解码 ELF32 的 `.debug_line` 段，填充 32 位 PC ↔ 源码行号映射。
/// 数据截断或不支持的变体时优雅降级返回，不 panic。
pub fn parse_debug_line(section: &[u8], map: &mut DebugMap) {
    parse_debug_line_with_strs(section, None, None, map);
}

/// 解码 ELF32 的 `.debug_line` 段，并结合 `.debug_str` / `.debug_line_str` 解析 DWARF v5 路径。
pub fn parse_debug_line_with_strs(
    section: &[u8],
    debug_str: Option<&[u8]>,
    debug_line_str: Option<&[u8]>,
    map: &mut DebugMap,
) {
    let strs = DebugStrTables {
        debug_str,
        debug_line_str,
    };
    let mut outer = Reader::new(section);
    while outer.remaining() >= 4 {
        let Some(unit_len_raw) = outer.read_u32() else {
            break;
        };
        if unit_len_raw == 0 || unit_len_raw == 0xFFFF_FFFF {
            // DWARF64 或空单元直接结束
            break;
        }
        let Some(unit_bytes) = outer.read_bytes(unit_len_raw as usize) else {
            break;
        };
        let mut r = Reader::new(unit_bytes);
        let Some(version) = r.read_u16() else {
            continue;
        };
        if !(2..=5).contains(&version) {
            continue;
        }
        if version == 5 {
            // address_size, segment_selector_size
            let _ = r.read_u8();
            let _ = r.read_u8();
        }
        let Some(header_len) = r.read_u32() else {
            continue;
        };
        let header_end = r.pos.saturating_add(header_len as usize);
        let (
            Some(min_ins_len),
            max_ops_per_ins,
            Some(default_is_stmt_b),
            Some(line_base),
            Some(line_range),
            Some(opcode_base),
        ) = (
            r.read_u8(),
            if version >= 4 {
                r.read_u8().unwrap_or(1)
            } else {
                1
            },
            r.read_u8(),
            r.read_i8(),
            r.read_u8(),
            r.read_u8(),
        )
        else {
            continue;
        };
        let _ = max_ops_per_ins;
        let default_is_stmt = default_is_stmt_b != 0;

        let std_len_count = (opcode_base as usize).saturating_sub(1);
        let Some(std_lengths) = r.read_bytes(std_len_count) else {
            continue;
        };
        let std_lengths = std_lengths.to_vec();

        let (dirs, files) = if version == 5 {
            let Some((dirs, _)) = decode_v5_table(&mut r, false, strs) else {
                r.pos = header_end.min(unit_bytes.len());
                continue;
            };
            let Some((_, files)) = decode_v5_table(&mut r, true, strs) else {
                r.pos = header_end.min(unit_bytes.len());
                continue;
            };
            (dirs, files)
        } else {
            let mut dirs = Vec::new();
            while let Some(d) = r.read_cstr() {
                if d.is_empty() {
                    break;
                }
                dirs.push(d);
            }
            let mut files = Vec::new();
            while let Some(name) = r.read_cstr() {
                if name.is_empty() {
                    break;
                }
                let Some(dir_idx) = r.read_uleb128() else {
                    break;
                };
                let _mtime = r.read_uleb128();
                let _size = r.read_uleb128();
                files.push(FileEntry {
                    dir_idx: dir_idx as usize,
                    name,
                });
            }
            (dirs, files)
        };

        if r.pos < header_end && header_end <= unit_bytes.len() {
            r.pos = header_end;
        }

        let mut state = LineState::reset(default_is_stmt);
        while let Some(op) = r.read_u8() {
            if op == 0 {
                let Some(ext_len) = r.read_uleb128() else {
                    break;
                };
                let Some(ext_bytes) = r.read_bytes(ext_len as usize) else {
                    break;
                };
                let mut er = Reader::new(ext_bytes);
                let Some(sub_op) = er.read_u8() else {
                    continue;
                };
                match sub_op {
                    1 => {
                        // DW_LNE_end_sequence
                        state = LineState::reset(default_is_stmt);
                    }
                    2 => {
                        // DW_LNE_set_address (32-bit target)
                        if let Some(addr) = er.read_u32() {
                            state.address = addr;
                        }
                    }
                    3 => {
                        // DW_LNE_define_file
                        if let (Some(name), Some(dir_idx)) = (er.read_cstr(), er.read_uleb128()) {
                            let _ = er.read_uleb128();
                            let _ = er.read_uleb128();
                            let _ = (&dirs, &files); // ignore dynamic appends after header for simplicity
                            let _ = (name, dir_idx);
                        }
                    }
                    _ => {}
                }
            } else if op < opcode_base {
                match op {
                    1 => {
                        // DW_LNS_copy
                        if state.is_stmt && state.line > 0 {
                            if let Some(file) =
                                resolve_file_path(&dirs, &files, state.file_idx, version == 5)
                            {
                                map.add_line(state.address, file, state.line);
                            }
                        }
                    }
                    2 => {
                        // DW_LNS_advance_pc
                        let Some(adv) = r.read_uleb128() else { break };
                        state.address = state
                            .address
                            .wrapping_add((adv as u32).saturating_mul(min_ins_len as u32));
                    }
                    3 => {
                        // DW_LNS_advance_line
                        let Some(adv) = r.read_sleb128() else { break };
                        state.line = (state.line as i64 + adv).max(0) as u32;
                    }
                    4 => {
                        // DW_LNS_set_file
                        let Some(f) = r.read_uleb128() else { break };
                        state.file_idx = f as usize;
                    }
                    5 | 12 => {
                        // DW_LNS_set_column / DW_LNS_set_isa
                        if r.read_uleb128().is_none() {
                            break;
                        }
                    }
                    6 => state.is_stmt = !state.is_stmt,
                    7 => {}
                    8 => {
                        // DW_LNS_const_add_pc
                        if line_range > 0 {
                            let adj = 255u32.saturating_sub(opcode_base as u32);
                            let addr_adv = (adj / line_range as u32) * (min_ins_len as u32);
                            state.address = state.address.wrapping_add(addr_adv);
                        }
                    }
                    9 => {
                        // DW_LNS_fixed_advance_pc
                        let Some(adv) = r.read_u16() else { break };
                        state.address = state.address.wrapping_add(adv as u32);
                    }
                    10 | 11 => {
                        // DW_LNS_set_prologue_end / DW_LNS_set_epilogue_begin (0 operands)
                    }
                    _ => {
                        let argc = std_lengths.get((op - 1) as usize).copied().unwrap_or(0);
                        for _ in 0..argc {
                            if r.read_uleb128().is_none() {
                                break;
                            }
                        }
                    }
                }
            } else if line_range > 0 {
                // Special opcode
                let adj = (op - opcode_base) as i64;
                let lr = line_range as i64;
                let addr_inc = ((adj / lr) as u32).saturating_mul(min_ins_len as u32);
                let line_inc = (line_base as i64) + (adj % lr);
                state.address = state.address.wrapping_add(addr_inc);
                state.line = (state.line as i64 + line_inc).max(0) as u32;
                if let Some(file) = resolve_file_path(&dirs, &files, state.file_idx, version == 5) {
                    if state.line > 0 {
                        map.add_line(state.address, file, state.line);
                    }
                }
            }
        }
    }
}

#[derive(Clone)]
struct AbbrevEntry {
    tag: u64,
    has_children: bool,
    attrs: Vec<(u64, u64, Option<i64>)>,
}

fn parse_abbrev_table(section: &[u8], offset: usize) -> BTreeMap<u64, AbbrevEntry> {
    let mut table = BTreeMap::new();
    let Some(slice) = section.get(offset..) else {
        return table;
    };
    let mut r = Reader::new(slice);
    while r.remaining() > 0 {
        let Some(code) = r.read_uleb128() else { break };
        if code == 0 {
            break;
        }
        let Some(tag) = r.read_uleb128() else { break };
        let Some(has_children_raw) = r.read_u8() else {
            break;
        };
        let mut attrs = Vec::new();
        loop {
            let Some(attr) = r.read_uleb128() else {
                return table;
            };
            let Some(form) = r.read_uleb128() else {
                return table;
            };
            if attr == 0 && form == 0 {
                break;
            }
            let implicit_const = if form == 0x21 { r.read_sleb128() } else { None };
            attrs.push((attr, form, implicit_const));
        }
        table.insert(
            code,
            AbbrevEntry {
                tag,
                has_children: has_children_raw != 0,
                attrs,
            },
        );
    }
    table
}

#[derive(Default)]
enum AttrValue<'a> {
    #[default]
    Other,
    Str(String),
    Block(&'a [u8]),
    Ref(u32),
    UInt(u64),
}

fn read_dwarf_attr<'a>(
    r: &mut Reader<'a>,
    form: u64,
    implicit_const: Option<i64>,
    address_size: usize,
    cu_start: usize,
    strs: DebugStrTables<'_>,
) -> Option<AttrValue<'a>> {
    // 迭代解开 DW_FORM_indirect 链，避免递归栈溢出
    let mut form = form;
    for _ in 0..MAX_INDIRECT_FORM_DEPTH {
        if form != 0x16 {
            break;
        }
        form = r.read_uleb128()?;
    }
    if form == 0x16 {
        return None;
    }
    match form {
        0x01 => {
            // DW_FORM_addr
            let _ = r.read_bytes(address_size)?;
            Some(AttrValue::Other)
        }
        0x03 => {
            // DW_FORM_block2
            let len = r.read_u16()? as usize;
            Some(AttrValue::Block(r.read_bytes(len)?))
        }
        0x04 => {
            // DW_FORM_block4
            let len = r.read_u32()? as usize;
            Some(AttrValue::Block(r.read_bytes(len)?))
        }
        0x05 => Some(AttrValue::UInt(r.read_u16()? as u64)),
        0x06 => Some(AttrValue::UInt(r.read_u32()? as u64)),
        0x07 => {
            let b = r.read_bytes(8)?;
            Some(AttrValue::UInt(u64::from_le_bytes([
                b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
            ])))
        }
        0x08 => Some(AttrValue::Str(r.read_cstr()?)),
        0x09 => {
            // DW_FORM_block
            let len = r.read_uleb128()? as usize;
            Some(AttrValue::Block(r.read_bytes(len)?))
        }
        0x0A => {
            // DW_FORM_block1
            let len = r.read_u8()? as usize;
            Some(AttrValue::Block(r.read_bytes(len)?))
        }
        0x0B => Some(AttrValue::UInt(r.read_u8()? as u64)),
        0x0C | 0x25 | 0x29 => {
            // DW_FORM_flag / DW_FORM_strx1 / DW_FORM_addrx1
            let _ = r.read_u8()?;
            Some(AttrValue::Other)
        }
        0x0D => Some(AttrValue::UInt(r.read_sleb128()? as u64)),
        0x0E => {
            let off = r.read_u32()?;
            match read_cstr_at(strs.debug_str, off) {
                Some(s) => Some(AttrValue::Str(s)),
                None => Some(AttrValue::Other),
            }
        }
        0x0F => Some(AttrValue::UInt(r.read_uleb128()?)),
        0x10 => {
            // DW_FORM_ref_addr (DWARF32)
            Some(AttrValue::Ref(r.read_u32()?))
        }
        0x11 => Some(AttrValue::Ref(
            (cu_start as u32).saturating_add(r.read_u8()? as u32),
        )),
        0x12 => Some(AttrValue::Ref(
            (cu_start as u32).saturating_add(r.read_u16()? as u32),
        )),
        0x13 => Some(AttrValue::Ref(
            (cu_start as u32).saturating_add(r.read_u32()?),
        )),
        0x14 => {
            let _ = r.read_bytes(8)?;
            Some(AttrValue::Other)
        }
        0x15 => {
            let _ = r.read_uleb128()?;
            Some(AttrValue::Other)
        }
        0x17 | 0x28 | 0x2C => {
            // DW_FORM_sec_offset / DW_FORM_strx4 / DW_FORM_addrx4
            let _ = r.read_u32()?;
            Some(AttrValue::Other)
        }
        0x18 => {
            // DW_FORM_exprloc
            let len = r.read_uleb128()? as usize;
            Some(AttrValue::Block(r.read_bytes(len)?))
        }
        0x19 => {
            // DW_FORM_flag_present
            Some(AttrValue::Other)
        }
        0x1A | 0x1B | 0x22 | 0x23 => {
            let _ = r.read_uleb128()?;
            Some(AttrValue::Other)
        }
        0x27 | 0x2B => {
            // DW_FORM_strx3 / DW_FORM_addrx3
            let _ = r.read_bytes(3)?;
            Some(AttrValue::Other)
        }
        0x1E => {
            let _ = r.read_bytes(16)?;
            Some(AttrValue::Other)
        }
        0x1F => {
            // DW_FORM_line_strp
            let off = r.read_u32()?;
            match read_cstr_at(strs.debug_line_str, off) {
                Some(s) => Some(AttrValue::Str(s)),
                None => Some(AttrValue::Other),
            }
        }
        0x20 => {
            // DW_FORM_ref_sig8
            let _ = r.read_bytes(8)?;
            Some(AttrValue::Other)
        }
        0x21 => {
            // DW_FORM_implicit_const
            Some(AttrValue::UInt(implicit_const.unwrap_or(0) as u64))
        }
        0x26 | 0x2A => {
            // DW_FORM_strx2 / DW_FORM_addrx2
            let _ = r.read_u16()?;
            Some(AttrValue::Other)
        }
        _ => None,
    }
}

fn decode_location_expr(expr: &[u8], address_size: usize) -> Option<LocalVarLocation> {
    let mut r = Reader::new(expr);
    let op = r.read_u8()?;
    match op {
        0x91 => {
            // DW_OP_fbreg
            let off = r.read_sleb128()?;
            Some(LocalVarLocation::FbReg(off as i32))
        }
        0x50..=0x6F => {
            // DW_OP_reg0 .. DW_OP_reg31
            Some(LocalVarLocation::Reg32(op - 0x50))
        }
        0x90 => {
            // DW_OP_regx
            let reg = r.read_uleb128()?;
            u8::try_from(reg).ok().map(LocalVarLocation::Reg32)
        }
        0x03 if address_size == 4 => {
            // DW_OP_addr (32-bit)
            let addr = r.read_u32()?;
            Some(LocalVarLocation::Sram(addr))
        }
        _ => None,
    }
}

/// 解析 ELF32 的 `.debug_info` + `.debug_abbrev` 提取函数局部变量与形参信息。
/// 遇到截断、DWARF64 或暂不支持的编码属性时优雅跳过，不 panic。
pub fn parse_debug_info_locals(
    debug_info: &[u8],
    debug_abbrev: &[u8],
    debug_str: Option<&[u8]>,
    debug_line_str: Option<&[u8]>,
    map: &mut DebugMap,
) {
    let strs = DebugStrTables {
        debug_str,
        debug_line_str,
    };
    let mut pos = 0usize;
    while pos + 4 <= debug_info.len() {
        let cu_start = pos;
        let mut hdr = Reader::new(&debug_info[pos..]);
        let Some(unit_len_raw) = hdr.read_u32() else {
            break;
        };
        if unit_len_raw == 0 || unit_len_raw == 0xFFFF_FFFF {
            break;
        }
        let unit_len = unit_len_raw as usize;
        let Some(unit_end) = pos.checked_add(4).and_then(|s| s.checked_add(unit_len)) else {
            break;
        };
        if unit_end > debug_info.len() {
            break;
        }
        let Some(version) = hdr.read_u16() else { break };
        let (abbrev_off, address_size) = if version == 5 {
            let Some(unit_type) = hdr.read_u8() else {
                break;
            };
            let Some(addr_sz) = hdr.read_u8() else { break };
            let Some(ab_off) = hdr.read_u32() else { break };
            if unit_type == 0x04 || unit_type == 0x05 {
                // DW_UT_skeleton / DW_UT_split_compile carry an 8-byte dwo_id
                let Some(_) = hdr.read_bytes(8) else { break };
            }
            (ab_off as usize, addr_sz as usize)
        } else if (2..=4).contains(&version) {
            let Some(ab_off) = hdr.read_u32() else { break };
            let Some(addr_sz) = hdr.read_u8() else { break };
            (ab_off as usize, addr_sz as usize)
        } else {
            pos = unit_end;
            continue;
        };
        if address_size == 0 || address_size > 8 {
            pos = unit_end;
            continue;
        }

        let abbrevs = parse_abbrev_table(debug_abbrev, abbrev_off);
        let dies_start = cu_start + hdr.pos;
        // 头部字段可能跨越 unit 边界（畸形输入）：此时 dies 区无意义，直接跳过该 unit
        if dies_start > unit_end {
            pos = unit_end;
            continue;
        }
        let mut r = Reader::new(&debug_info[dies_start..unit_end]);

        let mut func_stack: Vec<Option<String>> = Vec::new();
        let mut type_sizes: BTreeMap<u32, u8> = BTreeMap::new();
        let mut pending_locals: Vec<(String, String, LocalVarLocation, Option<u32>, bool)> =
            Vec::new();

        while r.remaining() > 0 {
            let die_offset = (dies_start + r.pos) as u32;
            let Some(code) = r.read_uleb128() else { break };
            if code == 0 {
                func_stack.pop();
                continue;
            }
            let Some(abbrev) = abbrevs.get(&code) else {
                break;
            };

            let mut name: Option<String> = None;
            let mut loc_expr: Option<&[u8]> = None;
            let mut type_ref: Option<u32> = None;
            let mut byte_size: Option<u8> = None;
            let mut ok = true;

            for &(attr, form, imp) in &abbrev.attrs {
                let Some(val) = read_dwarf_attr(&mut r, form, imp, address_size, cu_start, strs)
                else {
                    ok = false;
                    break;
                };
                match (attr, val) {
                    (0x03, AttrValue::Str(s)) => name = Some(s),
                    (0x02, AttrValue::Block(b)) => loc_expr = Some(b),
                    (0x49, AttrValue::Ref(off)) => type_ref = Some(off),
                    (0x0B, AttrValue::UInt(sz)) => byte_size = Some((sz as u8).clamp(1, 4)),
                    _ => {}
                }
            }
            if !ok {
                break;
            }

            // Record base/pointer/struct type sizes for subsequent DW_AT_type lookups
            if abbrev.tag == 0x24 || abbrev.tag == 0x0F || abbrev.tag == 0x13 {
                let sz = byte_size.unwrap_or(if abbrev.tag == 0x0F {
                    address_size as u8
                } else {
                    4
                });
                type_sizes.insert(die_offset, sz.clamp(1, 4));
            }

            let active_func = func_stack.iter().rev().find_map(|f| f.clone());
            match abbrev.tag {
                0x2E => {
                    // DW_TAG_subprogram
                    if abbrev.has_children {
                        func_stack.push(name);
                    }
                }
                0x05 | 0x34 => {
                    // DW_TAG_formal_parameter / DW_TAG_variable
                    if let (Some(func), Some(var_name), Some(expr)) = (active_func, name, loc_expr)
                    {
                        if let Some(location) = decode_location_expr(expr, address_size) {
                            pending_locals.push((
                                func,
                                var_name,
                                location,
                                type_ref,
                                abbrev.tag == 0x05,
                            ));
                        }
                    }
                    if abbrev.has_children {
                        func_stack.push(None);
                    }
                }
                _ => {
                    if abbrev.has_children {
                        func_stack.push(None);
                    }
                }
            }
        }

        for (func, name, location, type_ref, is_param) in pending_locals {
            let size = type_ref
                .and_then(|r| type_sizes.get(&r).copied())
                .unwrap_or(4);
            map.add_local(LocalVar {
                name,
                func,
                location,
                size,
                is_param,
            });
        }

        pos = unit_end;
    }
}
