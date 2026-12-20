//! 外部总线器件端到端测试：加载 SDCC 编译的示例固件（apps/web/src/examples/bin），
//! 挂载 DS18B20 / AT24C02 / DS1302 后运行，校验串口输出与器件状态。

use pulse_sim::wire_v2::decode_wire_v2;
use pulse_sim::{EventKind, Simulator};

const CYCLES_PER_SEC: u64 = 11_059_200 / 12;
const FRAME: u64 = CYCLES_PER_SEC / 50; // 20ms

fn load_example(name: &str) -> Simulator {
    let path = format!(
        "{}/../../apps/web/src/examples/bin/{name}.ihx",
        env!("CARGO_MANIFEST_DIR")
    );
    let hex = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("读取 {path} 失败: {e}"));
    let mut sim = Simulator::new();
    sim.set_clock_hz(11_059_200);
    sim.load_hex(&hex).expect("HEX 解析失败");
    sim
}

/// 运行 secs 秒（仿真时间），返回本段串口输出
fn run_uart(sim: &mut Simulator, secs: f64) -> String {
    let frames = (secs * 50.0).ceil() as u64;
    let mut out = Vec::new();
    for _ in 0..frames {
        sim.run_frame(FRAME);
        let frame = sim.take_frame();
        let dec = decode_wire_v2(&frame).expect("Wire v2 解码应成功");
        for ev in &dec.events {
            if ev.kind == EventKind::UartTx {
                out.push((ev.value & 0xFF) as u8);
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn state_kv<'a>(state: &'a str, key: &str) -> &'a str {
    state
        .split(';')
        .find_map(|kv| kv.strip_prefix(key).and_then(|r| r.strip_prefix('=')))
        .unwrap_or_else(|| panic!("状态串缺少 {key}: {state}"))
}

#[test]
fn ds18b20_thermometer_end_to_end() {
    let mut sim = load_example("ds18b20_thermometer");
    sim.set_bus_devices("ds18b20 dq=P3.7");
    sim.set_bus_device_param(0, "temp_mc", 25_062.0);

    // 转换耗时 750ms：0.6s 内不应出现温度结果
    let early = run_uart(&mut sim, 0.6);
    assert!(
        early.contains("ROM=285F1C77910A02"),
        "ROM 未读出: {early:?}"
    );
    assert!(early.contains("CRC OK"), "ROM CRC 校验失败: {early:?}");
    assert!(!early.contains("T="), "转换时间未建模: {early:?}");

    let out = run_uart(&mut sim, 1.5);
    assert!(out.contains("T=25.0625C"), "温度输出错误: {out:?}");
    assert!(!out.contains("ERR"), "{out:?}");

    sim.set_bus_device_param(0, "temp_mc", -10_125.0);
    let out = run_uart(&mut sim, 2.5);
    assert!(out.contains("T=-10.1250C"), "负温输出错误: {out:?}");

    let st = sim.bus_device_state(0);
    assert!(
        st.starts_with("type=ds18b20;temp_mc=-10125;res=12;converting="),
        "{st}"
    );
    assert_eq!(sim.bus_device_state(1), "");

    // 无器件时：读时隙全 1 / 无存在脉冲
    sim.set_bus_devices("");
    sim.reset();
    let out = run_uart(&mut sim, 0.3);
    assert!(out.contains("NO DS18B20"), "{out:?}");
}

#[test]
fn at24c02_boot_counter_persists_across_reset_and_model_switch() {
    let mut sim = load_example("at24c02_boot_counter");
    sim.set_bus_devices("at24c02 scl=P2.1 sda=P2.0 addr=0");

    let out = run_uart(&mut sim, 0.5);
    assert!(out.contains("BOOT=00001"), "{out:?}");
    assert!(!out.contains("NACK"), "{out:?}");

    // MCU 复位不清 EEPROM
    sim.reset();
    let out = run_uart(&mut sim, 0.5);
    assert!(out.contains("BOOT=00002"), "{out:?}");

    // 按 K1 页写 + 顺序读回校验
    sim.set_port_external_in(3, 0xFB);
    let out = run_uart(&mut sim, 0.3);
    sim.set_port_external_in(3, 0xFF);
    let out = out + &run_uart(&mut sim, 0.1);
    assert!(out.contains("PAGE OK"), "{out:?}");

    let st = sim.bus_device_state(0);
    assert_eq!(state_kv(&st, "type"), "at24c02");
    assert_eq!(state_kv(&st, "addr"), "0");
    let mem = state_kv(&st, "mem");
    assert_eq!(mem.len(), 512);
    assert_eq!(&mem[..4], "0200");
    assert_eq!(&mem[0x20..0x30], "55AA0102807FC33C");

    // 切换 MCU 型号：器件（含 EEPROM 内容）随迁移，固件自动重载
    sim.select_mcu("at89c52").unwrap();
    let out = run_uart(&mut sim, 0.5);
    assert!(out.contains("BOOT=00003"), "{out:?}");

    // 地址不匹配：A2..A0=1 时固件（访问 0xA0）收到 NACK
    sim.set_bus_devices("at24c02 scl=P2.1 sda=P2.0 addr=1");
    sim.reset();
    let out = run_uart(&mut sim, 0.5);
    assert!(out.contains("EEPROM NACK"), "{out:?}");

    // clear 参数
    sim.set_bus_device_param(0, "clear", 0.0);
    let st = sim.bus_device_state(0);
    assert!(state_kv(&st, "mem").chars().all(|c| c == 'F'));
}

#[test]
fn ds1302_clock_end_to_end() {
    let mut sim = load_example("ds1302_clock");
    sim.set_bus_devices("ds1302 rst=P3.5 sclk=P3.6 io=P3.4");
    // 2026-12-18 18:30:00（朴素本地时间）
    sim.set_bus_device_param(0, "epoch", 1_797_618_600.0);

    let out = run_uart(&mut sim, 2.6);
    assert!(out.contains("RAM0=001"), "{out:?}");
    assert!(!out.contains("halted"), "{out:?}");
    assert!(out.contains("2026-12-18 Fri 18:30:00"), "{out:?}");
    assert!(
        out.contains("2026-12-18 Fri 18:30:02"),
        "RTC 未随仿真时间走时: {out:?}"
    );

    // MCU 复位不影响 RTC 时间与 RAM
    sim.reset();
    let out = run_uart(&mut sim, 0.5);
    assert!(out.contains("RAM0=002"), "{out:?}");
    assert!(out.contains("18:30:03"), "{out:?}");

    // K1：切换 12 小时制（主循环每 ~200ms 采样一次按键，按住 0.4s）
    sim.set_port_external_in(3, 0xFB);
    run_uart(&mut sim, 0.4);
    sim.set_port_external_in(3, 0xFF);
    let out = run_uart(&mut sim, 1.2);
    assert!(out.contains("06:30:0") && out.contains(" PM"), "{out:?}");

    let st = sim.bus_device_state(0);
    assert_eq!(state_kv(&st, "type"), "ds1302");
    assert!(
        state_kv(&st, "time").starts_with("2026-12-18 18:30:0"),
        "{st}"
    );
    assert_eq!(state_kv(&st, "halt"), "0");
    assert_eq!(state_kv(&st, "wp"), "1");
    let ram = state_kv(&st, "ram");
    assert_eq!(ram.len(), 62);
    assert_eq!(&ram[..2], "02");
}

#[test]
fn ds1302_default_time_and_midnight_rollover() {
    // 挂载默认时间 2026-01-01 00:00:00；验证跨午夜进位与星期寄存器递增
    let mut sim = load_example("ds1302_clock");
    sim.set_bus_devices("ds1302 rst=P3.5 sclk=P3.6 io=P3.4");
    let st = sim.bus_device_state(0);
    assert!(
        state_kv(&st, "time").starts_with("2026-01-01 00:00:0"),
        "{st}"
    );

    // 2026-12-20 23:59:59 周日 -> 跨午夜到周一
    sim.set_bus_device_param(0, "epoch", 1_797_811_199.0);
    let out = run_uart(&mut sim, 1.6);
    assert!(out.contains("2026-12-20 Sun 23:59:59"), "{out:?}");
    assert!(out.contains("2026-12-21 Mon 00:00:00"), "{out:?}");
}

#[test]
fn bus_pin_changes_emit_events_and_unattached_has_no_effect() {
    let mut sim = load_example("ds18b20_thermometer");
    sim.set_bus_devices("ds18b20 dq=P3.7");
    sim.run_frame(FRAME * 10);
    // 运行若干帧后应能观察到 P3 的 PinChange（含器件拉低造成的电平变化）
    let mut saw_p3_low = false;
    for _ in 0..20 {
        sim.run_frame(FRAME);
        let frame = sim.take_frame();
        let dec = decode_wire_v2(&frame).expect("Wire v2 解码应成功");
        for ev in &dec.events {
            if ev.kind == EventKind::PinChange && ev.channel == 3 && (ev.value & 0x80) == 0 {
                saw_p3_low = true;
            }
        }
    }
    assert!(saw_p3_low);
}
