use std::sync::{Arc, Mutex};

use pulse_gdb::{GdbServerConfig, GdbTarget};
use pulse_sim::SimSession;
use serde::Serialize;

use crate::SimInner;

pub use pulse_gdb::GdbServerHandle;

impl GdbTarget for SimInner {
    fn session(&self) -> &dyn SimSession {
        &*self.sim
    }

    fn session_mut(&mut self) -> &mut dyn SimSession {
        &mut *self.sim
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbServerStatusDto {
    pub running: bool,
    pub port: u16,
    pub address: String,
    pub arch: String,
    pub client_connected: bool,
}

impl From<pulse_gdb::GdbServerStatus> for GdbServerStatusDto {
    fn from(s: pulse_gdb::GdbServerStatus) -> Self {
        Self {
            running: s.running,
            port: s.port,
            address: s.address,
            arch: s.arch,
            client_connected: s.client_connected,
        }
    }
}

pub fn stop_gdb_server(slot: &mut Option<GdbServerHandle>) {
    pulse_gdb::stop_gdb_server(slot);
}

pub fn start_gdb_server(inner: Arc<Mutex<SimInner>>, port: u16) -> Result<GdbServerHandle, String> {
    pulse_gdb::start_gdb_server(inner, GdbServerConfig::with_port(port))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::lock_unpoisoned;
    use crate::{ActiveSession, SimInner};
    use pulse_sim::gdb_rsp::{decode_hex, encode_hex};
    use pulse_sim::{FirmwareImage, Simulator};
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::path::PathBuf;
    use std::time::Duration;

    fn send_raw_and_read_rsp(stream: &mut TcpStream, cmd: &[u8]) -> String {
        let csum: u8 = cmd.iter().fold(0u8, |a, &b| a.wrapping_add(b));
        let mut pkt = Vec::with_capacity(cmd.len() + 4);
        pkt.push(b'$');
        pkt.extend_from_slice(cmd);
        pkt.extend_from_slice(format!("#{csum:02x}").as_bytes());
        stream.write_all(&pkt).unwrap();
        stream.flush().unwrap();

        let mut buf = [0u8; 1];
        loop {
            stream.read_exact(&mut buf).unwrap();
            if buf[0] == b'$' {
                break;
            }
        }
        let mut body = Vec::new();
        loop {
            stream.read_exact(&mut buf).unwrap();
            if buf[0] == b'#' {
                break;
            }
            body.push(buf[0]);
        }
        let mut cs = [0u8; 2];
        stream.read_exact(&mut cs).unwrap();
        stream.write_all(b"+").unwrap();
        stream.flush().unwrap();
        String::from_utf8(body).unwrap()
    }

    fn send_and_read_rsp(stream: &mut TcpStream, cmd: &str) -> String {
        send_raw_and_read_rsp(stream, cmd.as_bytes())
    }

    fn make_inner(sim: Simulator) -> Arc<Mutex<SimInner>> {
        Arc::new(Mutex::new(SimInner {
            sim: ActiveSession::Native(Box::new(sim)),
            c_source: None,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        }))
    }

    #[test]
    fn gdb_rsp_arm_cm_registers_memory_breakpoint_and_continue() {
        let fw_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../examples/firmware/stm32f030_blink_uart.bin");
        let bin = std::fs::read(fw_path).unwrap();

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("stm32f030").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();
        let entry_pc = sim.pc();

        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let port = handle.as_ref().unwrap().port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        assert_eq!(send_and_read_rsp(&mut client, "?"), "S05");
        let regs_hex = send_and_read_rsp(&mut client, "g");
        assert_eq!(regs_hex.len(), 136);

        let mem_hex = send_and_read_rsp(&mut client, &format!("m{:x},4", entry_pc));
        assert_eq!(mem_hex.len(), 8);

        let next_pc = entry_pc + 2;
        assert_eq!(
            send_and_read_rsp(&mut client, &format!("Z0,{next_pc:x},2")),
            "OK"
        );
        assert_eq!(send_and_read_rsp(&mut client, "c"), "S05");
        assert_eq!(lock_unpoisoned(&inner).sim.pc(), next_pc);

        assert_eq!(send_and_read_rsp(&mut client, "s"), "S05");
        let rst_hex = send_and_read_rsp(&mut client, &format!("qRcmd,{}", encode_hex(b"reset")));
        let rst_msg = String::from_utf8(decode_hex(&rst_hex).unwrap()).unwrap();
        assert!(rst_msg.contains("Target reset"));
        assert_eq!(lock_unpoisoned(&inner).sim.pc(), entry_pc);

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }

    #[test]
    fn gdb_rsp_riscv32_registers_and_step() {
        let fw_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../examples/firmware/esp32c3_oled_rgb_adc.bin");
        let bin = std::fs::read(fw_path).unwrap();

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("esp32-c3").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();

        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let port = handle.as_ref().unwrap().port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        let regs_hex = send_and_read_rsp(&mut client, "g");
        assert_eq!(regs_hex.len(), 264);
        assert_eq!(send_and_read_rsp(&mut client, "s"), "S05");
        let mmio = send_and_read_rsp(&mut client, "m600c0008,4");
        assert_eq!(mmio.len(), 8);

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }

    #[test]
    fn gdb_rsp_arm_cm_write_watchpoint_reports_t05_watch() {
        let mut bin = vec![0xFFu8; 0x200];
        bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
        bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
        bin[0x100..0x102].copy_from_slice(&0x4801u16.to_le_bytes());
        bin[0x102..0x104].copy_from_slice(&0x217Au16.to_le_bytes());
        bin[0x104..0x106].copy_from_slice(&0x6001u16.to_le_bytes());
        bin[0x106..0x108].copy_from_slice(&0xE7FEu16.to_le_bytes());
        bin[0x108..0x10C].copy_from_slice(&0x2000_0020u32.to_le_bytes());

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("stm32f103c8t6").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();

        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let port = handle.as_ref().unwrap().port;

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        assert_eq!(send_and_read_rsp(&mut client, "Z2,20000020,4"), "OK");
        assert_eq!(send_and_read_rsp(&mut client, "c"), "T05watch:20000020;");
        assert_eq!(send_and_read_rsp(&mut client, "z2,20000020,4"), "OK");

        let sup = send_and_read_rsp(&mut client, "qSupported");
        assert!(sup.contains("PacketSize=1000"));
        assert!(sup.contains("qXfer:features:read+"));
        let xml_chunk = send_and_read_rsp(&mut client, "qXfer:features:read:target.xml:0,400");
        assert!(xml_chunk.starts_with('m') || xml_chunk.starts_with('l'));
        assert!(xml_chunk.contains("org.gnu.gdb.arm.m-profile"));
        assert_eq!(send_and_read_rsp(&mut client, "M20000020,4:aa"), "E01");

        assert_eq!(send_and_read_rsp(&mut client, "Z2,20000020,4"), "OK");
        assert_eq!(send_and_read_rsp(&mut client, "p15"), "00000000");
        let mut sim_guard = lock_unpoisoned(&inner);
        sim_guard.sim.write_register_or_mem(3, 0, 0x0800_0104);
        drop(sim_guard);
        assert_eq!(
            send_and_read_rsp(&mut client, "vCont;S"),
            "T05watch:20000020;"
        );

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }

    #[test]
    fn gdb_rsp_qsupported_and_target_xml_for_fpu_and_riscv() {
        let mut f4 = Simulator::new();
        f4.select_mcu("stm32f407zet6").unwrap();
        let f4_inner = make_inner(f4);
        let mut f4_handle = Some(start_gdb_server(Arc::clone(&f4_inner), 0).unwrap());
        let mut f4_client =
            TcpStream::connect(("127.0.0.1", f4_handle.as_ref().unwrap().port)).unwrap();
        f4_client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        let sup = send_and_read_rsp(&mut f4_client, "qSupported");
        assert!(sup.contains("PacketSize=1000"));
        assert!(sup.contains("qXfer:features:read+"));
        let xml_f4 = send_and_read_rsp(&mut f4_client, "qXfer:features:read:target.xml:0,fff");
        assert!(xml_f4.starts_with('l'));
        assert!(xml_f4.contains("org.gnu.gdb.arm.vfp"));
        assert_eq!(send_and_read_rsp(&mut f4_client, "D"), "OK");
        drop(f4_client);
        stop_gdb_server(&mut f4_handle);

        let mut rv = Simulator::new();
        rv.select_mcu("esp32-c3").unwrap();
        let rv_inner = make_inner(rv);
        let mut rv_handle = Some(start_gdb_server(Arc::clone(&rv_inner), 0).unwrap());
        let mut rv_client =
            TcpStream::connect(("127.0.0.1", rv_handle.as_ref().unwrap().port)).unwrap();
        rv_client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        let xml_rv = send_and_read_rsp(&mut rv_client, "qXfer:features:read:target.xml:0,fff");
        assert!(xml_rv.starts_with('l'));
        assert!(xml_rv.contains("org.gnu.gdb.riscv.cpu"));
        assert_eq!(send_and_read_rsp(&mut rv_client, "D"), "OK");
        drop(rv_client);
        stop_gdb_server(&mut rv_handle);
    }

    #[test]
    fn gdb_rsp_validates_write_lengths_and_naks_bad_checksum() {
        let mut sim = Simulator::new();
        sim.select_mcu("stm32f103c8t6").unwrap();
        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let mut client = TcpStream::connect(("127.0.0.1", handle.as_ref().unwrap().port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        client.write_all(b"$?#00").unwrap();
        client.flush().unwrap();
        let mut ack = [0u8; 1];
        client.read_exact(&mut ack).unwrap();
        assert_eq!(ack[0], b'-');

        assert_eq!(send_and_read_rsp(&mut client, "G00"), "E01");
        assert_eq!(send_and_read_rsp(&mut client, "M20000000,4:AA"), "E01");

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }

    #[test]
    fn gdb_rsp_vcont_and_escaped_binary_write_x() {
        let mut bin = vec![0xFFu8; 0x110];
        bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
        bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
        bin[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());

        let mut sim = Simulator::new();
        let prof = sim.select_mcu("stm32f103c8t6").unwrap();
        sim.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: prof.flash_base,
        })
        .unwrap();

        let inner = make_inner(sim);
        let mut handle = Some(start_gdb_server(Arc::clone(&inner), 0).unwrap());
        let mut client = TcpStream::connect(("127.0.0.1", handle.as_ref().unwrap().port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();

        assert_eq!(send_and_read_rsp(&mut client, "vCont?"), "vCont;c;C;s;S");

        let mut cmd = b"X20000040,4:".to_vec();
        for b in [0x23u8, 0x24, 0x2A, 0x7D] {
            cmd.push(b'}');
            cmd.push(b ^ 0x20);
        }
        assert_eq!(send_raw_and_read_rsp(&mut client, &cmd), "OK");
        assert_eq!(send_and_read_rsp(&mut client, "m20000040,4"), "23242a7d");
        assert_eq!(send_and_read_rsp(&mut client, "vCont;s"), "S05");

        assert_eq!(send_and_read_rsp(&mut client, "D"), "OK");
        drop(client);
        stop_gdb_server(&mut handle);
    }
}
