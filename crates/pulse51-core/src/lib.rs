pub mod cpu;
pub mod events;
pub mod loader;
pub mod memory;
pub mod opcodes;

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
}
