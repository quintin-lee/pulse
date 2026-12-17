pub mod cpu;
pub mod events;
pub mod interrupt;
pub mod loader;
pub mod memory;
pub mod opcodes;
pub mod timers;
pub mod uart;
pub mod wire;
pub mod disasm;
pub mod debug_map;

pub use cpu::{Mcu, RunStatus};
pub use events::{EventKind, SimEvent};
pub use debug_map::{DebugMap, GlobalVar, MemSpace, SourceLoc, SourceStepMode};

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
        //   MOV IE,   #0x82  (75 A8 82) -> EA=1, ET0=1
        //   MOV TCON, #0x10  (75 88 10) -> TR0=1 启动计数
        //   SJMP -2          (80 FE)    -> 原地等待中断
        let main_prog = [
            0x75, 0x89, 0x01,
            0x75, 0x8C, 0xFF,
            0x75, 0x8A, 0xFA,
            0x75, 0xA8, 0x82,
            0x75, 0x88, 0x10,
            0x80, 0xFE,
        ];
        mcu.rom[0x0030..0x0030 + main_prog.len()].copy_from_slice(&main_prog);

        // 启动后跑 40 个机器周期，足够触发溢出并完成 ISR 返回
        mcu.run_cycles(40);

        assert_eq!(mcu.ports[1].latch, 0xAA); // 证明成功进入 0x000B ISR
        assert_eq!(mcu.irq_active_mask, 0);   // 证明 RETI 已清除活跃中断状态
        assert_eq!(mcu.pc, 0x003F);           // 证明精确返回到 SJMP 循环处 (0x003D + 2)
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
        assert_ne!(mcu.sfr[(crate::memory::TCON - 0x80) as usize] & crate::timers::TCON_TF0, 0);
        assert_eq!(mcu.next_event_cycle, 8); // 下一次溢出在周期 8
    }

    #[test]
    fn test_uart_mode1_9600bps_cycle_exact_tx_rx() {
        use crate::memory::{SCON, SBUF, TCON, TH1, TL1, TMOD};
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
    const RESERVED: &[u8] = &[
        0xA5,
    ];

    // 收集所有绑定到 op_unimplemented 的槽位，排除保留区域后应为空
    let unbound: Vec<u8> = (0..=0xFFu8)
        .filter(|&b| !RESERVED.contains(&b) && OPCODE_TABLE[b as usize] == op_unimplemented)
        .collect();

    assert!(
        unbound.is_empty(),
        "以下有效 8051 操作码仍绑定至 op_unimplemented: {unbound:#04x?}"
    );

    // 反向断言：保留槽位确实为 op_unimplemented（防止误绑定）
    for &reserved in RESERVED {
        assert!(
            OPCODE_TABLE[reserved as usize] == op_unimplemented,
            "保留操作码 0x{reserved:02X} 不应被绑定至真实处理函数"
        );
    }

    // 抽样验证关键操作码绑定至正确的处理函数（fn 指针用 == 比较，无需 Debug）
    use crate::opcodes::*;
    assert!(OPCODE_TABLE[0x04] == op_inc_a);
    assert!(OPCODE_TABLE[0x14] == op_dec_a);
    assert!(OPCODE_TABLE[0x05] == op_inc_dir);
    assert!(OPCODE_TABLE[0x15] == op_dec_dir);
    assert!(OPCODE_TABLE[0xA3] == op_inc_dptr);
    assert!(OPCODE_TABLE[0x73] == op_jmp_a_dptr);
    assert!(OPCODE_TABLE[0xD5] == op_djnz_dir_rel);
    assert!(OPCODE_TABLE[0x03] == op_rr_a);
    assert!(OPCODE_TABLE[0x13] == op_rrc_a);
    assert!(OPCODE_TABLE[0x23] == op_rl_a);
    assert!(OPCODE_TABLE[0x33] == op_rlc_a);
    assert!(OPCODE_TABLE[0xC4] == op_swap_a);
    assert!(OPCODE_TABLE[0xE4] == op_clr_a);
    assert!(OPCODE_TABLE[0xF4] == op_cpl_a);
    assert!(OPCODE_TABLE[0xC5] == op_xch_a_dir);
    assert!(OPCODE_TABLE[0xC0] == op_push);
    assert!(OPCODE_TABLE[0xD0] == op_pop);
    assert!(OPCODE_TABLE[0xE3] == op_movx_a_dptr);
    assert!(OPCODE_TABLE[0xF3] == op_movx_dptr_a);
    assert!(OPCODE_TABLE[0x93] == op_movc_a_a_dptr);
    assert!(OPCODE_TABLE[0x83] == op_movc_a_a_dp0);
    assert!(OPCODE_TABLE[0x02] == op_ljmp);
    assert!(OPCODE_TABLE[0x12] == op_lcall);
    assert!(OPCODE_TABLE[0x80] == op_sjmp);
    assert!(OPCODE_TABLE[0x32] == op_reti);
    assert!(OPCODE_TABLE[0x00] == op_nop);
    assert!(OPCODE_TABLE[0x74] == op_mov_a_imm);
    assert!(OPCODE_TABLE[0x75] == op_mov_direct_imm);
    assert!(OPCODE_TABLE[0xF5] == op_mov_direct_a);
    assert!(OPCODE_TABLE[0xE5] == op_mov_a_dir);
    assert!(OPCODE_TABLE[0x85] == op_mov_dir_dir);
    assert!(OPCODE_TABLE[0x90] == op_mov_dp_imm);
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
            if RESERVED.contains(&byte) { continue; }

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
        rom[0x1000] = 0x74; rom[0x1001] = 0x0A; // MOV A, #0x0A
        rom[0x1002] = 0xF5; rom[0x1003] = 0x90; // MOV P1, A
        rom[0x1004] = 0x80; rom[0x1005] = 0xFE; // SJMP -2

        let tsv = crate::disasm::disasm_window_tsv(&rom, 0x1000, 3);
        let lines: Vec<&str> = tsv.trim().split('\n').collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], "1000\t74 0A\tMOV\tA, #0AH\t");
        assert_eq!(lines[1], "1002\tF5 90\tMOV\tP1, A\t");
        assert_eq!(lines[2], "1004\t80 FE\tSJMP\t1004H\t1004");
    }
}
