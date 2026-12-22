//! 零外部依赖虚拟 USB 主机（标准枚举状态机 + CDC-ACM / HID / MSC BOT）。

use std::collections::VecDeque;

use crate::ext_bus::{UsbHostBackend, UsbHostPacket};

/// USB 设备标准枚举阶段
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsbEnumStage {
    Idle,
    GetDeviceDesc,
    SetAddress,
    GetConfigDesc,
    SetConfiguration,
    Configured,
}

/// 虚拟 USB 主机支持的设备类协议
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsbHostClass {
    CdcAcm {
        data_ep_in: u8,
        data_ep_out: u8,
        echo: bool,
    },
    Hid {
        report_ep_in: u8,
        report_ep_out: u8,
    },
    MscBot {
        bulk_ep_in: u8,
        bulk_ep_out: u8,
    },
}

/// 内置零依赖虚拟 USB 主机：自动发送 GET_DESCRIPTOR / SET_ADDRESS / SET_CONFIGURATION，
/// 并支持 CDC-ACM 字节流回环、HID 报告轮询与 MSC BOT (CBW/CSW) 命令事务。
#[derive(Debug, Clone)]
pub struct VirtualUsbHost {
    pub class: UsbHostClass,
    pub stage: UsbEnumStage,
    pub assigned_addr: u8,
    pub selected_config: u8,
    pub device_desc: Vec<u8>,
    pub config_desc: Vec<u8>,
    pub cdc_rx_from_dev: Vec<u8>,
    pub hid_reports: VecDeque<Vec<u8>>,
    pub msc_rx_data: Vec<u8>,
    pub msc_last_csw: Option<(u32, u32, u8)>,
    msc_next_tag: u32,
    out_queue: VecDeque<UsbHostPacket>,
}

impl VirtualUsbHost {
    pub fn new(class: UsbHostClass) -> Self {
        Self {
            class,
            stage: UsbEnumStage::Idle,
            assigned_addr: 1,
            selected_config: 0,
            device_desc: Vec::new(),
            config_desc: Vec::new(),
            cdc_rx_from_dev: Vec::new(),
            hid_reports: VecDeque::new(),
            msc_rx_data: Vec::new(),
            msc_last_csw: None,
            msc_next_tag: 1,
            out_queue: VecDeque::new(),
        }
    }

    pub fn new_cdc_acm(data_ep_in: u8, data_ep_out: u8, echo: bool) -> Self {
        Self::new(UsbHostClass::CdcAcm {
            data_ep_in,
            data_ep_out,
            echo,
        })
    }

    pub fn new_hid(report_ep_in: u8, report_ep_out: u8) -> Self {
        Self::new(UsbHostClass::Hid {
            report_ep_in,
            report_ep_out,
        })
    }

    pub fn new_msc_bot(bulk_ep_in: u8, bulk_ep_out: u8) -> Self {
        Self::new(UsbHostClass::MscBot {
            bulk_ep_in,
            bulk_ep_out,
        })
    }

    pub fn queue_cdc_out(&mut self, data: &[u8]) {
        if let UsbHostClass::CdcAcm { data_ep_out, .. } = self.class {
            self.out_queue.push_back(UsbHostPacket {
                ep: data_ep_out,
                setup: false,
                data: data.to_vec(),
            });
        }
    }

    pub fn queue_hid_out_report(&mut self, report: &[u8]) {
        if let UsbHostClass::Hid { report_ep_out, .. } = self.class {
            self.out_queue.push_back(UsbHostPacket {
                ep: report_ep_out,
                setup: false,
                data: report.to_vec(),
            });
        }
    }

    fn push_msc_cbw(&mut self, transfer_len: u32, dir_in: bool, cb: &[u8]) -> Option<u32> {
        let UsbHostClass::MscBot { bulk_ep_out, .. } = self.class else {
            return None;
        };
        let tag = self.msc_next_tag;
        self.msc_next_tag = self.msc_next_tag.wrapping_add(1).max(1);
        let mut cbw = vec![0u8; 31];
        cbw[0..4].copy_from_slice(b"USBC");
        cbw[4..8].copy_from_slice(&tag.to_le_bytes());
        cbw[8..12].copy_from_slice(&transfer_len.to_le_bytes());
        cbw[12] = if dir_in { 0x80 } else { 0x00 };
        cbw[13] = 0; // LUN 0
        let cb_len = cb.len().min(16);
        cbw[14] = cb_len as u8;
        cbw[15..15 + cb_len].copy_from_slice(&cb[..cb_len]);
        self.out_queue.push_back(UsbHostPacket {
            ep: bulk_ep_out,
            setup: false,
            data: cbw,
        });
        Some(tag)
    }

    pub fn msc_send_inquiry(&mut self) -> Option<u32> {
        self.push_msc_cbw(36, true, &[0x12, 0x00, 0x00, 0x00, 36, 0x00])
    }

    pub fn msc_send_read_capacity10(&mut self) -> Option<u32> {
        self.push_msc_cbw(
            8,
            true,
            &[0x25, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        )
    }

    pub fn msc_send_read10(&mut self, lba: u32, blocks: u16) -> Option<u32> {
        let mut cb = [0u8; 10];
        cb[0] = 0x28; // READ(10)
        cb[2..6].copy_from_slice(&lba.to_be_bytes());
        cb[7..9].copy_from_slice(&blocks.to_be_bytes());
        self.push_msc_cbw((blocks as u32) * 512, true, &cb)
    }

    pub fn msc_send_write10(&mut self, lba: u32, blocks: u16, payload: &[u8]) -> Option<u32> {
        let mut cb = [0u8; 10];
        cb[0] = 0x2A; // WRITE(10)
        cb[2..6].copy_from_slice(&lba.to_be_bytes());
        cb[7..9].copy_from_slice(&blocks.to_be_bytes());
        let tag = self.push_msc_cbw((blocks as u32) * 512, false, &cb)?;
        if let UsbHostClass::MscBot { bulk_ep_out, .. } = self.class {
            self.out_queue.push_back(UsbHostPacket {
                ep: bulk_ep_out,
                setup: false,
                data: payload.to_vec(),
            });
        }
        Some(tag)
    }

    fn queue_setup(&mut self, setup: [u8; 8]) {
        self.out_queue.push_back(UsbHostPacket {
            ep: 0,
            setup: true,
            data: setup.to_vec(),
        });
    }

    fn handle_ep0_tx(&mut self, data: &[u8]) {
        match self.stage {
            UsbEnumStage::GetDeviceDesc => {
                if !data.is_empty() {
                    self.device_desc = data.to_vec();
                    self.stage = UsbEnumStage::SetAddress;
                    self.queue_setup([0x00, 0x05, self.assigned_addr, 0, 0, 0, 0, 0]);
                }
            }
            UsbEnumStage::SetAddress => {
                self.stage = UsbEnumStage::GetConfigDesc;
                self.queue_setup([0x80, 0x06, 0x00, 0x02, 0x00, 0x00, 64, 0x00]);
            }
            UsbEnumStage::GetConfigDesc => {
                if !data.is_empty() {
                    self.config_desc = data.to_vec();
                    let cfg = data.get(5).copied().filter(|&v| v != 0).unwrap_or(1);
                    self.selected_config = cfg;
                    self.stage = UsbEnumStage::SetConfiguration;
                    self.queue_setup([0x00, 0x09, cfg, 0, 0, 0, 0, 0]);
                }
            }
            UsbEnumStage::SetConfiguration => {
                self.stage = UsbEnumStage::Configured;
            }
            UsbEnumStage::Idle | UsbEnumStage::Configured => {}
        }
    }
}

impl UsbHostBackend for VirtualUsbHost {
    fn name(&self) -> &str {
        match self.class {
            UsbHostClass::CdcAcm { .. } => "virtual-usb-cdc-acm",
            UsbHostClass::Hid { .. } => "virtual-usb-hid",
            UsbHostClass::MscBot { .. } => "virtual-usb-msc-bot",
        }
    }

    fn reset(&mut self) {
        self.stage = UsbEnumStage::Idle;
        self.selected_config = 0;
        self.device_desc.clear();
        self.config_desc.clear();
        self.cdc_rx_from_dev.clear();
        self.hid_reports.clear();
        self.msc_rx_data.clear();
        self.msc_last_csw = None;
        self.out_queue.clear();
    }

    fn on_device_tx(&mut self, ep: u8, data: &[u8]) {
        if ep == 0 {
            self.handle_ep0_tx(data);
            return;
        }
        match self.class {
            UsbHostClass::CdcAcm {
                data_ep_in,
                data_ep_out,
                echo,
            } if ep == data_ep_in => {
                self.cdc_rx_from_dev.extend_from_slice(data);
                if echo && !data.is_empty() {
                    self.out_queue.push_back(UsbHostPacket {
                        ep: data_ep_out,
                        setup: false,
                        data: data.to_vec(),
                    });
                }
            }
            UsbHostClass::Hid { report_ep_in, .. } if ep == report_ep_in => {
                self.hid_reports.push_back(data.to_vec());
            }
            UsbHostClass::MscBot { bulk_ep_in, .. } if ep == bulk_ep_in => {
                if data.len() == 13 && &data[0..4] == b"USBS" {
                    let tag = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
                    let residue = u32::from_le_bytes([data[8], data[9], data[10], data[11]]);
                    let status = data[12];
                    self.msc_last_csw = Some((tag, residue, status));
                } else {
                    self.msc_rx_data.extend_from_slice(data);
                }
            }
            _ => {}
        }
    }

    fn poll_host_rx(&mut self) -> Option<UsbHostPacket> {
        if self.stage == UsbEnumStage::Idle && self.out_queue.is_empty() {
            self.stage = UsbEnumStage::GetDeviceDesc;
            return Some(UsbHostPacket {
                ep: 0,
                setup: true,
                data: vec![0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 18, 0x00],
            });
        }
        self.out_queue.pop_front()
    }

    fn state_summary(&self) -> String {
        format!(
            "stage={:?};addr={};cfg={}",
            self.stage, self.assigned_addr, self.selected_config
        )
    }

    fn host_write(&mut self, data: &[u8]) {
        match self.class {
            UsbHostClass::CdcAcm { .. } => self.queue_cdc_out(data),
            UsbHostClass::Hid { .. } => self.queue_hid_out_report(data),
            UsbHostClass::MscBot { .. } => {
                if data.is_empty() || data.eq_ignore_ascii_case(b"INQUIRY") {
                    let _ = self.msc_send_inquiry();
                }
            }
        }
    }

    fn take_host_rx(&mut self) -> Vec<u8> {
        match self.class {
            UsbHostClass::CdcAcm { .. } => std::mem::take(&mut self.cdc_rx_from_dev),
            UsbHostClass::Hid { .. } => {
                let mut out = Vec::new();
                while let Some(report) = self.hid_reports.pop_front() {
                    out.extend_from_slice(&report);
                }
                out
            }
            UsbHostClass::MscBot { .. } => std::mem::take(&mut self.msc_rx_data),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cdc_acm_full_enumeration_and_bulk_echo() {
        let mut host = VirtualUsbHost::new_cdc_acm(1, 1, true);
        let p0 = host.poll_host_rx().unwrap();
        assert_eq!(p0.ep, 0);
        assert!(p0.setup);
        assert_eq!(p0.data[1], 0x06); // GET_DESCRIPTOR
        assert_eq!(p0.data[3], 0x01); // DEVICE

        let dev_desc = [
            18u8, 1, 0x00, 0x02, 2, 0, 0, 64, 0, 0, 0, 0, 0, 1, 1, 2, 3, 1,
        ];
        host.on_device_tx(0, &dev_desc);

        let p1 = host.poll_host_rx().unwrap();
        assert_eq!(p1.data[1], 0x05); // SET_ADDRESS
        assert_eq!(p1.data[2], 1);
        host.on_device_tx(0, &[]);

        let p2 = host.poll_host_rx().unwrap();
        assert_eq!(p2.data[1], 0x06);
        assert_eq!(p2.data[3], 0x02); // CONFIG
        let cfg_desc = [9u8, 2, 9, 0, 1, 2, 0, 0x80, 50]; // bConfigurationValue = 2
        host.on_device_tx(0, &cfg_desc);

        let p3 = host.poll_host_rx().unwrap();
        assert_eq!(p3.data[1], 0x09); // SET_CONFIGURATION
        assert_eq!(p3.data[2], 2);
        host.on_device_tx(0, &[]);
        assert_eq!(host.stage, UsbEnumStage::Configured);
        assert_eq!(host.selected_config, 2);

        host.on_device_tx(1, b"PING");
        assert_eq!(host.cdc_rx_from_dev, b"PING");
        let echo = host.poll_host_rx().unwrap();
        assert_eq!(echo.ep, 1);
        assert!(!echo.setup);
        assert_eq!(echo.data, b"PING");
    }

    #[test]
    fn hid_reports_and_msc_bot_cbw_csw() {
        let mut hid = VirtualUsbHost::new_hid(1, 2);
        let init = hid.poll_host_rx().unwrap(); // triggers idle enum setup first
        assert!(init.setup);
        hid.on_device_tx(1, &[0x01, 0x04, 0x00, 0x00]);
        assert_eq!(hid.hid_reports.pop_front().unwrap(), &[0x01, 0x04, 0, 0]);
        hid.queue_hid_out_report(&[0x02, 0x01]);
        let out = hid.poll_host_rx().unwrap();
        assert_eq!(out.ep, 2);
        assert_eq!(out.data, &[0x02, 0x01]);

        let mut msc = VirtualUsbHost::new_msc_bot(1, 1);
        let _ = msc.poll_host_rx(); // consume initial GET_DESCRIPTOR
        let tag = msc.msc_send_inquiry().unwrap();
        let cbw = msc.poll_host_rx().unwrap();
        assert_eq!(cbw.data.len(), 31);
        assert_eq!(&cbw.data[0..4], b"USBC");
        assert_eq!(u32::from_le_bytes(cbw.data[4..8].try_into().unwrap()), tag);
        assert_eq!(cbw.data[15], 0x12); // INQUIRY

        let _rtag = msc.msc_send_read10(7, 2).unwrap();
        let rcbw = msc.poll_host_rx().unwrap();
        assert_eq!(rcbw.data[15], 0x28); // READ(10)
        assert_eq!(u32::from_be_bytes(rcbw.data[17..21].try_into().unwrap()), 7);
        assert_eq!(u16::from_be_bytes(rcbw.data[22..24].try_into().unwrap()), 2);

        msc.on_device_tx(1, b"DISKDATA");
        let mut csw = [0u8; 13];
        csw[0..4].copy_from_slice(b"USBS");
        csw[4..8].copy_from_slice(&tag.to_le_bytes());
        csw[12] = 0; // PASSED
        msc.on_device_tx(1, &csw);
        assert_eq!(msc.msc_rx_data, b"DISKDATA");
        assert_eq!(msc.msc_last_csw, Some((tag, 0, 0)));
    }
}
