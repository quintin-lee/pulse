pub mod dwarf;
pub mod elf;

pub use elf::{ElfImage, ElfMachine, ElfSection, ElfSegment};

use pulse_core::debug_map::DebugMap;
use pulse_core::firmware::FirmwareError;

/// 从 ELF32 二进制提取 `.symtab` 与 DWARF `.debug_line` 构造成 `DebugMap`
pub fn parse_elf_debug_map(elf_bytes: &[u8]) -> Result<DebugMap, FirmwareError> {
    let img = ElfImage::parse(elf_bytes)?;
    let mut map = DebugMap::default();
    img.populate_symbols(&mut map);
    if let Some(line_sec) = img.section_data(".debug_line") {
        dwarf::parse_debug_line_with_strs(
            line_sec,
            img.section_data(".debug_str"),
            img.section_data(".debug_line_str"),
            &mut map,
        );
    }
    if let (Some(info_sec), Some(abbrev_sec)) = (
        img.section_data(".debug_info"),
        img.section_data(".debug_abbrev"),
    ) {
        dwarf::parse_debug_info_locals(
            info_sec,
            abbrev_sec,
            img.section_data(".debug_str"),
            img.section_data(".debug_line_str"),
            &mut map,
        );
    }
    map.finalize();
    Ok(map)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_core::arch::McuArch;
    use pulse_core::debug_map::MemSpace;

    fn build_test_arm_elf(e_machine: u16) -> Vec<u8> {
        let code = [
            0x00u8, 0x10, 0x00, 0x20, 0x09, 0x00, 0x00, 0x08, 0xFE, 0xE7, 0x00, 0x00,
        ];

        // DWARF v4 .debug_line unit:
        // header: min_ins=2, max_ops=1, def_stmt=1, line_base=-5, line_range=14, opcode_base=13
        let mut line_hdr = vec![2, 1, 1, (-5i8) as u8, 14, 13];
        line_hdr.extend_from_slice(&[0, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1]);
        line_hdr.extend_from_slice(b"src\0\0"); // dir 1 = "src", end dirs
        line_hdr.extend_from_slice(b"main.c\0\x01\x00\x00\0"); // file 1: dir=1, name="main.c"

        let mut line_prog = Vec::new();
        // extended op: set_address = 0x0800_0008
        line_prog.extend_from_slice(&[0, 5, 2]);
        line_prog.extend_from_slice(&0x0800_0008u32.to_le_bytes());
        // advance line +9 (from 1 to 10): DW_LNS_advance_line(3), sleb128(9)
        line_prog.extend_from_slice(&[3, 9, 1]); // DW_LNS_copy -> (0x0800_0008, line 10)
                                                 // end sequence
        line_prog.extend_from_slice(&[0, 1, 1]);

        let mut debug_line = Vec::new();
        let unit_len = 2 + 4 + line_hdr.len() + line_prog.len();
        debug_line.extend_from_slice(&(unit_len as u32).to_le_bytes());
        debug_line.extend_from_slice(&4u16.to_le_bytes()); // DWARF v4
        debug_line.extend_from_slice(&(line_hdr.len() as u32).to_le_bytes());
        debug_line.extend_from_slice(&line_hdr);
        debug_line.extend_from_slice(&line_prog);

        // .strtab: "\0main\0g_cnt\0"
        let strtab = b"\0main\0g_cnt\0".to_vec();
        // .symtab (2 entries: main FUNC @ 0x0800_0009 size 4, g_cnt OBJECT @ 0x2000_0010 size 4)
        let mut symtab = Vec::new();
        // null sym
        symtab.extend_from_slice(&[0u8; 16]);
        // main
        symtab.extend_from_slice(&1u32.to_le_bytes());
        symtab.extend_from_slice(&0x0800_0009u32.to_le_bytes());
        symtab.extend_from_slice(&4u32.to_le_bytes());
        symtab.extend_from_slice(&[0x12, 0, 1, 0]); // STB_GLOBAL | STT_FUNC
                                                    // g_cnt
        symtab.extend_from_slice(&6u32.to_le_bytes());
        symtab.extend_from_slice(&0x2000_0010u32.to_le_bytes());
        symtab.extend_from_slice(&4u32.to_le_bytes());
        symtab.extend_from_slice(&[0x11, 0, 2, 0]); // STB_GLOBAL | STT_OBJECT

        let shstrtab = b"\0.text\0.symtab\0.strtab\0.debug_line\0.shstrtab\0".to_vec();

        // Layout: EHDR(52) + PHDR(32) + code + debug_line + symtab + strtab + shstrtab + SHDR(6 * 40)
        let mut out = vec![0u8; 52 + 32];
        let code_off = out.len();
        out.extend_from_slice(&code);
        let dbg_off = out.len();
        out.extend_from_slice(&debug_line);
        let sym_off = out.len();
        out.extend_from_slice(&symtab);
        let str_off = out.len();
        out.extend_from_slice(&strtab);
        let shstr_off = out.len();
        out.extend_from_slice(&shstrtab);
        let shoff = out.len();

        let push_shdr = |buf: &mut Vec<u8>,
                         name: u32,
                         sh_type: u32,
                         addr: u32,
                         offset: u32,
                         size: u32,
                         link: u32,
                         entsize: u32| {
            buf.extend_from_slice(&name.to_le_bytes());
            buf.extend_from_slice(&sh_type.to_le_bytes());
            buf.extend_from_slice(&0u32.to_le_bytes()); // flags
            buf.extend_from_slice(&addr.to_le_bytes());
            buf.extend_from_slice(&offset.to_le_bytes());
            buf.extend_from_slice(&size.to_le_bytes());
            buf.extend_from_slice(&link.to_le_bytes());
            buf.extend_from_slice(&0u32.to_le_bytes()); // info
            buf.extend_from_slice(&4u32.to_le_bytes()); // align
            buf.extend_from_slice(&entsize.to_le_bytes());
        };
        push_shdr(&mut out, 0, 0, 0, 0, 0, 0, 0);
        push_shdr(
            &mut out,
            1,
            1,
            0x0800_0000,
            code_off as u32,
            code.len() as u32,
            0,
            0,
        );
        push_shdr(
            &mut out,
            7,
            2,
            0,
            sym_off as u32,
            symtab.len() as u32,
            3,
            16,
        );
        push_shdr(
            &mut out,
            15,
            3,
            0,
            str_off as u32,
            strtab.len() as u32,
            0,
            0,
        );
        push_shdr(
            &mut out,
            23,
            1,
            0,
            dbg_off as u32,
            debug_line.len() as u32,
            0,
            0,
        );
        push_shdr(
            &mut out,
            35,
            3,
            0,
            shstr_off as u32,
            shstrtab.len() as u32,
            0,
            0,
        );

        // Fill ELF header
        out[0..4].copy_from_slice(b"\x7FELF");
        out[4] = 1; // ELF32
        out[5] = 1; // LE
        out[6] = 1;
        out[16..18].copy_from_slice(&2u16.to_le_bytes()); // ET_EXEC
        out[18..20].copy_from_slice(&e_machine.to_le_bytes());
        out[20..24].copy_from_slice(&1u32.to_le_bytes());
        out[24..28].copy_from_slice(&0x0800_0009u32.to_le_bytes());
        out[28..32].copy_from_slice(&52u32.to_le_bytes()); // phoff
        out[32..36].copy_from_slice(&(shoff as u32).to_le_bytes());
        out[40..42].copy_from_slice(&52u16.to_le_bytes()); // ehsize
        out[42..44].copy_from_slice(&32u16.to_le_bytes()); // phentsize
        out[44..46].copy_from_slice(&1u16.to_le_bytes()); // phnum
        out[46..48].copy_from_slice(&40u16.to_le_bytes()); // shentsize
        out[48..50].copy_from_slice(&6u16.to_le_bytes()); // shnum
        out[50..52].copy_from_slice(&5u16.to_le_bytes()); // shstrndx

        // Fill PT_LOAD phdr at offset 52
        out[52..56].copy_from_slice(&1u32.to_le_bytes()); // PT_LOAD
        out[56..60].copy_from_slice(&(code_off as u32).to_le_bytes());
        out[60..64].copy_from_slice(&0x0800_0000u32.to_le_bytes());
        out[64..68].copy_from_slice(&0x0800_0000u32.to_le_bytes());
        out[68..72].copy_from_slice(&(code.len() as u32).to_le_bytes());
        out[72..76].copy_from_slice(&(code.len() as u32).to_le_bytes());
        out[76..80].copy_from_slice(&5u32.to_le_bytes());
        out[80..84].copy_from_slice(&4u32.to_le_bytes());

        out
    }

    #[test]
    fn parses_arm_elf_segments_symbols_and_dwarf_lines() {
        let elf = build_test_arm_elf(40);
        let img = ElfImage::parse(&elf).expect("ELF32 解析成功");
        assert_eq!(img.machine, ElfMachine::Arm);
        assert!(img.machine.validate_for(McuArch::ArmCortexM).is_ok());
        assert_eq!(img.segments.len(), 1);
        assert_eq!(img.segments[0].paddr, 0x0800_0000);

        let dbg = parse_elf_debug_map(&elf).expect("DebugMap 解析成功");
        assert_eq!(
            dbg.lookup_pc(0x0800_0008)
                .map(|l| (l.file.as_str(), l.line)),
            Some(("src/main.c", 10))
        );
        assert_eq!(dbg.addr_for_line("src/main.c", 10), Some(0x0800_0008));
        assert_eq!(dbg.func_at_start(0x0800_0008), Some("main"));
        assert_eq!(dbg.lookup_func(0x0800_000A), Some(("main", 2)));
        assert_eq!(dbg.globals.len(), 1);
        assert_eq!(dbg.globals[0].name, "g_cnt");
        assert_eq!(dbg.globals[0].space, MemSpace::Sram);
        assert_eq!(dbg.globals[0].addr, 0x2000_0010);
    }

    #[test]
    fn rejects_arch_mismatch_and_truncated_elf() {
        let riscv_elf = build_test_arm_elf(243);
        let img = ElfImage::parse(&riscv_elf).unwrap();
        assert_eq!(img.machine, ElfMachine::Riscv);
        assert!(matches!(
            img.machine.validate_for(McuArch::ArmCortexM),
            Err(FirmwareError::ArchMismatch {
                expected: McuArch::ArmCortexM,
                ..
            })
        ));
        assert!(ElfImage::parse(&[0x7F, b'E', b'L', b'F', 1]).is_err());
    }

    fn build_dwarf_v5_elf(line_str_off: u32, str_off: u32) -> Vec<u8> {
        let code = [0x00u8, 0xBF, 0xFE, 0xE7];

        // DWARF v5 .debug_line header
        let mut line_hdr = vec![
            2,            // min_ins_len
            1,            // max_ops_per_ins
            1,            // default_is_stmt
            (-5i8) as u8, // line_base
            14,           // line_range
            13,           // opcode_base
        ];
        line_hdr.extend_from_slice(&[0, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1]);

        // directory_entry_format_count = 1: DW_LNCT_path (1), DW_FORM_line_strp (0x1F)
        line_hdr.push(1);
        line_hdr.extend_from_slice(&[1, 0x1F]);
        // directories_count = 1
        line_hdr.push(1);
        line_hdr.extend_from_slice(&line_str_off.to_le_bytes());

        // file_name_entry_format_count = 3:
        //   (DW_LNCT_path=1, DW_FORM_strp=0x0E)
        //   (DW_LNCT_directory_index=2, DW_FORM_data1=0x0B)
        //   (DW_LNCT_MD5=5, DW_FORM_data16=0x1E)
        line_hdr.push(3);
        line_hdr.extend_from_slice(&[1, 0x0E, 2, 0x0B, 5, 0x1E]);
        // file_names_count = 1
        line_hdr.push(1);
        line_hdr.extend_from_slice(&str_off.to_le_bytes());
        line_hdr.push(0); // dir_idx = 0
        line_hdr.extend_from_slice(&[0xABu8; 16]); // 16-byte MD5

        let mut line_prog = Vec::new();
        // DW_LNS_set_file(0) — DWARF v5 file index is 0-based
        line_prog.extend_from_slice(&[4, 0]);
        // DW_LNE_set_address = 0x0800_0000
        line_prog.extend_from_slice(&[0, 5, 2]);
        line_prog.extend_from_slice(&0x0800_0000u32.to_le_bytes());
        // DW_LNS_advance_line(+24 -> line 25), DW_LNS_copy
        line_prog.extend_from_slice(&[3, 24, 1]);
        // DW_LNE_end_sequence
        line_prog.extend_from_slice(&[0, 1, 1]);

        let mut debug_line = Vec::new();
        let unit_len = 2 + 1 + 1 + 4 + line_hdr.len() + line_prog.len();
        debug_line.extend_from_slice(&(unit_len as u32).to_le_bytes());
        debug_line.extend_from_slice(&5u16.to_le_bytes()); // version = 5
        debug_line.push(4); // address_size
        debug_line.push(0); // segment_selector_size
        debug_line.extend_from_slice(&(line_hdr.len() as u32).to_le_bytes());
        debug_line.extend_from_slice(&line_hdr);
        debug_line.extend_from_slice(&line_prog);

        let debug_line_str = b"\0src/app\0".to_vec(); // "src/app" @ offset 1
        let debug_str = b"\0blink.c\0".to_vec(); // "blink.c" @ offset 1
        let shstrtab = b"\0.text\0.debug_line\0.debug_str\0.debug_line_str\0.shstrtab\0".to_vec();

        let mut out = vec![0u8; 52 + 32];
        let code_off = out.len();
        out.extend_from_slice(&code);
        let dl_off = out.len();
        out.extend_from_slice(&debug_line);
        let ds_off = out.len();
        out.extend_from_slice(&debug_str);
        let dls_off = out.len();
        out.extend_from_slice(&debug_line_str);
        let shstr_off = out.len();
        out.extend_from_slice(&shstrtab);
        let shoff = out.len();

        let push_shdr =
            |buf: &mut Vec<u8>, name: u32, sh_type: u32, addr: u32, offset: u32, size: u32| {
                buf.extend_from_slice(&name.to_le_bytes());
                buf.extend_from_slice(&sh_type.to_le_bytes());
                buf.extend_from_slice(&0u32.to_le_bytes());
                buf.extend_from_slice(&addr.to_le_bytes());
                buf.extend_from_slice(&offset.to_le_bytes());
                buf.extend_from_slice(&size.to_le_bytes());
                buf.extend_from_slice(&0u32.to_le_bytes());
                buf.extend_from_slice(&0u32.to_le_bytes());
                buf.extend_from_slice(&4u32.to_le_bytes());
                buf.extend_from_slice(&0u32.to_le_bytes());
            };
        push_shdr(&mut out, 0, 0, 0, 0, 0);
        push_shdr(
            &mut out,
            1,
            1,
            0x0800_0000,
            code_off as u32,
            code.len() as u32,
        );
        push_shdr(&mut out, 7, 1, 0, dl_off as u32, debug_line.len() as u32);
        push_shdr(&mut out, 19, 1, 0, ds_off as u32, debug_str.len() as u32);
        push_shdr(
            &mut out,
            30,
            1,
            0,
            dls_off as u32,
            debug_line_str.len() as u32,
        );
        push_shdr(&mut out, 46, 3, 0, shstr_off as u32, shstrtab.len() as u32);

        out[0..4].copy_from_slice(b"\x7FELF");
        out[4] = 1;
        out[5] = 1;
        out[6] = 1;
        out[16..18].copy_from_slice(&2u16.to_le_bytes());
        out[18..20].copy_from_slice(&40u16.to_le_bytes());
        out[20..24].copy_from_slice(&1u32.to_le_bytes());
        out[24..28].copy_from_slice(&0x0800_0001u32.to_le_bytes());
        out[28..32].copy_from_slice(&52u32.to_le_bytes());
        out[32..36].copy_from_slice(&(shoff as u32).to_le_bytes());
        out[40..42].copy_from_slice(&52u16.to_le_bytes());
        out[42..44].copy_from_slice(&32u16.to_le_bytes());
        out[44..46].copy_from_slice(&1u16.to_le_bytes());
        out[46..48].copy_from_slice(&40u16.to_le_bytes());
        out[48..50].copy_from_slice(&6u16.to_le_bytes());
        out[50..52].copy_from_slice(&5u16.to_le_bytes());

        out[52..56].copy_from_slice(&1u32.to_le_bytes());
        out[56..60].copy_from_slice(&(code_off as u32).to_le_bytes());
        out[60..64].copy_from_slice(&0x0800_0000u32.to_le_bytes());
        out[64..68].copy_from_slice(&0x0800_0000u32.to_le_bytes());
        out[68..72].copy_from_slice(&(code.len() as u32).to_le_bytes());
        out[72..76].copy_from_slice(&(code.len() as u32).to_le_bytes());
        out[76..80].copy_from_slice(&5u32.to_le_bytes());
        out[80..84].copy_from_slice(&4u32.to_le_bytes());

        out
    }

    #[test]
    fn parses_dwarf_v5_line_strp_strp_and_md5_data16() {
        let elf = build_dwarf_v5_elf(1, 1);
        let dbg = parse_elf_debug_map(&elf).expect("DWARF v5 ELF 解析成功");
        assert_eq!(
            dbg.lookup_pc(0x0800_0000)
                .map(|l| (l.file.as_str(), l.line)),
            Some(("src/app/blink.c", 25))
        );
        assert_eq!(dbg.addr_for_line("src/app/blink.c", 25), Some(0x0800_0000));
    }

    #[test]
    fn dwarf_v5_oob_str_offsets_degrade_gracefully() {
        let elf = build_dwarf_v5_elf(0xFFFF, 0xFFFF);
        let dbg = parse_elf_debug_map(&elf).expect("越界字符串偏移应优雅降级");
        assert!(dbg.lookup_pc(0x0800_0000).is_none());
    }

    #[test]
    fn parse_riscv_elf_classifies_esp32c3_memory_spaces() {
        let strtab = b"\0g_dram\0g_iram\0g_drom\0g_irom\0g_mmio\0".to_vec();
        let mut symtab = vec![0u8; 16];
        let push_obj = |buf: &mut Vec<u8>, name_off: u32, addr: u32| {
            buf.extend_from_slice(&name_off.to_le_bytes());
            buf.extend_from_slice(&addr.to_le_bytes());
            buf.extend_from_slice(&4u32.to_le_bytes());
            buf.extend_from_slice(&[0x11, 0, 1, 0]); // STB_GLOBAL | STT_OBJECT
        };
        push_obj(&mut symtab, 1, 0x3FC8_0010); // g_dram
        push_obj(&mut symtab, 8, 0x4038_0020); // g_iram
        push_obj(&mut symtab, 15, 0x3C00_0040); // g_drom
        push_obj(&mut symtab, 22, 0x4200_0100); // g_irom
        push_obj(&mut symtab, 29, 0x6000_4004); // g_mmio

        let shstrtab = b"\0.symtab\0.strtab\0.shstrtab\0".to_vec();
        let mut out = vec![0u8; 52];
        let sym_off = out.len();
        out.extend_from_slice(&symtab);
        let str_off = out.len();
        out.extend_from_slice(&strtab);
        let shstr_off = out.len();
        out.extend_from_slice(&shstrtab);
        let shoff = out.len();

        let push_shdr = |buf: &mut Vec<u8>,
                         name: u32,
                         sh_type: u32,
                         offset: u32,
                         size: u32,
                         link: u32,
                         entsize: u32| {
            buf.extend_from_slice(&name.to_le_bytes());
            buf.extend_from_slice(&sh_type.to_le_bytes());
            buf.extend_from_slice(&0u32.to_le_bytes());
            buf.extend_from_slice(&0u32.to_le_bytes());
            buf.extend_from_slice(&offset.to_le_bytes());
            buf.extend_from_slice(&size.to_le_bytes());
            buf.extend_from_slice(&link.to_le_bytes());
            buf.extend_from_slice(&0u32.to_le_bytes());
            buf.extend_from_slice(&4u32.to_le_bytes());
            buf.extend_from_slice(&entsize.to_le_bytes());
        };
        push_shdr(&mut out, 0, 0, 0, 0, 0, 0);
        push_shdr(&mut out, 1, 2, sym_off as u32, symtab.len() as u32, 2, 16);
        push_shdr(&mut out, 9, 3, str_off as u32, strtab.len() as u32, 0, 0);
        push_shdr(
            &mut out,
            17,
            3,
            shstr_off as u32,
            shstrtab.len() as u32,
            0,
            0,
        );

        out[0..4].copy_from_slice(b"\x7FELF");
        out[4] = 1;
        out[5] = 1;
        out[6] = 1;
        out[16..18].copy_from_slice(&2u16.to_le_bytes());
        out[18..20].copy_from_slice(&243u16.to_le_bytes()); // EM_RISCV
        out[20..24].copy_from_slice(&1u32.to_le_bytes());
        out[32..36].copy_from_slice(&(shoff as u32).to_le_bytes());
        out[40..42].copy_from_slice(&52u16.to_le_bytes());
        out[46..48].copy_from_slice(&40u16.to_le_bytes());
        out[48..50].copy_from_slice(&4u16.to_le_bytes());
        out[50..52].copy_from_slice(&3u16.to_le_bytes());

        let dbg = parse_elf_debug_map(&out).expect("RISC-V ELF 解析成功");
        let space_of = |name: &str| dbg.globals.iter().find(|g| g.name == name).map(|g| g.space);
        assert_eq!(space_of("g_dram"), Some(MemSpace::Sram));
        assert_eq!(space_of("g_iram"), Some(MemSpace::Sram));
        assert_eq!(space_of("g_drom"), Some(MemSpace::Flash));
        assert_eq!(space_of("g_irom"), Some(MemSpace::Flash));
        assert_eq!(space_of("g_mmio"), Some(MemSpace::Mmio));
    }

    #[test]
    fn parses_dwarf_info_local_variables_and_params() {
        use pulse_core::debug_map::LocalVarLocation;

        // .debug_abbrev:
        // code 1: DW_TAG_compile_unit (0x11), has_children=1, no attrs
        // code 2: DW_TAG_base_type (0x24), has_children=0, byte_size(0x0B)/data1(0x0B)
        // code 3: DW_TAG_subprogram (0x2E), has_children=1, name(0x03)/string(0x08)
        // code 4: DW_TAG_formal_parameter (0x05), has_children=0, name(0x03)/string(0x08), location(0x02)/exprloc(0x18), type(0x49)/ref4(0x13)
        // code 5: DW_TAG_variable (0x34), has_children=0, name(0x03)/string(0x08), location(0x02)/exprloc(0x18), type(0x49)/ref4(0x13)
        let abbrev: Vec<u8> = vec![
            1, 0x11, 1, 0, 0, // CU
            2, 0x24, 0, 0x0B, 0x0B, 0, 0, // base_type
            3, 0x2E, 1, 0x03, 0x08, 0, 0, // subprogram
            4, 0x05, 0, 0x03, 0x08, 0x02, 0x18, 0x49, 0x13, 0, 0, // formal_parameter
            5, 0x34, 0, 0x03, 0x08, 0x02, 0x18, 0x49, 0x13, 0, 0, // variable
            0,
        ];

        // Build .debug_info CU (DWARF v4, addr_size=4)
        let mut body = Vec::new();
        body.push(1);
        let type_off = (11 + body.len()) as u32;
        body.push(2);
        body.push(2);
        body.push(3);
        body.extend_from_slice(b"compute\0");
        body.push(4);
        body.extend_from_slice(b"x\0");
        body.extend_from_slice(&[1, 0x50]);
        body.extend_from_slice(&type_off.to_le_bytes());
        body.push(5);
        body.extend_from_slice(b"acc\0");
        body.extend_from_slice(&[2, 0x91, 0x78]);
        body.extend_from_slice(&type_off.to_le_bytes());
        body.push(0);
        body.push(0);

        let mut info = Vec::new();
        let unit_len = (2 + 4 + 1 + body.len()) as u32;
        info.extend_from_slice(&unit_len.to_le_bytes());
        info.extend_from_slice(&4u16.to_le_bytes());
        info.extend_from_slice(&0u32.to_le_bytes());
        info.push(4);
        info.extend_from_slice(&body);

        let mut map = DebugMap::default();
        dwarf::parse_debug_info_locals(&info, &abbrev, None, None, &mut map);
        let locals = map.locals_for_func("compute");
        assert_eq!(locals.len(), 2);
        assert_eq!(locals[0].name, "x");
        assert!(locals[0].is_param);
        assert_eq!(locals[0].size, 2);
        assert_eq!(locals[0].location, LocalVarLocation::Reg32(0));
        assert_eq!(locals[1].name, "acc");
        assert!(!locals[1].is_param);
        assert_eq!(locals[1].size, 2);
        assert_eq!(locals[1].location, LocalVarLocation::FbReg(-8));
    }

    #[test]
    fn dwarf_line_handles_prologue_end_epilogue_begin_and_set_isa() {
        let mut line_hdr = vec![2, 1, 1, (-5i8) as u8, 14, 13];
        line_hdr.extend_from_slice(&[0, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1]);
        line_hdr.extend_from_slice(b"src\0\0");
        line_hdr.extend_from_slice(b"a.c\0\x01\x00\x00\0");

        let mut line_prog = Vec::new();
        // Set address 0x0800_0000
        line_prog.extend_from_slice(&[0, 5, 2]);
        line_prog.extend_from_slice(&0x0800_0000u32.to_le_bytes());
        // DW_LNS_advance_line(+4 -> line 5), DW_LNS_set_prologue_end(10, 0 args), DW_LNS_set_epilogue_begin(11, 0 args),
        // DW_LNS_set_isa(12, 1 ULEB128 arg=1), DW_LNS_copy(1)
        line_prog.extend_from_slice(&[3, 4, 10, 11, 12, 1, 1]);
        // Advance PC +4, advance line +3 -> line 8, copy
        line_prog.extend_from_slice(&[2, 2, 3, 3, 1]);
        line_prog.extend_from_slice(&[0, 1, 1]);

        let mut debug_line = Vec::new();
        let unit_len = 2 + 4 + line_hdr.len() + line_prog.len();
        debug_line.extend_from_slice(&(unit_len as u32).to_le_bytes());
        debug_line.extend_from_slice(&4u16.to_le_bytes());
        debug_line.extend_from_slice(&(line_hdr.len() as u32).to_le_bytes());
        debug_line.extend_from_slice(&line_hdr);
        debug_line.extend_from_slice(&line_prog);

        let mut map = DebugMap::default();
        dwarf::parse_debug_line(&debug_line, &mut map);
        assert_eq!(map.lookup_pc(0x0800_0000).map(|l| l.line), Some(5));
        assert_eq!(map.lookup_pc(0x0800_0004).map(|l| l.line), Some(8));
    }

    #[test]
    fn dwarf_v5_forms_strx3_and_addrx1_to_4_do_not_abort_cu() {
        let abbrev = vec![
            // abbrev 1: compile_unit (has_children=1), dummy attrs using strx3(0x27), addrx1(0x29), addrx2(0x2A), addrx3(0x2B), addrx4(0x2C)
            1, 0x11, 1, 0x03, 0x27, 0x11, 0x29, 0x11, 0x2A, 0x11, 0x2B, 0x11, 0x2C, 0, 0,
            // abbrev 2: base_type (has_children=0), DW_AT_byte_size (0x0B) data1 (0x0B)
            2, 0x24, 0, 0x0B, 0x0B, 0, 0,
            // abbrev 3: subprogram (has_children=1), DW_AT_name string (0x08)
            3, 0x2E, 1, 0x03, 0x08, 0, 0,
            // abbrev 4: variable (has_children=0), name(string), location(exprloc), type(ref4)
            4, 0x34, 0, 0x03, 0x08, 0x02, 0x18, 0x49, 0x13, 0, 0, 0,
        ];
        let mut body = Vec::new();
        body.push(1);
        body.extend_from_slice(&[1, 2, 3]); // strx3
        body.push(0x11); // addrx1
        body.extend_from_slice(&[0x22, 0x33]); // addrx2
        body.extend_from_slice(&[0x44, 0x55, 0x66]); // addrx3
        body.extend_from_slice(&[0x77, 0x88, 0x99, 0xAA]); // addrx4
        let type_off = (12 + body.len()) as u32;
        body.push(2);
        body.push(1); // 1-byte type
        body.push(3);
        body.extend_from_slice(b"fn5\0");
        body.push(4);
        body.extend_from_slice(b"v\0");
        body.extend_from_slice(&[1, 0x50]); // DW_OP_reg0
        body.extend_from_slice(&type_off.to_le_bytes());
        body.push(0);
        body.push(0);

        let mut info = Vec::new();
        let unit_len = (2 + 1 + 1 + 4 + body.len()) as u32;
        info.extend_from_slice(&unit_len.to_le_bytes());
        info.extend_from_slice(&5u16.to_le_bytes()); // DWARF v5
        info.push(0x01); // DW_UT_compile
        info.push(4); // address_size
        info.extend_from_slice(&0u32.to_le_bytes()); // abbrev_off
        info.extend_from_slice(&body);

        let mut map = DebugMap::default();
        dwarf::parse_debug_info_locals(&info, &abbrev, None, None, &mut map);
        let locals = map.locals_for_func("fn5");
        assert_eq!(locals.len(), 1);
        assert_eq!(locals[0].name, "v");
        assert_eq!(locals[0].size, 1);
    }

    #[test]
    fn xtensa_elf_classifies_flash_sram_and_mmio_spaces() {
        let strtab = b"\0g_flash\0g_sram\0g_mmio\0".to_vec();
        let mut symtab = Vec::new();
        let push_sym = |buf: &mut Vec<u8>, name_off: u32, val: u32| {
            buf.extend_from_slice(&name_off.to_le_bytes());
            buf.extend_from_slice(&val.to_le_bytes());
            buf.extend_from_slice(&4u32.to_le_bytes());
            buf.push(0x11); // STB_GLOBAL | STT_OBJECT
            buf.push(0);
            buf.extend_from_slice(&1u16.to_le_bytes());
        };
        push_sym(&mut symtab, 0, 0);
        push_sym(&mut symtab, 1, 0x4200_0100);
        push_sym(&mut symtab, 9, 0x3FFB_0100);
        push_sym(&mut symtab, 16, 0x3FF4_4004);

        let shstrtab = b"\0.symtab\0.strtab\0.shstrtab\0".to_vec();
        let mut elf = vec![0u8; 52];
        elf[0..4].copy_from_slice(b"\x7FELF");
        elf[4] = 1;
        elf[5] = 1;
        elf[16..18].copy_from_slice(&2u16.to_le_bytes());
        elf[18..20].copy_from_slice(&94u16.to_le_bytes()); // EM_XTENSA
        elf[24..28].copy_from_slice(&0x4200_0000u32.to_le_bytes());
        let sh_off_pos = 32;
        elf[42..44].copy_from_slice(&52u16.to_le_bytes());
        elf[46..48].copy_from_slice(&40u16.to_le_bytes());
        elf[48..50].copy_from_slice(&4u16.to_le_bytes());
        elf[50..52].copy_from_slice(&3u16.to_le_bytes());

        let symtab_off = elf.len() as u32;
        elf.extend_from_slice(&symtab);
        let strtab_off = elf.len() as u32;
        elf.extend_from_slice(&strtab);
        let shstr_off = elf.len() as u32;
        elf.extend_from_slice(&shstrtab);

        let shoff = elf.len() as u32;
        elf[sh_off_pos..sh_off_pos + 4].copy_from_slice(&shoff.to_le_bytes());
        let push_sh =
            |buf: &mut Vec<u8>, name: u32, ty: u32, off: u32, sz: u32, link: u32, entsz: u32| {
                buf.extend_from_slice(&name.to_le_bytes());
                buf.extend_from_slice(&ty.to_le_bytes());
                buf.extend_from_slice(&0u32.to_le_bytes());
                buf.extend_from_slice(&0u32.to_le_bytes());
                buf.extend_from_slice(&off.to_le_bytes());
                buf.extend_from_slice(&sz.to_le_bytes());
                buf.extend_from_slice(&link.to_le_bytes());
                buf.extend_from_slice(&0u32.to_le_bytes());
                buf.extend_from_slice(&0u32.to_le_bytes());
                buf.extend_from_slice(&entsz.to_le_bytes());
            };
        push_sh(&mut elf, 0, 0, 0, 0, 0, 0);
        push_sh(&mut elf, 1, 2, symtab_off, symtab.len() as u32, 2, 16);
        push_sh(&mut elf, 9, 3, strtab_off, strtab.len() as u32, 0, 0);
        push_sh(&mut elf, 17, 3, shstr_off, shstrtab.len() as u32, 0, 0);

        let img = ElfImage::parse(&elf).unwrap();
        let mut map = DebugMap::default();
        img.populate_symbols(&mut map);
        let find = |n: &str| map.globals.iter().find(|g| g.name == n).unwrap().space;
        assert_eq!(find("g_flash"), MemSpace::Flash);
        assert_eq!(find("g_sram"), MemSpace::Sram);
        assert_eq!(find("g_mmio"), MemSpace::Mmio);
    }
}
