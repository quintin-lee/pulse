use pulse_sim::Simulator;

const STM32F1_I2C1_CR1: u32 = 0x4000_5400;
const STM32F1_I2C1_DR: u32 = 0x4000_5410;

fn install_stm32_mmio_stub(sim: &mut Simulator) {
    // Load tiny Thumb-1 stub at SRAM 0x2000_0000: `STR r0, [r1]; B .`
    let stub = [0x08u8, 0x60, 0xFE, 0xE7];
    let _ = sim.load_firmware(pulse_sim::FirmwareImage::RawBin {
        data: &stub,
        base_addr: 0x2000_0000,
    });
}

fn stm32_mmio_write32(sim: &mut Simulator, addr: u32, val: u32) {
    sim.write_register_or_mem(0, 0, val);
    sim.write_register_or_mem(0, 1, addr);
    sim.write_register_or_mem(3, 0, 0x2000_0000);
    sim.step();
}

fn stm32_i2c1_read_reg(sim: &mut Simulator, addr7: u8, reg: u8) -> u8 {
    // START -> addr(W) -> reg -> RESTART -> addr(R) -> read DR -> STOP
    stm32_mmio_write32(sim, STM32F1_I2C1_CR1, 1 << 8);
    stm32_mmio_write32(sim, STM32F1_I2C1_DR, (addr7 as u32) << 1);
    stm32_mmio_write32(sim, STM32F1_I2C1_DR, reg as u32);
    stm32_mmio_write32(sim, STM32F1_I2C1_CR1, 1 << 8);
    stm32_mmio_write32(sim, STM32F1_I2C1_DR, ((addr7 as u32) << 1) | 1);
    let val = sim.read_memory(2, STM32F1_I2C1_DR, 1)[0];
    stm32_mmio_write32(sim, STM32F1_I2C1_CR1, 1 << 9);
    val
}

fn stm32_i2c1_write_reg(sim: &mut Simulator, addr7: u8, reg: u8, val: u8) {
    stm32_mmio_write32(sim, STM32F1_I2C1_CR1, 1 << 8);
    stm32_mmio_write32(sim, STM32F1_I2C1_DR, (addr7 as u32) << 1);
    stm32_mmio_write32(sim, STM32F1_I2C1_DR, reg as u32);
    stm32_mmio_write32(sim, STM32F1_I2C1_DR, val as u32);
    stm32_mmio_write32(sim, STM32F1_I2C1_CR1, 1 << 9);
}

#[test]
fn declarative_i2c_plugin_works_on_stm32_and_survives_reset() {
    let mut sim = Simulator::new();
    sim.select_mcu("stm32f103c8t6").unwrap();
    install_stm32_mmio_stub(&mut sim);

    let manifest = r#"{
        "kind": "i2c",
        "name": "bme280",
        "addr": "0x76",
        "mode": "regmap",
        "regs": { "0xD0": "0x60", "0xFA": "0x80" },
        "ro": ["0xD0"]
    }"#;
    let summary = sim.load_declarative_plugin(manifest).unwrap();
    assert!(summary.contains("\"id\":\"bme280\""));
    assert!(summary.contains("addr=0x76"));
    assert!(sim.list_loaded_plugins_json().contains("bme280"));

    // Read RO chip ID 0xD0 -> 0x60
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x76, 0xD0), 0x60);
    // Attempt write to RO 0xD0 is ignored
    stm32_i2c1_write_reg(&mut sim, 0x76, 0xD0, 0xEE);
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x76, 0xD0), 0x60);
    // Write & read RW register 0xF4
    stm32_i2c1_write_reg(&mut sim, 0x76, 0xF4, 0x27);
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x76, 0xF4), 0x27);

    // Dynamic param update
    sim.set_bus_device_param(0, "bme280.reg:FA", 0x99 as f64);
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x76, 0xFA), 0x99);

    // Plugin survives MCU reset (re-install SRAM Thumb-1 helper since reset clears SRAM)
    sim.reset();
    install_stm32_mmio_stub(&mut sim);
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x76, 0xD0), 0x60);
    assert!(sim.bus_device_state(0).contains("bme280@0x76"));

    // Clear unloads plugin cleanly
    sim.clear_plugins();
    assert_eq!(sim.list_loaded_plugins_json(), "[]");
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x76, 0xD0), 0xFF);
}

#[test]
fn declarative_i2c_plugin_attaches_on_esp32c3() {
    let mut sim = Simulator::new();
    sim.select_mcu("esp32c3").unwrap();
    let manifest = r#"{
        "kind": "i2c",
        "name": "sht30",
        "addr": "0x44",
        "regs": { "0x00": "0x55" }
    }"#;
    sim.load_declarative_plugin(manifest).unwrap();
    assert!(sim.list_loaded_plugins_json().contains("sht30"));
    assert!(sim.bus_device_state(0).contains("sht30@0x44"));
    sim.set_bus_devices("i2c-plugin name=bh1750 addr=0x23 regs=00:11");
    assert!(sim.list_loaded_plugins_json().contains("bh1750"));
}

#[test]
fn declarative_pin_plugin_inverts_8051_pin_level() {
    let mut sim = Simulator::new();
    sim.select_mcu("stc89c52rc").unwrap();
    let manifest = r#"{
        "kind": "pin",
        "name": "inv_gate",
        "pins": { "p0": "P3.2", "p1": "P3.3" },
        "rule": "invert"
    }"#;
    sim.load_declarative_plugin(manifest).unwrap();
    assert!(sim.list_loaded_plugins_json().contains("inv_gate"));

    // P3 latch = 0xFF -> p0 (P3.2) high => plugin pulls p1 (P3.3) low
    sim.write_register_or_mem(1, 0xB0, 0xFF);
    let st_high = sim.bus_device_state(0);
    assert!(
        st_high.contains("pull=0x2"),
        "unexpected state when P3.2=1: {st_high}"
    );

    // Verify P3.3 reads low in Wire v2 snapshot
    let frame_high = sim.take_frame();
    let decoded_high = pulse_sim::wire_v2::decode_wire_v2(&frame_high).unwrap();
    let pins_high = decoded_high
        .tlvs
        .iter()
        .find(|t| t.raw_type == pulse_sim::wire_v2::TlvType::CoreRegsMcs51 as u8)
        .unwrap()
        .payload;
    assert_eq!(
        pins_high[3] & (1 << 3),
        0,
        "P3.3 should be pulled low when P3.2=1"
    );

    // P3.2 = 0, P3.3 = 1 => p0 low => plugin releases p1 high
    sim.write_register_or_mem(1, 0xB0, 0xFB);
    let st_low = sim.bus_device_state(0);
    assert!(
        st_low.contains("pull=0x0"),
        "unexpected state when P3.2=0: {st_low}"
    );
    let frame_low = sim.take_frame();
    let decoded_low = pulse_sim::wire_v2::decode_wire_v2(&frame_low).unwrap();
    let pins_low = decoded_low
        .tlvs
        .iter()
        .find(|t| t.raw_type == pulse_sim::wire_v2::TlvType::CoreRegsMcs51 as u8)
        .unwrap()
        .payload;
    assert_ne!(
        pins_low[3] & (1 << 3),
        0,
        "P3.3 should be released high when P3.2=0"
    );

    sim.clear_plugins();
    assert_eq!(sim.list_loaded_plugins_json(), "[]");
}

#[cfg(all(unix, not(target_arch = "wasm32")))]
#[test]
fn native_cdylib_i2c_plugin_loads_runs_and_unloads_safely() {
    use std::fs;
    use std::process::Command;

    let tmp_dir =
        std::env::temp_dir().join(format!("pulse_native_plugin_test_{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp_dir);
    fs::create_dir_all(&tmp_dir).unwrap();

    let src_path = tmp_dir.join("dummy_i2c_plugin.rs");
    let ext = if cfg!(target_os = "macos") {
        "dylib"
    } else {
        "so"
    };
    let lib_path = tmp_dir.join(format!("libdummy_i2c_plugin.{ext}"));

    let plugin_src = include_str!("../../../examples/plugins/sample_i2c_sensor.rs");
    fs::write(&src_path, plugin_src).unwrap();

    let status = Command::new("rustc")
        .args(["--crate-type", "cdylib", "-O"])
        .arg(&src_path)
        .arg("-o")
        .arg(&lib_path)
        .status()
        .expect("rustc must be available to compile test cdylib");
    assert!(status.success(), "failed compiling sample_i2c_sensor.rs");

    let mut sim = Simulator::new();
    sim.select_mcu("stm32f103c8t6").unwrap();
    install_stm32_mmio_stub(&mut sim);

    let info = sim
        .load_native_plugin(lib_path.to_str().unwrap(), "addr=0x68;who=0xA7")
        .unwrap();
    assert!(info.contains("\"transport\":\"native\""));
    assert!(info.contains("addr=0x68"));

    // WHO_AM_I register 0x75 returns configured 0xA7
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x68, 0x75), 0xA7);
    // Initial sample value register 0x01 returns 0x2A
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x68, 0x01), 0x2A);

    // Dynamic param update propagates into native .so instance
    sim.set_bus_device_param(0, "value", 0x5E as f64);
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x68, 0x01), 0x5E);
    assert!(sim.bus_device_state(0).contains("val=0x5E"));

    // Cleanly destroys plugin instance before dlclose
    sim.clear_plugins();
    assert_eq!(sim.list_loaded_plugins_json(), "[]");
    assert_eq!(stm32_i2c1_read_reg(&mut sim, 0x68, 0x75), 0xFF);

    let _ = fs::remove_dir_all(&tmp_dir);
}
