//! ELF / DWARF 解析器健壮性测试：不可信固件与调试信息只能返回错误或跳过，绝不 panic。

use pulse_core::debug_map::DebugMap;
use pulse_debug::dwarf::{parse_debug_info_locals, parse_debug_line};
use pulse_debug::parse_elf_debug_map;

struct Rng(u32);

impl Rng {
    fn next(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() as usize) % n.max(1)
    }
}

fn mutate_bytes(seed: &[u8], rng: &mut Rng, ops: usize) -> Vec<u8> {
    let mut buf = seed.to_vec();
    for _ in 0..ops {
        if buf.is_empty() {
            buf.push(rng.next() as u8);
            continue;
        }
        match rng.next() % 4 {
            0 => {
                let idx = rng.below(buf.len());
                buf[idx] = rng.next() as u8;
            }
            1 => {
                let idx = rng.below(buf.len());
                buf[idx] ^= 1 << (rng.next() % 8);
            }
            2 => {
                let idx = rng.below(buf.len());
                buf.insert(idx, rng.next() as u8);
            }
            _ => {
                let idx = rng.below(buf.len());
                buf.remove(idx);
            }
        }
    }
    buf
}

/// 构造一个包含 .symtab/.strtab/.debug_line/.debug_info/.debug_abbrev 的 ELF32
fn build_minimal_elf() -> Vec<u8> {
    let strtab = b"\0main\0counter\0".to_vec();
    let mut symtab = Vec::new();
    symtab.extend_from_slice(&[0u8; 16]);
    // main FUNC @0x0800_0000 size 4
    symtab.extend_from_slice(&1u32.to_le_bytes());
    symtab.extend_from_slice(&0x0800_0000u32.to_le_bytes());
    symtab.extend_from_slice(&4u32.to_le_bytes());
    symtab.push(0x12);
    symtab.push(0);
    symtab.extend_from_slice(&0u16.to_le_bytes());
    // counter OBJECT @0x2000_0000 size 4
    symtab.extend_from_slice(&6u32.to_le_bytes());
    symtab.extend_from_slice(&0x2000_0000u32.to_le_bytes());
    symtab.extend_from_slice(&4u32.to_le_bytes());
    symtab.push(0x11);
    symtab.push(0);
    symtab.extend_from_slice(&0u16.to_le_bytes());

    // DWARF v4 .debug_line unit: min_inst=2, max_ops=1, default_is_stmt=1, line_base=-5, line_range=14, opcode_base=13
    let mut line_hdr = vec![2, 1, 1, (-5i8) as u8, 14, 13];
    line_hdr.extend_from_slice(&[0, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1]);
    line_hdr.extend_from_slice(b"src\0\0");
    line_hdr.extend_from_slice(b"main.c\0\x01\x00\x00\0");
    let mut line_prog = Vec::new();
    line_prog.extend_from_slice(&[0, 5, 2]);
    line_prog.extend_from_slice(&0x0800_0008u32.to_le_bytes());
    line_prog.extend_from_slice(&[3, 9, 1]);
    line_prog.extend_from_slice(&[0, 1, 1]);
    let mut debug_line = Vec::new();
    let unit_len = 2 + 4 + line_hdr.len() + line_prog.len();
    debug_line.extend_from_slice(&(unit_len as u32).to_le_bytes());
    debug_line.extend_from_slice(&4u16.to_le_bytes());
    debug_line.extend_from_slice(&(line_hdr.len() as u32).to_le_bytes());
    debug_line.extend_from_slice(&line_hdr);
    debug_line.extend_from_slice(&line_prog);

    // .debug_abbrev: one variable DIE with name (string) + location (exprloc), then end
    let mut abbrev = Vec::new();
    abbrev.extend_from_slice(&[1, 0x34, 0]); // code 1, DW_TAG_variable, no children
    abbrev.extend_from_slice(&[0x03, 0x08]); // DW_AT_name, DW_FORM_string
    abbrev.extend_from_slice(&[0x02, 0x18]); // DW_AT_location, DW_FORM_exprloc
    abbrev.extend_from_slice(&[0, 0]);
    abbrev.push(0); // end of table

    // .debug_info: one CU (v4) with a single DIE
    let mut dies = Vec::new();
    dies.push(1); // abbrev code 1
    dies.extend_from_slice(b"counter\0");
    dies.extend_from_slice(&[1, 0x91, 0x00]); // exprloc len 1, DW_OP_fbreg 0? Actually op 0x91 + sleb
    dies.extend_from_slice(&[0]); // end of children (not strictly needed)
    let mut debug_info = Vec::new();
    let cu_len = 2 + 4 + 1 + dies.len();
    debug_info.extend_from_slice(&(cu_len as u32).to_le_bytes());
    debug_info.extend_from_slice(&4u16.to_le_bytes()); // version
    debug_info.extend_from_slice(&0u32.to_le_bytes()); // abbrev offset
    debug_info.push(4); // address size
    debug_info.extend_from_slice(&dies);

    let names: [&str; 6] = [
        "",
        ".strtab",
        ".symtab",
        ".debug_line",
        ".debug_info",
        ".debug_abbrev",
    ];
    let mut shstrtab = Vec::new();
    let mut name_offsets = Vec::new();
    for n in names {
        name_offsets.push(shstrtab.len() as u32);
        shstrtab.extend_from_slice(n.as_bytes());
        shstrtab.push(0);
    }
    let shstrtab_idx = 6u16;
    name_offsets.push(shstrtab.len() as u32);
    shstrtab.extend_from_slice(b".shstrtab\0");

    let data_sections: [(&[u8], u32, u32, u32); 5] = [
        (&strtab, 3, 0, 1),
        (&symtab, 3, 0, 16),
        (&debug_line, 1, 0, 1),
        (&debug_info, 1, 0, 1),
        (&abbrev, 1, 0, 1),
    ];

    let ehdr_size = 52usize;
    let shnum: u16 = (1 + data_sections.len() + 1) as u16; // null + 5 data + shstrtab
    let mut out = vec![0u8; ehdr_size];

    let mut offsets = Vec::new();
    for (data, _, _, _) in &data_sections {
        offsets.push(out.len() as u32);
        out.extend_from_slice(data);
    }
    // align to 4
    while !out.len().is_multiple_of(4) {
        out.push(0);
    }
    let shstrtab_off = out.len() as u32;
    out.extend_from_slice(&shstrtab);
    while !out.len().is_multiple_of(4) {
        out.push(0);
    }
    let shoff = out.len() as u32;
    let mut shdrs = Vec::new();
    // null section
    shdrs.extend_from_slice(&[0u8; 40]);
    for (i, (data, sh_type, _, entsize)) in data_sections.iter().enumerate() {
        let name_off = name_offsets[i + 1];
        let link = if i == 1 { 1u32 } else { 0 };
        let mut sh = Vec::new();
        sh.extend_from_slice(&name_off.to_le_bytes());
        sh.extend_from_slice(&sh_type.to_le_bytes());
        sh.extend_from_slice(&0u32.to_le_bytes()); // flags
        sh.extend_from_slice(&0u32.to_le_bytes()); // addr
        sh.extend_from_slice(&offsets[i].to_le_bytes());
        sh.extend_from_slice(&(data.len() as u32).to_le_bytes());
        sh.extend_from_slice(&link.to_le_bytes());
        sh.extend_from_slice(&0u32.to_le_bytes()); // info
        sh.extend_from_slice(&1u32.to_le_bytes()); // align
        sh.extend_from_slice(&entsize.to_le_bytes());
        assert_eq!(sh.len(), 40);
        shdrs.extend_from_slice(&sh);
    }
    // shstrtab section
    {
        let mut sh = Vec::new();
        sh.extend_from_slice(&name_offsets[6].to_le_bytes());
        sh.extend_from_slice(&3u32.to_le_bytes());
        sh.extend_from_slice(&0u32.to_le_bytes());
        sh.extend_from_slice(&0u32.to_le_bytes());
        sh.extend_from_slice(&shstrtab_off.to_le_bytes());
        sh.extend_from_slice(&(shstrtab.len() as u32).to_le_bytes());
        sh.extend_from_slice(&0u32.to_le_bytes());
        sh.extend_from_slice(&0u32.to_le_bytes());
        sh.extend_from_slice(&1u32.to_le_bytes());
        sh.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(sh.len(), 40);
        shdrs.extend_from_slice(&sh);
    }
    out.extend_from_slice(&shdrs);

    // patch ELF header
    out[0..4].copy_from_slice(b"\x7FELF");
    out[4] = 1; // ELF32
    out[5] = 1; // little endian
    out[6] = 1; // version
    out[16..18].copy_from_slice(&2u16.to_le_bytes()); // ET_EXEC
    out[18..20].copy_from_slice(&40u16.to_le_bytes()); // EM_ARM
    out[20..24].copy_from_slice(&1u32.to_le_bytes()); // version
    out[24..28].copy_from_slice(&0x0800_0000u32.to_le_bytes()); // entry
    out[32..36].copy_from_slice(&shoff.to_le_bytes());
    out[40..42].copy_from_slice(&52u16.to_le_bytes()); // ehsize
    out[42..44].copy_from_slice(&32u16.to_le_bytes()); // phentsize
    out[44..46].copy_from_slice(&0u16.to_le_bytes()); // phnum
    out[46..48].copy_from_slice(&40u16.to_le_bytes()); // shentsize
    out[48..50].copy_from_slice(&shnum.to_le_bytes()); // shnum = 7
    out[50..52].copy_from_slice(&shstrtab_idx.to_le_bytes());
    out
}

#[test]
fn minimal_elf_parses_as_expected() {
    let elf = build_minimal_elf();
    let map = parse_elf_debug_map(&elf).expect("minimal ELF should parse");
    assert_eq!(map.files(), vec!["src/main.c".to_string()]);
    assert!(map.lookup_pc(0x0800_0008).is_some());
}

#[test]
fn elf_mutations_never_panic() {
    let mut rng = Rng(0xE1F0_0001);
    let seed = build_minimal_elf();
    for _ in 0..300 {
        let ops = 1 + rng.below(12);
        let mutated = mutate_bytes(&seed, &mut rng, ops);
        let _ = parse_elf_debug_map(&mutated);
    }
}

#[test]
fn elf_random_bytes_never_panic() {
    let mut rng = Rng(0xE1F0_0002);
    for _ in 0..300 {
        let len = rng.below(200);
        let mut buf: Vec<u8> = (0..len).map(|_| rng.next() as u8).collect();
        if rng.below(2) == 0 && buf.len() >= 52 {
            buf[0..4].copy_from_slice(b"\x7FELF");
            buf[4] = 1;
            buf[5] = 1;
        }
        let _ = parse_elf_debug_map(&buf);
    }
}

#[test]
fn dwarf_line_section_mutations_never_panic() {
    let mut rng = Rng(0xE1F0_0003);
    // 取一个最小 ELF 的 .debug_line 段字节作为种子
    let elf = build_minimal_elf();
    let map = parse_elf_debug_map(&elf).unwrap();
    assert!(!map.files().is_empty());
    // 直接对合成 section 做变异
    let mut section = Vec::new();
    let mut hdr = vec![2u8, 1, 1, (-5i8) as u8, 14, 13];
    hdr.extend_from_slice(&[0, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1]);
    hdr.extend_from_slice(b"src\0\0main.c\0\x01\x00\x00\0");
    let mut prog = Vec::new();
    prog.extend_from_slice(&[0, 5, 2]);
    prog.extend_from_slice(&0x0800_0008u32.to_le_bytes());
    prog.extend_from_slice(&[3, 9, 1, 0, 1, 1]);
    let unit_len = 2 + 4 + hdr.len() + prog.len();
    section.extend_from_slice(&(unit_len as u32).to_le_bytes());
    section.extend_from_slice(&4u16.to_le_bytes());
    section.extend_from_slice(&(hdr.len() as u32).to_le_bytes());
    section.extend_from_slice(&hdr);
    section.extend_from_slice(&prog);
    for _ in 0..500 {
        let ops = 1 + rng.below(8);
        let mut buf = mutate_bytes(&section, &mut rng, ops);
        let mut map = DebugMap::default();
        parse_debug_line(&buf, &mut map);
        // also mutate longer to cross unit boundary
        let extra = rng.below(40);
        buf.extend_from_slice(&vec![rng.next() as u8; extra]);
        parse_debug_line(&buf, &mut map);
    }
}

#[test]
fn dwarf_indirect_form_bomb_is_bounded() {
    // DW_FORM_indirect 链长 5000：旧实现递归会栈溢出
    let mut abbrev = Vec::new();
    abbrev.extend_from_slice(&[1, 0x34, 0]); // code 1, variable, no children
    abbrev.extend_from_slice(&[0x03, 0x16]); // DW_AT_name, DW_FORM_indirect
    abbrev.extend_from_slice(&[0, 0]);
    abbrev.push(0);

    let mut dies = Vec::new();
    dies.push(1);
    // 形式链：大量 0x16（uleb128 编码值 22），末尾一个真实 form 0x0B (data1)
    dies.extend(std::iter::repeat_n(0x16, 5000));
    dies.push(0x0B);
    dies.push(1);

    let mut debug_info = Vec::new();
    let cu_len = 2 + 4 + 1 + dies.len();
    debug_info.extend_from_slice(&(cu_len as u32).to_le_bytes());
    debug_info.extend_from_slice(&4u16.to_le_bytes());
    debug_info.extend_from_slice(&0u32.to_le_bytes());
    debug_info.push(4);
    debug_info.extend_from_slice(&dies);

    let mut map = DebugMap::default();
    parse_debug_info_locals(&debug_info, &abbrev, None, None, &mut map);
}

#[test]
fn dwarf_v5_table_huge_count_does_not_oom() {
    // v5 目录表声明 count = u64::MAX：旧实现会无限追加导致 OOM
    let mut section = Vec::new();
    let mut u = Vec::new();
    // header: version 5, addr_size 4, seg_size 0, dummy header_length (patched later)
    // after unit header: min_inst=1, max_ops=1, default_is_stmt=1, line_base=-5, line_range=14, opcode_base=13
    let mut hdr = Vec::new();
    hdr.extend_from_slice(&[1, 1, 1, (-5i8) as u8, 14, 13]);
    hdr.extend_from_slice(&[0; 12]); // std opcode lengths (opcode_base - 1)
                                     // directory_entry_format: 1 format: content_type=1 (path), form=0x08 (string)
    hdr.push(1);
    hdr.push(1);
    hdr.push(0x08);
    // count = u64::MAX as uleb128 (10 bytes of 0xFF then 0x01)
    hdr.extend(std::iter::repeat_n(0xFF, 9));
    hdr.push(0x01);
    // no actual entries follow
    let unit_body = {
        let mut b = Vec::new();
        b.extend_from_slice(&5u16.to_le_bytes());
        b.push(4); // addr size
        b.push(0); // seg size
        b.extend_from_slice(&(hdr.len() as u32).to_le_bytes());
        b.extend_from_slice(&hdr);
        b
    };
    u.extend_from_slice(&(unit_body.len() as u32).to_le_bytes());
    u.extend_from_slice(&unit_body);
    section.extend_from_slice(&u);

    let mut map = DebugMap::default();
    parse_debug_line(&section, &mut map);
    assert!(map.files().is_empty());
}
