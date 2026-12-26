#![no_main]
use libfuzzer_sys::fuzz_target;
use pulse_core::debug_map::DebugMap;

fuzz_target!(|data: &[u8]| {
    let _ = pulse_debug::parse_elf_debug_map(data);
    // 直接把同一份字节喂给底层 DWARF 段解析器，覆盖 ELF 容器之外的边界
    let mut map = DebugMap::default();
    pulse_debug::dwarf::parse_debug_line(data, &mut map);
    let mut map = DebugMap::default();
    pulse_debug::dwarf::parse_debug_info_locals(data, data, Some(data), Some(data), &mut map);
});
