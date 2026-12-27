//! 零外部依赖 C-ABI 共享库，供 Python (`pulse-py`) / C / C++ / Go / C# 直接调用 Pulse 仿真核。
#![allow(clippy::missing_safety_doc)]

use std::fs;
use std::slice;

use pulse_gdb::parse_pin_name;
use pulse_sim::display::{SpiTftBinding, TftController};
use pulse_sim::wire_v2::decode_wire_v2;
use pulse_sim::{
    find_mcu_profile, EventKind, FirmwareImage, McuArch, PinLevel, RuntimeEngine, Simulator,
};

pub struct PulseSimHandle {
    sim: Simulator,
    uart_tx: Vec<u8>,
    semihost_out: Vec<u8>,
    last_error: String,
    tft_dims: Option<(u16, u16)>,
}

unsafe fn slice_to_str<'a>(ptr: *const u8, len: usize) -> Option<&'a str> {
    if ptr.is_null() {
        return None;
    }
    let bytes = slice::from_raw_parts(ptr, len);
    std::str::from_utf8(bytes).ok()
}

unsafe fn drain_into_buf(src: &mut Vec<u8>, out_buf: *mut u8, cap: usize) -> usize {
    if out_buf.is_null() || cap == 0 {
        return src.len();
    }
    let n = src.len().min(cap);
    if n > 0 {
        std::ptr::copy_nonoverlapping(src.as_ptr(), out_buf, n);
        src.drain(..n);
    }
    n
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_new(mcu_ptr: *const u8, mcu_len: usize) -> *mut PulseSimHandle {
    let mcu_id = slice_to_str(mcu_ptr, mcu_len).unwrap_or("stc89c52rc");
    let Some(profile) = find_mcu_profile(mcu_id) else {
        return std::ptr::null_mut();
    };
    if profile.runtime_engine == RuntimeEngine::Qemu {
        return std::ptr::null_mut();
    }
    let Ok(sim) = Simulator::try_with_profile(profile) else {
        return std::ptr::null_mut();
    };
    Box::into_raw(Box::new(PulseSimHandle {
        sim,
        uart_tx: Vec::new(),
        semihost_out: Vec::new(),
        last_error: String::new(),
        tft_dims: None,
    }))
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_free(handle: *mut PulseSimHandle) {
    if !handle.is_null() {
        drop(Box::from_raw(handle));
    }
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_last_error(
    handle: *const PulseSimHandle,
    out_buf: *mut u8,
    cap: usize,
) -> usize {
    let Some(h) = handle.as_ref() else {
        return 0;
    };
    let bytes = h.last_error.as_bytes();
    if out_buf.is_null() || cap == 0 {
        return bytes.len();
    }
    let n = bytes.len().min(cap);
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, n);
    n
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_load_firmware(
    handle: *mut PulseSimHandle,
    fmt_ptr: *const u8,
    fmt_len: usize,
    data_ptr: *const u8,
    data_len: usize,
    base_addr: u32,
) -> i32 {
    let Some(h) = handle.as_mut() else {
        return -1;
    };
    let Some(fmt) = slice_to_str(fmt_ptr, fmt_len) else {
        h.last_error = "Invalid format string".into();
        return -1;
    };
    let data = if data_ptr.is_null() || data_len == 0 {
        &[][..]
    } else {
        slice::from_raw_parts(data_ptr, data_len)
    };
    let image = match FirmwareImage::from_bytes(fmt, data, base_addr) {
        Ok(img) => img,
        Err(e) => {
            h.last_error = e;
            return -1;
        }
    };
    match h.sim.load_firmware(image) {
        Ok(n) => {
            h.uart_tx.clear();
            h.semihost_out.clear();
            h.last_error.clear();
            n.min(i32::MAX as usize) as i32
        }
        Err(e) => {
            h.last_error = format!("{e}");
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_reset(handle: *mut PulseSimHandle) {
    if let Some(h) = handle.as_mut() {
        h.sim.reset();
        h.uart_tx.clear();
        h.semihost_out.clear();
    }
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_set_semihosting(handle: *mut PulseSimHandle, enabled: u8) {
    if let Some(h) = handle.as_mut() {
        h.sim.set_semihosting(enabled != 0);
    }
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_run_cycles(handle: *mut PulseSimHandle, budget: u64) -> i32 {
    let Some(h) = handle.as_mut() else {
        return -1;
    };
    let status = h.sim.run_frame(budget);
    let frame = h.sim.take_frame();
    if let Ok(dec) = decode_wire_v2(&frame) {
        for ev in &dec.events {
            if ev.kind == EventKind::UartTx {
                h.uart_tx.push((ev.value & 0xFF) as u8);
            }
        }
    }
    let semi = h.sim.take_semihost_output();
    if !semi.is_empty() {
        h.semihost_out.extend_from_slice(&semi);
    }
    status as i32
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_pc(handle: *const PulseSimHandle) -> u32 {
    handle.as_ref().map(|h| h.sim.pc()).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_total_cycles(handle: *const PulseSimHandle) -> u64 {
    handle.as_ref().map(|h| h.sim.total_cycles()).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_semihost_exit_code(
    handle: *const PulseSimHandle,
    out_code: *mut i32,
) -> u8 {
    let Some(h) = handle.as_ref() else {
        return 0;
    };
    match h.sim.semihost_exit_code() {
        Some(code) => {
            if !out_code.is_null() {
                *out_code = code;
            }
            1
        }
        None => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_take_uart_tx(
    handle: *mut PulseSimHandle,
    out_buf: *mut u8,
    cap: usize,
) -> usize {
    let Some(h) = handle.as_mut() else {
        return 0;
    };
    drain_into_buf(&mut h.uart_tx, out_buf, cap)
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_take_semihost_out(
    handle: *mut PulseSimHandle,
    out_buf: *mut u8,
    cap: usize,
) -> usize {
    let Some(h) = handle.as_mut() else {
        return 0;
    };
    drain_into_buf(&mut h.semihost_out, out_buf, cap)
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_send_uart_rx(
    handle: *mut PulseSimHandle,
    data_ptr: *const u8,
    data_len: usize,
) -> usize {
    let Some(h) = handle.as_mut() else {
        return 0;
    };
    if data_ptr.is_null() || data_len == 0 {
        return 0;
    }
    let bytes = slice::from_raw_parts(data_ptr, data_len);
    h.sim.uart_rx_bytes(bytes)
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_set_pin(
    handle: *mut PulseSimHandle,
    name_ptr: *const u8,
    name_len: usize,
    level: u8,
    analog_mv: u16,
) -> i32 {
    let Some(h) = handle.as_mut() else {
        return -1;
    };
    let Some(name) = slice_to_str(name_ptr, name_len) else {
        h.last_error = "Invalid pin name".into();
        return -1;
    };
    let arch = h.sim.profile().arch;
    let Some(pin_id) = parse_pin_name(arch, name) else {
        h.last_error = format!("Unknown pin '{name}' for arch {}", arch.as_str());
        return -1;
    };
    h.sim
        .set_pin_input(pin_id, PinLevel::from_raw(level, analog_mv));
    0
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_read_mem(
    handle: *const PulseSimHandle,
    space: u8,
    addr: u32,
    out_buf: *mut u8,
    len: usize,
) -> usize {
    let Some(h) = handle.as_ref() else {
        return 0;
    };
    if out_buf.is_null() || len == 0 {
        return 0;
    }
    let bytes = h.sim.read_memory(space, addr, len as u32);
    let n = bytes.len().min(len);
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, n);
    n
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_load_declarative_plugin(
    handle: *mut PulseSimHandle,
    json_ptr: *const u8,
    json_len: usize,
) -> i32 {
    let Some(h) = handle.as_mut() else {
        return -1;
    };
    let Some(json) = slice_to_str(json_ptr, json_len) else {
        h.last_error = "Invalid plugin JSON string".into();
        return -1;
    };
    match h.sim.load_declarative_plugin(json) {
        Ok(_) => 0,
        Err(e) => {
            h.last_error = e;
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_attach_tft(
    handle: *mut PulseSimHandle,
    ctrl_ptr: *const u8,
    ctrl_len: usize,
) -> i32 {
    let Some(h) = handle.as_mut() else {
        return -1;
    };
    let Some(name) = slice_to_str(ctrl_ptr, ctrl_len) else {
        h.last_error = "Invalid TFT controller name".into();
        return -1;
    };
    let Some(ctrl) = TftController::parse(name) else {
        h.last_error = format!("Unsupported TFT controller '{name}'");
        return -1;
    };
    let cfg = ctrl.default_config();
    let (spi_ch, cs_pin, dc_pin, rst_pin) = match h.sim.profile().arch {
        McuArch::Riscv32 => (2u8, Some(7u8), 2u8, Some(3u8)),
        _ => (1u8, Some(4u8), 3u8, Some(2u8)),
    };
    h.tft_dims = Some((cfg.width, cfg.height));
    h.sim.attach_tft(SpiTftBinding::new(
        spi_ch, cs_pin, dc_pin, rst_pin, None, cfg,
    ));
    0
}

#[no_mangle]
pub unsafe extern "C" fn pulse_sim_screenshot_ppm(
    handle: *mut PulseSimHandle,
    path_ptr: *const u8,
    path_len: usize,
) -> i32 {
    let Some(h) = handle.as_mut() else {
        return -1;
    };
    let Some(path) = slice_to_str(path_ptr, path_len) else {
        h.last_error = "Invalid screenshot path".into();
        return -1;
    };
    let Some((w, h_px)) = h.tft_dims else {
        h.last_error = "No TFT attached".into();
        return -1;
    };
    let Some(fb) = h.sim.tft_render_rgba() else {
        h.last_error = "Failed to render TFT framebuffer".into();
        return -1;
    };
    let expected = (w as usize) * (h_px as usize) * 4;
    if fb.len() < expected {
        h.last_error = "Framebuffer shorter than expected".into();
        return -1;
    }
    let mut out = format!("P6\n{w} {h_px}\n255\n").into_bytes();
    out.reserve((w as usize) * (h_px as usize) * 3);
    for px in fb[..expected].as_chunks::<4>().0 {
        out.extend_from_slice(&px[0..3]);
    }
    match fs::write(path, out) {
        Ok(()) => 0,
        Err(e) => {
            h.last_error = format!("Failed writing PPM: {e}");
            -1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 从文本里提取所有 `pulse_sim_*` 标识符（去重、保持首次出现顺序）
    fn extract_pulse_sim_symbols(text: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let mut rest = text;
        while let Some(idx) = rest.find("pulse_sim_") {
            rest = &rest[idx..];
            let name: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            let name_len = name.chars().count();
            if !out.contains(&name) {
                out.push(name);
            }
            let skip = name_len.max("pulse_sim_".len());
            rest = &rest[skip..];
        }
        out
    }

    /// 守卫：入库的 C 头文件与 Python ctypes 绑定必须覆盖本 crate 导出的全部
    /// `pulse_sim_*` 函数；反向也不允许头文件里声明已删除的符号。
    #[test]
    fn exported_symbols_match_header_and_python_bindings() {
        let src = include_str!("lib.rs");
        let header = include_str!("../include/pulse_ffi.h");
        let python = include_str!("../../../packages/pulse-py/pulse_sim/__init__.py");

        let mut exported = Vec::new();
        let mut rest = src;
        while let Some(idx) = rest.find("pub unsafe extern \"C\" fn ") {
            rest = &rest[idx + "pub unsafe extern \"C\" fn ".len()..];
            let name: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            if name.starts_with("pulse_sim_") {
                exported.push(name);
            }
        }
        assert!(
            exported.len() >= 15,
            "expected >=15 pulse_sim_* exports, found {}",
            exported.len()
        );

        let header_symbols = extract_pulse_sim_symbols(header);
        let missing_header: Vec<&String> = exported
            .iter()
            .filter(|n| !header_symbols.contains(n))
            .collect();
        assert!(
            missing_header.is_empty(),
            "include/pulse_ffi.h is missing {} export(s): {}",
            missing_header.len(),
            missing_header
                .iter()
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );

        let missing_python: Vec<&String> = exported
            .iter()
            .filter(|n| !python.contains(&format!("lib.{n}")))
            .collect();
        assert!(
            missing_python.is_empty(),
            "packages/pulse-py/pulse_sim/__init__.py is missing ctypes binding(s) for: {}",
            missing_python
                .iter()
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );

        let stale_header: Vec<&String> = header_symbols
            .iter()
            .filter(|n| !exported.contains(n))
            .collect();
        assert!(
            stale_header.is_empty(),
            "include/pulse_ffi.h declares non-exported symbol(s): {:?}",
            stale_header
        );
    }

    #[test]
    fn ffi_handle_lifecycle_and_semihost_execution() {
        unsafe {
            let mcu = b"stm32f103c8t6";
            let h = pulse_sim_new(mcu.as_ptr(), mcu.len());
            assert!(!h.is_null());

            // SYS_WRITE0("FFI\0") + SYS_EXIT(0)
            let mut bin = vec![0xFFu8; 0x120];
            bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
            bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
            bin[0x100..0x102].copy_from_slice(&0x4903u16.to_le_bytes());
            bin[0x102..0x104].copy_from_slice(&0x2004u16.to_le_bytes());
            bin[0x104..0x106].copy_from_slice(&0xBEABu16.to_le_bytes());
            bin[0x106..0x108].copy_from_slice(&0x4903u16.to_le_bytes());
            bin[0x108..0x10A].copy_from_slice(&0x2018u16.to_le_bytes());
            bin[0x10A..0x10C].copy_from_slice(&0xBEABu16.to_le_bytes());
            bin[0x110..0x114].copy_from_slice(&0x0800_0118u32.to_le_bytes());
            bin[0x114..0x118].copy_from_slice(&0x20026u32.to_le_bytes());
            bin[0x118..0x11C].copy_from_slice(b"FFI\0");

            let loaded = pulse_sim_load_firmware(
                h,
                b"bin".as_ptr(),
                3,
                bin.as_ptr(),
                bin.len(),
                0x0800_0000,
            );
            assert_eq!(loaded, bin.len() as i32);
            pulse_sim_set_semihosting(h, 1);
            assert_eq!(pulse_sim_run_cycles(h, 100), 4);

            let mut code = -1i32;
            assert_eq!(pulse_sim_semihost_exit_code(h, &mut code), 1);
            assert_eq!(code, 0);

            let mut buf = [0u8; 32];
            let n = pulse_sim_take_semihost_out(h, buf.as_mut_ptr(), buf.len());
            assert_eq!(&buf[..n], b"FFI");

            assert_eq!(pulse_sim_set_pin(h, b"PA0".as_ptr(), 3, 1, 0), 0);
            pulse_sim_free(h);
        }
    }
}
