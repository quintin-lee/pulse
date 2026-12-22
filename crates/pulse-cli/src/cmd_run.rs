use std::cmp;
use std::fs;
use std::path::{Path, PathBuf};
use std::process;

use pulse_sim::display::{SpiTftBinding, TftController};
use pulse_sim::memory::{
    ACC, B, DPH, DPL, IE, IP, IPH, PCON, PSW, SP, WDT_CONTR_STC12, WDT_CONTR_STC89,
};
use pulse_sim::rtt::RttMonitor;
use pulse_sim::wire_v2::{decode_wire_v2, TlvType};
use pulse_sim::{EventKind, McuArch, McuProfile, Simulator};

use crate::can_bridge::{parse_can_udp_spec, CanBridgeNode};
use crate::eth_bridge::{parse_eth_udp_spec, EthUdpBridge};
use crate::sd_storage::FileBlockStorage;
use crate::uart_bridge::UartBridge;
use crate::vcd::VcdRecorder;
use crate::{
    compile_with_sdcc, load_cli_plugin_arg, load_firmware_into_sim, parse_hex_u32,
    resolve_profile_or_exit,
};

pub(crate) fn is_halt_spin_loop(sim: &Simulator, arch: McuArch) -> bool {
    let pc = sim.pc();
    match arch {
        McuArch::Mcs51 => pc <= 0xFFFE && sim.read_memory(0, pc, 2).as_slice() == [0x80, 0xFE],
        McuArch::ArmCortexM => sim.read_memory(2, pc & !1, 2).as_slice() == [0xFE, 0xE7],
        McuArch::Riscv32 => {
            let ins = sim.read_memory(2, pc, 4);
            (ins.len() >= 2 && ins[0..2] == [0x01, 0xA0])
                || (ins.len() >= 4 && ins[0..4] == [0x6F, 0x00, 0x00, 0x00])
        }
        _ => false,
    }
}

fn format_mcs51_final_state(payload: &[u8], pc: u32, profile: &McuProfile) -> Vec<String> {
    let mut lines = Vec::new();
    if payload.len() < 4 + 4 + 256 + 128 {
        lines.push(format!("PC={pc:04X}"));
        return lines;
    }
    let pins = &payload[0..4];
    let latches = &payload[4..8];
    let sfr = &payload[264..392];

    let psw = sfr[(PSW - 0x80) as usize];
    let cy = (psw & 0x80) != 0;
    let ac = (psw & 0x40) != 0;
    let ov = (psw & 0x04) != 0;
    let par = (psw & 0x01) != 0;
    lines.push(format!(
        "PC={:04X}  CY={} AC={} OV={} P={}  A={:02X}  B={:02X}",
        pc,
        cy as u8,
        ac as u8,
        ov as u8,
        par as u8,
        sfr[(ACC - 0x80) as usize],
        sfr[(B - 0x80) as usize]
    ));
    let dptr = ((sfr[(DPH - 0x80) as usize] as u16) << 8) | (sfr[(DPL - 0x80) as usize] as u16);
    lines.push(format!(
        "SP={:02X}  DPL={:02X}  DPH={:02X}  DPTR={:04X}",
        sfr[(SP - 0x80) as usize],
        sfr[(DPL - 0x80) as usize],
        sfr[(DPH - 0x80) as usize],
        dptr
    ));
    lines.push(format!(
        "IE={:02X}  IP={:02X}  PCON={:02X}",
        sfr[(IE - 0x80) as usize],
        sfr[(IP - 0x80) as usize],
        sfr[(PCON - 0x80) as usize]
    ));
    let mcs = profile.features.mcs51_or_default();
    if mcs.has_auxr {
        lines.push(format!("IPH={:02X}", sfr[(IPH - 0x80) as usize]));
    }
    if mcs.has_wdt {
        let wdt_addr = if mcs.has_1t_timers {
            WDT_CONTR_STC12
        } else {
            WDT_CONTR_STC89
        };
        lines.push(format!(
            "WDT_CONTR={:02X} (@ {wdt_addr:#04X})",
            sfr[(wdt_addr - 0x80) as usize]
        ));
    }

    lines.push(String::new());
    lines.push("=== Port Levels ===".into());
    for p in 0..4u8 {
        lines.push(format!(
            "P{p}={:02X}  latch={:02X}  (SFR @ {:#04X})",
            pins[p as usize],
            latches[p as usize],
            0x80 + p * 0x10
        ));
    }
    lines
}

struct TftPinsOverride {
    spi: u8,
    dc: u8,
    cs: Option<u8>,
    rst: Option<u8>,
    bl: Option<u8>,
}

fn parse_tft_pins_override(raw: &str) -> Result<TftPinsOverride, String> {
    let parts: Vec<&str> = raw.split(':').collect();
    if parts.len() < 2 || parts.len() > 5 {
        return Err(format!(
            "Invalid --tft-pins '{raw}' (expected SPI:DC[:CS[:RST[:BL]]])"
        ));
    }
    let parse_u8 = |s: &str, name: &str| {
        s.trim()
            .parse::<u8>()
            .map_err(|_| format!("Invalid {name} pin in --tft-pins: {s}"))
    };
    let parse_opt = |idx: usize, name: &str| -> Result<Option<u8>, String> {
        match parts.get(idx).map(|s| s.trim()) {
            None | Some("") | Some("-") | Some("-1") => Ok(None),
            Some(s) => Ok(Some(parse_u8(s, name)?)),
        }
    };
    Ok(TftPinsOverride {
        spi: parse_u8(parts[0], "SPI")?,
        dc: parse_u8(parts[1], "DC")?,
        cs: parse_opt(2, "CS")?,
        rst: parse_opt(3, "RST")?,
        bl: parse_opt(4, "BL")?,
    })
}

fn build_cli_tft_binding(
    spec: &str,
    arch: McuArch,
    pins_override: Option<&str>,
) -> Result<SpiTftBinding, String> {
    let ctrl = TftController::parse(spec).ok_or_else(|| {
        format!("Unknown TFT controller '{spec}' (expected st7789|ili9341|st7735|gc9a01)")
    })?;
    let cfg = ctrl.default_config();
    let binding = if let Some(raw) = pins_override {
        let p = parse_tft_pins_override(raw)?;
        SpiTftBinding::new(p.spi, p.cs, p.dc, p.rst, p.bl, cfg)
    } else {
        match (arch, ctrl) {
            (McuArch::Riscv32, TftController::Gc9a01) => {
                SpiTftBinding::new(2, Some(10), 2, Some(3), Some(1), cfg)
            }
            (McuArch::Riscv32, _) => SpiTftBinding::new(2, Some(7), 2, Some(3), Some(10), cfg),
            _ => SpiTftBinding::new(1, Some(4), 3, Some(2), Some(1), cfg),
        }
    };
    Ok(binding)
}

fn write_ppm_rgb(
    path: &std::path::Path,
    width: u16,
    height: u16,
    rgba: &[u8],
) -> Result<(), String> {
    let mut out = Vec::with_capacity(32 + (width as usize) * (height as usize) * 3);
    out.extend_from_slice(format!("P6\n{width} {height}\n255\n").as_bytes());
    for px in rgba.as_chunks::<4>().0 {
        out.push(px[0]);
        out.push(px[1]);
        out.push(px[2]);
    }
    std::fs::write(path, out).map_err(|e| format!("Failed to write {}: {e}", path.display()))
}

pub(crate) fn format_frame_state(frame: &[u8], profile: &McuProfile) -> Option<Vec<String>> {
    let dec = decode_wire_v2(frame).ok()?;
    let mut lines = Vec::new();
    let read_u32 = |buf: &[u8], off: usize| -> u32 {
        u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
    };
    let mut gpio_payload: Option<&[u8]> = None;
    for tlv in &dec.tlvs {
        match TlvType::from_u8(tlv.raw_type) {
            Some(TlvType::CoreRegsMcs51) => {
                lines.extend(format_mcs51_final_state(
                    tlv.payload,
                    dec.header.pc,
                    profile,
                ));
            }
            Some(TlvType::CoreRegsArmCm) if tlv.payload.len() >= 80 => {
                let sp = read_u32(tlv.payload, 13 * 4);
                let lr = read_u32(tlv.payload, 14 * 4);
                let pc = read_u32(tlv.payload, 15 * 4);
                let xpsr = read_u32(tlv.payload, 64);
                let msp = read_u32(tlv.payload, 68);
                let psp = read_u32(tlv.payload, 72);
                let primask = read_u32(tlv.payload, 76);
                let extra = if tlv.payload.len() >= 92 {
                    format!(
                        "  BASEPRI={:02X}  FAULTMASK={}  CONTROL={:X}",
                        read_u32(tlv.payload, 80) & 0xFF,
                        read_u32(tlv.payload, 84) & 1,
                        read_u32(tlv.payload, 88) & 7
                    )
                } else {
                    String::new()
                };
                lines.push(format!(
                    "PC={pc:08X}  SP={sp:08X}  LR={lr:08X}  xPSR={xpsr:08X}  MSP={msp:08X}  PSP={psp:08X}  PRIMASK={primask}{extra}"
                ));
                for row in 0..3 {
                    let base = row * 4;
                    lines.push(format!(
                        "R{:<2}={:08X}  R{:<2}={:08X}  R{:<2}={:08X}  R{:<2}={:08X}",
                        base,
                        read_u32(tlv.payload, base * 4),
                        base + 1,
                        read_u32(tlv.payload, (base + 1) * 4),
                        base + 2,
                        read_u32(tlv.payload, (base + 2) * 4),
                        base + 3,
                        read_u32(tlv.payload, (base + 3) * 4),
                    ));
                }
                lines.push(format!("R12={:08X}", read_u32(tlv.payload, 12 * 4)));
            }
            Some(TlvType::FpuRegsArmCm) if tlv.payload.len() >= 136 => {
                let fpscr = read_u32(tlv.payload, 128);
                let fpccr = read_u32(tlv.payload, 132);
                let active_s: Vec<(usize, u32)> = (0..32)
                    .filter_map(|i| {
                        let bits = read_u32(tlv.payload, i * 4);
                        (bits != 0).then_some((i, bits))
                    })
                    .collect();
                if fpscr != 0 || (fpccr & 1) != 0 || !active_s.is_empty() {
                    let lspact_tag = if (fpccr & 1) != 0 { " [LSPACT]" } else { "" };
                    lines.push(format!(
                        "FPU: FPSCR={fpscr:08X}  FPCCR={fpccr:08X}{lspact_tag}"
                    ));
                    for chunk in active_s.chunks(4) {
                        let row: Vec<String> = chunk
                            .iter()
                            .map(|&(i, bits)| {
                                format!("S{:<2}={:.6} ({bits:08X})", i, f32::from_bits(bits))
                            })
                            .collect();
                        lines.push(row.join("  "));
                    }
                }
            }
            Some(TlvType::CoreRegsRiscv32) if tlv.payload.len() >= 144 => {
                let pc = read_u32(tlv.payload, 128);
                let mstatus = read_u32(tlv.payload, 132);
                let mcause = read_u32(tlv.payload, 136);
                let mepc = read_u32(tlv.payload, 140);
                lines.push(format!(
                    "PC={pc:08X}  mstatus={mstatus:08X}  mcause={mcause:08X}  mepc={mepc:08X}"
                ));
                lines.push(format!(
                    "ra={:08X}  sp={:08X}  gp={:08X}  tp={:08X}",
                    read_u32(tlv.payload, 4),
                    read_u32(tlv.payload, 8),
                    read_u32(tlv.payload, 12),
                    read_u32(tlv.payload, 16)
                ));
                lines.push(format!(
                    "a0={:08X}  a1={:08X}  a2={:08X}  a3={:08X}  a4={:08X}  a5={:08X}  a6={:08X}  a7={:08X}",
                    read_u32(tlv.payload, 10 * 4),
                    read_u32(tlv.payload, 11 * 4),
                    read_u32(tlv.payload, 12 * 4),
                    read_u32(tlv.payload, 13 * 4),
                    read_u32(tlv.payload, 14 * 4),
                    read_u32(tlv.payload, 15 * 4),
                    read_u32(tlv.payload, 16 * 4),
                    read_u32(tlv.payload, 17 * 4),
                ));
                lines.push(format!(
                    "t0={:08X}  t1={:08X}  t2={:08X}  t3={:08X}  t4={:08X}  t5={:08X}  t6={:08X}",
                    read_u32(tlv.payload, 5 * 4),
                    read_u32(tlv.payload, 6 * 4),
                    read_u32(tlv.payload, 7 * 4),
                    read_u32(tlv.payload, 28 * 4),
                    read_u32(tlv.payload, 29 * 4),
                    read_u32(tlv.payload, 30 * 4),
                    read_u32(tlv.payload, 31 * 4),
                ));
                lines.push(format!(
                    "s0={:08X}  s1={:08X}  s2={:08X}  s3={:08X}  s4={:08X}  s5={:08X}",
                    read_u32(tlv.payload, 8 * 4),
                    read_u32(tlv.payload, 9 * 4),
                    read_u32(tlv.payload, 18 * 4),
                    read_u32(tlv.payload, 19 * 4),
                    read_u32(tlv.payload, 20 * 4),
                    read_u32(tlv.payload, 21 * 4),
                ));
                lines.push(format!(
                    "s6={:08X}  s7={:08X}  s8={:08X}  s9={:08X}  s10={:08X} s11={:08X}",
                    read_u32(tlv.payload, 22 * 4),
                    read_u32(tlv.payload, 23 * 4),
                    read_u32(tlv.payload, 24 * 4),
                    read_u32(tlv.payload, 25 * 4),
                    read_u32(tlv.payload, 26 * 4),
                    read_u32(tlv.payload, 27 * 4),
                ));
            }
            Some(TlvType::GpioSnapshot) if tlv.payload.len() >= 4 => {
                gpio_payload = Some(tlv.payload);
            }
            _ => {}
        }
    }

    if let Some(gp) = gpio_payload {
        if profile.arch != McuArch::Mcs51 {
            let pin_count = u16::from_le_bytes([gp[0], gp[1]]) as usize;
            let bank_bytes = pin_count.div_ceil(8);
            if gp.len() >= 4 + bank_bytes * 2 {
                lines.push(String::new());
                lines.push(format!("=== GPIO Levels ({pin_count} pins) ==="));
                let levels = &gp[4..4 + bank_bytes];
                let dirs = &gp[4 + bank_bytes..4 + bank_bytes * 2];
                for bank in 0..bank_bytes {
                    lines.push(format!(
                        "BANK{bank}: levels=0x{:02X}  dirs=0x{:02X}",
                        levels[bank], dirs[bank]
                    ));
                }
            }
        }
    }
    Some(lines)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OutputFormat {
    Text,
    Json,
    Junit,
}

#[derive(Debug, Clone)]
pub(crate) struct RunConfig {
    pub firmware: String,
    pub mcu_id: Option<String>,
    pub max_cycles: u64,
    pub max_ms: Option<f64>,
    pub uart_rx: Option<String>,
    pub uart_tcp: Option<String>,
    pub uart_pty: bool,
    pub can_if: Option<String>,
    pub can_udp: Option<String>,
    pub eth_lan: bool,
    pub eth_udp: Option<String>,
    pub sd_image: Option<PathBuf>,
    pub usb_host: Option<String>,
    pub camera_bars: Option<(u16, u16)>,
    pub camera_ppm: Option<PathBuf>,
    pub camera_sensor: Option<String>,
    pub vcd_path: Option<PathBuf>,
    pub vcd_pins: Option<Vec<String>>,
    pub base_addr: Option<u32>,
    pub tft_spec: Option<String>,
    pub tft_pins: Option<String>,
    pub screenshot_path: Option<PathBuf>,
    pub expect_screenshot: Option<PathBuf>,
    pub screenshot_tolerance: u8,
    pub plugins: Vec<String>,
    pub semihosting: bool,
    pub rtt: bool,
    pub expect_uart: Vec<String>,
    pub expect_semihost: Vec<String>,
    pub fail_on_fault: bool,
    pub exit_on_timeout: Option<i32>,
    pub format: OutputFormat,
}

impl Default for RunConfig {
    fn default() -> Self {
        Self {
            firmware: String::new(),
            mcu_id: None,
            max_cycles: 10_000_000,
            max_ms: None,
            uart_rx: None,
            uart_tcp: None,
            uart_pty: false,
            can_if: None,
            can_udp: None,
            eth_lan: false,
            eth_udp: None,
            sd_image: None,
            usb_host: None,
            camera_bars: None,
            camera_ppm: None,
            camera_sensor: None,
            vcd_path: None,
            vcd_pins: None,
            base_addr: None,
            tft_spec: None,
            tft_pins: None,
            screenshot_path: None,
            expect_screenshot: None,
            screenshot_tolerance: 0,
            plugins: Vec::new(),
            semihosting: false,
            rtt: false,
            expect_uart: Vec::new(),
            expect_semihost: Vec::new(),
            fail_on_fault: false,
            exit_on_timeout: None,
            format: OutputFormat::Text,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct AssertionResult {
    pub name: String,
    pub passed: bool,
    pub message: String,
}

#[derive(Debug, Clone)]
pub(crate) struct RunReport {
    pub mcu_name: String,
    pub mcu_id: String,
    pub clock_mode: String,
    pub loaded_bytes: usize,
    pub cycles: u64,
    pub elapsed_sim_ms: f64,
    pub elapsed_wall_ms: u128,
    pub exit_reason: String,
    pub exit_code: i32,
    pub tx_bytes: Vec<u8>,
    pub semihost_bytes: Vec<u8>,
    pub rtt_bytes: Vec<u8>,
    pub pin_changes: usize,
    pub i2c_events: usize,
    pub spi_events: usize,
    pub pwm_events: usize,
    pub fault_events: usize,
    pub final_pc: u32,
    pub last_frame: Vec<u8>,
    pub loaded_plugins: Vec<String>,
    pub screenshot_saved: Option<(PathBuf, u16, u16, usize)>,
    pub assertions: Vec<AssertionResult>,
}

pub(crate) fn parse_run_args(args: &[String]) -> Result<RunConfig, String> {
    let mut cfg = RunConfig::default();
    let mut firmware: Option<String> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mcu" => {
                i += 1;
                cfg.mcu_id = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --mcu".to_string())?
                        .clone(),
                );
            }
            "--max-cycles" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --max-cycles".to_string())?;
                cfg.max_cycles = raw
                    .parse::<u64>()
                    .map_err(|_| format!("Invalid --max-cycles: {raw}"))?;
            }
            "--max-ms" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --max-ms".to_string())?;
                let ms: f64 = raw
                    .parse::<f64>()
                    .map_err(|_| format!("Invalid --max-ms: {raw}"))?;
                if !ms.is_finite() || ms < 0.0 {
                    return Err(format!("Invalid --max-ms: {raw}"));
                }
                cfg.max_ms = Some(ms);
            }
            "--uart-rx" => {
                i += 1;
                cfg.uart_rx = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --uart-rx".to_string())?
                        .clone(),
                );
            }
            "--uart-tcp" => {
                i += 1;
                cfg.uart_tcp = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --uart-tcp".to_string())?
                        .clone(),
                );
            }
            "--uart-pty" => {
                cfg.uart_pty = true;
            }
            "--can-if" => {
                i += 1;
                cfg.can_if = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --can-if".to_string())?
                        .clone(),
                );
            }
            "--can-udp" => {
                i += 1;
                cfg.can_udp = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --can-udp".to_string())?
                        .clone(),
                );
            }
            "--eth-lan" => {
                cfg.eth_lan = true;
            }
            "--eth-udp" => {
                i += 1;
                cfg.eth_udp = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --eth-udp".to_string())?
                        .clone(),
                );
            }
            "--sd-image" => {
                i += 1;
                cfg.sd_image = Some(PathBuf::from(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --sd-image".to_string())?,
                ));
            }
            "--usb-host" => {
                i += 1;
                cfg.usb_host = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --usb-host".to_string())?
                        .clone(),
                );
            }
            "--camera-bars" => {
                let dims = args
                    .get(i + 1)
                    .and_then(|raw| parse_camera_dims(raw))
                    .inspect(|_| {
                        i += 1;
                    })
                    .unwrap_or((160, 120));
                cfg.camera_bars = Some(dims);
            }
            "--camera-ppm" => {
                i += 1;
                cfg.camera_ppm =
                    Some(PathBuf::from(args.get(i).ok_or_else(|| {
                        "Missing value for --camera-ppm".to_string()
                    })?));
            }
            "--camera-sensor" => {
                i += 1;
                cfg.camera_sensor = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --camera-sensor".to_string())?
                        .clone(),
                );
            }
            "--vcd" => {
                i += 1;
                cfg.vcd_path = Some(PathBuf::from(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --vcd".to_string())?,
                ));
            }
            "--vcd-pins" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --vcd-pins".to_string())?;
                cfg.vcd_pins = Some(raw.split(',').map(|s| s.trim().to_string()).collect());
            }
            "--base-addr" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --base-addr".to_string())?;
                cfg.base_addr = Some(parse_hex_u32(raw)?);
            }
            "--tft" => {
                i += 1;
                cfg.tft_spec = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --tft".to_string())?
                        .clone(),
                );
            }
            "--tft-pins" => {
                i += 1;
                cfg.tft_pins = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --tft-pins".to_string())?
                        .clone(),
                );
            }
            "--screenshot" => {
                i += 1;
                cfg.screenshot_path =
                    Some(PathBuf::from(args.get(i).ok_or_else(|| {
                        "Missing value for --screenshot".to_string()
                    })?));
            }
            "--expect-screenshot" => {
                i += 1;
                cfg.expect_screenshot =
                    Some(PathBuf::from(args.get(i).ok_or_else(|| {
                        "Missing value for --expect-screenshot".to_string()
                    })?));
            }
            "--screenshot-tolerance" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --screenshot-tolerance".to_string())?;
                cfg.screenshot_tolerance = raw
                    .parse::<u8>()
                    .map_err(|_| format!("Invalid --screenshot-tolerance: {raw}"))?;
            }
            "--plugin" => {
                i += 1;
                cfg.plugins.push(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --plugin".to_string())?
                        .clone(),
                );
            }
            "--semihosting" => {
                cfg.semihosting = true;
            }
            "--rtt" => {
                cfg.rtt = true;
            }
            "--expect-uart" => {
                i += 1;
                cfg.expect_uart.push(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --expect-uart".to_string())?
                        .clone(),
                );
            }
            "--expect-semihost" => {
                i += 1;
                cfg.expect_semihost.push(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --expect-semihost".to_string())?
                        .clone(),
                );
            }
            "--fail-on-fault" => {
                cfg.fail_on_fault = true;
            }
            "--exit-on-timeout" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --exit-on-timeout".to_string())?;
                cfg.exit_on_timeout = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Invalid --exit-on-timeout: {raw}"))?,
                );
            }
            "--format" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --format".to_string())?;
                cfg.format = match raw.to_ascii_lowercase().as_str() {
                    "text" => OutputFormat::Text,
                    "json" => OutputFormat::Json,
                    "junit" => OutputFormat::Junit,
                    _ => {
                        return Err(format!(
                            "Invalid --format: {raw} (expected text|json|junit)"
                        ))
                    }
                };
            }
            s if s.starts_with('-') => {
                return Err(format!("Unknown flag: {s}"));
            }
            s => {
                if firmware.is_none() {
                    firmware = Some(s.to_string());
                } else {
                    return Err(format!("Unexpected argument: {s}"));
                }
            }
        }
        i += 1;
    }

    cfg.firmware = firmware.ok_or_else(|| {
        "Usage: pulse-cli run <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--max-cycles N] [--max-ms MS] [--uart-rx \"...\"] [--uart-tcp HOST:PORT] [--uart-pty] [--can-if IFACE] [--can-udp BIND[,PEER]] [--eth-lan] [--eth-udp BIND[,PEER]] [--sd-image PATH] [--usb-host cdc|hid|msc] [--camera-bars [WxH]] [--camera-ppm PATH] [--camera-sensor ov2640|ov7670] [--vcd OUT.vcd] [--vcd-pins P1,P2,...] [--base-addr HEX] [--tft CTRL] [--tft-pins SPI:DC[:CS[:RST[:BL]]]] [--screenshot OUT.ppm] [--expect-screenshot GOLDEN.ppm] [--screenshot-tolerance N] [--plugin PATH[:SPEC]] [--semihosting] [--rtt] [--expect-uart STR] [--expect-semihost STR] [--fail-on-fault] [--exit-on-timeout CODE] [--format text|json|junit]".to_string()
    })?;

    Ok(cfg)
}

fn parse_camera_dims(raw: &str) -> Option<(u16, u16)> {
    let (w_str, h_str) = raw.split_once('x').or_else(|| raw.split_once('X'))?;
    let w = w_str.parse::<u16>().ok()?;
    let h = h_str.parse::<u16>().ok()?;
    if (1..=2048).contains(&w) && (1..=2048).contains(&h) {
        Some((w, h))
    } else {
        None
    }
}

fn parse_ppm_p6(bytes: &[u8]) -> Result<(u16, u16, Vec<u8>), String> {
    let mut pos = 0usize;
    let mut tokens: Vec<&str> = Vec::with_capacity(4);
    while tokens.len() < 4 {
        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos < bytes.len() && bytes[pos] == b'#' {
            while pos < bytes.len() && bytes[pos] != b'\n' {
                pos += 1;
            }
            continue;
        }
        if pos >= bytes.len() {
            return Err("Invalid PPM header: unexpected EOF".into());
        }
        let start = pos;
        while pos < bytes.len() && !bytes[pos].is_ascii_whitespace() && bytes[pos] != b'#' {
            pos += 1;
        }
        let tok = std::str::from_utf8(&bytes[start..pos])
            .map_err(|_| "Invalid PPM header: non-UTF8 token".to_string())?;
        tokens.push(tok);
    }
    if tokens[0] != "P6" {
        return Err(format!(
            "Unsupported PPM magic '{}' (expected P6)",
            tokens[0]
        ));
    }
    let w: u16 = tokens[1]
        .parse()
        .map_err(|_| format!("Invalid PPM width: {}", tokens[1]))?;
    let h: u16 = tokens[2]
        .parse()
        .map_err(|_| format!("Invalid PPM height: {}", tokens[2]))?;
    let maxval: u32 = tokens[3]
        .parse()
        .map_err(|_| format!("Invalid PPM maxval: {}", tokens[3]))?;
    if maxval != 255 {
        return Err(format!("Unsupported PPM maxval {maxval} (expected 255)"));
    }
    if pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
        pos += 1;
    }
    let expected = (w as usize) * (h as usize) * 3;
    if bytes.len() - pos < expected {
        return Err(format!(
            "Truncated PPM data: expected {expected} bytes, got {}",
            bytes.len() - pos
        ));
    }
    Ok((w, h, bytes[pos..pos + expected].to_vec()))
}

fn compare_rgba_to_ppm_rgb(
    w: u16,
    h: u16,
    fb_rgba: &[u8],
    golden_path: &Path,
    tolerance: u8,
) -> Result<(usize, usize), String> {
    let raw = fs::read(golden_path)
        .map_err(|e| format!("Failed reading golden PPM {}: {e}", golden_path.display()))?;
    let (gw, gh, golden_rgb) = parse_ppm_p6(&raw)?;
    if gw != w || gh != h {
        return Err(format!(
            "Screenshot size mismatch: actual {w}x{h}, golden {gw}x{gh}"
        ));
    }
    let total = (w as usize) * (h as usize);
    let mut diff_pixels = 0usize;
    for idx in 0..total {
        let r0 = fb_rgba[idx * 4];
        let g0 = fb_rgba[idx * 4 + 1];
        let b0 = fb_rgba[idx * 4 + 2];
        let r1 = golden_rgb[idx * 3];
        let g1 = golden_rgb[idx * 3 + 1];
        let b1 = golden_rgb[idx * 3 + 2];
        if r0.abs_diff(r1) > tolerance || g0.abs_diff(g1) > tolerance || b0.abs_diff(b1) > tolerance
        {
            diff_pixels += 1;
        }
    }
    Ok((diff_pixels, total))
}

fn escape_json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn escape_xml_attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c => out.push(c),
        }
    }
    out
}

fn format_json_report(report: &RunReport) -> String {
    let uart_str = String::from_utf8_lossy(&report.tx_bytes);
    let semi_str = String::from_utf8_lossy(&report.semihost_bytes);
    let rtt_str = String::from_utf8_lossy(&report.rtt_bytes);
    let assertions_json: Vec<String> = report
        .assertions
        .iter()
        .map(|a| {
            format!(
                "{{\"name\":\"{}\",\"passed\":{},\"message\":\"{}\"}}",
                escape_json_str(&a.name),
                a.passed,
                escape_json_str(&a.message)
            )
        })
        .collect();
    format!(
        "{{\"mcu\":\"{}\",\"mcu_name\":\"{}\",\"clock_mode\":\"{}\",\"loaded_bytes\":{},\"cycles\":{},\"elapsed_sim_ms\":{:.3},\"elapsed_wall_ms\":{},\"exit_reason\":\"{}\",\"exit_code\":{},\"final_pc\":\"0x{:08X}\",\"uart_tx\":\"{}\",\"semihost_out\":\"{}\",\"rtt_out\":\"{}\",\"events\":{{\"pin_change\":{},\"i2c_tx\":{},\"spi_xfer\":{},\"pwm_duty\":{},\"fault\":{}}},\"assertions\":[{}]}}",
        escape_json_str(&report.mcu_id),
        escape_json_str(&report.mcu_name),
        escape_json_str(&report.clock_mode),
        report.loaded_bytes,
        report.cycles,
        report.elapsed_sim_ms,
        report.elapsed_wall_ms,
        escape_json_str(&report.exit_reason),
        report.exit_code,
        report.final_pc,
        escape_json_str(&uart_str),
        escape_json_str(&semi_str),
        escape_json_str(&rtt_str),
        report.pin_changes,
        report.i2c_events,
        report.spi_events,
        report.pwm_events,
        report.fault_events,
        assertions_json.join(",")
    )
}

fn format_junit_report(report: &RunReport) -> String {
    let cases = if report.assertions.is_empty() {
        vec![AssertionResult {
            name: format!("{}:execution", report.mcu_id),
            passed: report.exit_code == 0,
            message: format!(
                "exit_reason={} exit_code={}",
                report.exit_reason, report.exit_code
            ),
        }]
    } else {
        report.assertions.clone()
    };
    let failures = cases.iter().filter(|c| !c.passed).count();
    let time_s = (report.elapsed_wall_ms as f64) / 1000.0;
    let mut xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<testsuite name=\"pulse.{}\" tests=\"{}\" failures=\"{}\" time=\"{:.3}\">\n",
        escape_xml_attr(&report.mcu_id),
        cases.len(),
        failures,
        time_s
    );
    for c in &cases {
        let name = escape_xml_attr(&c.name);
        let cls = escape_xml_attr(&format!("pulse.{}", report.mcu_id));
        if c.passed {
            xml.push_str(&format!(
                "  <testcase classname=\"{cls}\" name=\"{name}\" />\n"
            ));
        } else {
            let msg = escape_xml_attr(&c.message);
            xml.push_str(&format!(
                "  <testcase classname=\"{cls}\" name=\"{name}\"><failure message=\"{msg}\">{msg}</failure></testcase>\n"
            ));
        }
    }
    xml.push_str("</testsuite>");
    xml
}

pub(crate) fn run_headless(
    cfg: &RunConfig,
    profile: &'static McuProfile,
) -> Result<RunReport, String> {
    let input_path = PathBuf::from(&cfg.firmware);
    let resolved_path = if profile.arch == McuArch::Mcs51
        && input_path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("c"))
    {
        compile_with_sdcc(&input_path)?
    } else {
        input_path
    };

    let mut sim = Simulator::with_profile(profile);
    if let Some(iface) = cfg.can_if.as_deref() {
        let node = CanBridgeNode::new_socketcan(iface)?;
        sim.attach_can_node(Box::new(node))?;
    }
    if let Some(spec) = cfg.can_udp.as_deref() {
        let (bind, peer) = parse_can_udp_spec(spec);
        let node = CanBridgeNode::new_udp(bind, peer)?;
        sim.attach_can_node(Box::new(node))?;
    }
    if cfg.eth_lan && cfg.eth_udp.is_some() {
        return Err("Cannot specify both --eth-lan and --eth-udp at the same time".to_string());
    }
    if let Some(spec) = cfg.eth_udp.as_deref() {
        let (bind, peer) = parse_eth_udp_spec(spec);
        let bridge = EthUdpBridge::new_udp(bind, peer)?;
        sim.attach_eth_backend(Box::new(bridge))?;
    } else if cfg.eth_lan {
        sim.attach_eth_backend(Box::new(pulse_sim::VirtualLanResponder::new_default()))?;
    }
    if let Some(sd_path) = cfg.sd_image.as_deref() {
        let storage = FileBlockStorage::open_or_create(sd_path, 1024 * 1024)?;
        sim.attach_block_storage(Box::new(storage))?;
    }
    if let Some(usb_mode) = cfg.usb_host.as_deref() {
        let host = match usb_mode.to_ascii_lowercase().as_str() {
            "cdc" | "cdc-acm" => pulse_sim::VirtualUsbHost::new_cdc_acm(1, 1, true),
            "hid" => pulse_sim::VirtualUsbHost::new_hid(1, 1),
            "msc" | "msc-bot" => pulse_sim::VirtualUsbHost::new_msc_bot(1, 1),
            other => {
                return Err(format!(
                    "Invalid --usb-host '{other}': expected cdc, hid, or msc"
                ));
            }
        };
        sim.attach_usb_host(Box::new(host))?;
    }
    if let Some(ppm_path) = cfg.camera_ppm.as_deref() {
        let bytes = std::fs::read(ppm_path)
            .map_err(|e| format!("Failed reading camera PPM '{}': {e}", ppm_path.display()))?;
        let (w, h, pixels) = pulse_sim::camera::parse_ppm_p6_to_rgb565(&bytes)?;
        let cam = pulse_sim::camera::StaticRgb565Camera::new(
            format!("ppm:{}", ppm_path.display()),
            w,
            h,
            pixels,
        );
        sim.attach_camera_source(Box::new(cam))?;
    } else if let Some((w, h)) = cfg.camera_bars {
        sim.attach_camera_source(Box::new(pulse_sim::camera::ColorBarCamera::new(w, h)))?;
    }
    if let Some(sensor) = cfg.camera_sensor.as_deref() {
        let sccb = match sensor.to_ascii_lowercase().as_str() {
            "ov2640" => pulse_sim::camera::SccbCameraSlave::new_ov2640(),
            "ov7670" => pulse_sim::camera::SccbCameraSlave::new_ov7670(),
            other => {
                return Err(format!(
                    "Invalid --camera-sensor '{other}': expected ov2640 or ov7670"
                ));
            }
        };
        sim.attach_i2c_slave(Box::new(sccb))?;
    }
    let mut loaded_plugins = Vec::new();
    for raw_plugin in &cfg.plugins {
        let summary = load_cli_plugin_arg(&mut sim, raw_plugin)?;
        loaded_plugins.push(summary);
    }

    let mut tft_dims: Option<(u16, u16)> = None;
    if let Some(spec) = cfg.tft_spec.as_deref() {
        let binding = build_cli_tft_binding(spec, profile.arch, cfg.tft_pins.as_deref())?;
        let w = binding.display.width();
        let h = binding.display.height();
        sim.attach_tft(binding);
        tft_dims = Some((w, h));
    }

    let loaded = load_firmware_into_sim(&mut sim, &resolved_path, profile, cfg.base_addr)?;

    if cfg.semihosting {
        sim.set_semihosting(true);
    }

    if let Some(rx_str) = cfg.uart_rx.as_deref() {
        sim.uart_rx_bytes(rx_str.as_bytes());
    }

    let mut rtt_mon = if cfg.rtt {
        let sym_addr = sim
            .debug_map()
            .globals
            .iter()
            .find(|g| g.name == "_SEGGER_RTT")
            .map(|g| g.addr);
        Some(match sym_addr {
            Some(addr) => RttMonitor::at_address(addr),
            None => RttMonitor::new(profile.ram_base, profile.iram_size as u32),
        })
    } else {
        None
    };

    let cycles_per_sec = (profile.default_clock_hz.max(1) as f64)
        / (profile.clock_mode.cycles_per_machine().max(1) as f64);
    let max_cycles = if let Some(ms) = cfg.max_ms {
        ((cycles_per_sec * ms) / 1000.0).ceil() as u64
    } else {
        cfg.max_cycles
    };

    let mut uart_bridge = if let Some(addr) = cfg.uart_tcp.as_deref() {
        Some(UartBridge::new_tcp(addr)?)
    } else if cfg.uart_pty {
        Some(UartBridge::new_pty()?)
    } else {
        None
    };
    if let Some(b) = uart_bridge.as_ref() {
        eprintln!("UART bridge active: {}", b.display_endpoint());
    }

    let mut vcd_rec = cfg.vcd_path.as_ref().map(|_| {
        VcdRecorder::new(
            profile.arch,
            profile.default_clock_hz,
            profile.clock_mode.cycles_per_machine() as u32,
            cfg.vcd_pins.clone(),
        )
    });

    let start = std::time::Instant::now();
    let mut tx_bytes: Vec<u8> = Vec::new();
    let mut semihost_bytes: Vec<u8> = Vec::new();
    let mut rtt_bytes: Vec<u8> = Vec::new();
    let mut pin_changes = 0usize;
    let mut i2c_events = 0usize;
    let mut spi_events = 0usize;
    let mut pwm_events = 0usize;
    let mut fault_events = 0usize;
    let mut last_frame = Vec::new();
    let mut exit_reason = "timeout".to_string();
    let mut semihost_exit_code: Option<i32> = None;
    let mut last_status = 0u8;

    let mut cycles_executed = 0u64;
    let frame_budget: u64 = 100_000;
    loop {
        let remaining = max_cycles.saturating_sub(cycles_executed);
        if remaining == 0 {
            break;
        }
        if let Some(bridge) = uart_bridge.as_mut() {
            let rx = bridge.poll_rx();
            if !rx.is_empty() {
                sim.uart_rx_bytes(&rx);
            }
        }
        let budget = cmp::min(frame_budget, remaining);
        let frame_start_cycle = sim.total_cycles();
        let status = sim.run_frame(budget);
        last_status = status;
        let frame = sim.take_frame();
        let frame_tx_start = tx_bytes.len();
        if let Ok(dec) = decode_wire_v2(&frame) {
            for ev in &dec.events {
                match ev.kind {
                    EventKind::UartTx => tx_bytes.push((ev.value & 0xFF) as u8),
                    EventKind::PinChange => {
                        pin_changes += 1;
                        if let Some(rec) = vcd_rec.as_mut() {
                            rec.push_pin_event(frame_start_cycle, ev);
                        }
                    }
                    EventKind::I2cTx => i2c_events += 1,
                    EventKind::SpiXfer => spi_events += 1,
                    EventKind::PwmDuty => pwm_events += 1,
                    EventKind::Fault => fault_events += 1,
                    _ => {}
                }
            }
        }
        if let Some(bridge) = uart_bridge.as_mut() {
            if tx_bytes.len() > frame_tx_start {
                bridge.send_tx(&tx_bytes[frame_tx_start..]);
            }
        }
        if cfg.semihosting {
            semihost_bytes.extend_from_slice(&sim.take_semihost_output());
        }
        if let Some(mon) = rtt_mon.as_mut() {
            let mut pending_writes: Vec<(u32, u32)> = Vec::new();
            let chunk = mon.poll_up0(
                &|addr, len| sim.read_memory(2, addr, len),
                &mut |addr, val| {
                    pending_writes.push((addr, val));
                },
            );
            for (addr, val) in pending_writes {
                for (i, b) in val.to_le_bytes().into_iter().enumerate() {
                    sim.write_register_or_mem(2, addr.wrapping_add(i as u32), b as u32);
                }
            }
            rtt_bytes.extend_from_slice(&chunk);
        }
        last_frame = frame;
        cycles_executed += budget;

        if status == 4 {
            semihost_exit_code = sim.semihost_exit_code();
            exit_reason = format!("semihost_exit({})", semihost_exit_code.unwrap_or(0));
            break;
        }
        if status == 2 {
            exit_reason = "fault".to_string();
            break;
        }
        if status == 1 {
            exit_reason = "breakpoint".to_string();
            break;
        }
        if status == 3 {
            exit_reason = "halted".to_string();
            break;
        }
        if is_halt_spin_loop(&sim, profile.arch) {
            exit_reason = "spin_loop".to_string();
            break;
        }
    }

    if last_frame.is_empty() {
        last_frame = sim.take_frame();
    }
    let elapsed = start.elapsed();

    let mut screenshot_saved = None;
    let mut assertions = Vec::new();
    let mut exit_code = 0i32;

    if let Some(code) = semihost_exit_code {
        if code != 0 {
            exit_code = code;
        }
    } else if exit_reason == "timeout" {
        if let Some(code) = cfg.exit_on_timeout {
            exit_code = code;
            assertions.push(AssertionResult {
                name: "timeout".into(),
                passed: code == 0,
                message: format!("Reached cycle/time limit without halting (exit {code})"),
            });
        }
    }

    if cfg.fail_on_fault {
        let ok = last_status != 2 && fault_events == 0;
        if !ok && exit_code == 0 {
            exit_code = 1;
        }
        assertions.push(AssertionResult {
            name: "no_fault".into(),
            passed: ok,
            message: if ok {
                "No faults detected".into()
            } else {
                format!("Fault detected (status={last_status}, fault_events={fault_events})")
            },
        });
    }

    let uart_text = String::from_utf8_lossy(&tx_bytes);
    for needle in &cfg.expect_uart {
        let ok = uart_text.contains(needle.as_str());
        if !ok && exit_code == 0 {
            exit_code = 1;
        }
        assertions.push(AssertionResult {
            name: format!("expect_uart:{needle}"),
            passed: ok,
            message: if ok {
                format!("UART TX contains '{needle}'")
            } else {
                format!("UART TX missing expected substring '{needle}'")
            },
        });
    }

    let mut combined_debug = semihost_bytes.clone();
    combined_debug.extend_from_slice(&rtt_bytes);
    let combined_text = String::from_utf8_lossy(&combined_debug);
    for needle in &cfg.expect_semihost {
        let ok = combined_text.contains(needle.as_str());
        if !ok && exit_code == 0 {
            exit_code = 1;
        }
        assertions.push(AssertionResult {
            name: format!("expect_semihost:{needle}"),
            passed: ok,
            message: if ok {
                format!("Semihost/RTT output contains '{needle}'")
            } else {
                format!("Semihost/RTT output missing expected substring '{needle}'")
            },
        });
    }

    if let Some(out_path) = cfg.screenshot_path.as_deref() {
        match (tft_dims, sim.tft_render_rgba()) {
            (Some((w, h)), Some(fb)) => {
                write_ppm_rgb(out_path, w, h, &fb)?;
                let non_black = fb
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .filter(|px| px[0] != 0 || px[1] != 0 || px[2] != 0)
                    .count();
                screenshot_saved = Some((out_path.to_path_buf(), w, h, non_black));
            }
            _ => {
                return Err("--screenshot requires --tft <st7789|ili9341|st7735|gc9a01>".into());
            }
        }
    }

    if let Some(golden_path) = cfg.expect_screenshot.as_deref() {
        match (tft_dims, sim.tft_render_rgba()) {
            (Some((w, h)), Some(fb)) => {
                let (diff_px, total_px) =
                    compare_rgba_to_ppm_rgb(w, h, &fb, golden_path, cfg.screenshot_tolerance)?;
                let ok = diff_px == 0;
                if !ok && exit_code == 0 {
                    exit_code = 1;
                }
                assertions.push(AssertionResult {
                    name: format!("expect_screenshot:{}", golden_path.display()),
                    passed: ok,
                    message: if ok {
                        format!(
                            "Screenshot matches golden ({total_px} pixels, tol={})",
                            cfg.screenshot_tolerance
                        )
                    } else {
                        format!(
                            "Screenshot differs by {diff_px}/{total_px} pixels (tol={})",
                            cfg.screenshot_tolerance
                        )
                    },
                });
            }
            _ => {
                return Err(
                    "--expect-screenshot requires --tft <st7789|ili9341|st7735|gc9a01>".into(),
                );
            }
        }
    }

    if let (Some(vcd_path), Some(rec)) = (cfg.vcd_path.as_deref(), vcd_rec.as_ref()) {
        rec.write_to_file(vcd_path)
            .map_err(|e| format!("Failed writing VCD {}: {e}", vcd_path.display()))?;
    }

    let total_cycles = sim.total_cycles();
    Ok(RunReport {
        mcu_name: profile.name.to_string(),
        mcu_id: profile.id.to_string(),
        clock_mode: profile.clock_mode.as_str().to_string(),
        loaded_bytes: loaded,
        cycles: total_cycles,
        elapsed_sim_ms: (total_cycles as f64) * 1000.0 / cycles_per_sec,
        elapsed_wall_ms: elapsed.as_millis(),
        exit_reason,
        exit_code,
        tx_bytes,
        semihost_bytes,
        rtt_bytes,
        pin_changes,
        i2c_events,
        spi_events,
        pwm_events,
        fault_events,
        final_pc: sim.pc(),
        last_frame,
        loaded_plugins,
        screenshot_saved,
        assertions,
    })
}

pub(crate) fn cmd_run(args: &[String]) {
    let cfg = match parse_run_args(args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}");
            process::exit(1);
        }
    };
    let profile = resolve_profile_or_exit(cfg.mcu_id.as_deref());
    let report = match run_headless(&cfg, profile) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("Error: {e}");
            process::exit(1);
        }
    };

    for summary in &report.loaded_plugins {
        eprintln!("Loaded plugin: {summary}");
    }

    match cfg.format {
        OutputFormat::Json => {
            outln!("{}", format_json_report(&report));
        }
        OutputFormat::Junit => {
            outln!("{}", format_junit_report(&report));
        }
        OutputFormat::Text => {
            if !report.tx_bytes.is_empty() {
                outln!("UART TX ({} bytes):", report.tx_bytes.len());
                outln!("{}", String::from_utf8_lossy(&report.tx_bytes));
            } else {
                outln!("UART TX: (no data)");
            }

            if !report.semihost_bytes.is_empty() {
                outln!();
                outln!("Semihosting ({} bytes):", report.semihost_bytes.len());
                outln!("{}", String::from_utf8_lossy(&report.semihost_bytes));
            }
            if !report.rtt_bytes.is_empty() {
                outln!();
                outln!("RTT Up0 ({} bytes):", report.rtt_bytes.len());
                outln!("{}", String::from_utf8_lossy(&report.rtt_bytes));
            }

            outln!();
            outln!("=== Final State ===");
            if let Some(lines) = format_frame_state(&report.last_frame, profile) {
                for line in lines {
                    outln!("{line}");
                }
            } else {
                outln!("PC={:08X}", report.final_pc);
            }

            if report.pin_changes > 0
                || report.i2c_events > 0
                || report.spi_events > 0
                || report.pwm_events > 0
                || report.fault_events > 0
            {
                outln!();
                outln!(
                    "Events: PinChange={}, I2cTx={}, SpiXfer={}, PwmDuty={}, Fault={}",
                    report.pin_changes,
                    report.i2c_events,
                    report.spi_events,
                    report.pwm_events,
                    report.fault_events
                );
            }

            if let Some((path, w, h, non_black)) = &report.screenshot_saved {
                outln!(
                    "TFT Screenshot: {} ({w}x{h}, {non_black} non-black pixels)",
                    path.display()
                );
            }

            if !report.assertions.is_empty() {
                outln!();
                outln!("=== Assertions ===");
                for a in &report.assertions {
                    let tag = if a.passed { "PASS" } else { "FAIL" };
                    outln!("[{tag}] {}: {}", a.name, a.message);
                }
            }

            outln!();
            outln!(
                "MCU: {} ({}, {}) · Loaded {} bytes, executed {} cycles ({:.3} ms sim) in {} ms · Exit: {}",
                report.mcu_name,
                report.mcu_id,
                report.clock_mode,
                report.loaded_bytes,
                report.cycles,
                report.elapsed_sim_ms,
                report.elapsed_wall_ms,
                report.exit_reason
            );
        }
    }

    if report.exit_code != 0 {
        process::exit(report.exit_code);
    }
}

// ---------------------------------------------------------------------------
// disasm sub-command
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::{format_mcs51_final_state, is_halt_spin_loop};
    use pulse_sim::mcu_profile::PROFILE_GENERIC_8052;
    use pulse_sim::memory::{ACC, B, DPH, DPL, PSW, SP};
    use pulse_sim::{FirmwareImage, McuArch, Simulator};

    #[test]
    fn detects_mcs51_halt_spin_loop_and_formats_core_regs() {
        let mut sim = Simulator::with_profile(&PROFILE_GENERIC_8052);
        sim.load_firmware(FirmwareImage::RawBin {
            data: &[0x80, 0xFE],
            base_addr: 0,
        })
        .unwrap();
        assert!(is_halt_spin_loop(&sim, McuArch::Mcs51));

        let mut payload = vec![0u8; 4 + 4 + 256 + 128];
        payload[0] = 0xAA;
        payload[4] = 0x55;
        let sfr = &mut payload[264..392];
        sfr[(PSW - 0x80) as usize] = 0x81;
        sfr[(ACC - 0x80) as usize] = 0x12;
        sfr[(B - 0x80) as usize] = 0x34;
        sfr[(SP - 0x80) as usize] = 0x07;
        sfr[(DPL - 0x80) as usize] = 0x78;
        sfr[(DPH - 0x80) as usize] = 0x56;

        let lines = format_mcs51_final_state(&payload, 0x0042, &PROFILE_GENERIC_8052);
        assert!(lines[0].contains("PC=0042"));
        assert!(lines[0].contains("CY=1"));
        assert!(lines[0].contains("A=12"));
        assert!(lines[1].contains("DPTR=5678"));
        assert!(lines.iter().any(|l| l.starts_with("P0=AA  latch=55")));
    }

    #[test]
    fn semihost_exit_and_assertions_json_junit() {
        use super::{
            format_json_report, format_junit_report, run_headless, OutputFormat, RunConfig,
        };
        use pulse_sim::find_mcu_profile;
        use std::path::PathBuf;

        // Build ARM-CM binary calling SYS_WRITE0("PASS\0") then SYS_EXIT_EXTENDED(0 or 5)
        let build_fw = |code: u32| -> PathBuf {
            let mut bin = vec![0xFFu8; 0x130];
            bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
            bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
            bin[0x100..0x102].copy_from_slice(&0x4903u16.to_le_bytes()); // LDR R1, [PC, #12] -> 0x110
            bin[0x102..0x104].copy_from_slice(&0x2004u16.to_le_bytes()); // MOVS R0, #4 (SYS_WRITE0)
            bin[0x104..0x106].copy_from_slice(&0xBEABu16.to_le_bytes()); // BKPT #0xAB
            bin[0x106..0x108].copy_from_slice(&0x4903u16.to_le_bytes()); // LDR R1, [PC, #12] -> 0x114
            bin[0x108..0x10A].copy_from_slice(&0x2020u16.to_le_bytes()); // MOVS R0, #0x20 (SYS_EXIT_EXTENDED)
            bin[0x10A..0x10C].copy_from_slice(&0xBEABu16.to_le_bytes()); // BKPT #0xAB
            bin[0x110..0x114].copy_from_slice(&0x0800_0120u32.to_le_bytes());
            bin[0x114..0x118].copy_from_slice(&0x0800_0118u32.to_le_bytes());
            bin[0x118..0x11C].copy_from_slice(&0x20026u32.to_le_bytes());
            bin[0x11C..0x120].copy_from_slice(&code.to_le_bytes());
            bin[0x120..0x125].copy_from_slice(b"PASS\0");
            let path = std::env::temp_dir().join(format!(
                "pulse_cli_semi_{}_{}.bin",
                std::process::id(),
                code
            ));
            std::fs::write(&path, &bin).unwrap();
            path
        };

        let prof = find_mcu_profile("stm32f103c8t6").unwrap();
        let fw_ok = build_fw(0);
        let cfg_ok = RunConfig {
            firmware: fw_ok.to_string_lossy().into_owned(),
            max_cycles: 500,
            semihosting: true,
            expect_semihost: vec!["PASS".into()],
            fail_on_fault: true,
            format: OutputFormat::Json,
            ..Default::default()
        };
        let rep = run_headless(&cfg_ok, prof).unwrap();
        assert_eq!(rep.exit_code, 0);
        assert_eq!(rep.exit_reason, "semihost_exit(0)");
        let json = format_json_report(&rep);
        assert!(json.contains("\"semihost_out\":\"PASS\""));
        assert!(json.contains("\"passed\":true"));
        let junit = format_junit_report(&rep);
        assert!(junit.contains("<testsuite"));
        assert!(junit.contains("failures=\"0\""));

        // Missing expectation fails with exit 1 & JUnit <failure>
        let mut cfg_fail = cfg_ok.clone();
        cfg_fail.expect_uart = vec!["NOPE".into()];
        let rep_fail = run_headless(&cfg_fail, prof).unwrap();
        assert_eq!(rep_fail.exit_code, 1);
        assert!(format_junit_report(&rep_fail).contains("<failure"));

        // Non-zero semihost exit code propagates
        let fw_5 = build_fw(5);
        let cfg_5 = RunConfig {
            firmware: fw_5.to_string_lossy().into_owned(),
            max_cycles: 500,
            semihosting: true,
            ..Default::default()
        };
        let rep_5 = run_headless(&cfg_5, prof).unwrap();
        assert_eq!(rep_5.exit_code, 5);
        let _ = std::fs::remove_file(fw_ok);
        let _ = std::fs::remove_file(fw_5);
    }

    #[test]
    fn ppm_golden_comparison_respects_tolerance() {
        use super::compare_rgba_to_ppm_rgb;
        let path = std::env::temp_dir().join(format!("pulse_golden_{}.ppm", std::process::id()));
        // 2x1 P6 image: red (255,0,0) and blue (0,0,255)
        let mut ppm = b"P6\n# test\n2 1\n255\n".to_vec();
        ppm.extend_from_slice(&[255, 0, 0, 0, 0, 255]);
        std::fs::write(&path, &ppm).unwrap();

        let exact = [255u8, 0, 0, 255, 0, 0, 255, 255];
        assert_eq!(
            compare_rgba_to_ppm_rgb(2, 1, &exact, &path, 0).unwrap(),
            (0, 2)
        );

        let slightly_off = [250u8, 0, 0, 255, 0, 0, 255, 255];
        assert_eq!(
            compare_rgba_to_ppm_rgb(2, 1, &slightly_off, &path, 2).unwrap(),
            (1, 2)
        );
        assert_eq!(
            compare_rgba_to_ppm_rgb(2, 1, &slightly_off, &path, 5).unwrap(),
            (0, 2)
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn phase4_cli_flags_parse_cleanly() {
        use super::parse_run_args;
        use std::path::PathBuf;
        let args: Vec<String> = [
            "fw.bin",
            "--eth-lan",
            "--sd-image",
            "sd.img",
            "--usb-host",
            "cdc",
            "--camera-bars",
            "64x48",
            "--camera-sensor",
            "ov2640",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let cfg = parse_run_args(&args).unwrap();
        assert!(cfg.eth_lan);
        assert_eq!(cfg.sd_image, Some(PathBuf::from("sd.img")));
        assert_eq!(cfg.usb_host.as_deref(), Some("cdc"));
        assert_eq!(cfg.camera_bars, Some((64, 48)));
        assert_eq!(cfg.camera_sensor.as_deref(), Some("ov2640"));

        // --camera-bars without explicit WxH defaults to 160x120
        let args_default: Vec<String> = ["--camera-bars", "fw.bin"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let cfg_default = parse_run_args(&args_default).unwrap();
        assert_eq!(cfg_default.camera_bars, Some((160, 120)));
        assert_eq!(cfg_default.firmware, "fw.bin");
    }
}
