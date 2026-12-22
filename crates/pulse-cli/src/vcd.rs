//! 零外部依赖 IEEE 1364 VCD (Value Change Dump) 波形记录器。

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::Path;

use pulse_sim::{EventV2, McuArch};

#[derive(Debug, Clone)]
pub(crate) struct VcdRecorder {
    arch: McuArch,
    clock_hz: u32,
    cycles_per_machine: u32,
    filter: Option<BTreeSet<String>>,
    last_values: BTreeMap<String, bool>,
    last_ts_ns: u64,
    /// 按单调时间戳分组的值变更记录: `(timestamp_ns, pin_name, level)`
    changes: Vec<(u64, String, bool)>,
    signals: BTreeSet<String>,
}

impl VcdRecorder {
    pub fn new(
        arch: McuArch,
        clock_hz: u32,
        cycles_per_machine: u32,
        pin_filter: Option<Vec<String>>,
    ) -> Self {
        let filter = pin_filter.map(|list| {
            list.into_iter()
                .map(|s| s.trim().to_ascii_uppercase())
                .filter(|s| !s.is_empty())
                .collect()
        });
        Self {
            arch,
            clock_hz: clock_hz.max(1),
            cycles_per_machine: cycles_per_machine.max(1),
            filter,
            last_values: BTreeMap::new(),
            last_ts_ns: 0,
            changes: Vec::new(),
            signals: BTreeSet::new(),
        }
    }

    #[inline]
    fn cycles_to_ns(&self, abs_cycle: u64) -> u64 {
        let raw_cycles = (abs_cycle as u128).saturating_mul(self.cycles_per_machine as u128);
        ((raw_cycles.saturating_mul(1_000_000_000)) / (self.clock_hz as u128)) as u64
    }

    fn record_pin(&mut self, ts_ns: u64, name: String, high: bool) {
        if let Some(filter) = &self.filter {
            if !filter.contains(&name) {
                return;
            }
        }
        let mono_ts = ts_ns.max(self.last_ts_ns);
        self.last_ts_ns = mono_ts;
        if self.last_values.get(&name).copied() == Some(high) {
            return;
        }
        self.last_values.insert(name.clone(), high);
        self.signals.insert(name.clone());
        self.changes.push((mono_ts, name, high));
    }

    /// 消费一条 `EventKind::PinChange` 事件（`frame_start_cycle` 为本帧起始绝对周期）
    pub fn push_pin_event(&mut self, frame_start_cycle: u64, ev: &EventV2) {
        let abs_cycle = frame_start_cycle.saturating_add(ev.cycle_offset as u64);
        let ts_ns = self.cycles_to_ns(abs_cycle);
        match self.arch {
            McuArch::Mcs51 => {
                let port = ev.channel;
                if port > 3 {
                    return;
                }
                let val = (ev.value & 0xFF) as u8;
                for bit in 0..8u8 {
                    let name = format!("P{port}.{bit}");
                    let high = ((val >> bit) & 1) != 0;
                    self.record_pin(ts_ns, name, high);
                }
            }
            McuArch::ArmCortexM => {
                let bank = (ev.pin_or_sub / 16) as u8;
                let pin = (ev.pin_or_sub % 16) as u8;
                if bank <= 8 {
                    let ch = (b'A' + bank) as char;
                    let name = format!("P{ch}{pin}");
                    self.record_pin(ts_ns, name, ev.value != 0);
                }
            }
            McuArch::Riscv32 => {
                let pin = ev.pin_or_sub;
                let name = format!("GPIO{pin}");
                self.record_pin(ts_ns, name, ev.value != 0);
            }
            McuArch::Xtensa => {
                let name = format!("GPIO{}", ev.pin_or_sub);
                self.record_pin(ts_ns, name, ev.value != 0);
            }
        }
    }

    fn vcd_id(index: usize) -> String {
        // IEEE 1364 合法标识符字符范围: '!' (33) ..= '~' (126), 共 94 个
        const BASE: usize = 94;
        let mut n = index;
        let mut out = String::new();
        loop {
            out.push((b'!' + (n % BASE) as u8) as char);
            n /= BASE;
            if n == 0 {
                break;
            }
            n -= 1;
        }
        out
    }

    pub fn to_vcd_string(&self) -> String {
        let mut out = String::new();
        out.push_str("$version Pulse VCD Exporter $end\n");
        out.push_str("$timescale 1ns $end\n");
        out.push_str("$scope module mcu $end\n");

        let mut id_map: BTreeMap<&str, String> = BTreeMap::new();
        for (idx, name) in self.signals.iter().enumerate() {
            let id = Self::vcd_id(idx);
            out.push_str(&format!("$var wire 1 {id} {name} $end\n"));
            id_map.insert(name.as_str(), id);
        }
        out.push_str("$upscope $end\n");
        out.push_str("$enddefinitions $end\n");

        if self.changes.is_empty() {
            out.push_str("#0\n");
            return out;
        }

        let mut cur_ts: Option<u64> = None;
        for (ts, name, high) in &self.changes {
            let id = &id_map[name.as_str()];
            let bit = if *high { '1' } else { '0' };
            if cur_ts != Some(*ts) {
                if cur_ts.is_none() && *ts == 0 {
                    out.push_str("$dumpvars\n");
                    out.push_str(&format!("{bit}{id}\n"));
                    cur_ts = Some(*ts);
                    continue;
                }
                if cur_ts == Some(0) && out.contains("$dumpvars\n") && !out.contains("$end\n#") {
                    out.push_str("$end\n");
                }
                out.push_str(&format!("#{ts}\n"));
                cur_ts = Some(*ts);
            }
            out.push_str(&format!("{bit}{id}\n"));
        }
        if cur_ts == Some(0) {
            out.push_str("$end\n");
        }
        out
    }

    pub fn write_to_file(&self, path: &Path) -> io::Result<()> {
        fs::write(path, self.to_vcd_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_sim::EventKind;

    #[test]
    fn formats_mcs51_arm_and_rv32_vcd_with_filter_and_dedup() {
        let mut rec = VcdRecorder::new(
            McuArch::ArmCortexM,
            100_000_000,
            1,
            Some(vec!["pa5".into(), "pb0".into()]),
        );
        // Unfiltered PA1 ignored
        rec.push_pin_event(
            0,
            &EventV2 {
                cycle_offset: 10,
                kind: EventKind::PinChange,
                channel: 0,
                pin_or_sub: 1,
                value: 1,
            },
        );
        // PA5 high @ 100ns, duplicate high ignored, then low @ 200ns
        for (cyc, val) in [(10u32, 1u32), (15, 1), (20, 0)] {
            rec.push_pin_event(
                0,
                &EventV2 {
                    cycle_offset: cyc,
                    kind: EventKind::PinChange,
                    channel: 0,
                    pin_or_sub: 5,
                    value: val,
                },
            );
        }
        // PB0 high @ 500ns
        rec.push_pin_event(
            0,
            &EventV2 {
                cycle_offset: 50,
                kind: EventKind::PinChange,
                channel: 1,
                pin_or_sub: 16,
                value: 1,
            },
        );

        let vcd = rec.to_vcd_string();
        assert!(vcd.contains("$timescale 1ns $end"));
        assert!(vcd.contains("$var wire 1 ! PA5 $end"));
        assert!(vcd.contains("$var wire 1 \" PB0 $end"));
        assert!(!vcd.contains("PA1"));
        assert!(vcd.contains("#100\n1!\n#200\n0!\n#500\n1\""));

        // MCS-51 expands port byte into P{port}.{bit}
        let mut m51 = VcdRecorder::new(McuArch::Mcs51, 12_000_000, 12, Some(vec!["P1.0".into()]));
        m51.push_pin_event(
            0,
            &EventV2 {
                cycle_offset: 0,
                kind: EventKind::PinChange,
                channel: 1,
                pin_or_sub: 1,
                value: 0x01,
            },
        );
        m51.push_pin_event(
            0,
            &EventV2 {
                cycle_offset: 100,
                kind: EventKind::PinChange,
                channel: 1,
                pin_or_sub: 1,
                value: 0x00,
            },
        );
        let m51_vcd = m51.to_vcd_string();
        assert!(m51_vcd.contains("$var wire 1 ! P1.0 $end"));
        assert!(m51_vcd.contains("$dumpvars\n1!\n$end\n#100000\n0!"));

        // RV32 uses GPIO{n}
        let mut rv = VcdRecorder::new(McuArch::Riscv32, 160_000_000, 1, None);
        rv.push_pin_event(
            0,
            &EventV2 {
                cycle_offset: 160,
                kind: EventKind::PinChange,
                channel: 0,
                pin_or_sub: 8,
                value: 1,
            },
        );
        assert!(rv.to_vcd_string().contains("GPIO8"));
    }
}
