use std::cmp;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{self, BufRead, ErrorKind, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process;

use pulse_sim::wire_v2::{decode_wire_v2, TlvType};
use pulse_sim::{EventKind, McuArch, McuProfile, Simulator, SourceStepMode, WatchpointKind};

use crate::cmd_disasm::format_disasm_tsv_lines;
use crate::cmd_run::{format_frame_state, is_halt_spin_loop};
use crate::{
    compile_with_sdcc_opts, load_firmware_into_sim, parse_hex_u32, resolve_profile_or_exit,
};

const DEFAULT_CONTINUE_CYCLES: u64 = 10_000_000;
const FRAME_BUDGET: u64 = 100_000;
const MAX_STEP_COUNT: usize = 1_000_000;

pub(crate) struct DebugSession {
    sim: Simulator,
    profile: &'static McuProfile,
    breakpoints: BTreeMap<u32, Option<String>>,
    watchpoints: Vec<(u32, u32, WatchpointKind)>,
    tx_bytes: Vec<u8>,
    last_frame: Vec<u8>,
    last_repeat_cmd: Option<String>,
    source_dirs: Vec<PathBuf>,
    source_cache: HashMap<String, Vec<String>>,
}

impl DebugSession {
    pub(crate) fn new(
        mut sim: Simulator,
        profile: &'static McuProfile,
        source_dirs: Vec<PathBuf>,
    ) -> Self {
        let last_frame = sim.take_frame();
        Self {
            sim,
            profile,
            breakpoints: BTreeMap::new(),
            watchpoints: Vec::new(),
            tx_bytes: Vec::new(),
            last_frame,
            last_repeat_cmd: None,
            source_dirs,
            source_cache: HashMap::new(),
        }
    }

    fn format_pc(&self, pc: u32) -> String {
        if self.profile.arch == McuArch::Mcs51 {
            format!("0x{pc:04X}")
        } else {
            format!("0x{pc:08X}")
        }
    }

    fn format_addr(&self, addr: u32) -> String {
        if self.profile.arch == McuArch::Mcs51 {
            format!("{addr:04X}")
        } else {
            format!("{addr:08X}")
        }
    }

    /// Take the latest frame, record it for register/IRAM/SFR inspection,
    /// and append any UART TX bytes emitted in this frame.
    fn drain_events(&mut self) -> Vec<u8> {
        let frame = self.sim.take_frame();
        let mut new_tx = Vec::new();
        if let Ok(dec) = decode_wire_v2(&frame) {
            for ev in &dec.events {
                if ev.kind == EventKind::UartTx {
                    let b = (ev.value & 0xFF) as u8;
                    new_tx.push(b);
                    self.tx_bytes.push(b);
                }
            }
        }
        self.last_frame = frame;
        new_tx
    }

    fn first_disasm_insn(&self, pc: u32) -> String {
        let tsv = self.sim.disassemble(pc, 1);
        let Some(line) = tsv.lines().find(|l| !l.trim().is_empty()) else {
            return String::new();
        };
        let cols: Vec<&str> = line.split('\t').collect();
        let mnem = cols.get(2).copied().unwrap_or("").trim();
        let ops = cols.get(3).copied().unwrap_or("").trim();
        if ops.is_empty() {
            mnem.to_string()
        } else {
            format!("{mnem} {ops}")
        }
    }

    fn load_source_lines(&mut self, file: &str) -> Option<&[String]> {
        if !self.source_cache.contains_key(file) {
            let mut found = None;
            let p = Path::new(file);
            if p.is_absolute() && p.is_file() {
                found = fs::read_to_string(p).ok();
            } else {
                let base_name = p.file_name();
                for dir in &self.source_dirs {
                    let cand = dir.join(file);
                    if cand.is_file() {
                        found = fs::read_to_string(&cand).ok();
                        if found.is_some() {
                            break;
                        }
                    }
                    if let Some(name) = base_name {
                        let cand2 = dir.join(name);
                        if cand2.is_file() {
                            found = fs::read_to_string(&cand2).ok();
                            if found.is_some() {
                                break;
                            }
                        }
                    }
                }
            }
            let content = found?;
            let lines = content.lines().map(ToString::to_string).collect();
            self.source_cache.insert(file.to_string(), lines);
        }
        self.source_cache.get(file).map(Vec::as_slice)
    }

    fn print_uart_chunk(out: &mut impl Write, chunk: &[u8]) -> io::Result<()> {
        if !chunk.is_empty() {
            writeln!(out, "[UART TX] {}", String::from_utf8_lossy(chunk))?;
        }
        Ok(())
    }

    fn print_location(
        &mut self,
        out: &mut impl Write,
        delta_cycles: Option<u64>,
        stop_reason: Option<&str>,
    ) -> io::Result<()> {
        if let Some(reason) = stop_reason {
            writeln!(out, "{reason}")?;
        }
        let pc = self.sim.pc();
        let total = self.sim.total_cycles();
        let insn = self.first_disasm_insn(pc);
        let cyc_info = match delta_cycles {
            Some(d) => format!("+{d} cyc, total {total}"),
            None => format!("total {total}"),
        };
        if insn.is_empty() {
            writeln!(out, "PC={} ({cyc_info})", self.format_pc(pc))?;
        } else {
            writeln!(out, "PC={} ({cyc_info})  {insn}", self.format_pc(pc))?;
        }
        let loc = self.sim.lookup_pc(pc).cloned();
        if let Some(loc) = loc {
            if let Some(lines) = self.load_source_lines(&loc.file) {
                let idx = loc.line.saturating_sub(1) as usize;
                if let Some(src_line) = lines.get(idx) {
                    writeln!(out, "  at {}:{}  {}", loc.file, loc.line, src_line.trim())?;
                } else {
                    writeln!(out, "  at {}:{}", loc.file, loc.line)?;
                }
            } else {
                writeln!(out, "  at {}:{}", loc.file, loc.line)?;
            }
        }
        Ok(())
    }

    fn stop_reason_for_status(&mut self, status: u8) -> String {
        match status {
            1 => {
                if let Some(wp) = self.sim.take_watchpoint_hit() {
                    format!(
                        "Watchpoint hit ({:?}) @ {}",
                        wp.kind,
                        self.format_pc(wp.addr)
                    )
                } else {
                    format!("Breakpoint hit @ {}", self.format_pc(self.sim.pc()))
                }
            }
            2 => format!("Fault @ {}", self.format_pc(self.sim.pc())),
            3 => "MCU halted / sleeping".to_string(),
            _ => String::new(),
        }
    }

    fn cmd_stepi(&mut self, args: &[&str], out: &mut impl Write) -> io::Result<()> {
        let count = match args.first() {
            Some(raw) => match raw.parse::<usize>() {
                Ok(n) if (1..=MAX_STEP_COUNT).contains(&n) => n,
                _ => {
                    writeln!(
                        out,
                        "Invalid step count '{raw}' (expected 1..={MAX_STEP_COUNT})"
                    )?;
                    return Ok(());
                }
            },
            None => 1,
        };
        let start_cycles = self.sim.total_cycles();
        let mut all_tx = Vec::new();
        let mut stop_reason: Option<String> = None;

        for i in 0..count {
            let _cycles = self.sim.step();
            all_tx.extend(self.drain_events());
            if let Some(wp) = self.sim.take_watchpoint_hit() {
                stop_reason = Some(format!(
                    "Watchpoint hit ({:?}) @ {} (after {} step(s))",
                    wp.kind,
                    self.format_pc(wp.addr),
                    i + 1
                ));
                break;
            }
            if i + 1 < count && self.breakpoints.contains_key(&self.sim.pc()) {
                stop_reason = Some(format!(
                    "Breakpoint hit @ {} (after {} step(s))",
                    self.format_pc(self.sim.pc()),
                    i + 1
                ));
                break;
            }
        }
        Self::print_uart_chunk(out, &all_tx)?;
        let delta = self.sim.total_cycles().saturating_sub(start_cycles);
        self.print_location(out, Some(delta), stop_reason.as_deref())
    }

    fn cmd_step_source(
        &mut self,
        mode: SourceStepMode,
        max_ins: usize,
        out: &mut impl Write,
    ) -> io::Result<()> {
        if !self.sim.debug_map().has_line_info() {
            writeln!(
                out,
                "No source line debug info (.cdb / ELF DWARF); falling back to single instruction step."
            )?;
            return self.cmd_stepi(&[], out);
        }
        let start_cycles = self.sim.total_cycles();
        let status = self.sim.step_source(mode, max_ins);
        let new_tx = self.drain_events();
        Self::print_uart_chunk(out, &new_tx)?;
        let delta = self.sim.total_cycles().saturating_sub(start_cycles);
        let reason = if status != 0 {
            Some(self.stop_reason_for_status(status))
        } else {
            None
        };
        self.print_location(out, Some(delta), reason.as_deref())
    }

    fn cmd_continue(&mut self, args: &[&str], out: &mut impl Write) -> io::Result<()> {
        let max_cycles = match args.first() {
            Some(raw) => match raw.parse::<u64>() {
                Ok(n) if n > 0 => n,
                _ => {
                    writeln!(out, "Invalid max_cycles '{raw}'")?;
                    return Ok(());
                }
            },
            None => DEFAULT_CONTINUE_CYCLES,
        };

        let start_cycles = self.sim.total_cycles();
        let mut all_tx = Vec::new();
        let mut executed = 0u64;
        // All pure-Rust cores check breakpoints after executing an instruction,
        // so calling `run_frame` directly safely leaves a breakpoint at current PC.
        let stop_reason = loop {
            let remaining = max_cycles.saturating_sub(executed);
            if remaining == 0 {
                break format!("Cycle limit reached ({max_cycles} cycles)");
            }
            let budget = cmp::min(FRAME_BUDGET, remaining);
            let prev = self.sim.total_cycles();
            let status = self.sim.run_frame(budget);
            all_tx.extend(self.drain_events());
            let step_delta = self.sim.total_cycles().saturating_sub(prev);
            executed += cmp::max(step_delta, 1);

            if status != 0 {
                break self.stop_reason_for_status(status);
            }
            if is_halt_spin_loop(&self.sim, self.profile.arch) {
                break format!(
                    "Stopped at tight halt loop @ {}",
                    self.format_pc(self.sim.pc())
                );
            }
        };

        Self::print_uart_chunk(out, &all_tx)?;
        let delta = self.sim.total_cycles().saturating_sub(start_cycles);
        self.print_location(out, Some(delta), Some(stop_reason.as_str()))
    }

    fn resolve_source_file(&self, raw_file: &str) -> Option<String> {
        let files = self.sim.debug_map().files();
        if raw_file.is_empty() {
            if let Some(loc) = self.sim.lookup_pc(self.sim.pc()) {
                return Some(loc.file.clone());
            }
            return files.into_iter().next();
        }
        if files.iter().any(|f| f == raw_file) {
            return Some(raw_file.to_string());
        }
        let target_base = Path::new(raw_file).file_name();
        files
            .into_iter()
            .find(|f| Path::new(f).file_name() == target_base)
    }

    fn cmd_break(&mut self, args: &[&str], out: &mut impl Write) -> io::Result<()> {
        let Some(target) = args.first().copied() else {
            writeln!(out, "Usage: b <hex_addr | file:line | :line>")?;
            return Ok(());
        };
        if let Some((raw_file, raw_line)) = target.rsplit_once(':') {
            let Ok(line) = raw_line.parse::<u32>() else {
                writeln!(out, "Invalid line number: {raw_line}")?;
                return Ok(());
            };
            let Some(file) = self.resolve_source_file(raw_file) else {
                writeln!(out, "Source file '{raw_file}' not found in debug symbols")?;
                return Ok(());
            };
            match self.sim.toggle_source_breakpoint(&file, line, true) {
                Some(addr) => {
                    let label = format!("{file}:{line}");
                    self.breakpoints.insert(addr, Some(label.clone()));
                    writeln!(out, "Breakpoint set @ {} ({label})", self.format_pc(addr))?;
                }
                None => {
                    writeln!(out, "No machine code mapped to {file}:{line}")?;
                }
            }
            return Ok(());
        }
        match parse_hex_u32(target) {
            Ok(addr) => {
                self.sim.set_breakpoint(addr, true);
                let loc_label = self
                    .sim
                    .lookup_pc(addr)
                    .map(|l| format!("{}:{}", l.file, l.line));
                self.breakpoints.insert(addr, loc_label.clone());
                match loc_label {
                    Some(lbl) => {
                        writeln!(out, "Breakpoint set @ {} ({lbl})", self.format_pc(addr))?
                    }
                    None => writeln!(out, "Breakpoint set @ {}", self.format_pc(addr))?,
                }
            }
            Err(e) => writeln!(out, "{e}")?,
        }
        Ok(())
    }

    fn cmd_delete_bp(&mut self, args: &[&str], out: &mut impl Write) -> io::Result<()> {
        let Some(target) = args.first().copied() else {
            writeln!(out, "Usage: d <hex_addr | all>")?;
            return Ok(());
        };
        if target.eq_ignore_ascii_case("all") {
            let count = self.breakpoints.len();
            let addrs: Vec<u32> = self.breakpoints.keys().copied().collect();
            for addr in addrs {
                self.sim.set_breakpoint(addr, false);
            }
            self.breakpoints.clear();
            writeln!(out, "Cleared {count} breakpoint(s)")?;
            return Ok(());
        }
        match parse_hex_u32(target) {
            Ok(addr) => {
                self.sim.set_breakpoint(addr, false);
                if self.breakpoints.remove(&addr).is_some() {
                    writeln!(out, "Deleted breakpoint @ {}", self.format_pc(addr))?;
                } else {
                    writeln!(out, "No breakpoint at {}", self.format_pc(addr))?;
                }
            }
            Err(e) => writeln!(out, "{e}")?,
        }
        Ok(())
    }

    fn cmd_list_bps(&self, out: &mut impl Write) -> io::Result<()> {
        if self.breakpoints.is_empty() {
            writeln!(out, "No breakpoints set.")?;
            return Ok(());
        }
        for (idx, (addr, label)) in self.breakpoints.iter().enumerate() {
            match label {
                Some(l) => writeln!(out, "#{:<2} {} ({l})", idx + 1, self.format_pc(*addr))?,
                None => writeln!(out, "#{:<2} {}", idx + 1, self.format_pc(*addr))?,
            }
        }
        Ok(())
    }

    fn parse_watch_args(args: &[&str]) -> Result<(u32, u32, WatchpointKind), String> {
        let Some(raw_addr) = args.first() else {
            return Err("Usage: w <hex_addr> [len=4] [w|r|rw]".to_string());
        };
        let addr = parse_hex_u32(raw_addr)?;
        let len = match args.get(1) {
            Some(s) => s
                .parse::<u32>()
                .ok()
                .filter(|&n| n > 0)
                .ok_or_else(|| format!("Invalid watchpoint length: {s}"))?,
            None => 4,
        };
        let kind = match args.get(2).map(|s| s.to_ascii_lowercase()).as_deref() {
            None | Some("w") | Some("write") => WatchpointKind::Write,
            Some("r") | Some("read") => WatchpointKind::Read,
            Some("rw") | Some("a") | Some("access") => WatchpointKind::Access,
            Some(other) => {
                return Err(format!(
                    "Invalid watchpoint kind '{other}' (expected w, r, or rw)"
                ))
            }
        };
        Ok((addr, len, kind))
    }

    fn cmd_watch(&mut self, args: &[&str], enable: bool, out: &mut impl Write) -> io::Result<()> {
        let (addr, len, kind) = match Self::parse_watch_args(args) {
            Ok(v) => v,
            Err(e) => {
                writeln!(out, "{e}")?;
                return Ok(());
            }
        };
        let ok = self.sim.set_watchpoint(addr, len, kind, enable);
        if !ok {
            writeln!(
                out,
                "Hardware watchpoints are not supported on {} ({}).",
                self.profile.name,
                self.profile.arch.as_str()
            )?;
            return Ok(());
        }
        if enable {
            if !self.watchpoints.contains(&(addr, len, kind)) {
                self.watchpoints.push((addr, len, kind));
            }
            writeln!(
                out,
                "Watchpoint set: {:?} {} ({len} byte(s))",
                kind,
                self.format_pc(addr)
            )?;
        } else {
            self.watchpoints.retain(|x| *x != (addr, len, kind));
            writeln!(
                out,
                "Watchpoint removed: {:?} {} ({len} byte(s))",
                kind,
                self.format_pc(addr)
            )?;
        }
        Ok(())
    }

    fn cmd_regs(&self, out: &mut impl Write) -> io::Result<()> {
        if let Some(lines) = format_frame_state(&self.last_frame, self.profile) {
            for line in lines {
                writeln!(out, "{line}")?;
            }
        } else {
            writeln!(out, "PC={}", self.format_pc(self.sim.pc()))?;
        }
        Ok(())
    }

    fn cmd_disasm(&self, args: &[&str], out: &mut impl Write) -> io::Result<()> {
        let mut start = self.sim.pc();
        let mut count = 10usize;
        match args.len() {
            0 => {}
            1 => {
                // Allow `dasm 12` to mean count=12 when <= 256 and pure decimal digits,
                // or hex address when prefixed with 0x or longer.
                let arg = args[0];
                if !arg.starts_with("0x")
                    && !arg.starts_with("0X")
                    && arg.len() <= 3
                    && arg.chars().all(|c| c.is_ascii_digit())
                {
                    if let Ok(n) = arg.parse::<usize>() {
                        count = n.clamp(1, 256);
                    }
                } else {
                    match parse_hex_u32(arg) {
                        Ok(a) => start = a,
                        Err(e) => {
                            writeln!(out, "{e}")?;
                            return Ok(());
                        }
                    }
                }
            }
            _ => {
                match parse_hex_u32(args[0]) {
                    Ok(a) => start = a,
                    Err(e) => {
                        writeln!(out, "{e}")?;
                        return Ok(());
                    }
                }
                match args[1].parse::<usize>() {
                    Ok(n) => count = n.clamp(1, 256),
                    Err(_) => {
                        writeln!(out, "Invalid instruction count: {}", args[1])?;
                        return Ok(());
                    }
                }
            }
        }

        let cur_pc = self.sim.pc();
        let tsv = self.sim.disassemble(start, count);
        for line in format_disasm_tsv_lines(&tsv, self.sim.debug_map()) {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('<') {
                writeln!(out, "{line}")?;
                continue;
            }
            let addr_tok = trimmed.split_whitespace().next().unwrap_or("");
            let addr_val = parse_hex_u32(addr_tok).ok();
            let prefix = if addr_val == Some(cur_pc) {
                "=> "
            } else if addr_val.is_some_and(|a| self.breakpoints.contains_key(&a)) {
                "*  "
            } else {
                "   "
            };
            writeln!(out, "{prefix}{line}")?;
        }
        Ok(())
    }

    fn cmd_list_source(&mut self, args: &[&str], out: &mut impl Write) -> io::Result<()> {
        let cur_loc = self.sim.lookup_pc(self.sim.pc()).cloned();
        let file = match cur_loc.as_ref() {
            Some(l) => l.file.clone(),
            None => match self.sim.debug_map().files().into_iter().next() {
                Some(f) => f,
                None => {
                    writeln!(out, "No source file info loaded.")?;
                    return Ok(());
                }
            },
        };
        let center_line = match args.first() {
            Some(raw) => match raw.parse::<u32>() {
                Ok(n) if n > 0 => n,
                _ => {
                    writeln!(out, "Invalid line number: {raw}")?;
                    return Ok(());
                }
            },
            None => cur_loc.as_ref().map(|l| l.line).unwrap_or(1),
        };
        let radius = match args.get(1) {
            Some(raw) => raw.parse::<u32>().unwrap_or(5).min(50),
            None => 5,
        };
        let cur_line = cur_loc.as_ref().filter(|l| l.file == file).map(|l| l.line);
        let Some(lines) = self.load_source_lines(&file) else {
            writeln!(out, "Source file not found on disk: {file}")?;
            return Ok(());
        };
        let total = lines.len() as u32;
        if total == 0 {
            writeln!(out, "{file} is empty.")?;
            return Ok(());
        }
        let start = center_line.saturating_sub(radius).max(1);
        let end = center_line.saturating_add(radius).min(total);
        writeln!(out, "--- {file} ({start}..={end}) ---")?;
        for ln in start..=end {
            let marker = if cur_line == Some(ln) { "=> " } else { "   " };
            writeln!(out, "{marker}{ln:>4} | {}", lines[(ln - 1) as usize])?;
        }
        Ok(())
    }

    fn read_mcs51_payload(&self) -> Option<&[u8]> {
        let dec = decode_wire_v2(&self.last_frame).ok()?;
        for tlv in &dec.tlvs {
            if TlvType::from_u8(tlv.raw_type) == Some(TlvType::CoreRegsMcs51)
                && tlv.payload.len() >= 392
            {
                return Some(tlv.payload);
            }
        }
        None
    }

    fn cmd_examine(&self, args: &[&str], out: &mut impl Write) -> io::Result<()> {
        if args.is_empty() {
            if self.profile.arch == McuArch::Mcs51 {
                writeln!(out, "Usage: x [iram|sfr|rom|xram] <hex_addr> [len=64]")?;
            } else {
                writeln!(out, "Usage: x [mem|flash|sram|mmio] <hex_addr> [len=64]")?;
            }
            return Ok(());
        }
        let known_spaces: &[&str] = if self.profile.arch == McuArch::Mcs51 {
            &["iram", "sfr", "rom", "code", "xram"]
        } else {
            &["mem", "flash", "rom", "sram", "ram", "mmio"]
        };
        let first_lower = args[0].to_ascii_lowercase();
        let (explicit_space, addr_idx) = if known_spaces.contains(&first_lower.as_str()) {
            (Some(first_lower.as_str()), 1)
        } else {
            (None, 0)
        };
        let Some(raw_addr) = args.get(addr_idx) else {
            writeln!(out, "Missing hex address for `x`.")?;
            return Ok(());
        };
        let addr = match parse_hex_u32(raw_addr) {
            Ok(a) => a,
            Err(e) => {
                writeln!(out, "{e}")?;
                return Ok(());
            }
        };
        let len = match args.get(addr_idx + 1) {
            Some(raw) => match raw.parse::<u32>() {
                Ok(n) if n > 0 => n.min(4096),
                _ => {
                    writeln!(out, "Invalid length: {raw}")?;
                    return Ok(());
                }
            },
            None => 64,
        };

        let (label, bytes) = if self.profile.arch == McuArch::Mcs51 {
            let space = explicit_space.unwrap_or(if addr < 0x100 { "iram" } else { "rom" });
            match space {
                "iram" => {
                    let Some(payload) = self.read_mcs51_payload() else {
                        writeln!(out, "MCS-51 snapshot unavailable.")?;
                        return Ok(());
                    };
                    let iram = &payload[8..264];
                    let start = (addr as usize).min(iram.len());
                    let end = start.saturating_add(len as usize).min(iram.len());
                    ("IRAM", iram[start..end].to_vec())
                }
                "sfr" => {
                    let Some(payload) = self.read_mcs51_payload() else {
                        writeln!(out, "MCS-51 snapshot unavailable.")?;
                        return Ok(());
                    };
                    let sfr = &payload[264..392];
                    let rel = addr.saturating_sub(0x80) as usize;
                    let start = rel.min(sfr.len());
                    let end = start.saturating_add(len as usize).min(sfr.len());
                    ("SFR", sfr[start..end].to_vec())
                }
                "xram" => ("XRAM", self.sim.read_memory(1, addr, len)),
                _ => ("ROM", self.sim.read_memory(0, addr, len)),
            }
        } else {
            let space = explicit_space.unwrap_or("mem");
            match space {
                "flash" | "rom" => ("FLASH", self.sim.read_memory(0, addr, len)),
                "sram" | "ram" => ("SRAM", self.sim.read_memory(1, addr, len)),
                _ => ("MEM", self.sim.read_memory(2, addr, len)),
            }
        };

        if bytes.is_empty() {
            writeln!(
                out,
                "{label} @ {}: (empty / out of range)",
                self.format_pc(addr)
            )?;
            return Ok(());
        }
        writeln!(
            out,
            "{label} @ {} ({} byte(s)):",
            self.format_pc(addr),
            bytes.len()
        )?;
        for (row_idx, chunk) in bytes.chunks(16).enumerate() {
            let row_addr = addr.wrapping_add((row_idx * 16) as u32);
            let mut hex_part = String::with_capacity(49);
            let mut ascii_part = String::with_capacity(16);
            for (i, &b) in chunk.iter().enumerate() {
                if i == 8 {
                    hex_part.push(' ');
                }
                hex_part.push_str(&format!("{b:02X} "));
                ascii_part.push(if (0x20..=0x7E).contains(&b) {
                    b as char
                } else {
                    '.'
                });
            }
            writeln!(
                out,
                "{}: {:<49} |{ascii_part}|",
                self.format_addr(row_addr),
                hex_part
            )?;
        }
        Ok(())
    }

    fn cmd_backtrace(&self, out: &mut impl Write) -> io::Result<()> {
        let tsv = self.sim.get_call_stack_tsv();
        if tsv.trim().is_empty() {
            writeln!(out, "Call stack unavailable.")?;
            return Ok(());
        }
        for (idx, line) in tsv.lines().enumerate() {
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() < 6 {
                continue;
            }
            let pc = u32::from_str_radix(cols[0], 16).unwrap_or(0);
            let sp = u32::from_str_radix(cols[1], 16).unwrap_or(0);
            let func = if cols[2].is_empty() { "??" } else { cols[2] };
            let off = cols[3];
            let file = cols[4];
            let ln = cols[5];
            let loc = if !file.is_empty() && ln != "0" {
                format!(" at {file}:{ln}")
            } else {
                String::new()
            };
            writeln!(
                out,
                "#{idx:<2} {} in {func}+0x{off}{loc} (SP={})",
                self.format_pc(pc),
                self.format_pc(sp)
            )?;
        }
        Ok(())
    }

    fn cmd_locals(&self, args: &[&str], out: &mut impl Write) -> io::Result<()> {
        let frame_idx = args
            .first()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        let tsv = self.sim.get_frame_locals_tsv(frame_idx);
        if tsv.trim().is_empty() {
            writeln!(out, "No local variables for frame #{frame_idx}.")?;
            return Ok(());
        }
        writeln!(out, "Locals (frame #{frame_idx}):")?;
        for line in tsv.lines() {
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() < 5 {
                continue;
            }
            let kind = if cols[4] == "1" { "param" } else { "local" };
            let val = if cols[3].is_empty() {
                "<unavailable>".to_string()
            } else {
                format!("0x{}", cols[3])
            };
            writeln!(
                out,
                "  {:<16} {:<5} {:<10} {}B  {val}",
                cols[0], kind, cols[1], cols[2]
            )?;
        }
        Ok(())
    }

    fn cmd_globals(&self, out: &mut impl Write) -> io::Result<()> {
        let tsv = self.sim.get_globals_tsv();
        if tsv.trim().is_empty() {
            writeln!(out, "No global symbols loaded.")?;
            return Ok(());
        }
        writeln!(out, "Globals:")?;
        for line in tsv.lines() {
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() < 3 {
                continue;
            }
            let size = cols.get(3).copied().unwrap_or("?");
            writeln!(
                out,
                "  {:<20} {:<6} 0x{}  ({size}B)",
                cols[0], cols[1], cols[2]
            )?;
        }
        Ok(())
    }

    fn cmd_uart(&mut self, rest: &str, out: &mut impl Write) -> io::Result<()> {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            if self.tx_bytes.is_empty() {
                writeln!(out, "UART TX: (no data)")?;
            } else {
                writeln!(
                    out,
                    "UART TX ({} bytes): {}",
                    self.tx_bytes.len(),
                    String::from_utf8_lossy(&self.tx_bytes)
                )?;
            }
            return Ok(());
        }
        if trimmed.eq_ignore_ascii_case("clear") {
            self.tx_bytes.clear();
            writeln!(out, "UART TX buffer cleared.")?;
            return Ok(());
        }
        if let Some(rx) = trimmed.strip_prefix("rx ") {
            let accepted = self.sim.uart_rx_bytes(rx.as_bytes());
            writeln!(out, "Injected {accepted}/{} UART RX byte(s).", rx.len())?;
            return Ok(());
        }
        writeln!(out, "Usage: uart | uart rx <text> | uart clear")
    }

    fn cmd_plugin(&mut self, rest: &str, out: &mut impl Write) -> io::Result<()> {
        let trimmed = rest.trim();
        let mut it = trimmed.split_whitespace();
        match it.next() {
            None | Some("list") | Some("ls") => {
                let json = self.sim.list_loaded_plugins_json();
                writeln!(out, "Plugins: {json}")
            }
            Some("clear") => {
                self.sim.clear_plugins();
                writeln!(out, "Cleared all loaded peripheral plugins.")
            }
            Some("load") => {
                let Some(arg) = trimmed
                    .strip_prefix("load")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return writeln!(out, "Usage: plugin load <path.json|lib.so[:spec]>");
                };
                match crate::load_cli_plugin_arg(&mut self.sim, arg) {
                    Ok(summary) => writeln!(out, "Loaded plugin: {summary}"),
                    Err(e) => writeln!(out, "Error loading plugin: {e}"),
                }
            }
            _ => writeln!(
                out,
                "Usage: plugin list | plugin load <path[:spec]> | plugin clear"
            ),
        }
    }

    fn print_help(out: &mut impl Write) -> io::Result<()> {
        writeln!(out, "Pulse CLI Debugger Commands:")?;
        writeln!(
            out,
            "  si [N] / stepi [N]      Step N instructions (default 1)"
        )?;
        writeln!(
            out,
            "  s / step                Source step into (requires .cdb / ELF DWARF)"
        )?;
        writeln!(out, "  n / next                Source step over")?;
        writeln!(
            out,
            "  fin / finish            Step out of current function"
        )?;
        writeln!(
            out,
            "  c [max_cycles]          Continue until breakpoint, fault, halt, or limit"
        )?;
        writeln!(out, "  b <hex|file:line|:line> Set breakpoint")?;
        writeln!(out, "  d <hex|all>             Delete breakpoint(s)")?;
        writeln!(out, "  bl / info b             List breakpoints")?;
        writeln!(
            out,
            "  w <hex> [len] [w|r|rw]  Set hardware watchpoint (8051 / Cortex-M / RISC-V; QEMU targets unsupported)"
        )?;
        writeln!(out, "  dw <hex> [len] [w|r|rw] Delete hardware watchpoint")?;
        writeln!(
            out,
            "  regs / info regs        Show CPU registers and GPIO/port levels"
        )?;
        writeln!(
            out,
            "  dasm [addr|count] [n]   Disassemble around PC or address"
        )?;
        writeln!(
            out,
            "  l [line] [radius]       List source lines around PC or line"
        )?;
        writeln!(
            out,
            "  x [space] <hex> [len]   Hex dump memory (iram/sfr/rom/xram or mem/flash/sram)"
        )?;
        writeln!(out, "  bt / backtrace          Show call stack")?;
        writeln!(
            out,
            "  locals [frame]          Show local variables / parameters"
        )?;
        writeln!(out, "  globals                 List global symbols")?;
        writeln!(
            out,
            "  uart [rx <text>|clear]  Inspect UART TX, inject RX, or clear buffer"
        )?;
        writeln!(
            out,
            "  plugin [list|load <p>|clear] Manage runtime peripheral plugins"
        )?;
        writeln!(
            out,
            "  reset                   Reset MCU and clear UART TX buffer"
        )?;
        writeln!(out, "  h / help / ?            Show this help")?;
        writeln!(out, "  q / quit / exit         Quit debugger")
    }

    pub(crate) fn exec_line(&mut self, raw_line: &str, out: &mut impl Write) -> io::Result<bool> {
        let trimmed = raw_line.trim();
        let effective = if trimmed.is_empty() {
            match self.last_repeat_cmd.clone() {
                Some(prev) => prev,
                None => return Ok(true),
            }
        } else {
            trimmed.to_string()
        };

        let parts: Vec<&str> = effective.split_whitespace().collect();
        let Some(cmd) = parts.first().copied() else {
            return Ok(true);
        };
        let lower = cmd.to_ascii_lowercase();
        let args = &parts[1..];

        match lower.as_str() {
            "si" | "stepi" => {
                self.last_repeat_cmd = Some(effective.clone());
                self.cmd_stepi(args, out)?;
            }
            "s" | "step" => {
                self.last_repeat_cmd = Some(effective.clone());
                self.cmd_step_source(SourceStepMode::Into, 200_000, out)?;
            }
            "n" | "next" => {
                self.last_repeat_cmd = Some(effective.clone());
                self.cmd_step_source(SourceStepMode::Over, 500_000, out)?;
            }
            "fin" | "finish" => {
                self.last_repeat_cmd = Some(effective.clone());
                self.cmd_step_source(SourceStepMode::Out, 500_000, out)?;
            }
            "c" | "continue" => {
                self.last_repeat_cmd = Some(effective.clone());
                self.cmd_continue(args, out)?;
            }
            "b" | "break" => self.cmd_break(args, out)?,
            "d" | "del" | "delete" => self.cmd_delete_bp(args, out)?,
            "bl" | "breakpoints" => self.cmd_list_bps(out)?,
            "info" => match args.first().map(|s| s.to_ascii_lowercase()).as_deref() {
                Some("b" | "break" | "breakpoints") => self.cmd_list_bps(out)?,
                Some("r" | "reg" | "regs" | "registers") => self.cmd_regs(out)?,
                _ => writeln!(out, "Usage: info <b|regs>")?,
            },
            "i" if matches!(
                args.first().map(|s| s.to_ascii_lowercase()).as_deref(),
                Some("r" | "reg" | "regs")
            ) =>
            {
                self.cmd_regs(out)?
            }
            "i" if matches!(
                args.first().map(|s| s.to_ascii_lowercase()).as_deref(),
                Some("b" | "break")
            ) =>
            {
                self.cmd_list_bps(out)?
            }
            "w" | "watch" => self.cmd_watch(args, true, out)?,
            "dw" | "unwatch" => self.cmd_watch(args, false, out)?,
            "regs" | "r_info" | "reg" => self.cmd_regs(out)?,
            "dasm" | "disasm" | "u" => self.cmd_disasm(args, out)?,
            "l" | "list" => {
                self.last_repeat_cmd = Some(effective.clone());
                self.cmd_list_source(args, out)?;
            }
            "x" => self.cmd_examine(args, out)?,
            "bt" | "backtrace" => self.cmd_backtrace(out)?,
            "locals" => self.cmd_locals(args, out)?,
            "globals" => self.cmd_globals(out)?,
            "uart" => {
                let rest = effective
                    .split_once(char::is_whitespace)
                    .map(|(_, r)| r)
                    .unwrap_or("");
                self.cmd_uart(rest, out)?;
            }
            "plugin" | "plugins" => {
                let rest = effective
                    .split_once(char::is_whitespace)
                    .map(|(_, r)| r)
                    .unwrap_or("");
                self.cmd_plugin(rest, out)?;
            }
            "reset" | "rst" => {
                self.sim.reset();
                self.tx_bytes.clear();
                let _ = self.drain_events();
                self.print_location(out, None, Some("MCU reset."))?;
            }
            "h" | "help" | "?" => Self::print_help(out)?,
            "q" | "quit" | "exit" => return Ok(false),
            other => {
                writeln!(out, "Unknown command '{other}'. Type `help` for commands.")?;
            }
        }
        Ok(true)
    }
}

fn collect_source_dirs(input_path: &Path, resolved_path: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if !dirs.contains(&p) {
            dirs.push(p);
        }
    };
    for p in [resolved_path, input_path] {
        if let Some(parent) = p.parent().filter(|d| !d.as_os_str().is_empty()) {
            push_unique(parent.to_path_buf());
            let sibling_src = parent.join("../src");
            if sibling_src.is_dir() {
                push_unique(sibling_src);
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        push_unique(cwd);
    }
    dirs
}

fn print_debug_usage() {
    crate::outln!("Usage:");
    crate::outln!(
        "  pulse-cli debug <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--cdb FILE] [--base-addr HEX] [--uart-rx \"...\"] [--plugin PATH[:SPEC]] [--cmd \"c1; c2\"]"
    );
    crate::outln!();
    crate::outln!("Options:");
    crate::outln!("  --mcu ID         Target MCU model ID (default: stc89c52rc)");
    crate::outln!(
        "  --cdb FILE       Explicit SDCC .cdb debug symbol file (auto-detected next to .ihx/.hex)"
    );
    crate::outln!("  --base-addr HEX  Load base address for raw .bin firmware");
    crate::outln!("  --uart-rx TEXT   Pre-inject bytes into UART RX buffer before debugging");
    crate::outln!(
        "  --plugin P[:S]   Load peripheral plugin (.json manifest or native .so/.dylib/.dll)"
    );
    crate::outln!("  --cmd \"...\"      Execute semicolon-separated debugger commands and exit");
}

pub(crate) fn cmd_debug(args: &[String]) {
    let mut fw_path: Option<String> = None;
    let mut mcu_id: Option<String> = None;
    let mut cdb_path: Option<PathBuf> = None;
    let mut base_addr: Option<u32> = None;
    let mut uart_rx: Option<String> = None;
    let mut plugins: Vec<String> = Vec::new();
    let mut script_cmds: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--help" | "-h" => {
                print_debug_usage();
                let mut out = io::stdout().lock();
                let _ = DebugSession::print_help(&mut out);
                return;
            }
            "--mcu" => {
                i += 1;
                match args.get(i) {
                    Some(v) => mcu_id = Some(v.clone()),
                    None => {
                        eprintln!("Missing value for --mcu");
                        process::exit(1);
                    }
                }
            }
            "--cdb" => {
                i += 1;
                match args.get(i) {
                    Some(v) => cdb_path = Some(PathBuf::from(v)),
                    None => {
                        eprintln!("Missing value for --cdb");
                        process::exit(1);
                    }
                }
            }
            "--base-addr" => {
                i += 1;
                match args.get(i) {
                    Some(raw) => match parse_hex_u32(raw) {
                        Ok(a) => base_addr = Some(a),
                        Err(e) => {
                            eprintln!("{e}");
                            process::exit(1);
                        }
                    },
                    None => {
                        eprintln!("Missing value for --base-addr");
                        process::exit(1);
                    }
                }
            }
            "--uart-rx" => {
                i += 1;
                match args.get(i) {
                    Some(v) => uart_rx = Some(v.clone()),
                    None => {
                        eprintln!("Missing value for --uart-rx");
                        process::exit(1);
                    }
                }
            }
            "--cmd" => {
                i += 1;
                match args.get(i) {
                    Some(v) => script_cmds.push(v.clone()),
                    None => {
                        eprintln!("Missing value for --cmd");
                        process::exit(1);
                    }
                }
            }
            "--plugin" => {
                i += 1;
                match args.get(i) {
                    Some(v) => plugins.push(v.clone()),
                    None => {
                        eprintln!("Missing value for --plugin");
                        process::exit(1);
                    }
                }
            }
            other if other.starts_with('-') => {
                eprintln!("Unknown option: {other}");
                print_debug_usage();
                process::exit(1);
            }
            other if fw_path.is_none() => fw_path = Some(other.to_string()),
            other => {
                eprintln!("Unexpected argument: {other}");
                process::exit(1);
            }
        }
        i += 1;
    }

    let Some(fw_str) = fw_path else {
        eprintln!("Missing firmware path.");
        print_debug_usage();
        process::exit(1);
    };

    let profile = resolve_profile_or_exit(mcu_id.as_deref());
    let input_path = PathBuf::from(&fw_str);
    let is_c = input_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("c"));

    let resolved_path = if profile.arch == McuArch::Mcs51 && is_c {
        match compile_with_sdcc_opts(&input_path, true) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("Error: {e}");
                process::exit(1);
            }
        }
    } else {
        input_path.clone()
    };

    let mut sim = match Simulator::try_with_profile(profile) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Error: {e}");
            process::exit(1);
        }
    };
    for raw_plugin in &plugins {
        match crate::load_cli_plugin_arg(&mut sim, raw_plugin) {
            Ok(summary) => eprintln!("Loaded plugin: {summary}"),
            Err(e) => {
                eprintln!("Error loading plugin '{raw_plugin}': {e}");
                process::exit(1);
            }
        }
    }
    let loaded = match load_firmware_into_sim(&mut sim, &resolved_path, profile, base_addr) {
        Ok(n) => n,
        Err(e) => {
            eprintln!("Error: {e}");
            process::exit(1);
        }
    };

    let mut debug_note = String::new();
    if let Some(explicit_cdb) = cdb_path {
        match fs::read_to_string(&explicit_cdb) {
            Ok(text) => {
                sim.load_cdb(&text);
                debug_note = format!(" · CDB: {}", explicit_cdb.display());
            }
            Err(e) => {
                eprintln!("Error reading CDB {}: {e}", explicit_cdb.display());
                process::exit(1);
            }
        }
    } else if !sim.debug_map().is_empty() {
        debug_note = " · DWARF/ELF symbols loaded".to_string();
    } else {
        let ext = resolved_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if matches!(ext.as_str(), "ihx" | "hex" | "ihex") {
            let sibling_cdb = resolved_path.with_extension("cdb");
            if sibling_cdb.is_file() {
                if let Ok(text) = fs::read_to_string(&sibling_cdb) {
                    sim.load_cdb(&text);
                    debug_note = format!(" · CDB (auto): {}", sibling_cdb.display());
                }
            }
        }
    }

    if let Some(rx_str) = uart_rx.as_deref() {
        sim.uart_rx_bytes(rx_str.as_bytes());
    }

    let source_dirs = collect_source_dirs(&input_path, &resolved_path);
    let mut session = DebugSession::new(sim, profile, source_dirs);

    let stdout = io::stdout();
    let mut out = stdout.lock();
    let res = (|| -> io::Result<()> {
        writeln!(
            out,
            "Pulse CLI Debugger · {} ({}, {}) · Loaded {loaded} bytes{debug_note}",
            profile.name,
            profile.id,
            profile.arch.as_str()
        )?;
        session.print_location(&mut out, None, None)?;

        if !script_cmds.is_empty() {
            for batch in &script_cmds {
                for raw in batch.split(';') {
                    let cmd = raw.trim();
                    if cmd.is_empty() {
                        continue;
                    }
                    if !session.exec_line(cmd, &mut out)? {
                        return Ok(());
                    }
                }
            }
            return Ok(());
        }

        let stdin = io::stdin();
        let is_tty = stdin.is_terminal();
        if is_tty {
            writeln!(out, "Type `help` for commands, `q` to quit.")?;
        }
        let mut line = String::new();
        let mut reader = stdin.lock();
        loop {
            if is_tty {
                write!(out, "(pulse) ")?;
                out.flush()?;
            }
            line.clear();
            let n = reader.read_line(&mut line)?;
            if n == 0 {
                break;
            }
            if !session.exec_line(&line, &mut out)? {
                break;
            }
        }
        Ok(())
    })();

    if let Err(err) = res {
        if err.kind() == ErrorKind::BrokenPipe {
            process::exit(0);
        }
        eprintln!("I/O error: {err}");
        process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_sim::mcu_profile::PROFILE_STC89C52RC;
    use pulse_sim::FirmwareImage;

    fn make_session(ihx: &str) -> DebugSession {
        let mut sim = Simulator::try_with_profile(&PROFILE_STC89C52RC).unwrap();
        sim.load_firmware(FirmwareImage::IntelHex(ihx)).unwrap();
        DebugSession::new(sim, &PROFILE_STC89C52RC, Vec::new())
    }

    fn run(session: &mut DebugSession, cmd: &str) -> (bool, String) {
        let mut buf = Vec::new();
        let cont = session.exec_line(cmd, &mut buf).unwrap();
        (cont, String::from_utf8(buf).unwrap())
    }

    #[test]
    fn mcs51_step_breakpoint_continue_and_inspect() {
        // 0000: 00 (NOP)
        // 0001: 74 55 (MOV A, #0x55)
        // 0003: 80 FE (SJMP $)
        let ihx = ":0500000000745580FEB4\n:00000001FF\n";
        let mut sess = make_session(ihx);

        let (cont, out1) = run(&mut sess, "si");
        assert!(cont);
        assert!(out1.contains("PC=0x0001"), "{out1}");

        // Empty line repeats `si`
        let (_, out2) = run(&mut sess, "");
        assert!(out2.contains("PC=0x0003"), "{out2}");

        let (_, regs) = run(&mut sess, "regs");
        assert!(regs.contains("A=55"), "{regs}");

        // Breakpoint at 0x0001, reset, continue -> hits 0x0001
        run(&mut sess, "b 0001");
        let (_, bl) = run(&mut sess, "bl");
        assert!(bl.contains("0x0001"), "{bl}");

        run(&mut sess, "reset");
        let (_, cont_out) = run(&mut sess, "c 100");
        assert!(cont_out.contains("Breakpoint hit @ 0x0001"), "{cont_out}");

        // Continue again steps past breakpoint and stops at SJMP $
        let (_, cont_out2) = run(&mut sess, "c 100");
        assert!(cont_out2.contains("halt loop @ 0x0003"), "{cont_out2}");

        let (_, del_out) = run(&mut sess, "d all");
        assert!(del_out.contains("Cleared 1 breakpoint"), "{del_out}");

        let (_, iram) = run(&mut sess, "x iram 0 16");
        assert!(iram.contains("IRAM @ 0x0000"), "{iram}");

        let (_, rom) = run(&mut sess, "x rom 0 8");
        assert!(rom.contains("00 74 55 80 FE"), "{rom}");

        let (_, dasm) = run(&mut sess, "dasm 0000 3");
        assert!(dasm.contains("=> 0003"), "{dasm}");

        let (cont_q, _) = run(&mut sess, "q");
        assert!(!cont_q);
    }
}
