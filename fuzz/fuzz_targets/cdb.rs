#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if let Ok(text) = std::str::from_utf8(data) {
        let map = pulse_core::DebugMap::parse_cdb(text);
        for file in map.files() {
            for (line, addr) in map.line_addrs(&file) {
                let _ = map.lookup_pc(addr);
                let _ = map.addr_for_line(&file, line);
            }
        }
    }
});
