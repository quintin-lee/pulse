//! Pulse 原生 C-ABI v1 I2C 外设插件示例（零外部依赖）。
//!
//! 编译为动态库：
//! - Linux:   `rustc --crate-type cdylib -O examples/plugins/sample_i2c_sensor.rs -o libsample_i2c_sensor.so`
//! - macOS:   `rustc --crate-type cdylib -O examples/plugins/sample_i2c_sensor.rs -o libsample_i2c_sensor.dylib`
//! - Windows: `rustc --crate-type cdylib -O examples/plugins/sample_i2c_sensor.rs -o sample_i2c_sensor.dll`
//!
//! 运行时加载：
//! `cargo run -p pulse-cli -- run fw.bin --mcu stm32f103c8t6 --plugin ./libsample_i2c_sensor.so:addr=0x68;who=0xA7`

use std::ffi::c_void;

const PULSE_PLUGIN_ABI_VERSION: u32 = 1;
const PULSE_PLUGIN_KIND_I2C: u32 = 2;

#[repr(C)]
pub struct PulseI2cVTable {
    pub abi_version: u32,
    pub create: unsafe extern "C" fn(spec_ptr: *const u8, spec_len: usize) -> *mut c_void,
    pub destroy: unsafe extern "C" fn(instance: *mut c_void),
    pub addr7: unsafe extern "C" fn(instance: *const c_void) -> u8,
    pub reset_protocol: unsafe extern "C" fn(instance: *mut c_void),
    pub begin_write: unsafe extern "C" fn(instance: *mut c_void),
    pub write_byte: unsafe extern "C" fn(instance: *mut c_void, byte: u8),
    pub begin_read: unsafe extern "C" fn(instance: *mut c_void),
    pub read_byte: unsafe extern "C" fn(instance: *mut c_void) -> u8,
    pub set_param: Option<
        unsafe extern "C" fn(
            instance: *mut c_void,
            key_ptr: *const u8,
            key_len: usize,
            value: f64,
        ) -> u8,
    >,
    pub state: Option<
        unsafe extern "C" fn(instance: *const c_void, out_ptr: *mut u8, out_cap: usize) -> usize,
    >,
}

#[repr(C)]
pub struct PulsePluginDescriptor {
    pub abi_version: u32,
    pub plugin_kind: u32,
    pub name_ptr: *const u8,
    pub name_len: usize,
    pub bus_vtable: *const c_void,
    pub i2c_vtable: *const PulseI2cVTable,
}

unsafe impl Sync for PulsePluginDescriptor {}

struct SampleSensor {
    addr7: u8,
    who_am_i: u8,
    value: u8,
    reg_ptr: u8,
    write_idx: u8,
}

fn parse_u8_hex(s: &str) -> Option<u8> {
    let t = s.trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        u8::from_str_radix(hex, 16).ok()
    } else {
        t.parse::<u8>().ok()
    }
}

unsafe extern "C" fn create(spec_ptr: *const u8, spec_len: usize) -> *mut c_void {
    let mut addr7 = 0x68u8;
    let mut who_am_i = 0xA7u8;
    if !spec_ptr.is_null() && spec_len > 0 {
        let bytes = std::slice::from_raw_parts(spec_ptr, spec_len);
        if let Ok(spec) = std::str::from_utf8(bytes) {
            for part in spec.split([';', ',', ' ']) {
                if let Some((k, v)) = part.split_once('=') {
                    if k.eq_ignore_ascii_case("addr") {
                        if let Some(a) = parse_u8_hex(v) {
                            addr7 = a & 0x7F;
                        }
                    } else if k.eq_ignore_ascii_case("who") {
                        if let Some(w) = parse_u8_hex(v) {
                            who_am_i = w;
                        }
                    }
                }
            }
        }
    }
    Box::into_raw(Box::new(SampleSensor {
        addr7,
        who_am_i,
        value: 0x2A,
        reg_ptr: 0,
        write_idx: 0,
    })) as *mut c_void
}

unsafe extern "C" fn destroy(instance: *mut c_void) {
    if !instance.is_null() {
        drop(Box::from_raw(instance as *mut SampleSensor));
    }
}

unsafe extern "C" fn addr7(instance: *const c_void) -> u8 {
    (*(instance as *const SampleSensor)).addr7
}

unsafe extern "C" fn reset_protocol(instance: *mut c_void) {
    let dev = &mut *(instance as *mut SampleSensor);
    dev.reg_ptr = 0;
    dev.write_idx = 0;
}

unsafe extern "C" fn begin_write(instance: *mut c_void) {
    (*(instance as *mut SampleSensor)).write_idx = 0;
}

unsafe extern "C" fn write_byte(instance: *mut c_void, byte: u8) {
    let dev = &mut *(instance as *mut SampleSensor);
    if dev.write_idx == 0 {
        dev.reg_ptr = byte;
    } else if dev.reg_ptr == 0x01 {
        dev.value = byte;
    }
    dev.write_idx = dev.write_idx.wrapping_add(1);
}

unsafe extern "C" fn begin_read(_instance: *mut c_void) {}

unsafe extern "C" fn read_byte(instance: *mut c_void) -> u8 {
    let dev = &mut *(instance as *mut SampleSensor);
    let out = match dev.reg_ptr {
        0x01 => dev.value,
        0x75 => dev.who_am_i,
        _ => 0x00,
    };
    dev.reg_ptr = dev.reg_ptr.wrapping_add(1);
    out
}

unsafe extern "C" fn set_param(
    instance: *mut c_void,
    key_ptr: *const u8,
    key_len: usize,
    value: f64,
) -> u8 {
    let dev = &mut *(instance as *mut SampleSensor);
    if key_ptr.is_null() || key_len == 0 {
        return 0;
    }
    let bytes = std::slice::from_raw_parts(key_ptr, key_len);
    if bytes == b"value" {
        dev.value = (value.round() as i64 & 0xFF) as u8;
        1
    } else {
        0
    }
}

unsafe extern "C" fn state(instance: *const c_void, out_ptr: *mut u8, out_cap: usize) -> usize {
    let dev = &*(instance as *const SampleSensor);
    let text = format!("who=0x{:02X};val=0x{:02X}", dev.who_am_i, dev.value);
    let bytes = text.as_bytes();
    let n = bytes.len().min(out_cap);
    if n > 0 && !out_ptr.is_null() {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_ptr, n);
    }
    n
}

static PLUGIN_NAME: &[u8] = b"sample-i2c-sensor";

static I2C_VTABLE: PulseI2cVTable = PulseI2cVTable {
    abi_version: PULSE_PLUGIN_ABI_VERSION,
    create,
    destroy,
    addr7,
    reset_protocol,
    begin_write,
    write_byte,
    begin_read,
    read_byte,
    set_param: Some(set_param),
    state: Some(state),
};

static DESCRIPTOR: PulsePluginDescriptor = PulsePluginDescriptor {
    abi_version: PULSE_PLUGIN_ABI_VERSION,
    plugin_kind: PULSE_PLUGIN_KIND_I2C,
    name_ptr: PLUGIN_NAME.as_ptr(),
    name_len: PLUGIN_NAME.len(),
    bus_vtable: std::ptr::null(),
    i2c_vtable: &I2C_VTABLE,
};

#[no_mangle]
pub extern "C" fn pulse_peripheral_plugin_v1() -> *const PulsePluginDescriptor {
    &DESCRIPTOR
}
