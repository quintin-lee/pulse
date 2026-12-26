#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if let Ok(text) = std::str::from_utf8(data) {
        let mut rom = [0u8; 65536];
        let _ = pulse_core::firmware::load_intel_hex_into_region(text, 0, &mut rom);
        let mut small = vec![0u8; 256];
        let _ = pulse_core::firmware::load_intel_hex_into_region(text, 0x0800_0000, &mut small);
    }
});
