// Debug version of the test
use pulse51_core::{Mcu, RunStatus, memory, timers};

fn main() {
    let mut mcu = Mcu::new();
    let main_prog = [
        0x75, 0x89, 0x01,
        0x75, 0x8C, 0xFF,
        0x75, 0x8A, 0xFA,
        0x75, 0xA8, 0x82,
        0x75, 0x88, 0x10,
        0x80, 0xFE,
    ];
    mcu.rom[..main_prog.len()].copy_from_slice(&main_prog);

    let isr = [0x75, 0x90, 0xAA, 0x32];
    mcu.rom[0x000B..0x000B + isr.len()].copy_from_slice(&isr);

    println!("Initial: pc={:#06X}, total_cycles={}, next_event={}", mcu.pc, mcu.total_cycles, mcu.next_event_cycle);
    
    for i in 0..30 {
        let status = mcu.run_cycles(1);
        let tcon = mcu.sfr[(memory::TCON - 0x80) as usize];
        println!("Step {}: pc={:#06X}, cycles={}, next_event={}, irq_mask={:02X}, P1={:#04X}, TCON={:#04X}, TF0={}, IE={:#04X}", 
            i, mcu.pc, mcu.total_cycles, mcu.next_event_cycle, mcu.irq_active_mask, mcu.ports[1].latch, 
            tcon, (tcon & timers::TCON_TF0) != 0, mcu.sfr[(memory::IE - 0x80) as usize]);
        if mcu.total_cycles >= 25 {
            break;
        }
    }
    
    println!("\nFinal: pc={:#06X}, total_cycles={}, irq_mask={:02X}, P1={:#04X}", 
        mcu.pc, mcu.total_cycles, mcu.irq_active_mask, mcu.ports[1].latch);
}
