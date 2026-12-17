pub mod cpu;
pub mod events;
pub mod interrupt;
pub mod loader;
pub mod memory;
pub mod opcodes;
pub mod timers;

pub use cpu::{Mcu, RunStatus};
pub use events::{EventKind, SimEvent};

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
}
