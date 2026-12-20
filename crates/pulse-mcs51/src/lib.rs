pub mod cpu;
pub mod disasm;
pub mod interrupt;
pub mod memory;
pub mod opcodes;
pub mod profiles;
pub mod timers;
pub mod uart;
pub mod wire;

pub use cpu::Mcu;
pub use profiles::{find_mcs51_profile, MCS51_PROFILES};
pub use pulse_core::{
    bus, debug_map, events, firmware, DebugMap, EventKind, FirmwareError, FirmwareImage, McuCore,
    McuProfile, PinLevel, RunStatus, SourceStepMode,
};

use crate::disasm::disasm_window_tsv_for_profile;
use pulse_core::debug_map::LocalVarLocation;
use pulse_core::machine::{CallFrame, LocalVarValue};

impl McuCore for Mcu {
    fn profile(&self) -> &'static McuProfile {
        self.profile
    }

    fn reset(&mut self) {
        Mcu::reset(self);
    }

    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError> {
        match image {
            FirmwareImage::IntelHex(hex) => Ok(Mcu::load_hex(self, hex)?),
            FirmwareImage::RawBin { data, base_addr } => {
                let start = base_addr as usize;
                let Some(end) = start.checked_add(data.len()) else {
                    return Err(FirmwareError::AddressOverflow(base_addr));
                };
                if end > self.rom.len() {
                    return Err(FirmwareError::AddressOverflow(end as u32));
                }
                self.rom.fill(0);
                self.rom[start..end].copy_from_slice(data);
                self.reset();
                Ok(data.len())
            }
            FirmwareImage::Elf(_) => Err(FirmwareError::UnsupportedFormat("ELF")),
            FirmwareImage::EspFlashImage(_) => {
                Err(FirmwareError::UnsupportedFormat("EspFlashImage"))
            }
        }
    }

    fn pc(&self) -> u32 {
        self.pc as u32
    }

    fn total_cycles(&self) -> u64 {
        self.total_cycles
    }

    fn begin_step_frame(&mut self) {
        self.events.clear();
        self.frame_start_cycle = self.total_cycles;
    }

    fn step(&mut self) -> u8 {
        Mcu::step(self)
    }

    fn run_cycles(&mut self, budget: u64) -> RunStatus {
        Mcu::run_cycles(self, budget)
    }

    fn step_source(&mut self, dbg: &DebugMap, mode: SourceStepMode, max_ins: usize) -> RunStatus {
        Mcu::step_source(self, dbg, mode, max_ins)
    }

    fn set_breakpoint(&mut self, addr: u32, enabled: bool) {
        if addr <= u16::MAX as u32 {
            Mcu::set_breakpoint(self, addr as u16, enabled);
        }
    }

    fn has_breakpoint(&self, addr: u32) -> bool {
        addr <= u16::MAX as u32 && Mcu::has_breakpoint(self, addr as u16)
    }

    fn set_port_external_in(&mut self, port: u8, value: u8) {
        Mcu::set_port_external_in(self, port, value);
    }

    fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        Mcu::set_port_keypad_mask(self, port, mask);
    }

    fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        Mcu::set_pin_input(self, pin_id, level);
    }

    fn uart_inject_rx(&mut self, byte: u8) -> bool {
        Mcu::uart_inject_rx(self, byte)
    }

    fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8> {
        let addr = addr as usize;
        let len = len as usize;
        match space {
            0 if addr < self.rom.len() => {
                self.rom[addr..addr.saturating_add(len.min(self.rom.len() - addr))].to_vec()
            }
            1 if addr < self.xram.len() => {
                self.xram[addr..addr.saturating_add(len.min(self.xram.len() - addr))].to_vec()
            }
            _ => Vec::new(),
        }
    }

    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32) {
        match space {
            0 => {
                if (addr as usize) < self.iram.len() {
                    self.iram[addr as usize] = value as u8;
                }
            }
            1 => {
                if (0x80..0x100).contains(&addr) {
                    self.write_sfr(addr as u8, value as u8);
                }
            }
            2 => {
                if (addr as usize) < self.xram.len() {
                    self.xram[addr as usize] = value as u8;
                }
            }
            3 => self.pc = value as u16,
            _ => {}
        }
    }

    fn disassemble_tsv(&self, start_pc: u32, count: usize) -> String {
        if start_pc > u16::MAX as u32 {
            return String::new();
        }
        disasm_window_tsv_for_profile(&self.rom, start_pc as u16, count, self.profile)
    }

    fn call_stack(&self, dbg: &DebugMap, max_depth: usize) -> Vec<CallFrame> {
        let cap = max_depth.clamp(1, 32);
        let sp_cur = self.sfr[(memory::SP - 0x80) as usize] as u32;
        let make_frame = |pc: u32, sp: u32| -> CallFrame {
            let (func, offset) = dbg
                .lookup_func(pc)
                .map(|(n, o)| (n.to_string(), o))
                .unwrap_or_default();
            let (file, line) = dbg
                .lookup_pc(pc)
                .map(|l| (l.file.clone(), l.line))
                .unwrap_or_default();
            CallFrame {
                pc,
                sp,
                func,
                offset,
                file,
                line,
            }
        };

        let mut frames = vec![make_frame(self.pc as u32, sp_cur)];
        if !dbg.has_funcs() || cap <= 1 {
            return frames;
        }

        // 8051 LCALL/ACALL 将 PCL 先压入低地址、PCH 后压入高地址（SP 指向 PCH）
        let mut cursor = sp_cur as i32;
        while cursor >= 0x09 && frames.len() < cap {
            let hi = self.iram[cursor as usize] as u32;
            let lo = self.iram[(cursor - 1) as usize] as u32;
            let ret_addr = (hi << 8) | lo;
            if ret_addr > 0
                && ret_addr <= u16::MAX as u32
                && dbg.has_func_containing(ret_addr.saturating_sub(1))
            {
                frames.push(make_frame(ret_addr, (cursor - 2) as u32));
                cursor -= 2;
            } else {
                cursor -= 1;
            }
        }
        frames
    }

    fn frame_locals(&self, dbg: &DebugMap, frame_idx: usize) -> Vec<LocalVarValue> {
        let frames = self.call_stack(dbg, frame_idx + 1);
        let Some(frame) = frames.get(frame_idx) else {
            return Vec::new();
        };
        if frame.func.is_empty() {
            return Vec::new();
        }
        let bank_base = (((self.sfr[(memory::PSW - 0x80) as usize] >> 3) & 0x03) as usize) * 8;
        let read_le = |slice: &[u8], addr: usize, size: u8| -> Option<u32> {
            if addr >= slice.len() {
                return None;
            }
            let n = (size.clamp(1, 4)) as usize;
            let mut val = 0u32;
            for i in 0..n {
                if addr + i >= slice.len() {
                    break;
                }
                val |= (slice[addr + i] as u32) << (i * 8);
            }
            Some(val)
        };

        let mut out = Vec::new();
        for v in dbg.locals_for_func(&frame.func) {
            let (loc_str, value) = match &v.location {
                LocalVarLocation::Direct(a) => (
                    format!("iram:0x{:02X}", a & 0xFF),
                    read_le(&self.iram, *a as usize, v.size),
                ),
                LocalVarLocation::Xram(a) => (
                    format!("xram:0x{:04X}", a & 0xFFFF),
                    read_le(&self.xram, *a as usize, v.size),
                ),
                LocalVarLocation::Regs(rs) => {
                    let label = rs
                        .iter()
                        .map(|r| format!("r{r}"))
                        .collect::<Vec<_>>()
                        .join(",");
                    let val = if frame_idx == 0 {
                        let mut acc = 0u32;
                        for (i, &r) in rs.iter().take(4).enumerate() {
                            if bank_base + (r as usize) < self.iram.len() {
                                acc |= (self.iram[bank_base + r as usize] as u32) << (i * 8);
                            }
                        }
                        Some(acc)
                    } else {
                        None
                    };
                    (format!("reg:[{label}]"), val)
                }
                _ => continue,
            };
            out.push(LocalVarValue {
                name: v.name.clone(),
                location: loc_str,
                size: v.size,
                value,
                is_param: v.is_param,
            });
        }
        out
    }

    fn pack_frame_v2(&mut self, last_status: u8) -> Vec<u8> {
        wire::pack_frame_v2(self, last_status)
    }

    fn pack_frame(&mut self, last_status: u8) -> Vec<u8> {
        wire::pack_frame(self, last_status)
    }

    fn set_clock_hz(&mut self, hz: u32) {
        Mcu::set_clock_hz(self, hz);
    }

    fn set_bus_devices(&mut self, spec: &str) {
        Mcu::set_bus_devices(self, spec);
    }

    fn set_bus_device_param(&mut self, index: usize, key: &str, value: f64) {
        Mcu::set_bus_device_param(self, index, key, value);
    }

    fn bus_device_state(&mut self, index: usize) -> String {
        Mcu::bus_device_state(self, index)
    }

    fn take_bus(&mut self) -> Option<Box<bus::BusSystem>> {
        Mcu::take_bus(self)
    }

    fn install_bus(&mut self, bus: Option<Box<bus::BusSystem>>) {
        Mcu::install_bus(self, bus);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::{ACC, P1};

    #[test]
    fn test_hex_load_and_execute() {
        // 0000: MOV A, #0x10   (74 10)
        // 0002: ADD A, #0x25   (24 25)
        // 0004: MOV P1, A      (F5 90)
        // 0006: SJMP -2        (80 FE)
        let hex = ":0800000074102425F59080FE28\n:00000001FF\n";

        let mut mcu = Mcu::new();
        let bytes = mcu.load_hex(hex).expect("HEX 解析失败");
        assert_eq!(bytes, 8);

        let status = mcu.run_cycles(10);
        assert_eq!(status, RunStatus::BudgetReached);
        assert_eq!(mcu.read_sfr(ACC), 0x35);
        assert_eq!(mcu.read_sfr(P1), 0x35);
        assert_eq!(mcu.pc, 0x0006);

        // 验证 P1 引脚翻转事件已被写入环形缓冲区
        let events = mcu.events.as_slice();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, EventKind::PinChange);
        assert_eq!(events[0].port, 1);
        assert_eq!(events[0].value, 0x35);
    }

    #[test]
    fn test_timer0_mode1_interrupt_and_reti() {
        let mut mcu = Mcu::new();
        // Main program starts at 0x0030 (after interrupt vectors)
        // 0x0000: LJMP 0x0030
        mcu.rom[0x0000] = 0x02; // LJMP
        mcu.rom[0x0001] = 0x00;
        mcu.rom[0x0002] = 0x30;

        // Timer0 ISR @ 0x000B:
        //   MOV P1, #0xAA    (75 90 AA)
        //   RETI             (32)
        let isr = [0x75, 0x90, 0xAA, 0x32];
        mcu.rom[0x000B..0x000B + isr.len()].copy_from_slice(&isr);

        // Main program @ 0x0030:
        //   MOV TMOD, #0x01  (75 89 01) -> Timer0 Mode1 (16位)
        //   MOV TH0,  #0xFF  (75 8C FF)
        //   MOV TL0,  #0xFA  (75 8A FA) -> 距离溢出 6 个机器周期
        //   MOV IE,   #0x82  (75 A8 82) -> EA=1, ET0=1 (IE bit 1 = 0x02)
        //   MOV TCON, #0x10  (75 88 10) -> TR0=1 启动计数
        //   SJMP -2          (80 FE)    -> 原地等待中断
        let main_prog = [
            0x75, 0x89, 0x01, 0x75, 0x8C, 0xFF, 0x75, 0x8A, 0xFA, 0x75, 0xA8, 0x82, 0x75, 0x88,
            0x10, 0x80, 0xFE,
        ];
        mcu.rom[0x0030..0x0030 + main_prog.len()].copy_from_slice(&main_prog);

        // 启动后跑 40 个机器周期，足够触发溢出并完成 ISR 返回
        mcu.run_cycles(40);

        assert_eq!(mcu.ports[1].latch, 0xAA); // 证明成功进入 0x000B ISR
        assert_eq!(mcu.irq_active_mask, 0); // 证明 RETI 已清除活跃中断状态
        assert_eq!(mcu.pc, 0x003F); // 证明精确返回到 SJMP 循环处 (0x003D + 2)
    }

    #[test]
    fn test_timer0_mode2_auto_reload() {
        let mut mcu = Mcu::new();
        // Timer0 Mode2 (8位自动重装), TH0=0xFC (周期=4), TL0=0xFC, TR0=1
        mcu.write_sfr(crate::memory::TMOD, 0x02);
        mcu.write_sfr(crate::memory::TH0, 0xFC);
        mcu.write_sfr(crate::memory::TL0, 0xFC);
        mcu.write_sfr(crate::memory::TCON, crate::timers::TCON_TR0);

        // 推进 6 个机器周期：第 4 周期溢出重装为 0xFC，再计 2 周期变为 0xFE
        mcu.total_cycles = 6;
        mcu.sync_timers();

        assert_eq!(mcu.sfr[(crate::memory::TL0 - 0x80) as usize], 0xFE);
        assert_ne!(
            mcu.sfr[(crate::memory::TCON - 0x80) as usize] & crate::timers::TCON_TF0,
            0
        );
        assert_eq!(mcu.next_event_cycle, 8); // 下一次溢出在周期 8
    }

    #[test]
    fn test_uart_mode1_9600bps_cycle_exact_tx_rx() {
        use crate::memory::{SBUF, SCON, TCON, TH1, TL1, TMOD};
        use crate::timers::TCON_TR1;
        use crate::uart::{SCON_RI, SCON_TI};

        let mut mcu = Mcu::new();
        // 配置 Timer 1 Mode 2 (0x20), TH1 = TL1 = 0xFD (周期 3), SMOD = 0
        // 配置 SCON = 0x50 (Mode 1 + REN=1), 启动 TR1 = 1 (0x40)
        mcu.write_sfr(TMOD, 0x20);
        mcu.write_sfr(TH1, 0xFD);
        mcu.write_sfr(TL1, 0xFD);
        mcu.write_sfr(SCON, 0x50);
        mcu.write_sfr(TCON, TCON_TR1);

        // 1. 触发发送 'A' (0x41)，同时宿主机注入接收 'Z' (0x5A)
        mcu.write_sfr(SBUF, b'A');
        assert!(mcu.uart_inject_rx(b'Z'));

        // 精确验证：10 bit * 32 ovf * 3 cycles = 960 机器周期
        assert_eq!(mcu.next_event_cycle, 960);

        // 跑 959 个周期（全是 NOP，每条 1 周期）：尚未完成
        mcu.run_cycles(959);
        assert_eq!(mcu.read_sfr(SCON) & SCON_TI, 0);
        assert_eq!(mcu.read_sfr(SCON) & SCON_RI, 0);

        // 再跑 1 个周期（到达第 960 周期）：TI 与 RI 同步置位！
        mcu.run_cycles(1);
        let scon = mcu.read_sfr(SCON);
        assert_ne!(scon & SCON_TI, 0);
        assert_ne!(scon & SCON_RI, 0);
        assert_eq!(mcu.read_sfr(SBUF), b'Z'); // 读 SBUF 得到 RX 缓冲而非 TX 的 'A'

        // 验证事件队列收到宿主机可消费的 UartTx('A')
        let events = mcu.events.as_slice();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, crate::events::EventKind::UartTx);
        assert_eq!(events[0].value, b'A');
    }

    /// 验证操作码分派表对全部有效 8051 编码均绑定至真实处理函数（而非 `op_unimplemented`）。
    ///
    /// 8051 指令集共 118 条助记符，产生 247 个有效操作码；其余 9 个字节值属于 Intel 官方保留区域，
    /// 允许回退至 `op_unimplemented`。
    #[test]
    fn test_opcode_table_full_coverage() {
        use crate::opcodes::{op_unimplemented, OPCODE_TABLE};

        // 8051 官方未定义（保留）操作码——仅 0xA5 一个字节是 Intel 官方保留位。
        const RESERVED: &[u8] = &[0xA5];

        // 收集所有绑定到 op_unimplemented 的槽位，排除保留区域后应为空
        let unbound: Vec<u8> = (0..=0xFFu8)
            .filter(|&b| {
                !RESERVED.contains(&b)
                    && std::ptr::fn_addr_eq(
                        OPCODE_TABLE[b as usize],
                        op_unimplemented as crate::opcodes::OpHandler,
                    )
            })
            .collect();

        assert!(
            unbound.is_empty(),
            "以下有效 8051 操作码仍绑定至 op_unimplemented: {unbound:#04x?}"
        );

        // 反向断言：保留槽位确实为 op_unimplemented（防止误绑定）
        for &reserved in RESERVED {
            assert!(
                std::ptr::fn_addr_eq(
                    OPCODE_TABLE[reserved as usize],
                    op_unimplemented as crate::opcodes::OpHandler
                ),
                "保留操作码 0x{reserved:02X} 不应被绑定至真实处理函数"
            );
        }

        // 抽样验证关键操作码绑定至正确的处理函数
        use crate::opcodes::*;
        let is_handler = |op: u8, f: OpHandler| std::ptr::fn_addr_eq(OPCODE_TABLE[op as usize], f);
        assert!(is_handler(0x04, op_inc_a));
        assert!(is_handler(0x14, op_dec_a));
        assert!(is_handler(0x05, op_inc_dir));
        assert!(is_handler(0x15, op_dec_dir));
        assert!(is_handler(0xA3, op_inc_dptr));
        assert!(is_handler(0x73, op_jmp_a_dptr));
        assert!(is_handler(0xD5, op_djnz_dir_rel));
        assert!(is_handler(0x03, op_rr_a));
        assert!(is_handler(0x13, op_rrc_a));
        assert!(is_handler(0x23, op_rl_a));
        assert!(is_handler(0x33, op_rlc_a));
        assert!(is_handler(0xC4, op_swap_a));
        assert!(is_handler(0xE4, op_clr_a));
        assert!(is_handler(0xF4, op_cpl_a));
        assert!(is_handler(0xC5, op_xch_a_dir));
        assert!(is_handler(0xC0, op_push));
        assert!(is_handler(0xD0, op_pop));
        assert!(is_handler(0xE0, op_movx_a_dptr));
        assert!(is_handler(0xF0, op_movx_dptr_a));
        assert!(is_handler(0xE2, op_movx_a_ri::<0>));
        assert!(is_handler(0xF2, op_movx_ri_a::<0>));
        assert!(is_handler(0xE3, op_movx_a_ri::<1>));
        assert!(is_handler(0xF3, op_movx_ri_a::<1>));
        assert!(is_handler(0x93, op_movc_a_a_dptr));
        assert!(is_handler(0x83, op_movc_a_a_pc));
        assert!(is_handler(0x02, op_ljmp));
        assert!(is_handler(0x12, op_lcall));
        assert!(is_handler(0x80, op_sjmp));
        assert!(is_handler(0x32, op_reti));
        assert!(is_handler(0x00, op_nop));
        assert!(is_handler(0x74, op_mov_a_imm));
        assert!(is_handler(0x75, op_mov_direct_imm));
        assert!(is_handler(0xF5, op_mov_direct_a));
        assert!(is_handler(0xE5, op_mov_a_dir));
        assert!(is_handler(0x85, op_mov_dir_dir));
        assert!(is_handler(0x90, op_mov_dp_imm));
    }

    /// 遍历全部 255 个有效 8051 操作码（仅 0xA5 保留），验证 disasm_at 对每个
    /// 操作码字节都能给出非 "DB"（data-byte fallback）的合法助记符。
    #[test]
    fn test_disasm_full_opcode_coverage() {
        use crate::disasm::disasm_at;
        const RESERVED: &[u8] = &[0xA5];

        // 将所有 ROM 字节填充为 0，仅在每个测试位置写入目标操作码字节
        let mut rom = [0u8; 65536];
        let mut undecoded: Vec<u8> = Vec::new();

        for byte in 0u8..=0xFF {
            if RESERVED.contains(&byte) {
                continue;
            }

            // 把 byte 作为操作码放在 0x0000，operand 字节保持 0
            rom[0] = byte;
            let line = disasm_at(&rom, 0);
            if line.mnemonic == "DB" {
                undecoded.push(byte);
            }
        }

        assert!(
            undecoded.is_empty(),
            "以下 8051 操作码在反汇编器中未解码（回退为 DB）: {undecoded:#04x?}"
        );
    }

    #[test]
    fn test_disasm_at_basic() {
        let mut rom = [0u8; 65536];
        // 0x0000: NOP
        // 0x0001: MOV A, #0x42
        // 0x0003: ADD A, #0x10
        rom[0x0000] = 0x00;
        rom[0x0001] = 0x74;
        rom[0x0002] = 0x42;
        rom[0x0003] = 0x24;
        rom[0x0004] = 0x10;

        let line = crate::disasm::disasm_at(&rom, 0x0000);
        assert_eq!(line.addr, 0x0000);
        assert_eq!(line.len, 1);
        assert_eq!(line.mnemonic, "NOP");
        assert_eq!(line.target, None);

        let line = crate::disasm::disasm_at(&rom, 0x0001);
        assert_eq!(line.addr, 0x0001);
        assert_eq!(line.len, 2);
        assert_eq!(line.mnemonic, "MOV");
        assert_eq!(line.operands, "A, #42H");
        assert_eq!(line.target, None);

        let line = crate::disasm::disasm_at(&rom, 0x0003);
        assert_eq!(line.mnemonic, "ADD");
        assert_eq!(line.operands, "A, #10H");
    }

    #[test]
    fn test_disasm_mov_operand_reversal() {
        let mut rom = [0u8; 65536];
        // 0x85 src dst -> MOV dst, src
        // MOV TMOD, #0x01 -> machine code: 75 89 01 (MOV direct, #imm)
        // MOV P1, P2 -> machine code: 85 A0 90 (src=P2=0x90, dst=P1=0x90)
        rom[0x1000] = 0x85;
        rom[0x1001] = 0xA0; // src = P2 (0xA0)
        rom[0x1002] = 0x90; // dst = P1 (0x90)

        let line = crate::disasm::disasm_at(&rom, 0x1000);
        assert_eq!(line.mnemonic, "MOV");
        assert_eq!(line.operands, "P1, P2"); // dst first, src second
    }

    #[test]
    fn test_disasm_jump_targets() {
        let mut rom = [0u8; 65536];
        // LJMP 0x1234
        rom[0x0000] = 0x02;
        rom[0x0001] = 0x12;
        rom[0x0002] = 0x34;
        let line = crate::disasm::disasm_at(&rom, 0x0000);
        assert_eq!(line.mnemonic, "LJMP");
        assert_eq!(line.target, Some(0x1234));

        // SJMP +7 (80 07) at 0x0010: target = 0x0010 + 2 + 7 = 0x0019
        rom[0x0010] = 0x80;
        rom[0x0011] = 0x07;
        let line = crate::disasm::disasm_at(&rom, 0x0010);
        assert_eq!(line.mnemonic, "SJMP");
        assert_eq!(line.target, Some(0x0019));

        // JC -3 (40 FD) at 0x0020: target = 0x0020 + 2 + (-3) = 0x001F
        rom[0x0020] = 0x40;
        rom[0x0021] = 0xFD;
        let line = crate::disasm::disasm_at(&rom, 0x0020);
        assert_eq!(line.mnemonic, "JC");
        assert_eq!(line.target, Some(0x001F));

        // AJMP page 0, addr 0x0040 (01 40) -> target = (0x0022 & 0xF800) | ((0x01>>5)<<8) | 0x40 = 0x0040
        rom[0x0020] = 0x01;
        rom[0x0021] = 0x40;
        let line = crate::disasm::disasm_at(&rom, 0x0020);
        assert_eq!(line.mnemonic, "AJMP");
        assert_eq!(line.target, Some(0x0040));
    }

    #[test]
    fn test_disasm_window_tsv() {
        let mut rom = [0u8; 65536];
        rom[0x1000] = 0x74;
        rom[0x1001] = 0x0A; // MOV A, #0x0A
        rom[0x1002] = 0xF5;
        rom[0x1003] = 0x90; // MOV P1, A
        rom[0x1004] = 0x80;
        rom[0x1005] = 0xFE; // SJMP -2

        let tsv = crate::disasm::disasm_window_tsv(&rom, 0x1000, 3);
        let lines: Vec<&str> = tsv.trim().split('\n').collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], "1000\t74 0A\tMOV\tA, #0AH\t");
        assert_eq!(lines[1], "1002\tF5 90\tMOV\tP1, A\t");
        assert_eq!(lines[2], "1004\t80 FE\tSJMP\t1004H\t1004");
    }

    // ── Task 1.3 回归测试 ──────────────────────────────────────────────────

    /// 验证 CLR TR0 不丢失并发 TF0：
    /// 1. 配置 Timer 0 Mode 1，使 TL0/TH0 = 0xFFFF（1 周期后溢出）
    /// 2. 开启 TR0，执行 1 条指令使 TF0 置位
    /// 3. 执行 CLR TR0（写 TCON.TF0 位）——RMW 必须保留 TF0
    #[test]
    fn test_clr_tr0_preserves_tf0() {
        use crate::memory::{TCON, TH0, TL0, TMOD};
        let mut mcu = Mcu::new();
        // 配置 Timer 0 Mode 1
        mcu.write_sfr(TMOD, 0x01);
        // 设 TL0=0xFF, TH0=0xFF（1 周期后溢出）
        mcu.write_sfr(TL0, 0xFF);
        mcu.write_sfr(TH0, 0xFF);
        // 开启 TR0：写 TCON = TCON | TR0
        mcu.write_sfr(TCON, 0x10); // TR0=1

        // 执行 NOP（1 周期）→ 定时器推进 → TF0 应置位
        mcu.rom[0] = 0x00; // NOP
        mcu.rom[1] = 0x00; // NOP
        mcu.pc = 0;
        mcu.step(); // NOP @0x0000, 1 cycle
                    // 此时 TF0 应已被硬件置位
        mcu.sync_timers();
        let tcon_after_overflow = mcu.sfr[(TCON - 0x80) as usize];
        assert_eq!(
            tcon_after_overflow & 0x20,
            0x20,
            "TF0 应在 Timer0 溢出后置位"
        );

        // 现在执行 CLR TR0（bit 操作 0x8C = TCON bit 2 = TR0）
        // 机器码：CLR bit = D2 ... 不对，CLR bit 是 C2 xx
        // C2 8C = CLR TR0 (TCON.2)
        mcu.rom[2] = 0xC2; // CLR bit
        mcu.rom[3] = 0x8C; // TCON bit 2 = TR0
        mcu.pc = 2;
        mcu.step(); // CLR TR0, 1 cycle

        // 验证：TR0 已清，但 TF0 必须保持置位
        let tcon_final = mcu.sfr[(TCON - 0x80) as usize];
        assert_eq!(tcon_final & 0x10, 0, "TR0 应被 CLR 清零");
        assert_eq!(tcon_final & 0x20, 0x20, "TF0 不应被 CLR TR0 误清除");
    }

    /// 验证 CPL P1.0 在外部引脚被拉低时翻转锁存器：
    /// 8051 RMW 语义：CPL P1.0 操作的是锁存器值，不是外部引脚值
    #[test]
    fn test_cpl_p1_flips_latch_not_pin() {
        use crate::memory::P1;
        let mut mcu = Mcu::new();

        // 默认 P1 锁存器 = 0xFF（复位值）
        // 拉低外部 P1.0 引脚：external_in bit 0 = 0
        mcu.set_port_external_in(1, 0xFE); // P1 外部输入 = 1111 1110

        // 读引脚：P1 pin = latch & external_in = 0xFF & 0xFE = 0xFE（bit 0 = 0）
        let pin = mcu.read_sfr(P1);
        assert_eq!(pin & 0x01, 0, "P1.0 引脚应被外部拉低");

        // 锁存器仍为 0xFF
        assert_eq!(mcu.ports[1].latch, 0xFF, "P1 锁存器应保持 0xFF");

        // 执行 CPL P1.0（机器码 B2 90）
        // CPL 操作锁存器：0xFF -> 0xFE（翻转 bit 0）
        mcu.rom[0] = 0xB2; // CPL bit
        mcu.rom[1] = 0x90; // P1.0
        mcu.pc = 0;
        mcu.step();

        let latch = mcu.ports[1].latch;
        assert_eq!(latch, 0xFE, "CPL P1.0 应将锁存器从 0xFF 翻转为 0xFE");

        // 此时引脚 = latch & external_in = 0xFE & 0xFE = 0xFE
        let pin_after = mcu.read_sfr(P1);
        assert_eq!(pin_after, 0xFE, "翻转后 P1 引脚 = 0xFE & 0xFE = 0xFE");
    }

    /// 验证先开 TR1 后开 ET1 能正常触发 Timer 1 中断
    #[test]
    fn test_timer1_irq_enable_order() {
        use crate::memory::{TH1, TL1, TMOD};
        let mut mcu = Mcu::new();

        // 配置 Timer 1 Mode 1，使 TL1/TH1 = 0xFFFF（1 周期后溢出）
        mcu.write_sfr(TMOD, 0x01 << 4); // Timer 1 Mode 1
        mcu.write_sfr(TL1, 0xFF);
        mcu.write_sfr(TH1, 0xFF);

        // ISR 入口（0x001B）：先写 A=#0x55，再 MOV P2, A，最后 RETI
        mcu.rom[0x1B] = 0x74;
        mcu.rom[0x1C] = 0x55; // MOV A, #0x55
        mcu.rom[0x1D] = 0xF5;
        mcu.rom[0x1E] = 0xA0; // MOV P2, A
        mcu.rom[0x1F] = 0x32; // RETI

        // 主循环：开启 TR1，然后开 ET1 + EA，等待中断
        // 0x0000: MOV P2, #0x00  (75 A0 00) — 2 cycles
        mcu.rom[0x00] = 0x75;
        mcu.rom[0x01] = 0xA0;
        mcu.rom[0x02] = 0x00;
        // 0x0003: SETB TR1     (D2 8E) — 1 cycle
        mcu.rom[0x03] = 0xD2;
        mcu.rom[0x04] = 0x8E;
        // 0x0005: SETB ET1     (D2 AB) — 1 cycle, IE bit 3 (0x08)
        mcu.rom[0x05] = 0xD2;
        mcu.rom[0x06] = 0xAB;
        // 0x0007: SETB EA      (D2 AF) — 1 cycle
        mcu.rom[0x07] = 0xD2;
        mcu.rom[0x08] = 0xAF;
        // 0x0009: SJMP $       (80 FE) — 2 cycles, 自跳
        mcu.rom[0x09] = 0x80;
        mcu.rom[0x0A] = 0xFE;

        mcu.pc = 0;
        // 运行足够多周期，让 Timer 1 中断触发且 ISR 完整执行（含 RETI）
        // ISR 入口 0x1B：MOV A,#0x55 -> MOV P2,A -> RETI，RETI 后 PC 回到 0x0A(SJMP $)
        for _ in 0..60 {
            let _c = mcu.step();
            // RETI 完成标志：irq_active_mask 清零 且 PC 已离开 ISR 向量 0x1B..=0x1F
            if mcu.irq_active_mask == 0 && !((0x1B..=0x1F).contains(&mcu.pc)) {
                // ISR 已执行 RETI 并返回主循环
                if mcu.ports[2].latch == 0x55 {
                    break;
                }
            }
        }

        // 验证 ISR 执行过：P2 应被写入 0x55
        assert_eq!(
            mcu.ports[2].latch, 0x55,
            "Timer 1 ISR 应已执行并写 P2 = 0x55"
        );
        // 验证 RETI 已执行且中断响应完成
        assert_eq!(mcu.irq_active_mask, 0, "RETI 后 irq_active_mask 应清零");
    }

    /// INT0 下降沿触发：IT0=1 时仅 1->0 下降沿置位 TCON.IE0，低电平不重触发
    #[test]
    fn test_int0_falling_edge_trigger() {
        use crate::memory::{IE, TCON};
        use crate::timers::TCON_IT0;

        let mut mcu = Mcu::new();
        // ISR @ 0x0003：写 P1 = 0xA5，RETI
        let isr = [0x75, 0x90, 0xA5, 0x32];
        mcu.rom[0x0003..0x0003 + isr.len()].copy_from_slice(&isr);
        // 主循环 @ 0x0030：SJMP $
        mcu.rom[0x0030] = 0x80;
        mcu.rom[0x0031] = 0xFE;

        // IT0 = 1 (下降沿触发), EX0 使能, EA 使能
        mcu.write_sfr(TCON, TCON_IT0);
        mcu.write_sfr(IE, 0x80 | 0x01 | 0x02); // EA + EX0 + ET0
                                               // P3.2 初始为高电平 (0xFF & 0xFF = 1)
        assert_eq!(mcu.read_sfr(TCON) & 0x02, 0, "高电平不应置位 IE0");

        // 保持高电平若干周期 -> 不应触发
        mcu.pc = 0x0030;
        for _ in 0..10 {
            mcu.step();
        }
        assert_eq!(mcu.ports[1].latch, 0xFF, "持续高电平不应触发 INT0");

        // 外部拉低 P3.2 -> 下降沿，应触发 INT0 ISR
        mcu.set_port_external_in(3, !0x04u8); // P3.2 = 0
                                              // 运行足够多周期让 ISR 执行完（含 RETI 返回主循环）
        for _ in 0..10 {
            mcu.step();
            // RETI 完成：irq_active_mask 清零 且 PC 离开 ISR 向量 0x03..=0x06
            if mcu.irq_active_mask == 0 && !((0x03..=0x06).contains(&mcu.pc)) {
                break;
            }
        }
        assert_eq!(mcu.ports[1].latch, 0xA5, "下降沿应触发 INT0 ISR");

        // ISR 返回后保持低电平 -> 下降沿模式不应再次触发
        for _ in 0..10 {
            mcu.step();
        }
        assert_eq!(
            mcu.read_sfr(TCON) & 0x02,
            0,
            "下降沿模式持续低电平不应重触发"
        );
    }

    /// INT0 低电平触发：IT0=0 时 P3.2 拉低即持续置位 IE0，拉高则清零
    #[test]
    fn test_int0_low_level_trigger() {
        use crate::memory::{IE, TCON};

        let mut mcu = Mcu::new();
        // ISR @ 0x0003：写 P1 = 0xB6，RETI
        let isr = [0x75, 0x90, 0xB6, 0x32];
        mcu.rom[0x0003..0x0003 + isr.len()].copy_from_slice(&isr);
        mcu.rom[0x0030] = 0x80;
        mcu.rom[0x0031] = 0xFE;

        // IT0 = 0 (低电平触发), EX0 使能, EA 使能
        mcu.write_sfr(TCON, 0x00);
        mcu.write_sfr(IE, 0x80 | 0x01); // EA + EX0
        mcu.pc = 0x0030;

        // 外部拉低 P3.2 -> 立即触发
        mcu.set_port_external_in(3, !0x04u8);
        for _ in 0..5 {
            mcu.step();
        }
        assert_eq!(mcu.ports[1].latch, 0xB6, "低电平触发应进入 ISR");
        // 低电平保持 -> 标志持续置位，RETI 后再次触发
        assert_ne!(mcu.read_sfr(TCON) & 0x02, 0, "低电平保持时 IE0 应维持置位");

        // 拉高 P3.2 -> 标志清零
        mcu.set_port_external_in(3, 0xFF);
        mcu.update_ext_interrupts();
        assert_eq!(mcu.read_sfr(TCON) & 0x02, 0, "拉高后 IE0 应清零");
    }

    /// 高优先级 INT0（下降沿）抢占低优先级 Timer0 ISR 并嵌套返回：
    /// IT0=1 边沿触发（单次触发，无重入），Timer0 ISR 用 INC A 填充延长执行窗口，
    /// 确保 P3.2 下降沿落在 Timer0 ISR 运行期间，验证嵌套中断与 RETI 返回。
    #[test]
    fn test_int0_edge_preempt_timer0_nested_return() {
        use crate::memory::{IE, IP, TCON, TH0, TL0, TMOD};
        use crate::timers::{TCON_IT0, TCON_TR0};

        let mut mcu = Mcu::new();
        // INT0 ISR @ 0x0003：写 P1 = 0xC7，RETI（高优先级，PX0=1）
        mcu.rom[0x0003] = 0x75;
        mcu.rom[0x0004] = 0x90;
        mcu.rom[0x0005] = 0xC7;
        mcu.rom[0x0006] = 0x32;
        // Timer0 ISR @ 0x000B：5x INC A 填充 + 写 P2 = 0xD8 + RETI（低优先级）
        for i in 0..5 {
            mcu.rom[0x000B + i] = 0x04;
        } // INC A x5 @0x0B..0x0F
        mcu.rom[0x0010] = 0x75;
        mcu.rom[0x0011] = 0xA0;
        mcu.rom[0x0012] = 0xD8; // MOV P2,#0xD8
        mcu.rom[0x0013] = 0x32; // RETI
                                // 主循环 @ 0x0030
        mcu.rom[0x0030] = 0x80;
        mcu.rom[0x0031] = 0xFE;

        // 配置 Timer0 Mode1 即将溢出，TR0 启动；IT0=1（INT0 下降沿）
        mcu.write_sfr(TMOD, 0x01);
        mcu.write_sfr(TH0, 0xFF);
        mcu.write_sfr(TL0, 0xFC); // 4 周期后溢出
        mcu.write_sfr(TCON, TCON_IT0 | TCON_TR0);
        // 优先级：PT0 = 0（低），PX0 = 1（高）-> INT0 可抢占 Timer0 ISR
        mcu.write_sfr(IP, 0x01);
        // 使能 EX0 + ET0 + EA
        mcu.write_sfr(IE, 0x80 | 0x01 | 0x02);

        mcu.pc = 0x0030;
        // 进入 Timer0 ISR 并推进到其填充体中部（TR0 溢出 -> 进入 0x000B，执行 INC A 填充）
        for _ in 0..7 {
            mcu.step();
        }
        // 此时处于 Timer0 ISR 填充体中：P2 尚未写入，低优先级 ISR 活跃
        assert_eq!(
            mcu.ports[2].latch, 0xFF,
            "抢占前 Timer0 ISR 仍在填充体中，P2 未写入"
        );
        assert_eq!(
            mcu.irq_active_mask, 0x01,
            "Timer0 低优先级 ISR 应处于活跃状态"
        );

        // 在 Timer0 ISR 运行期间外部拉低 P3.2 -> 高优先级 INT0 抢占（边沿模式单次触发）
        mcu.set_port_external_in(3, !0x04u8);
        // INT0 ISR 执行（写 P1）+ RETI，Timer0 ISR 续接剩余填充体与 RETI
        for _ in 0..6 {
            mcu.step();
        }
        // 抢占证据：P1 被 INT0 ISR 写入（发生在 Timer0 ISR 运行期间）
        assert_eq!(
            mcu.ports[1].latch, 0xC7,
            "高优先级 INT0 应抢占低优先级 Timer0 ISR"
        );
        // 嵌套返回证据：Timer0 ISR 续接完成后写 P2，且全部 RETI 后活跃掩码清零
        assert_eq!(
            mcu.ports[2].latch, 0xD8,
            "Timer0 ISR 应在被抢占后续接完成并写 P2"
        );
        assert_eq!(mcu.irq_active_mask, 0, "嵌套中断全部 RETI 后活跃掩码应清零");
    }

    // ── CPU 语义回归测试 ────────────────────────────────────────────────

    /// JB / JNB / MOV C,bit 读端口引脚；CPL / JBC 读锁存器
    #[test]
    fn test_bit_read_port_pin_vs_latch() {
        use crate::memory::PSW;
        let mut mcu = Mcu::new();
        // P3.2 外部拉低，锁存器仍为 1
        mcu.set_port_external_in(3, !0x04u8);

        // 0000: JB P3.2, +2   (20 B2 02)  -> 引脚为 0，不跳转
        // 0003: MOV C, P3.2   (A2 B2)     -> CY = 0
        // 0005: JNB P3.2, +1  (30 B2 01)  -> 引脚为 0，跳转到 0009
        // 0008: NOP
        // 0009: JBC P3.2, +1  (10 B2 01)  -> 锁存器为 1，跳转并清锁存器
        let prog = [
            0x20, 0xB2, 0x02, 0xA2, 0xB2, 0x30, 0xB2, 0x01, 0x00, 0x10, 0xB2, 0x01,
        ];
        mcu.rom[..prog.len()].copy_from_slice(&prog);
        mcu.write_sfr(PSW, 0x80); // CY = 1

        mcu.step();
        assert_eq!(mcu.pc, 0x0003, "JB 应读引脚(0)而不跳转");
        mcu.step();
        assert_eq!(mcu.read_sfr(PSW) & 0x80, 0, "MOV C, P3.2 应读引脚(0)");
        mcu.step();
        assert_eq!(mcu.pc, 0x0009, "JNB 应读引脚(0)而跳转");
        mcu.step();
        assert_eq!(mcu.pc, 0x000D, "JBC 应读锁存器(1)而跳转");
        assert_eq!(mcu.ports[3].latch & 0x04, 0, "JBC 应清除锁存器位");

        // CPL P1.0 在引脚被拉低时仍基于锁存器翻转（1 -> 0）
        let mut mcu = Mcu::new();
        mcu.set_port_external_in(1, 0xFE);
        mcu.rom[0] = 0xB2;
        mcu.rom[1] = 0x90;
        mcu.step();
        assert_eq!(mcu.ports[1].latch, 0xFE);
    }

    /// RR A / RL A 不经过 CY；RRC / RLC 经过 CY
    #[test]
    fn test_rotate_ops() {
        use crate::memory::PSW;
        let mut mcu = Mcu::new();
        // RR A, RL A, RL A, RRC A, RLC A
        mcu.rom[..5].copy_from_slice(&[0x03, 0x23, 0x23, 0x13, 0x33]);
        mcu.write_sfr(ACC, 0x81);
        mcu.write_sfr(PSW, 0x00); // CY = 0

        mcu.step(); // RR A: 1000_0001 -> 1100_0000
        assert_eq!(mcu.read_sfr(ACC), 0xC0);
        assert_eq!(mcu.read_sfr(PSW) & 0x80, 0, "RR A 不应改变 CY");
        mcu.step(); // RL A: 1100_0000 -> 1000_0001
        assert_eq!(mcu.read_sfr(ACC), 0x81);
        mcu.step(); // RL A: 1000_0001 -> 0000_0011
        assert_eq!(mcu.read_sfr(ACC), 0x03);
        assert_eq!(mcu.read_sfr(PSW) & 0x80, 0, "RL A 不应改变 CY");
        mcu.step(); // RRC A: CY=0, 0000_0011 -> 0000_0001, CY=1
        assert_eq!(mcu.read_sfr(ACC), 0x01);
        assert_ne!(mcu.read_sfr(PSW) & 0x80, 0);
        mcu.step(); // RLC A: CY=1, 0000_0001 -> 0000_0011, CY=0
        assert_eq!(mcu.read_sfr(ACC), 0x03);
        assert_eq!(mcu.read_sfr(PSW) & 0x80, 0);
    }

    /// MOVC A,@A+PC 以下一条指令地址为基址；MOVC A,@A+DPTR 跨页进位正确
    #[test]
    fn test_movc_addressing() {
        use crate::memory::{DPH, DPL};
        let mut mcu = Mcu::new();
        // 1000: MOVC A, @A+PC (83)  -> PC=1001, A=2 -> 读 1003
        mcu.rom[0x1000] = 0x83;
        mcu.rom[0x1003] = 0x5A;
        mcu.pc = 0x1000;
        mcu.write_sfr(ACC, 0x02);
        mcu.step();
        assert_eq!(mcu.read_sfr(ACC), 0x5A, "MOVC A,@A+PC 地址错误");

        // MOVC A, @A+DPTR：DPTR=0x01F0, A=0x20 -> 0x0210（DPL+A 进位到 DPH）
        mcu.rom[0x2000] = 0x93;
        mcu.rom[0x0210] = 0xA7;
        mcu.rom[0x0110] = 0x11; // 错误实现会读到这里
        mcu.pc = 0x2000;
        mcu.write_sfr(DPH, 0x01);
        mcu.write_sfr(DPL, 0xF0);
        mcu.write_sfr(ACC, 0x20);
        mcu.step();
        assert_eq!(mcu.read_sfr(ACC), 0xA7, "MOVC A,@A+DPTR 跨页进位错误");
    }

    /// 校验此前周期数错误的指令（按 Intel MCS-51 手册）
    #[test]
    fn test_instruction_cycle_counts() {
        let cases: &[(&[u8], u8, &str)] = &[
            (&[0x86, 0x30], 2, "MOV direct, @R0"),
            (&[0xA8, 0x30], 2, "MOV R0, direct"),
            (&[0x88, 0x30], 2, "MOV direct, R0"),
            (&[0xA6, 0x30], 2, "MOV @R0, direct"),
            (&[0x76, 0x55], 1, "MOV @R0, #imm"),
            (&[0xE2], 2, "MOVX A, @R0"),
            (&[0xF2], 2, "MOVX @R0, A"),
            (&[0xE0], 2, "MOVX A, @DPTR"),
            (&[0x83], 2, "MOVC A, @A+PC"),
            (&[0x03], 1, "RR A"),
            (&[0x23], 1, "RL A"),
        ];
        for (code, expect, name) in cases {
            let mut mcu = Mcu::new();
            mcu.iram[0] = 0x40; // R0 指向安全的 IRAM 区域
            mcu.rom[..code.len()].copy_from_slice(code);
            assert_eq!(mcu.step(), *expect, "{name} 周期数错误");
        }
    }

    /// 端到端：示例固件 examples/firmware/marquee_uart.hex
    /// 串口输出 "Hello, Pulse51!\r\n"，P1 流水灯 RL A 移位，按住 P3.2 暂停。
    #[test]
    fn test_example_marquee_uart_firmware() {
        use crate::events::EventKind;
        let hex = include_str!("../../../examples/firmware/marquee_uart.hex");
        let mut mcu = Mcu::new();
        mcu.load_hex(hex).expect("示例固件 HEX 解析失败");

        // 9600bps 下 17 字节约 17 * 960 = 16320 周期
        let mut uart = Vec::new();
        let mut p1 = Vec::new();
        for _ in 0..40 {
            mcu.run_cycles(10_000);
            for ev in mcu.events.as_slice() {
                match ev.kind {
                    EventKind::UartTx => uart.push(ev.value),
                    EventKind::PinChange if ev.port == 1 => p1.push(ev.value),
                    _ => {}
                }
            }
        }
        assert_eq!(uart, b"Hello, Pulse51!\r\n");
        // 400k 周期 / 每步约 100k 周期 → 至少看到 FE、FD、FB 依次点亮
        assert!(p1.len() >= 3, "流水灯应至少移位 3 次，实际 {p1:02X?}");
        assert_eq!(&p1[..3], &[0xFE, 0xFD, 0xFB]);

        // 按住 P3.2：P1 不再变化
        mcu.set_port_external_in(3, !0x04u8);
        mcu.run_cycles(150_000); // 让当前延时走完
        let held = mcu.ports[1].latch;
        mcu.run_cycles(300_000);
        assert_eq!(mcu.ports[1].latch, held, "按住 P3.2 时流水灯应暂停");
    }

    /// C 源码级单步：使用 SDCC 4.5 真实编译产物 tests/firmware/blink_debug.{ihx,cdb}
    #[test]
    fn test_source_step_with_real_sdcc_cdb() {
        use crate::memory::SP;
        let hex = include_str!("../../../tests/firmware/blink_debug.ihx");
        let cdb = include_str!("../../../tests/firmware/blink_debug.cdb");
        let dbg = DebugMap::parse_cdb(cdb);
        assert_eq!(dbg.files(), vec!["blink_debug.c".to_string()]);

        let mut mcu = Mcu::new();
        mcu.load_hex(hex).unwrap();
        let line = |mcu: &Mcu| dbg.lookup_pc(mcu.pc as u32).map(|l| l.line);
        assert_eq!(line(&mcu), None, "复位后位于 CRT0，无源码位置");

        // 复位后「步过」按步入处理：跑完 CRT0 停在 main 的第一条语句
        mcu.step_source(&dbg, SourceStepMode::Over, 100_000);
        assert_eq!(line(&mcu), Some(14), "应停在 main 的 `led = 0xFE`");

        // 步过直到 delay(100) 调用行
        let mut guard = 0;
        while line(&mcu) != Some(19) {
            mcu.step_source(&dbg, SourceStepMode::Over, 100_000);
            guard += 1;
            assert!(guard < 10, "未能步过到第 19 行");
        }
        assert_eq!(mcu.ports[1].latch, 0xFE, "P1 = led 已执行");
        let sp_main = mcu.sfr[(SP - 0x80) as usize];

        // 步入 delay：停在 delay 函数体内，SP 增加（main 先 push ar7，再 LCALL 压入返回地址）
        mcu.step_source(&dbg, SourceStepMode::Into, 100_000);
        let l = line(&mcu).unwrap();
        assert!((5..=10).contains(&l), "应步入 delay 函数体，实际第 {l} 行");
        let sp_delay = mcu.sfr[(SP - 0x80) as usize];
        assert!(sp_delay > sp_main);

        // 跳出：LCALL 返回后立即停下，仍处于第 19 行（尚未执行调用后的 pop ar7）
        mcu.step_source(&dbg, SourceStepMode::Out, 100_000);
        assert!(
            mcu.sfr[(SP - 0x80) as usize] < sp_delay,
            "跳出后 SP 应低于函数内"
        );
        assert_eq!(line(&mcu), Some(19), "应回到 main 的调用行");

        // 第二轮：从第 19 行行首步过，整个延时被执行完而不进入函数
        mcu.step_source(&dbg, SourceStepMode::Over, 100_000);
        assert_eq!(mcu.sfr[(SP - 0x80) as usize], sp_main, "pop ar7 后 SP 恢复");
        while line(&mcu) != Some(19) {
            mcu.step_source(&dbg, SourceStepMode::Over, 100_000);
        }
        let cycles_before = mcu.total_cycles;
        mcu.step_source(&dbg, SourceStepMode::Over, 100_000);
        assert_eq!(mcu.sfr[(SP - 0x80) as usize], sp_main);
        assert!(
            mcu.total_cycles - cycles_before > 500,
            "delay(100) 应被完整执行"
        );
        assert_ne!(line(&mcu), Some(19));

        // 源码断点：第 18 行（counter++）
        let bp = dbg.addr_for_line("blink_debug.c", 18).unwrap();
        mcu.set_breakpoint(bp as u16, true);
        let status = mcu.run_cycles(1_000_000);
        assert_eq!(status, RunStatus::BreakpointHit(bp));
        assert_eq!(line(&mcu), Some(18));

        // 无调试信息时源码单步退化为单条指令
        let pc = mcu.pc;
        mcu.step_source(&DebugMap::default(), SourceStepMode::Over, 100_000);
        assert_ne!(mcu.pc, pc);
    }

    #[test]
    fn test_inc_dec_djnz_port_reads_latch_not_pin() {
        let mut mcu = Mcu::new();
        // P1 锁存器初始 0xFF，外部将 P1.0..3 拉低（引脚读出 0xF0）
        mcu.set_port_external_in(1, 0xF0);
        // INC P1 (05 90): 基于锁存器 0xFF + 1 = 0x00（若误读引脚会变成 0xF1）
        mcu.rom[0] = 0x05;
        mcu.rom[1] = P1;
        // DEC P1 (15 90): 0x00 - 1 = 0xFF
        mcu.rom[2] = 0x15;
        mcu.rom[3] = P1;
        // DJNZ P1, +0 (D5 90 00): 0xFF - 1 = 0xFE
        mcu.rom[4] = 0xD5;
        mcu.rom[5] = P1;
        mcu.rom[6] = 0x00;
        mcu.step();
        assert_eq!(mcu.ports[1].latch, 0x00);
        mcu.step();
        assert_eq!(mcu.ports[1].latch, 0xFF);
        mcu.step();
        assert_eq!(mcu.ports[1].latch, 0xFE);
    }

    #[test]
    fn test_wire_v2_and_universal_pin_input() {
        use pulse_core::wire::{decode_wire_v2, TlvType};
        let mut mcu = Mcu::new();
        // P1.0 = pin_id 8 -> Low, then P1.2 = pin_id 10 -> Low
        mcu.set_pin_input(8, PinLevel::Low);
        assert_eq!(mcu.ports[1].read_pin() & 0x01, 0);
        mcu.set_pin_input(8, PinLevel::High);
        assert_eq!(mcu.ports[1].read_pin() & 0x01, 1);

        let raw = McuCore::pack_frame_v2(&mut mcu, 0);
        let dec = decode_wire_v2(&raw).expect("Wire v2 解码应成功");
        assert_eq!(dec.header.arch_id, 1);
        assert_eq!(dec.tlvs.len(), 2);
        assert_eq!(dec.tlvs[0].raw_type, TlvType::CoreRegsMcs51 as u8);
        assert_eq!(dec.tlvs[0].payload.len(), 4 + 4 + 256 + 128);
        assert_eq!(dec.tlvs[1].raw_type, TlvType::GpioSnapshot as u8);
        assert_eq!(dec.events.len(), 2);
        assert_eq!(dec.events[0].kind, EventKind::PinChange);
    }
}
