use std::io::{self, Write};
use std::path::PathBuf;
use std::process;
use std::sync::{Arc, Mutex};

use pulse_gdb::{start_gdb_server, GdbServerConfig};
use pulse_sim::{McuArch, Simulator};

use crate::can_bridge::{parse_can_udp_spec, CanBridgeNode};
use crate::uart_bridge::UartBridge;
use crate::{
    compile_with_sdcc_opts, load_cli_plugin_arg, load_firmware_into_sim, parse_hex_u32,
    resolve_profile_or_exit,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GdbCliArgs {
    pub firmware: String,
    pub mcu_id: Option<String>,
    pub bind_addr: String,
    pub base_addr: Option<u32>,
    pub plugins: Vec<String>,
    pub uart_stdout: bool,
    pub uart_tcp: Option<String>,
    pub uart_pty: bool,
    pub can_if: Option<String>,
    pub can_udp: Option<String>,
    pub once: bool,
    pub halt: bool,
}

pub(crate) fn parse_gdb_args(args: &[String]) -> Result<GdbCliArgs, String> {
    let mut firmware: Option<String> = None;
    let mut mcu_id: Option<String> = None;
    let mut bind_addr = "127.0.0.1:3333".to_string();
    let mut base_addr: Option<u32> = None;
    let mut plugins: Vec<String> = Vec::new();
    let mut uart_stdout = false;
    let mut uart_tcp: Option<String> = None;
    let mut uart_pty = false;
    let mut can_if: Option<String> = None;
    let mut can_udp: Option<String> = None;
    let mut once = false;
    let mut halt = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mcu" => {
                i += 1;
                mcu_id = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --mcu".to_string())?
                        .clone(),
                );
            }
            "--listen" => {
                i += 1;
                bind_addr = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --listen".to_string())?
                    .clone();
            }
            "--port" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --port".to_string())?;
                let port: u16 = raw.parse().map_err(|_| format!("Invalid --port: {raw}"))?;
                bind_addr = format!("127.0.0.1:{port}");
            }
            "--base-addr" => {
                i += 1;
                let raw = args
                    .get(i)
                    .ok_or_else(|| "Missing value for --base-addr".to_string())?;
                base_addr = Some(parse_hex_u32(raw)?);
            }
            "--plugin" => {
                i += 1;
                plugins.push(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --plugin".to_string())?
                        .clone(),
                );
            }
            "--uart-stdout" => {
                uart_stdout = true;
            }
            "--uart-tcp" => {
                i += 1;
                uart_tcp = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --uart-tcp".to_string())?
                        .clone(),
                );
            }
            "--uart-pty" => {
                uart_pty = true;
            }
            "--can-if" => {
                i += 1;
                can_if = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --can-if".to_string())?
                        .clone(),
                );
            }
            "--can-udp" => {
                i += 1;
                can_udp = Some(
                    args.get(i)
                        .ok_or_else(|| "Missing value for --can-udp".to_string())?
                        .clone(),
                );
            }
            "--once" => {
                once = true;
            }
            "--halt" => {
                halt = true;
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

    let firmware = firmware.ok_or_else(|| {
        "Usage: pulse-cli gdb <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--listen HOST:PORT] [--port PORT] [--base-addr HEX] [--plugin PATH[:SPEC]] [--uart-stdout] [--uart-tcp HOST:PORT] [--uart-pty] [--once] [--halt]".to_string()
    })?;

    Ok(GdbCliArgs {
        firmware,
        mcu_id,
        bind_addr,
        base_addr,
        plugins,
        uart_stdout,
        uart_tcp,
        uart_pty,
        can_if,
        can_udp,
        once,
        halt,
    })
}

pub(crate) fn cmd_gdb(args: &[String]) {
    let parsed = match parse_gdb_args(args) {
        Ok(cfg) => cfg,
        Err(e) => {
            eprintln!("{e}");
            process::exit(1);
        }
    };

    let profile = resolve_profile_or_exit(parsed.mcu_id.as_deref());
    let input_path = PathBuf::from(&parsed.firmware);
    let resolved_path = if profile.arch == McuArch::Mcs51
        && input_path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("c"))
    {
        match compile_with_sdcc_opts(&input_path, true) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("Error: {e}");
                process::exit(1);
            }
        }
    } else {
        input_path
    };

    let mut sim = match Simulator::try_with_profile(profile) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Error: {e}");
            process::exit(1);
        }
    };
    if let Some(iface) = parsed.can_if.as_deref() {
        match CanBridgeNode::new_socketcan(iface).and_then(|n| sim.attach_can_node(Box::new(n))) {
            Ok(_) => {}
            Err(e) => {
                eprintln!("Error: {e}");
                process::exit(1);
            }
        }
    }
    if let Some(spec) = parsed.can_udp.as_deref() {
        let (bind, peer) = parse_can_udp_spec(spec);
        match CanBridgeNode::new_udp(bind, peer).and_then(|n| sim.attach_can_node(Box::new(n))) {
            Ok(_) => {}
            Err(e) => {
                eprintln!("Error: {e}");
                process::exit(1);
            }
        }
    }
    for raw_plugin in &parsed.plugins {
        match load_cli_plugin_arg(&mut sim, raw_plugin) {
            Ok(summary) => eprintln!("Loaded plugin: {summary}"),
            Err(e) => {
                eprintln!("Error loading plugin '{raw_plugin}': {e}");
                process::exit(1);
            }
        }
    }

    let loaded = match load_firmware_into_sim(&mut sim, &resolved_path, profile, parsed.base_addr) {
        Ok(n) => n,
        Err(e) => {
            eprintln!("Error: {e}");
            process::exit(1);
        }
    };

    let bridge = if let Some(addr) = parsed.uart_tcp.as_deref() {
        match UartBridge::new_tcp(addr) {
            Ok(b) => Some(Arc::new(Mutex::new(b))),
            Err(e) => {
                eprintln!("Error: {e}");
                process::exit(1);
            }
        }
    } else if parsed.uart_pty {
        match UartBridge::new_pty() {
            Ok(b) => Some(Arc::new(Mutex::new(b))),
            Err(e) => {
                eprintln!("Error: {e}");
                process::exit(1);
            }
        }
    } else {
        None
    };

    let uart_tx_sink = if parsed.uart_stdout || bridge.is_some() {
        let to_stdout = parsed.uart_stdout;
        let bridge_tx = bridge.as_ref().map(Arc::clone);
        Some(Arc::new(move |bytes: &[u8]| {
            if to_stdout {
                let mut stdout = io::stdout().lock();
                let _ = stdout.write_all(bytes);
                let _ = stdout.flush();
            }
            if let Some(b) = &bridge_tx {
                let mut guard = b.lock().unwrap_or_else(|e| e.into_inner());
                guard.send_tx(bytes);
            }
        }) as pulse_gdb::UartTxSink)
    } else {
        None
    };

    let uart_rx_poll = bridge.as_ref().map(|b| {
        let bridge_rx = Arc::clone(b);
        Arc::new(move || {
            let mut guard = bridge_rx.lock().unwrap_or_else(|e| e.into_inner());
            guard.poll_rx()
        }) as pulse_gdb::UartRxPoll
    });

    let cfg = GdbServerConfig {
        bind_addr: parsed.bind_addr,
        exit_after_disconnect: parsed.once,
        uart_tx_sink,
        uart_rx_poll,
    };

    let target = Arc::new(Mutex::new(sim));
    let handle = match start_gdb_server(target, cfg) {
        Ok(h) => h,
        Err(e) => {
            eprintln!("Error starting GDB server: {e}");
            process::exit(1);
        }
    };

    eprintln!(
        "Pulse GDB RSP server listening on {} (MCU: {} / {}, arch: {}, loaded {} bytes, halted)",
        handle.address, profile.name, profile.id, handle.arch, loaded
    );
    handle.wait_until_stopped();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn parses_gdb_flags_and_defaults() {
        let cfg = parse_gdb_args(&s(&["fw.elf"])).unwrap();
        assert_eq!(cfg.firmware, "fw.elf");
        assert_eq!(cfg.bind_addr, "127.0.0.1:3333");
        assert!(!cfg.once);
        assert!(!cfg.uart_stdout);
        assert!(!cfg.halt);

        let cfg2 = parse_gdb_args(&s(&[
            "fw.bin",
            "--mcu",
            "stm32f407zet6",
            "--port",
            "4444",
            "--base-addr",
            "0x08000000",
            "--plugin",
            "a.json",
            "--uart-stdout",
            "--once",
            "--halt",
        ]))
        .unwrap();
        assert_eq!(cfg2.mcu_id.as_deref(), Some("stm32f407zet6"));
        assert_eq!(cfg2.bind_addr, "127.0.0.1:4444");
        assert_eq!(cfg2.base_addr, Some(0x0800_0000));
        assert_eq!(cfg2.plugins, vec!["a.json".to_string()]);
        assert!(cfg2.uart_stdout);
        assert!(cfg2.once);
        assert!(cfg2.halt);
    }

    #[test]
    fn rejects_invalid_gdb_flags() {
        assert!(parse_gdb_args(&s(&[])).is_err());
        assert!(parse_gdb_args(&s(&["fw.elf", "--port", "nope"])).is_err());
        assert!(parse_gdb_args(&s(&["fw.elf", "--unknown"])).is_err());
    }
}
