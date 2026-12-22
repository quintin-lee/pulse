use super::*;
use pulse_core::arch::McuArch;
use pulse_core::events::EventKind;
use pulse_core::firmware::FirmwareImage;
use pulse_core::machine::{McuCore, RunStatus};
use pulse_core::machine::{WatchpointHit, WatchpointKind};
use pulse_core::wire::{decode_wire_v2, TlvType};

fn emit16(buf: &mut Vec<u8>, ins: u16) {
    buf.extend_from_slice(&ins.to_le_bytes());
}

fn emit32(buf: &mut Vec<u8>, word: u32) {
    buf.extend_from_slice(&word.to_le_bytes());
}

fn ldr_pc_word(instr_off: usize, rt: u16, pool_off: usize) -> u16 {
    let pc_aligned = (instr_off + 4) & !3;
    let diff = pool_off
        .checked_sub(pc_aligned)
        .expect("pool_off >= pc_aligned");
    assert_eq!(diff % 4, 0, "pool_off must be 4-byte aligned");
    0x4800 | (rt << 8) | ((diff / 4) as u16)
}

fn emit_ldr(buf: &mut Vec<u8>, base_off: usize, rt: u16, pool_off: usize) {
    let ins = ldr_pc_word(base_off + buf.len(), rt, pool_off);
    emit16(buf, ins);
}

fn make_image(
    reset_addr: u32,
    systick_addr: u32,
    tim2_addr: u32,
    usart1_addr: u32,
    code_at_0x100: &[u8],
) -> Vec<u8> {
    let mut bin = vec![0xFFu8; 0x400];
    let mut write_vec = |idx: usize, val: u32| {
        bin[idx * 4..idx * 4 + 4].copy_from_slice(&val.to_le_bytes());
    };
    write_vec(0, 0x2000_2000); // Initial MSP
    write_vec(1, reset_addr | 1);
    write_vec(15, systick_addr | 1);
    write_vec(16 + 15, tim2_addr | 1);
    write_vec(16 + 27, usart1_addr | 1);
    bin[0x100..0x100 + code_at_0x100.len()].copy_from_slice(code_at_0x100);
    bin
}

#[test]
fn thumb1_alu_shift_mul_sx_rev_stack_and_bl() {
    // PC starts at 0x0800_0100:
    //   0x100: MOVS R0, #0x12      (2012)
    //   0x102: LSLS R1, R0, #4     (0101) -> R1 = 0x120
    //   0x104: MOVS R2, #3         (2203)
    //   0x106: MULS R1, R2         (4351) -> R1 = 0x360
    //   0x108: MOVS R3, #0x80      (2380)
    //   0x10A: SXTB R3, R3         (B25B) -> R3 = 0xFFFF_FF80
    //   0x10C: REV  R4, R1         (BA0C) -> R4 = 0x6003_0000
    //   0x10E: PUSH {R0, R1, LR}   (B503)
    //   0x110: BL   +8 (to 0x11C)  (F000 F804)
    //   0x114: POP  {R0, R1}       (BC03)
    //   0x116: B    .              (E7FE)
    //   0x11C: ADDS R0, R0, #5     (1D40)
    //   0x11E: BX   LR             (4770)
    let mut code = Vec::new();
    emit16(&mut code, 0x2012);
    emit16(&mut code, 0x0101);
    emit16(&mut code, 0x2203);
    emit16(&mut code, 0x4351);
    emit16(&mut code, 0x2380);
    emit16(&mut code, 0xB25B);
    emit16(&mut code, 0xBA0C);
    emit16(&mut code, 0xB503);
    emit16(&mut code, 0xF000);
    emit16(&mut code, 0xF804);
    emit16(&mut code, 0xBC03);
    emit16(&mut code, 0xE7FE);
    while code.len() < 0x1C {
        emit16(&mut code, 0xBF00);
    }
    emit16(&mut code, 0x1D40);
    emit16(&mut code, 0x4770);

    let img = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    let mut mcu = ArmCmMcu::new();
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &img,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    assert_eq!(mcu.regs.msp, 0x2000_2000);
    assert_eq!(mcu.pc(), 0x0800_0100);

    mcu.run_cycles(30);
    assert_eq!(mcu.regs.r[0], 0x12); // restored by POP
    assert_eq!(mcu.regs.r[1], 0x360);
    assert_eq!(mcu.regs.r[3], 0xFFFF_FF80);
    assert_eq!(mcu.regs.r[4], 0x6003_0000);
    assert_eq!(mcu.pc(), 0x0800_0116);
}

#[test]
fn rcc_clock_config_and_gpio_bsrr_blink() {
    // Code @ 0x0800_0100:
    // Uses literal pool @ 0x0800_0140..
    //   LDR R0, [PC, #0x3C] -> 0x4002_1000 (RCC)
    //   LDR R1, [PC, #0x3C] -> (1<<16)|(1<<24) (HSEON|PLLON)
    //   STR R1, [R0, #0]    -> RCC->CR
    //   LDR R2, [R0, #0]    -> read RCC->CR (HSERDY bit17 & PLLRDY bit25 must be set)
    //   MOVS R1, #2         -> SW=PLL
    //   STR R1, [R0, #4]    -> RCC->CFGR (SWS must mirror 2<<2 = 8)
    //   LDR R3, [R0, #4]
    //   LDR R4, [PC, #0x30] -> 0x4800_0800 (GPIOC)
    //   LDR R5, [PC, #0x30] -> 1<<(13*2) (PC13 Output)
    //   STR R5, [R4, #0]    -> GPIOC->MODER
    //   LDR R5, [PC, #0x2C] -> 1<<13 (BS13)
    //   STR R5, [R4, #0x18] -> GPIOC->BSRR (sets PC13 high)
    //   STR R5, [R4, #0x28] -> GPIOC->BRR (clears PC13 low)
    //   B .
    let mut bin = vec![0xFFu8; 0x400];
    bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
    bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());

    let mut code = Vec::new();
    let emit_ldr_pool = |code: &mut Vec<u8>, rt: u16, pool_off: usize| {
        let off = 0x100 + code.len();
        emit16(code, ldr_pc_word(off, rt, pool_off));
    };
    emit_ldr_pool(&mut code, 0, 0x140); // RCC
    emit_ldr_pool(&mut code, 1, 0x144); // HSEON | PLLON
    emit16(&mut code, 0x6001); // STR R1, [R0, #0]
    emit16(&mut code, 0x6802); // LDR R2, [R0, #0]
    emit16(&mut code, 0x2102); // MOVS R1, #2
    emit16(&mut code, 0x6041); // STR R1, [R0, #4]
    emit16(&mut code, 0x6843); // LDR R3, [R0, #4]
    emit_ldr_pool(&mut code, 4, 0x148); // GPIOC
    emit_ldr_pool(&mut code, 5, 0x14C); // 1<<26
    emit16(&mut code, 0x6025); // STR R5, [R4, #0]
    emit_ldr_pool(&mut code, 5, 0x150); // 1<<13
    emit16(&mut code, 0x61A5); // STR R5, [R4, #0x18] (BSRR)
    emit16(&mut code, 0x62A5); // STR R5, [R4, #0x28] (BRR)
    emit16(&mut code, 0xE7FE); // B .

    bin[0x100..0x100 + code.len()].copy_from_slice(&code);
    let mut pool = Vec::new();
    emit32(&mut pool, 0x4002_1000);
    emit32(&mut pool, (1 << 16) | (1 << 24));
    emit32(&mut pool, 0x4800_0800);
    emit32(&mut pool, 1 << 26);
    emit32(&mut pool, 1 << 13);
    bin[0x140..0x140 + pool.len()].copy_from_slice(&pool);

    let mut mcu = ArmCmMcu::new();
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.run_cycles(40);

    assert_ne!(mcu.regs.r[2] & (1 << 17), 0, "HSERDY 应自动就绪");
    assert_ne!(mcu.regs.r[2] & (1 << 25), 0, "PLLRDY 应自动就绪");
    assert_eq!((mcu.regs.r[3] >> 2) & 0x03, 2, "SWS 应反映 SW=2");

    let pin_events: Vec<(u16, u32)> = mcu
        .events
        .as_slice()
        .iter()
        .filter(|e| e.kind == EventKind::PinChange)
        .map(|e| (e.pin_or_sub, e.value))
        .collect();
    // PC13 pin_id = 2 * 16 + 13 = 45
    assert_eq!(pin_events, vec![(45, 1), (45, 0)]);
}

#[test]
fn systick_exception_wfi_fast_forward_and_exc_return() {
    // SysTick ISR @ 0x0180: adds 1 to R7, returns via BX LR (EXC_RETURN)
    // Main @ 0x0100: sets SysTick RVR=999, CVR=0, CSR=7 (Enable+TickInt+ClkSrc), then WFI; B .
    let mut bin = vec![0xFFu8; 0x400];
    bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
    bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
    bin[15 * 4..15 * 4 + 4].copy_from_slice(&0x0800_0181u32.to_le_bytes());

    let mut code = Vec::new();
    emit_ldr(&mut code, 0x100, 0, 0x140);
    emit_ldr(&mut code, 0x100, 1, 0x144);
    emit16(&mut code, 0x6041); // STR R1, [R0, #4] (RVR)
    emit16(&mut code, 0x2200); // MOVS R2, #0
    emit16(&mut code, 0x6082); // STR R2, [R0, #8] (CVR)
    emit16(&mut code, 0x2107); // MOVS R1, #7
    emit16(&mut code, 0x6001); // STR R1, [R0, #0] (CSR)
    emit16(&mut code, 0xBF30); // WFI
    emit16(&mut code, 0xE7FD); // B -6 (back to WFI)
    bin[0x100..0x100 + code.len()].copy_from_slice(&code);

    let mut pool = Vec::new();
    emit32(&mut pool, 0xE000_E010);
    emit32(&mut pool, 999);
    bin[0x140..0x140 + pool.len()].copy_from_slice(&pool);

    let mut isr = Vec::new();
    emit16(&mut isr, 0x3701); // ADDS R7, #1 (note: R7 not pushed by HW, verifies ISR ran & returned!)
    emit16(&mut isr, 0x4770); // BX LR (EXC_RETURN 0xFFFF_FFF9)
    bin[0x180..0x180 + isr.len()].copy_from_slice(&isr);

    let mut mcu = ArmCmMcu::new();
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    // Run 3050 cycles: WFI fast-forwards across 3 SysTick intervals (1000 cycles each)
    mcu.run_cycles(3050);
    assert_eq!(
        mcu.regs.r[7], 3,
        "WFI 快进与 SysTick 异常返回应准确触发 3 次"
    );
    assert!(!mcu.regs.in_handler, "EXC_RETURN 应恢复 Thread 模式");
    assert_eq!(mcu.regs.msp, 0x2000_2000, "MSP 栈帧应完全平衡");
}

#[test]
fn usart1_tx_and_rx_irq() {
    let mut isr = Vec::new();
    // USART1 ISR @ 0x0180: read RDR, echo +1 to TDR, BX LR
    // pool @ 0x1A0: 0x4001_3800
    emit_ldr(&mut isr, 0x180, 0, 0x1A0);
    emit16(&mut isr, 0x6A41); // LDR R1, [R0, #0x24] (RDR)
    emit16(&mut isr, 0x3101); // ADDS R1, #1
    emit16(&mut isr, 0x6281); // STR R1, [R0, #0x28] (TDR)
    emit16(&mut isr, 0x4770); // BX LR

    // Main @ 0x0100: enable NVIC IRQ 27 (ISER = 1<<27), USART1->CR1 = UE|RE|TE|RXNEIE, then WFI loop
    let mut code = Vec::new();
    emit_ldr(&mut code, 0x100, 0, 0x140);
    emit_ldr(&mut code, 0x100, 1, 0x144);
    emit16(&mut code, 0x6001); // STR R1, [R0, #0]
    emit_ldr(&mut code, 0x100, 0, 0x148);
    emit16(&mut code, 0x212D); // MOVS R1, #0x2D (RXNEIE|TE|RE|UE)
    emit16(&mut code, 0x6001); // STR R1, [R0, #0] (CR1)
    emit16(&mut code, 0x2241); // MOVS R2, #'A'
    emit16(&mut code, 0x6282); // STR R2, [R0, #0x28] (TDR = 'A')
    emit16(&mut code, 0xBF30); // WFI
    emit16(&mut code, 0xE7FD); // B .

    let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0180, &code);
    let mut pool = Vec::new();
    emit32(&mut pool, 0xE000_E100);
    emit32(&mut pool, 1 << 27);
    emit32(&mut pool, 0x4001_3800);
    bin[0x140..0x140 + pool.len()].copy_from_slice(&pool);
    bin[0x180..0x180 + isr.len()].copy_from_slice(&isr);
    bin[0x1A0..0x1A4].copy_from_slice(&0x4001_3800u32.to_le_bytes());

    let mut mcu = ArmCmMcu::new();
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.run_cycles(50);
    assert!(mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'A' as u32));

    assert!(mcu.uart_inject_rx(b'X'));
    mcu.run_cycles(50);
    assert!(mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'Y' as u32));
}

#[test]
fn tim2_prescaled_overflow_interrupt() {
    let mut isr = Vec::new();
    // TIM2 ISR @ 0x0180: clear SR (0), ADDS R6, #1, BX LR
    emit_ldr(&mut isr, 0x180, 0, 0x1A0);
    emit16(&mut isr, 0x2100); // MOVS R1, #0
    emit16(&mut isr, 0x6101); // STR R1, [R0, #0x10] (SR=0)
    emit16(&mut isr, 0x3601); // ADDS R6, #1
    emit16(&mut isr, 0x4770); // BX LR

    // Main @ 0x0100: NVIC ISER = 1<<15; TIM2 PSC=9, ARR=4 (overflow every 50 cycles), DIER=1, CR1=1, WFI
    let mut code = Vec::new();
    emit_ldr(&mut code, 0x100, 0, 0x140);
    emit_ldr(&mut code, 0x100, 1, 0x144);
    emit16(&mut code, 0x6001); // STR R1, [R0, #0]
    emit_ldr(&mut code, 0x100, 0, 0x148);
    emit16(&mut code, 0x2109); // MOVS R1, #9
    emit16(&mut code, 0x6281); // STR R1, [R0, #0x28] (PSC=9)
    emit16(&mut code, 0x2104); // MOVS R1, #4
    emit16(&mut code, 0x62C1); // STR R1, [R0, #0x2C] (ARR=4)
    emit16(&mut code, 0x2101); // MOVS R1, #1
    emit16(&mut code, 0x60C1); // STR R1, [R0, #0x0C] (DIER=UIE)
    emit16(&mut code, 0x6001); // STR R1, [R0, #0x00] (CR1=CEN)
    emit16(&mut code, 0xBF30); // WFI
    emit16(&mut code, 0xE7FD); // B .

    let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0180, 0x0800_0100, &code);
    let mut pool = Vec::new();
    emit32(&mut pool, 0xE000_E100);
    emit32(&mut pool, 1 << 15);
    emit32(&mut pool, 0x4000_0000);
    bin[0x140..0x140 + pool.len()].copy_from_slice(&pool);
    bin[0x180..0x180 + isr.len()].copy_from_slice(&isr);
    bin[0x1A0..0x1A4].copy_from_slice(&0x4000_0000u32.to_le_bytes());

    let mut mcu = ArmCmMcu::new();
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.run_cycles(200);
    assert!(
        mcu.regs.r[6] >= 2,
        "TIM2 预分频溢出中断应触发多次: {}",
        mcu.regs.r[6]
    );
}

#[test]
fn arm_elf_load_wire_v2_and_disasm() {
    // Minimal ARM ELF32 containing MSP + Reset Vector -> MOVS R0,#7; BKPT #0
    let mut seg_data = vec![0u8; 12];
    seg_data[0..4].copy_from_slice(&0x2000_1000u32.to_le_bytes());
    seg_data[4..8].copy_from_slice(&0x0800_0009u32.to_le_bytes());
    seg_data[8..10].copy_from_slice(&0x2007u16.to_le_bytes()); // MOVS R0, #7
    seg_data[10..12].copy_from_slice(&0xBE00u16.to_le_bytes()); // BKPT #0

    let mut elf = vec![0u8; 52 + 32];
    let off = elf.len();
    elf.extend_from_slice(&seg_data);
    elf[0..4].copy_from_slice(b"\x7FELF");
    elf[4] = 1;
    elf[5] = 1;
    elf[6] = 1;
    elf[16..18].copy_from_slice(&2u16.to_le_bytes());
    elf[18..20].copy_from_slice(&40u16.to_le_bytes()); // EM_ARM
    elf[24..28].copy_from_slice(&0x0800_0009u32.to_le_bytes());
    elf[28..32].copy_from_slice(&52u32.to_le_bytes());
    elf[40..42].copy_from_slice(&52u16.to_le_bytes());
    elf[42..44].copy_from_slice(&32u16.to_le_bytes());
    elf[44..46].copy_from_slice(&1u16.to_le_bytes());
    // PHDR
    elf[52..56].copy_from_slice(&1u32.to_le_bytes());
    elf[56..60].copy_from_slice(&(off as u32).to_le_bytes());
    elf[60..64].copy_from_slice(&0x0800_0000u32.to_le_bytes());
    elf[64..68].copy_from_slice(&0x0800_0000u32.to_le_bytes());
    elf[68..72].copy_from_slice(&(seg_data.len() as u32).to_le_bytes());
    elf[72..76].copy_from_slice(&(seg_data.len() as u32).to_le_bytes());
    elf[76..80].copy_from_slice(&5u32.to_le_bytes());

    let mut mcu = ArmCmMcu::new();
    mcu.load_firmware(FirmwareImage::Elf(&elf)).unwrap();
    let dis = mcu.disassemble_tsv(0x0800_0008, 2);
    assert!(dis.contains("MOVS\tR0, #0x07"));
    assert!(dis.contains("BKPT\t#0x00"));

    let status = mcu.run_cycles(20);
    assert_eq!(status, RunStatus::BreakpointHit(0x0800_000A));
    let frame = mcu.pack_frame(1);
    let dec = decode_wire_v2(&frame).unwrap();
    assert_eq!(dec.header.arch_id, McuArch::ArmCortexM.arch_id());
    assert_eq!(dec.header.pc, 0x0800_000A);
    assert_eq!(dec.tlvs[0].raw_type, TlvType::CoreRegsArmCm as u8);
    assert_eq!(dec.tlvs[0].payload.len(), 92);
    assert_eq!(dec.tlvs[1].raw_type, TlvType::GpioSnapshot as u8);
}

#[test]
fn cortex_m3_thumb2_movw_movt_it_udiv_cbz_ubfx() {
    let mut code = Vec::new();
    // Helper for MOVW/MOVT encoding
    let emit_movw = |buf: &mut Vec<u8>, rd: u16, imm16: u16| {
        let imm4 = (imm16 >> 12) & 0xF;
        let i = (imm16 >> 11) & 1;
        let imm3 = (imm16 >> 8) & 0x7;
        let imm8 = imm16 & 0xFF;
        emit16(buf, 0xF240 | (i << 10) | imm4);
        emit16(buf, (imm3 << 12) | (rd << 8) | imm8);
    };
    let emit_movt = |buf: &mut Vec<u8>, rd: u16, imm16: u16| {
        let imm4 = (imm16 >> 12) & 0xF;
        let i = (imm16 >> 11) & 1;
        let imm3 = (imm16 >> 8) & 0x7;
        let imm8 = imm16 & 0xFF;
        emit16(buf, 0xF2C0 | (i << 10) | imm4);
        emit16(buf, (imm3 << 12) | (rd << 8) | imm8);
    };

    // 0x100: MOVW R0, #0x5678 ; MOVT R0, #0x1234 -> R0 = 0x1234_5678
    emit_movw(&mut code, 0, 0x5678);
    emit_movt(&mut code, 0, 0x1234);
    // UBFX R1, R0, #4, #8 -> 0x67: hw1 = F3C0 | 0 = F3C0, hw2 = (imm3=1)<<12 | rd<<8 | (imm2=0)<<6 | (widthm1=7)
    emit16(&mut code, 0xF3C0);
    emit16(&mut code, (1 << 12) | (1 << 8) | 7);
    // MOVW R2, #100 ; MOVW R3, #7 ; UDIV R4, R2, R3 -> R4 = 14
    emit_movw(&mut code, 2, 100);
    emit_movw(&mut code, 3, 7);
    emit16(&mut code, 0xFBB2);
    emit16(&mut code, 0xF4F3);
    // CLZ R5, R4 -> 14 has 28 leading zeros
    emit16(&mut code, 0xFAB4);
    emit16(&mut code, 0xF584);
    // CMP R4, #14 ; ITE EQ ; MOVS R6, #0xAA ; MOVS R6, #0xBB -> R6 = 0xAA
    emit16(&mut code, 0x2C0E); // CMP R4, #14
    emit16(&mut code, 0xBF0C); // ITE EQ (cond=0, mask=1100: firstcond=0 then else=1)
    emit16(&mut code, 0x26AA); // MOVS R6, #0xAA (executed)
    emit16(&mut code, 0x26BB); // MOVS R6, #0xBB (skipped!)
                               // CBNZ R6, +0 -> pc+4 lands on PUSH.W skipping next 2-byte MOVS R6, #0
    emit16(&mut code, 0xB906);
    emit16(&mut code, 0x2600); // skipped if CBNZ jumps
                               // PUSH.W {R0, R1} (0xE92D 0x0003) ; POP.W {R7, R8} (0xE8BD 0x0180)
    emit16(&mut code, 0xE92D);
    emit16(&mut code, 0x0003);
    emit16(&mut code, 0xE8BD);
    emit16(&mut code, 0x0180);
    emit16(&mut code, 0xE7FE); // B .

    let bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.run_cycles(60);

    assert_eq!(mcu.regs.r[0], 0x1234_5678);
    assert_eq!(mcu.regs.r[1], 0x67);
    assert_eq!(mcu.regs.r[4], 14);
    assert_eq!(mcu.regs.r[5], 28);
    assert_eq!(mcu.regs.r[6], 0xAA);
    assert_eq!(mcu.regs.r[7], 0x1234_5678);
    assert_eq!(mcu.regs.r[8], 0x67);
    assert_eq!(mcu.regs.r[13], 0x2000_2000);
    assert_eq!(mcu.periph.scb.cpuid, 0x411F_C231);
}

#[test]
fn stm32f103c8t6_bluepill_pc13_usart1_and_tim2() {
    // STM32F1 vector table has TIM2 @ IRQ 28 (vec 44) and USART1 @ IRQ 37 (vec 53)
    let mut bin = vec![0xFFu8; 0x400];
    let mut wvec = |idx: usize, val: u32| {
        bin[idx * 4..idx * 4 + 4].copy_from_slice(&val.to_le_bytes());
    };
    wvec(0, 0x2000_5000); // MSP (20KB SRAM)
    wvec(1, 0x0800_0101); // Reset
    wvec(16 + 28, 0x0800_0201); // TIM2 ISR
    wvec(16 + 37, 0x0800_0221); // USART1 ISR

    let mut code = Vec::new();
    let emit_movw = |buf: &mut Vec<u8>, rd: u16, imm16: u16| {
        let imm4 = (imm16 >> 12) & 0xF;
        let i = (imm16 >> 11) & 1;
        let imm3 = (imm16 >> 8) & 0x7;
        let imm8 = imm16 & 0xFF;
        emit16(buf, 0xF240 | (i << 10) | imm4);
        emit16(buf, (imm3 << 12) | (rd << 8) | imm8);
    };
    let emit_movt = |buf: &mut Vec<u8>, rd: u16, imm16: u16| {
        let imm4 = (imm16 >> 12) & 0xF;
        let i = (imm16 >> 11) & 1;
        let imm3 = (imm16 >> 8) & 0x7;
        let imm8 = imm16 & 0xFF;
        emit16(buf, 0xF2C0 | (i << 10) | imm4);
        emit16(buf, (imm3 << 12) | (rd << 8) | imm8);
    };
    let emit_mov32 = |buf: &mut Vec<u8>, rd: u16, val: u32| {
        emit_movw(buf, rd, (val & 0xFFFF) as u16);
        emit_movt(buf, rd, (val >> 16) as u16);
    };

    // Enable TIM2 IRQ (28 -> ISER0) & USART1 IRQ (37 -> ISER1 bit 5)
    emit_mov32(&mut code, 0, 0xE000_E100);
    emit_mov32(&mut code, 1, 1 << 28);
    emit16(&mut code, 0x6001); // ISER0
    emit16(&mut code, 0x2120); // 1<<(37-32) = 0x20
    emit16(&mut code, 0x6041); // ISER1

    // GPIOC @ 0x4001_1000: CRH (off 0x04) set PC13 output push-pull (bits 23:20 = 0b0010 -> 0x0020_0000)
    emit_mov32(&mut code, 0, 0x4001_1000);
    emit_mov32(&mut code, 1, 0x4424_4444);
    emit16(&mut code, 0x6041); // STR R1, [R0, #4] (CRH)
    emit_mov32(&mut code, 1, 1 << 13);
    emit16(&mut code, 0x6101); // STR R1, [R0, #0x10] (BSRR -> PC13=1)
    emit16(&mut code, 0x6141); // STR R1, [R0, #0x14] (BRR -> PC13=0)

    // F1 USART1 @ 0x4001_3800: CR1 (off 0x0C) = 0x202C (UE|RXNEIE|TE|RE), DR (off 0x04) = 'B'
    emit_mov32(&mut code, 0, 0x4001_3800);
    emit_movw(&mut code, 1, 0x202C);
    emit16(&mut code, 0x60C1); // CR1
    emit16(&mut code, 0x2142); // 'B'
    emit16(&mut code, 0x6041); // DR = 'B'

    // TIM2 @ 0x4000_0000: PSC=4, ARR=3 -> 20 cycles per overflow, DIER=1, CR1=1
    emit_mov32(&mut code, 0, 0x4000_0000);
    emit16(&mut code, 0x2104);
    emit16(&mut code, 0x6281); // PSC=4
    emit16(&mut code, 0x2103);
    emit16(&mut code, 0x62C1); // ARR=3
    emit16(&mut code, 0x2101);
    emit16(&mut code, 0x60C1); // DIER=1
    emit16(&mut code, 0x6001); // CR1=1
    emit16(&mut code, 0xBF30); // WFI
    emit16(&mut code, 0xE7FD); // B .
    bin[0x100..0x100 + code.len()].copy_from_slice(&code);

    // TIM2 ISR @ 0x200: clear SR (off 0x10 = 0), ADDS R7, #1, BX LR
    let mut tim_isr = Vec::new();
    emit_mov32(&mut tim_isr, 0, 0x4000_0000);
    emit16(&mut tim_isr, 0x2100);
    emit16(&mut tim_isr, 0x6101); // SR=0
    emit16(&mut tim_isr, 0x3701); // R7 += 1
    emit16(&mut tim_isr, 0x4770);
    bin[0x200..0x200 + tim_isr.len()].copy_from_slice(&tim_isr);

    // USART1 ISR @ 0x220: read DR (off 0x04), echo to DR, BX LR
    let mut u_isr = Vec::new();
    emit_mov32(&mut u_isr, 0, 0x4001_3800);
    emit16(&mut u_isr, 0x6841); // R1 = DR
    emit16(&mut u_isr, 0x6041); // DR = R1
    emit16(&mut u_isr, 0x4770);
    bin[0x220..0x220 + u_isr.len()].copy_from_slice(&u_isr);

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.run_cycles(120);

    let pin_events: Vec<(u16, u32)> = mcu
        .events
        .as_slice()
        .iter()
        .filter(|e| e.kind == EventKind::PinChange)
        .map(|e| (e.pin_or_sub, e.value))
        .collect();
    assert_eq!(pin_events, vec![(45, 1), (45, 0)]);
    assert!(mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'B' as u32));
    assert!(
        mcu.regs.r[7] >= 2,
        "STM32F1 TIM2 (IRQ 28) 应多次触发: {}",
        mcu.regs.r[7]
    );

    assert!(mcu.uart_inject_rx(b'Z'));
    mcu.run_cycles(50);
    assert!(mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'Z' as u32));
}

#[test]
fn stm32_i2c1_and_tim2_pwm_events() {
    let mut code = Vec::new();
    // R0 = 0x4000_5400 (I2C1) ; write CR2 = (0x3C << 1) -> TXDR = 0xAF
    emit_ldr(&mut code, 0x100, 0, 0x140);
    emit16(&mut code, 0x2178); // MOVS R1, #(0x3C<<1)
    emit16(&mut code, 0x6041); // STR R1, [R0, #0x04] (CR2)
    emit16(&mut code, 0x21AF); // MOVS R1, #0xAF
    emit16(&mut code, 0x6281); // STR R1, [R0, #0x28] (TXDR)
                               // R0 = 0x4000_0000 (TIM2) ; ARR = 999 ; CCER = 1 ; CCR1 = 250 -> PwmDuty = 250 permille
    emit_ldr(&mut code, 0x100, 0, 0x144);
    emit16(&mut code, 0x21FA); // MOVS R1, #250
    emit16(&mut code, 0x0089); // LSLS R1, R1, #2 -> 1000? Wait: use #250 * 4 - 1? Let's set ARR=99 -> 25/100=250
    emit16(&mut code, 0x2164); // MOVS R1, #100
    emit16(&mut code, 0x62C1); // STR R1, [R0, #0x2C] (ARR=100)
    emit16(&mut code, 0x2101); // MOVS R1, #1
    emit16(&mut code, 0x6201); // STR R1, [R0, #0x20] (CCER=1)
    emit16(&mut code, 0x2119); // MOVS R1, #25
    emit16(&mut code, 0x6341); // STR R1, [R0, #0x34] (CCR1=25)
    emit16(&mut code, 0xE7FE); // B .

    let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    let mut pool = Vec::new();
    emit32(&mut pool, 0x4000_5400);
    emit32(&mut pool, 0x4000_0000);
    bin[0x140..0x140 + pool.len()].copy_from_slice(&pool);

    let mut mcu = ArmCmMcu::new();
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.run_cycles(40);
    assert!(mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::I2cTx && e.pin_or_sub == 0x3C && e.value == 0xAF));
    assert!(mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::PwmDuty && e.value == 250));
}

#[test]
fn stm32f1_exti_falling_edge_and_swier_fire_nvic_isr() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    let mut bin = vec![0xFFu8; 0x400];
    let write_vec = |b: &mut [u8], idx: usize, val: u32| {
        b[idx * 4..idx * 4 + 4].copy_from_slice(&val.to_le_bytes());
    };
    write_vec(&mut bin, 0, 0x2000_2000);
    write_vec(&mut bin, 1, 0x0800_0101);
    // EXTI1 -> IRQ 7 (vector index 16 + 7 = 23)
    write_vec(&mut bin, 16 + 7, 0x0800_0121);
    // Main @ 0x100: B . (infinite loop)
    bin[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());
    // ISR @ 0x120: MOVS R7, #0x42 ; BX LR
    bin[0x120..0x124].copy_from_slice(&[0x42, 0x27, 0x70, 0x47]);

    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    // Route EXTI1 to Port B (bank=1), enable falling-edge + IMR, enable NVIC IRQ 7
    mcu.bus_write32(0x4001_0008, 1 << 4); // AFIO_EXTICR1[7:4] = 1 (PB1)
    mcu.bus_write32(0x4001_040C, 1 << 1); // EXTI_FTSR bit 1
    mcu.bus_write32(0x4001_0400, 1 << 1); // EXTI_IMR bit 1
    mcu.bus_write32(0xE000_E100, 1 << 7); // NVIC_ISER0 bit 7

    // PB1 (pin_id = 16 + 1 = 17): High -> Low triggers falling edge
    mcu.set_pin_input(17, pulse_core::arch::PinLevel::High);
    mcu.set_pin_input(17, pulse_core::arch::PinLevel::Low);
    assert_ne!(mcu.periph.exti.pr & (1 << 1), 0);

    mcu.run_cycles(20);
    assert_eq!(mcu.regs.r[7], 0x42);

    // SWIER software trigger also fires EXTI1 ISR when PR cleared
    mcu.regs.r[7] = 0;
    mcu.bus_write32(0x4001_0414, 1 << 1); // W1C PR
    assert_eq!(mcu.periph.exti.pr & (1 << 1), 0);
    mcu.bus_write32(0x4001_0410, 1 << 1); // SWIER
    mcu.run_cycles(20);
    assert_eq!(mcu.regs.r[7], 0x42);
}

#[test]
fn stm32f0_exti_and_adc1_convert_analog_pin_mv() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F030);
    let mut bin = vec![0xFFu8; 0x400];
    let write_vec = |b: &mut [u8], idx: usize, val: u32| {
        b[idx * 4..idx * 4 + 4].copy_from_slice(&val.to_le_bytes());
    };
    write_vec(&mut bin, 0, 0x2000_1800);
    write_vec(&mut bin, 1, 0x0800_0101);
    // EXTI0_1 -> IRQ 5 (vector index 16 + 5 = 21)
    write_vec(&mut bin, 16 + 5, 0x0800_0121);
    bin[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());
    bin[0x120..0x124].copy_from_slice(&[0x55, 0x26, 0x70, 0x47]); // MOVS R6, #0x55; BX LR

    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    // EXTI0 on PA0 (rising edge)
    mcu.bus_write32(0x4001_0408, 1); // RTSR0
    mcu.bus_write32(0x4001_0400, 1); // IMR0
    mcu.bus_write32(0xE000_E100, 1 << 5); // NVIC IRQ 5
    mcu.set_pin_input(0, pulse_core::arch::PinLevel::Low);
    mcu.set_pin_input(0, pulse_core::arch::PinLevel::High);
    mcu.run_cycles(20);
    assert_eq!(mcu.regs.r[6], 0x55);

    // ADC1 on PA3 (channel 3) @ 1650mV -> ~2047
    mcu.set_pin_input(3, pulse_core::arch::PinLevel::Analog(1650));
    mcu.bus_write32(0x4001_2408, 1 << 31); // ADCAL
    assert_eq!(mcu.bus_read32(0x4001_2408) & (1 << 31), 0);
    mcu.bus_write32(0x4001_2408, 1); // ADEN
    assert_ne!(mcu.bus_read32(0x4001_2400) & 1, 0); // ADRDY
    mcu.bus_write32(0x4001_2428, 1 << 3); // CHSELR = CH3
    mcu.bus_write32(0x4001_2408, 1 | (1 << 2)); // ADSTART
    assert_ne!(mcu.bus_read32(0x4001_2400) & (1 << 2), 0); // EOC
    let sample = mcu.bus_read32(0x4001_2440); // DR
    assert!((2040..=2055).contains(&sample), "sample={sample}");
    assert_eq!(mcu.bus_read32(0x4001_2400) & (1 << 2), 0); // EOC cleared
}

#[test]
fn stm32f1_adc1_calibration_conversion_and_eoc_irq() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    let mut bin = vec![0xFFu8; 0x400];
    let write_vec = |b: &mut [u8], idx: usize, val: u32| {
        b[idx * 4..idx * 4 + 4].copy_from_slice(&val.to_le_bytes());
    };
    write_vec(&mut bin, 0, 0x2000_2000);
    write_vec(&mut bin, 1, 0x0800_0101);
    write_vec(&mut bin, 16 + 18, 0x0800_0121); // ADC1_2 IRQ 18
    bin[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());
    bin[0x120..0x124].copy_from_slice(&[0x33, 0x25, 0x70, 0x47]); // MOVS R5, #0x33; BX LR

    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    // PB0 -> ADC channel 8 (pin_id = 16)
    mcu.set_pin_input(16, pulse_core::arch::PinLevel::Analog(3300));
    mcu.bus_write32(0x4001_2408, (1 << 2) | (1 << 3) | 1); // ADON | CAL | RSTCAL
    assert_eq!(mcu.bus_read32(0x4001_2408) & ((1 << 2) | (1 << 3)), 0);
    mcu.bus_write32(0x4001_2434, 8); // SQR3 SQ1 = ch8
    mcu.bus_write32(0x4001_2404, 1 << 5); // EOCIE
    mcu.bus_write32(0xE000_E100, 1 << 18); // NVIC IRQ 18
    mcu.bus_write32(0x4001_2408, (1 << 22) | 1); // SWSTART | ADON
    assert_eq!(mcu.bus_read32(0x4001_244C), 4095);
    mcu.run_cycles(20);
    assert_eq!(mcu.regs.r[5], 0x33);
}

#[test]
fn stm32f1_spi1_emits_event_and_transfers_rx() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.periph.spi1.inject_rx(0x9E);
    mcu.bus_write32(0x4001_3000, 0x0044); // CR1 SPE|MSTR
    mcu.bus_write32(0x4001_300C, 0x00A5); // DR TX

    assert!(mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::SpiXfer && e.value == 0xA5));
    assert_ne!(mcu.bus_read32(0x4001_3008) & 1, 0); // RXNE set
    assert_eq!(mcu.bus_read32(0x4001_300C), 0x9E);
    assert_eq!(mcu.bus_read32(0x4001_3008) & 1, 0); // RXNE cleared
}

#[test]
fn mmio_peek_reads_peripherals_without_side_effects() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.set_pin_input(0, pulse_core::arch::PinLevel::Analog(3300));
    mcu.bus_write32(0x4001_2408, (1 << 22) | 1); // ADC1 SWSTART
    assert_ne!(mcu.bus_read32(0x4001_2400) & (1 << 1), 0); // EOC set

    let dr_bytes = mcu.read_memory(2, 0x4001_244C, 4);
    let dr = u32::from_le_bytes(dr_bytes.try_into().unwrap());
    assert_eq!(dr, 4095);
    // EOC must still be set after peek!
    assert_ne!(mcu.bus_read32(0x4001_2400) & (1 << 1), 0);

    mcu.periph.spi1.inject_rx(0x7B);
    mcu.bus_write32(0x4001_300C, 0x11);
    let spi_bytes = mcu.read_memory(2, 0x4001_300C, 4);
    assert_eq!(u32::from_le_bytes(spi_bytes.try_into().unwrap()), 0x7B);
    assert_ne!(mcu.bus_read32(0x4001_3008) & 1, 0); // RXNE still set
}

#[test]
fn stm32_dma1_mem2mem_and_usart_tx_transfer() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    let mut bin = vec![0xFFu8; 0x400];
    let write_vec = |b: &mut [u8], idx: usize, val: u32| {
        b[idx * 4..idx * 4 + 4].copy_from_slice(&val.to_le_bytes());
    };
    write_vec(&mut bin, 0, 0x2000_2000);
    write_vec(&mut bin, 1, 0x0800_0101);
    write_vec(&mut bin, 16 + 11, 0x0800_0121); // DMA1_Channel1 IRQ 11
    bin[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());
    bin[0x120..0x124].copy_from_slice(&[0x44, 0x26, 0x70, 0x47]); // MOVS R6, #0x44; BX LR

    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    // 1) SRAM -> SRAM 32-bit block copy (MEM2MEM | MINC | PINC | MSIZE=32 | PSIZE=32 | TCIE | EN)
    mcu.bus_write32(0x2000_0100, 0x1122_3344);
    mcu.bus_write32(0x2000_0104, 0x5566_7788);
    mcu.bus_write32(0xE000_E100, 1 << 11); // NVIC enable DMA1_Channel1
    mcu.bus_write32(0x4002_0010, 0x2000_0100); // CPAR
    mcu.bus_write32(0x4002_0014, 0x2000_0200); // CMAR
    mcu.bus_write32(0x4002_000C, 2); // CNDTR
    mcu.bus_write32(
        0x4002_0008,
        (1 << 14) | (2 << 10) | (2 << 8) | (1 << 7) | (1 << 6) | (1 << 1) | 1,
    );
    assert_eq!(mcu.bus_read32(0x2000_0200), 0x1122_3344);
    assert_eq!(mcu.bus_read32(0x2000_0204), 0x5566_7788);
    assert_eq!(mcu.bus_read32(0x4002_000C), 0); // CNDTR cleared
    assert_eq!(mcu.bus_read32(0x4002_0000) & 0x07, 0x07); // GIF1 | TCIF1 | HTIF1

    mcu.run_cycles(20);
    assert_eq!(mcu.regs.r[6], 0x44);

    // 2) SRAM -> USART1 DR byte burst via Channel 2
    mcu.bus_write32(0x2000_0300, u32::from_le_bytes(*b"Hi!\0"));
    mcu.bus_write32(0x4002_0024, 0x4001_3804); // CH2 CPAR = USART1_DR
    mcu.bus_write32(0x4002_0028, 0x2000_0300); // CH2 CMAR
    mcu.bus_write32(0x4002_0020, 3); // CH2 CNDTR
    mcu.bus_write32(0x4002_001C, (1 << 7) | (1 << 4) | 1); // MINC | DIR | EN
    let tx: Vec<u8> = mcu
        .events
        .as_slice()
        .iter()
        .filter(|e| e.kind == EventKind::UartTx)
        .map(|e| e.value as u8)
        .collect();
    assert_eq!(tx, b"Hi!");
}

#[test]
fn stm32_iwdg_reload_and_timeout_reset() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F030);
    let mut bin = vec![0xFFu8; 0x200];
    bin[0..4].copy_from_slice(&0x2000_1000u32.to_le_bytes());
    bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
    // loop at 0x0800_0100: B . (0xE7FE)
    bin[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    mcu.set_clock_hz(400_000); // 10 CPU cycles per LSI tick -> PR=0, RLR=1 => timeout = 2*4*10 = 80 cycles
    mcu.bus_write32(0x2000_0040, 0xCAFE_BABE);
    mcu.bus_write32(0x4000_3000, 0x5555); // unlock
    mcu.bus_write32(0x4000_3004, 0); // PR=/4
    mcu.bus_write32(0x4000_3008, 1); // RLR=1
    mcu.bus_write32(0x4000_3000, 0xCCCC); // start

    mcu.run_cycles(50);
    assert_eq!(mcu.bus_read32(0x2000_0040), 0xCAFE_BABE); // not yet expired
    mcu.bus_write32(0x4000_3000, 0xAAAA); // feed watchdog
    mcu.run_cycles(50);
    assert_eq!(mcu.bus_read32(0x2000_0040), 0xCAFE_BABE); // survived past 80 because fed at 50

    mcu.run_cycles(60); // expires now (total elapsed after feed > 80)
    assert_eq!(mcu.bus_read32(0x2000_0040), 0); // SRAM zeroed on IWDG reset
    assert_eq!(mcu.regs.pc(), 0x0800_0100);
}

#[test]
fn stm32_i2c1_bidirectional_at24c02_and_lm75_readback() {
    // STM32F1 write AT24C02 @0x50 word 0x10 = [0xDE, 0xAD], reset, read back
    let mut f1 = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    f1.bus_write32(0x4000_5400, 1 << 8 | 1); // CR1 START | PE
    f1.bus_write32(0x4000_5410, 0x50 << 1); // slave addr write
    f1.bus_write32(0x4000_5410, 0x10); // EEPROM addr 0x10
    f1.bus_write32(0x4000_5410, 0xDE);
    f1.bus_write32(0x4000_5410, 0xAD);
    f1.bus_write32(0x4000_5400, (1 << 9) | 1); // STOP

    f1.reset();
    // Set pointer to 0x10, repeated-start read
    f1.bus_write32(0x4000_5400, (1 << 8) | 1);
    f1.bus_write32(0x4000_5410, 0x50 << 1);
    f1.bus_write32(0x4000_5410, 0x10);
    f1.bus_write32(0x4000_5400, (1 << 8) | 1);
    f1.bus_write32(0x4000_5410, (0x50 << 1) | 1); // read addr
                                                  // peek32 does not pop RX FIFO
    assert_eq!(f1.read_memory(2, 0x4000_5410, 4), 0xDEu32.to_le_bytes());
    assert_eq!(f1.bus_read32(0x4000_5410), 0xDE);
    assert_eq!(f1.bus_read32(0x4000_5410), 0xAD);

    // STM32F0 read LM75 @0x48 temperature (-10.5C => 0xF5, 0x80)
    let mut f0 = ArmCmMcu::with_profile(&PROFILE_STM32F030);
    f0.periph.i2c1.bus.temp_sensor.temp_mc = -10_500;
    f0.bus_write32(0x4000_5404, (0x48 << 1) | (1 << 16) | (1 << 13)); // TX 1B pointer
    f0.bus_write32(0x4000_5428, 0x00);
    f0.bus_write32(
        0x4000_5404,
        (0x48 << 1) | (1 << 10) | (2 << 16) | (1 << 13), // RD_WRN | NBYTES=2 | START
    );
    assert_eq!(f0.bus_read32(0x4000_5424), 0xF5);
    assert_eq!(f0.bus_read32(0x4000_5424), 0x80);
}

#[test]
fn cortex_m3_thumb2_strd_ldrd_modes_and_disasm() {
    fn push_t32(code: &mut Vec<u8>, hw1: u16, hw2: u16) {
        code.extend_from_slice(&hw1.to_le_bytes());
        code.extend_from_slice(&hw2.to_le_bytes());
    }

    let mut code = Vec::new();
    // 0x00: STRD R0, R1, [R2, #8]        (P=1, U=1, W=0, L=0, Rn=2, Rt=0, Rt2=1, imm8=2)
    push_t32(&mut code, 0xE9C2, 0x0102);
    // 0x04: LDRD R3, R4, [R2, #8]        (P=1, U=1, W=0, L=1, Rn=2, Rt=3, Rt2=4, imm8=2)
    push_t32(&mut code, 0xE9D2, 0x3402);
    // 0x08: STRD R0, R1, [R2, #-8]!      (P=1, U=0, W=1, L=0, Rn=2, Rt=0, Rt2=1, imm8=2)
    push_t32(&mut code, 0xE962, 0x0102);
    // 0x0C: LDRD R5, R6, [R2], #16       (P=0, U=1, W=1, L=1, Rn=2, Rt=5, Rt2=6, imm8=4)
    push_t32(&mut code, 0xE8F2, 0x5604);
    // 0x10: LDRD R7, R8, [PC, #8]        (P=1, U=1, W=0, L=1, Rn=15, Rt=7, Rt2=8, imm8=2)
    //       PC+4 = 0x0800_0114 -> lit_addr = 0x0800_011C (offset 0x1C in code)
    push_t32(&mut code, 0xE9DF, 0x7802);
    // 0x14: B .
    code.extend_from_slice(&0xE7FEu16.to_le_bytes());
    // 0x16: NOP padding to 0x1C
    code.extend_from_slice(&0xBF00u16.to_le_bytes());
    emit32(&mut code, 0);
    // 0x1C: literal pair
    emit32(&mut code, 0xCAFE_BABE);
    emit32(&mut code, 0x1234_5678);

    let image = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &image,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.regs.set_reg(0, 0x1122_3344);
    mcu.regs.set_reg(1, 0x5566_7788);
    mcu.regs.set_reg(2, 0x2000_0100);

    // Execute 5 instructions
    for _ in 0..5 {
        mcu.step();
    }

    // Offset STRD/LDRD verified at [0x2000_0108]
    assert_eq!(mcu.bus_read32(0x2000_0108), 0x1122_3344);
    assert_eq!(mcu.bus_read32(0x2000_010C), 0x5566_7788);
    assert_eq!(mcu.regs.reg(3), 0x1122_3344);
    assert_eq!(mcu.regs.reg(4), 0x5566_7788);

    // Pre-indexed STRD [R2, #-8]! wrote at 0x2000_00F8, then post-indexed LDRD read from 0x2000_00F8 and added 16
    assert_eq!(mcu.bus_read32(0x2000_00F8), 0x1122_3344);
    assert_eq!(mcu.bus_read32(0x2000_00FC), 0x5566_7788);
    assert_eq!(mcu.regs.reg(5), 0x1122_3344);
    assert_eq!(mcu.regs.reg(6), 0x5566_7788);
    assert_eq!(mcu.regs.reg(2), 0x2000_0108);

    // Literal LDRD [PC, #8]
    assert_eq!(mcu.regs.reg(7), 0xCAFE_BABE);
    assert_eq!(mcu.regs.reg(8), 0x1234_5678);

    // Disassembly checks
    let read16 = |a: u32| {
        let b = mcu.read_memory(0, a, 2);
        u16::from_le_bytes([b[0], b[1]])
    };
    let r0 = crate::disasm::disasm_thumb_at(0x0800_0100, &read16);
    let r1 = crate::disasm::disasm_thumb_at(0x0800_0104, &read16);
    let r2 = crate::disasm::disasm_thumb_at(0x0800_0108, &read16);
    let r3 = crate::disasm::disasm_thumb_at(0x0800_010C, &read16);
    let r4 = crate::disasm::disasm_thumb_at(0x0800_0110, &read16);
    assert_eq!(r0.mnemonic, "STRD");
    assert_eq!(r0.operands, "R0, R1, [R2, #8]");
    assert_eq!(r1.mnemonic, "LDRD");
    assert_eq!(r1.operands, "R3, R4, [R2, #8]");
    assert_eq!(r2.mnemonic, "STRD");
    assert_eq!(r2.operands, "R0, R1, [R2, #-8]!");
    assert_eq!(r3.mnemonic, "LDRD");
    assert_eq!(r3.operands, "R5, R6, [R2], #16");
    assert_eq!(r4.mnemonic, "LDRD");
    assert_eq!(r4.operands, "R7, R8, [PC, #8]");
    assert_eq!(r4.target, Some(0x0800_011C));
}

#[test]
fn cortex_m3_thumb2_extend_instructions_and_disasm() {
    fn push_t32(code: &mut Vec<u8>, hw1: u16, hw2: u16) {
        code.extend_from_slice(&hw1.to_le_bytes());
        code.extend_from_slice(&hw2.to_le_bytes());
    }

    let mut code = Vec::new();
    // 0x00: UXTB.W R0, R12   (actual firmware encoding: fa5f f08c)
    push_t32(&mut code, 0xFA5F, 0xF08C);
    // 0x04: UXTB.W R10, R4   (actual firmware encoding: fa5f fa84)
    push_t32(&mut code, 0xFA5F, 0xFA84);
    // 0x08: SXTB.W R1, R4, ROR #8
    push_t32(&mut code, 0xFA4F, 0xF194);
    // 0x0C: SXTH.W R2, R4
    push_t32(&mut code, 0xFA0F, 0xF284);
    // 0x10: UXTH.W R3, R4, ROR #16
    push_t32(&mut code, 0xFA1F, 0xF3A4);
    // 0x14: UXTAB  R5, R6, R4
    push_t32(&mut code, 0xFA56, 0xF584);
    // 0x18: SXTB16 R7, R4
    push_t32(&mut code, 0xFA2F, 0xF784);
    // 0x1C: B .
    code.extend_from_slice(&0xE7FEu16.to_le_bytes());

    let image = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &image,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.regs.set_reg(12, 0x1234_56AB);
    mcu.regs.set_reg(4, 0x8002_FFFE);
    mcu.regs.set_reg(6, 0x0000_0100);

    for _ in 0..7 {
        mcu.step();
    }

    assert_eq!(mcu.regs.reg(0), 0x0000_00AB);
    assert_eq!(mcu.regs.reg(10), 0x0000_00FE);
    assert_eq!(mcu.regs.reg(1), 0xFFFF_FFFF); // (0x8002_FFFE >> 8) & 0xFF = 0xFF -> -1
    assert_eq!(mcu.regs.reg(2), 0xFFFF_FFFE); // -2
    assert_eq!(mcu.regs.reg(3), 0x0000_8002);
    assert_eq!(mcu.regs.reg(5), 0x0000_01FE);
    assert_eq!(mcu.regs.reg(7), 0x0002_FFFE); // hi=0x02->0x0002, lo=0xFE->0xFFFE

    let read16 = |a: u32| {
        let b = mcu.read_memory(0, a, 2);
        u16::from_le_bytes([b[0], b[1]])
    };
    let r0 = crate::disasm::disasm_thumb_at(0x0800_0100, &read16);
    let r1 = crate::disasm::disasm_thumb_at(0x0800_0104, &read16);
    let r2 = crate::disasm::disasm_thumb_at(0x0800_0108, &read16);
    let r5 = crate::disasm::disasm_thumb_at(0x0800_0114, &read16);
    assert_eq!(r0.mnemonic, "UXTB.W");
    assert_eq!(r0.operands, "R0, R12");
    assert_eq!(r1.mnemonic, "UXTB.W");
    assert_eq!(r1.operands, "R10, R4");
    assert_eq!(r2.mnemonic, "SXTB.W");
    assert_eq!(r2.operands, "R1, R4, ROR #8");
    assert_eq!(r5.mnemonic, "UXTAB");
    assert_eq!(r5.operands, "R5, R6, R4");
}

#[test]
fn thumb2_reg_shift_instructions_execute_and_disasm() {
    let mut code = Vec::new();
    // LSL.W R0, R4, R5  -> FA04 F005
    code.extend_from_slice(&0xFA04u16.to_le_bytes());
    code.extend_from_slice(&0xF005u16.to_le_bytes());
    // LSR.W R1, LR, R6  -> FA2E F106
    code.extend_from_slice(&0xFA2Eu16.to_le_bytes());
    code.extend_from_slice(&0xF106u16.to_le_bytes());
    // ASRS.W R2, R4, R7 -> FA54 F207
    code.extend_from_slice(&0xFA54u16.to_le_bytes());
    code.extend_from_slice(&0xF207u16.to_le_bytes());
    // RORS.W R3, R8, R9 -> FA78 F309
    code.extend_from_slice(&0xFA78u16.to_le_bytes());
    code.extend_from_slice(&0xF309u16.to_le_bytes());
    code.extend_from_slice(&0xE7FEu16.to_le_bytes());

    let image = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &image,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.regs.set_reg(4, 0x8000_0005);
    mcu.regs.set_reg(5, 4);
    mcu.regs.set_reg(14, 0x0166_7404);
    mcu.regs.set_reg(6, 28);
    mcu.regs.set_reg(7, 32);
    mcu.regs.set_reg(8, 0x0000_0012);
    mcu.regs.set_reg(9, 4);

    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.regs.reg(0), 0x0000_0050);
    assert_eq!(mcu.regs.reg(1), 0x0000_0000);
    assert_eq!(mcu.regs.reg(2), 0xFFFF_FFFF);
    assert!(mcu.regs.flag_n());
    assert!(mcu.regs.flag_c());
    mcu.step();
    assert_eq!(mcu.faulted, None);
    assert_eq!(mcu.regs.reg(3), 0x2000_0001);
    assert!(!mcu.regs.flag_n());
    assert!(!mcu.regs.flag_c());

    // Edge case: shift by 33 clears LSR/LSL carry, keeps ROR wrapping
    let mut code2 = Vec::new();
    // LSRS.W R0, R4, R5 (shift 33) -> FA34 F005
    code2.extend_from_slice(&0xFA34u16.to_le_bytes());
    code2.extend_from_slice(&0xF005u16.to_le_bytes());
    // LSLS.W R1, R4, R6 (shift 32) -> FA14 F106
    code2.extend_from_slice(&0xFA14u16.to_le_bytes());
    code2.extend_from_slice(&0xF106u16.to_le_bytes());
    let image2 = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code2);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &image2,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.regs.set_reg(4, 0x8000_0001);
    mcu.regs.set_reg(5, 33);
    mcu.regs.set_reg(6, 32);
    mcu.step();
    assert_eq!(mcu.regs.reg(0), 0);
    assert!(!mcu.regs.flag_c());
    assert!(mcu.regs.flag_z());
    mcu.step();
    assert_eq!(mcu.regs.reg(1), 0);
    assert!(mcu.regs.flag_c());

    let bytes = &code;
    let read_code = |a: u32| {
        let off = (a - 0x0800_0100) as usize;
        u16::from_le_bytes([bytes[off], bytes[off + 1]])
    };
    let r0 = crate::disasm::disasm_thumb_at(0x0800_0100, &read_code);
    let r1 = crate::disasm::disasm_thumb_at(0x0800_0104, &read_code);
    let r2 = crate::disasm::disasm_thumb_at(0x0800_0108, &read_code);
    let r3 = crate::disasm::disasm_thumb_at(0x0800_010C, &read_code);
    assert_eq!(r0.mnemonic, "LSL.W");
    assert_eq!(r0.operands, "R0, R4, R5");
    assert_eq!(r1.mnemonic, "LSR.W");
    assert_eq!(r1.operands, "R1, LR, R6");
    assert_eq!(r2.mnemonic, "ASRS.W");
    assert_eq!(r2.operands, "R2, R4, R7");
    assert_eq!(r3.mnemonic, "RORS.W");
    assert_eq!(r3.operands, "R3, R8, R9");
}

#[test]
fn thumb2_load_store_disasm_includes_addressing_modes() {
    let mut bytes = Vec::new();
    // LDR.W R3, [R2, #0x800]     -> F8D2 3800
    bytes.extend_from_slice(&0xF8D2u16.to_le_bytes());
    bytes.extend_from_slice(&0x3800u16.to_le_bytes());
    // LDRB.W R1, [R0, #0x1]!     -> F810 1F01
    bytes.extend_from_slice(&0xF810u16.to_le_bytes());
    bytes.extend_from_slice(&0x1F01u16.to_le_bytes());
    // LDR.W R0, [R3], #0x4       -> F853 0B04
    bytes.extend_from_slice(&0xF853u16.to_le_bytes());
    bytes.extend_from_slice(&0x0B04u16.to_le_bytes());
    // LDRB.W R0, [R12, R3]       -> F81C 0003
    bytes.extend_from_slice(&0xF81Cu16.to_le_bytes());
    bytes.extend_from_slice(&0x0003u16.to_le_bytes());
    // LDR.W R12, [PC, #0x24]     -> F8DF C024
    bytes.extend_from_slice(&0xF8DFu16.to_le_bytes());
    bytes.extend_from_slice(&0xC024u16.to_le_bytes());
    // STR.W R4, [R2, R1, LSL #2] -> F842 4021
    bytes.extend_from_slice(&0xF842u16.to_le_bytes());
    bytes.extend_from_slice(&0x4021u16.to_le_bytes());

    let base = 0x0800_0040u32;
    let read16 = |a: u32| {
        let off = (a - base) as usize;
        u16::from_le_bytes([bytes[off], bytes[off + 1]])
    };
    let d0 = crate::disasm::disasm_thumb_at(base, &read16);
    let d1 = crate::disasm::disasm_thumb_at(base + 4, &read16);
    let d2 = crate::disasm::disasm_thumb_at(base + 8, &read16);
    let d3 = crate::disasm::disasm_thumb_at(base + 12, &read16);
    let d4 = crate::disasm::disasm_thumb_at(base + 16, &read16);
    let d5 = crate::disasm::disasm_thumb_at(base + 20, &read16);

    assert_eq!(
        (d0.mnemonic, d0.operands.as_str()),
        ("LDR.W", "R3, [R2, #0x800]")
    );
    assert_eq!(
        (d1.mnemonic, d1.operands.as_str()),
        ("LDRB.W", "R1, [R0, #0x1]!")
    );
    assert_eq!(
        (d2.mnemonic, d2.operands.as_str()),
        ("LDR.W", "R0, [R3], #0x4")
    );
    assert_eq!(
        (d3.mnemonic, d3.operands.as_str()),
        ("LDRB.W", "R0, [R12, R3]")
    );
    assert_eq!(d4.mnemonic, "LDR.W");
    assert_eq!(d4.operands, "R12, [PC, #0x24]");
    assert_eq!(d4.target, Some((base + 16 + 4 + 0x24) & !3));
    assert_eq!(
        (d5.mnemonic, d5.operands.as_str()),
        ("STR.W", "R4, [R2, R1, LSL #2]")
    );
}

#[test]
fn thumb2_dp_bitfield_clz_mul_disasm() {
    let cases: &[(u16, u16, &str, &str)] = &[
        (0xF003, 0x030F, "AND.W", "R3, R3, #0xF"),
        (0xF083, 0x0301, "EOR.W", "R3, R3, #0x1"),
        (0xF06F, 0x035A, "MVN.W", "R3, #0x5A"),
        (0xF502, 0x5240, "ADD.W", "R2, R2, #0x3000"),
        (0xF04F, 0x23E0, "MOV.W", "R3, #0xE000E000"),
        (0xEA4F, 0x7EE1, "MOV.W", "LR, R1, ASR #31"),
        (0xEB03, 0x0883, "ADD.W", "R8, R3, R3, LSL #2"),
        (0xF3C0, 0x2046, "UBFX", "R0, R0, #9, #7"),
        (0xFAB6, 0xF686, "CLZ", "R6, R6"),
        (0xFB83, 0x5301, "SMULL", "R5, R3, R3, R1"),
        (0xFBA4, 0x5400, "UMULL", "R5, R4, R4, R0"),
    ];
    for &(hw1, hw2, mnem, ops) in cases {
        let mut bytes = [0u8; 4];
        bytes[0..2].copy_from_slice(&hw1.to_le_bytes());
        bytes[2..4].copy_from_slice(&hw2.to_le_bytes());
        let read16 = |a: u32| {
            let off = a as usize;
            u16::from_le_bytes([bytes[off], bytes[off + 1]])
        };
        let row = crate::disasm::disasm_thumb_at(0, &read16);
        assert_eq!(row.mnemonic, mnem, "hw1={hw1:#06X} hw2={hw2:#06X}");
        assert_eq!(row.operands, ops, "hw1={hw1:#06X} hw2={hw2:#06X}");
    }
}

#[test]
fn stm32f407zet6_memory_map_gpio_nvic_and_peripherals() {
    let profile = find_arm_cm_profile("stm32f407").expect("stm32f407 alias should resolve");
    assert_eq!(profile.id, "stm32f407zet6");
    assert_eq!(profile.family, "STM32F4");
    assert_eq!(profile.rom_size, 512 * 1024);
    assert_eq!(profile.iram_size, 128 * 1024);
    assert_eq!(profile.xram_size, 64 * 1024);
    assert_eq!(profile.port_count, 9);
    assert_eq!(profile.pin_count, 144);
    assert_eq!(profile.irq_count, 82);

    let mut mcu = ArmCmMcu::with_profile(profile);

    // Cortex-M4 r0p1 CPUID & CPACR
    assert_eq!(mcu.bus_read32(0xE000_ED00), 0x410F_C241);
    mcu.bus_write32(0xE000_ED88, 0x00F0_0000);
    assert_eq!(mcu.bus_read32(0xE000_ED88), 0x00F0_0000);

    // CCM RAM @ 0x1000_0000..0x1001_0000
    mcu.bus_write32(0x1000_0000, 0xCAFE_BABE);
    mcu.bus_write32(0x1000_FFFC, 0x1234_5678);
    assert_eq!(mcu.bus_read32(0x1000_0000), 0xCAFE_BABE);
    assert_eq!(mcu.bus_read32(0x1000_FFFC), 0x1234_5678);

    // RCC @ 0x4002_3800 (PLLCFGR reset, PLLI2SRDY, AHB1ENR, APB2ENR)
    assert_eq!(mcu.bus_read32(0x4002_3804), 0x2400_3010);
    mcu.bus_write32(0x4002_3800, (1 << 0) | (1 << 16) | (1 << 24) | (1 << 26));
    let cr = mcu.bus_read32(0x4002_3800);
    assert_eq!(
        cr & ((1 << 1) | (1 << 17) | (1 << 25) | (1 << 27)),
        (1 << 1) | (1 << 17) | (1 << 25) | (1 << 27)
    );
    mcu.bus_write32(0x4002_3830, 1 << 5); // GPIOFEN
    assert_eq!(mcu.bus_read32(0x4002_3830), 1 << 5);

    // AHB1 GPIOA @ 0x4002_0000 (not shadowed by DMA1!), GPIOF @ 0x4002_1400, GPIOI @ 0x4002_2000
    assert_eq!(mcu.bus_read32(0x4002_0000), 0xA800_0000); // GPIOA MODER reset
    assert_eq!(mcu.bus_read32(0x4002_0400), 0x0000_0280); // GPIOB MODER reset
    mcu.bus_write32(0x4002_1400, 1 << (9 * 2)); // PF9 output
    mcu.bus_write32(0x4002_1418, 1 << 9); // PF9 BSRR set
    assert_ne!(mcu.bus_read32(0x4002_1410) & (1 << 9), 0);
    mcu.bus_write32(0x4002_1428, 1 << 9); // F4 has no BRR at 0x28: ignored
    assert_ne!(mcu.bus_read32(0x4002_1410) & (1 << 9), 0);
    mcu.bus_write32(0x4002_2000, 1 << (15 * 2)); // PI15 output
    mcu.bus_write32(0x4002_2018, 1 << 15); // PI15 BSRR set

    // USART1 @ 0x4001_1000 (F1 SR/DR layout)
    mcu.bus_write32(0x4001_100C, (1 << 13) | (1 << 3)); // UE | TE
    mcu.bus_write32(0x4001_1004, b'F' as u32);
    assert!(mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'F' as u32));

    // ADC1 @ 0x4001_2000 (SWSTART = bit 30, channel 0 = PA0)
    mcu.periph.adc1.set_channel_mv(0, 1650);
    mcu.bus_write32(0x4001_2034, 0);
    mcu.bus_write32(0x4001_2008, (1 << 0) | (1 << 30)); // ADON | SWSTART
    assert_ne!(mcu.bus_read32(0x4001_2000) & (1 << 1), 0); // EOC
    let sample = mcu.bus_read32(0x4001_204C);
    assert!(
        (2040..=2055).contains(&sample),
        "unexpected ADC sample: {sample}"
    );

    // SYSCFG @ 0x4001_3800 + EXTI @ 0x4001_3C00
    mcu.bus_write32(0x4001_3808, 0x0000_0004); // EXTI0 -> PE0 (bank 4)
    mcu.bus_write32(0x4001_3C00, 1); // IMR0
    mcu.bus_write32(0x4001_3C08, 1); // RTSR0
    mcu.set_pin_input(4 * 16, pulse_core::arch::PinLevel::High);
    assert_ne!(mcu.bus_read32(0x4001_3C14) & 1, 0); // EXTI PR0
    assert_ne!(mcu.periph.nvic.ispr[0] & (1 << 6), 0); // EXTI0 IRQ 6

    // Wire v2 GPIO snapshot encodes 144 pins (18B levels + 18B dirs)
    let frame = mcu.pack_frame(0);
    let dec = decode_wire_v2(&frame).unwrap();
    let gpio_tlv = dec
        .tlvs
        .iter()
        .find(|t| t.raw_type == TlvType::GpioSnapshot as u8)
        .unwrap();
    assert_eq!(
        u16::from_le_bytes([gpio_tlv.payload[0], gpio_tlv.payload[1]]),
        144
    );
    assert_eq!(
        u16::from_le_bytes([gpio_tlv.payload[2], gpio_tlv.payload[3]]),
        18
    );
    assert_eq!(gpio_tlv.payload.len(), 4 + 18 + 18);

    // NVIC IRQ 81 (FPU_IRQn, word 2 bit 17) enters exception vector 97 (16 + 81)
    let mut bin = vec![0xFFu8; 0x300];
    bin[0..4].copy_from_slice(&0x2002_0000u32.to_le_bytes()); // MSP top of 128KB SRAM
    bin[4..8].copy_from_slice(&0x0800_0201u32.to_le_bytes()); // Reset -> 0x0800_0200
    bin[(16 + 81) * 4..(16 + 81) * 4 + 4].copy_from_slice(&0x0800_0241u32.to_le_bytes());
    bin[0x200..0x202].copy_from_slice(&0xE7FEu16.to_le_bytes()); // B .
                                                                 // ISR: MOVS R0, #81; B .
    bin[0x240..0x242].copy_from_slice(&0x2051u16.to_le_bytes());
    bin[0x242..0x244].copy_from_slice(&0xE7FEu16.to_le_bytes());
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.bus_write32(0xE000_E108, 1 << (81 - 64)); // ISER2
    mcu.bus_write32(0xE000_E208, 1 << (81 - 64)); // ISPR2
    assert_eq!(mcu.run_cycles(20), RunStatus::BudgetReached);
    assert_eq!(mcu.regs.reg(0), 81);
    assert_eq!(mcu.regs.current_exception(), 16 + 81);
}

#[test]
fn cortex_m3_basepri_and_basepri_max_mask_pendsv() {
    fn push_t32(code: &mut Vec<u8>, hw1: u16, hw2: u16) {
        code.extend_from_slice(&hw1.to_le_bytes());
        code.extend_from_slice(&hw2.to_le_bytes());
    }

    let mut code = Vec::new();
    // MSR BASEPRI_MAX, R0  (SYSm = 18 = 0x12)
    push_t32(&mut code, 0xF380, 0x8812);
    // MRS R1, BASEPRI      (SYSm = 17 = 0x11)
    push_t32(&mut code, 0xF3EF, 0x8111);
    // MSR BASEPRI_MAX, R2  (R2 = 0x80 -> must NOT loosen 0x50)
    push_t32(&mut code, 0xF382, 0x8812);
    // MRS R3, BASEPRI
    push_t32(&mut code, 0xF3EF, 0x8311);
    // MSR BASEPRI_MAX, R4  (R4 = 0x00 -> no-op)
    push_t32(&mut code, 0xF384, 0x8812);
    // MRS R5, BASEPRI
    push_t32(&mut code, 0xF3EF, 0x8511);
    // MSR BASEPRI_MAX, R6  (R6 = 0x30 -> tightens to 0x30)
    push_t32(&mut code, 0xF386, 0x8812);
    // MRS R7, BASEPRI
    push_t32(&mut code, 0xF3EF, 0x8711);
    // MSR BASEPRI, R4      (R4 = 0x00 -> clears BASEPRI, unmasks PendSV)
    push_t32(&mut code, 0xF384, 0x8811);
    // NOP; B .
    emit16(&mut code, 0xBF00);
    emit16(&mut code, 0xE7FE);

    // PendSV handler at 0x0800_0200: MOVS R8, #1; B .
    let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    bin[14 * 4..14 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes()); // PendSV vector
    bin[0x200..0x202].copy_from_slice(&0x2001u16.to_le_bytes()); // MOVS R0, #1
    bin[0x202..0x204].copy_from_slice(&0xE7FEu16.to_le_bytes()); // B .

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    // PendSV priority = 0xF0 (lowest)
    mcu.periph.scb.shpr3 = 0x00F0_0000;
    mcu.regs.set_reg(0, 0x50);
    mcu.regs.set_reg(2, 0x80);
    mcu.regs.set_reg(4, 0x00);
    mcu.regs.set_reg(6, 0x30);

    // Step first 4 instructions (BASEPRI_MAX=0x50, read R1, attempt 0x80, read R3)
    for _ in 0..4 {
        mcu.step();
    }
    // Pend PendSV while BASEPRI == 0x50: must stay masked!
    mcu.periph.scb.icsr |= 1 << 28;
    mcu.step(); // MSR BASEPRI_MAX, 0
    mcu.step(); // MRS R5, BASEPRI
    assert!(
        !mcu.regs.in_handler,
        "PendSV (prio 0xF0) must remain masked when BASEPRI=0x50"
    );
    mcu.step(); // MSR BASEPRI_MAX, 0x30
    mcu.step(); // MRS R7, BASEPRI
    assert!(!mcu.regs.in_handler);
    assert_eq!(mcu.regs.reg(1), 0x50);
    assert_eq!(mcu.regs.reg(3), 0x50);
    assert_eq!(mcu.regs.reg(5), 0x50);
    assert_eq!(mcu.regs.reg(7), 0x30);

    // Clear BASEPRI -> PendSV fires immediately
    mcu.step();
    assert!(mcu.regs.in_handler);
    assert_eq!(mcu.regs.current_exception(), 14);
    mcu.step();
    assert_eq!(mcu.regs.reg(0), 1);
}

#[test]
fn wfi_wakes_on_systick_even_when_primask_is_set() {
    let mut code = Vec::new();
    // CPSID i; WFI; MOVS R0, #0x42; CPSIE i; B .
    emit16(&mut code, 0xB672); // CPSID i
    emit16(&mut code, 0xBF30); // WFI
    emit16(&mut code, 0x2042); // MOVS R0, #0x42
    emit16(&mut code, 0xB662); // CPSIE i
    emit16(&mut code, 0xE7FE); // B .

    let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    // SysTick handler at 0x0800_0200: MOVS R1, #0x99; B .
    bin[15 * 4..15 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes());
    bin[0x200..0x202].copy_from_slice(&0x2199u16.to_le_bytes());
    bin[0x202..0x204].copy_from_slice(&0xE7FEu16.to_le_bytes());

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    // SysTick RVR=99, CVR=0, CSR=7 (Enable+TickInt+ClkSrc)
    mcu.bus_write32(0xE000_E014, 99);
    mcu.bus_write32(0xE000_E018, 0);
    mcu.bus_write32(0xE000_E010, 7);

    mcu.run_cycles(200);
    assert!(!mcu.sleeping, "WFI must wake on pending enabled SysTick");
    assert_eq!(
        mcu.regs.reg(0),
        0x42,
        "CPU must execute past WFI after wake"
    );
    assert!(mcu.regs.in_handler, "SysTick must run after CPSIE i");
    assert_eq!(mcu.regs.current_exception(), 15);
    assert_eq!(mcu.regs.reg(1), 0x99);
}

#[test]
fn cortex_m4f_fpv4_sp_exec_disasm_and_exception_frame() {
    let profile = find_arm_cm_profile("stm32f407zet6").unwrap();
    let mut mcu = ArmCmMcu::with_profile(profile);

    // MVFR0/MVFR1 & FPCCR reset values
    assert_eq!(mcu.bus_read32(0xE000_EF34), 0xC000_0000); // FPCCR: ASPEN | LSPEN
    assert_eq!(mcu.bus_read32(0xE000_EF40), 0x1011_0021); // MVFR0: FPv4-SP
    assert_eq!(mcu.bus_read32(0xE000_EF44), 0x1100_0011); // MVFR1: FMA + FtZ

    // CPACR disabled -> executing VMOV.F32 S0, #1.0 faults
    let mut disabled_code = Vec::new();
    emit16(&mut disabled_code, 0xEEB7); // VMOV.F32 S0, #1.0 (0x70)
    emit16(&mut disabled_code, 0x0A00);
    emit16(&mut disabled_code, 0xE7FE);
    let bin0 = make_image(
        0x0800_0100,
        0x0800_0100,
        0x0800_0100,
        0x0800_0100,
        &disabled_code,
    );
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin0,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.run_cycles(5);
    assert_eq!(mcu.faulted, Some(0x0800_0100));

    // Enable CP10/CP11 and run FPv4-SP ops + exception frame test
    let mut code = Vec::new();
    // VMOV.F32 S0, #2.0 (imm8=0x00)
    emit16(&mut code, 0xEEB0);
    emit16(&mut code, 0x0A00);
    // VMOV.F32 S1, #1.5 (imm8=0x78)
    emit16(&mut code, 0xEEF7);
    emit16(&mut code, 0x0A08);
    // VADD.F32 S2, S0, S1  => 3.5
    emit16(&mut code, 0xEE30);
    emit16(&mut code, 0x1A20);
    // VMUL.F32 S3, S2, S0  => 7.0
    emit16(&mut code, 0xEE61);
    emit16(&mut code, 0x1A00);
    // VDIV.F32 S4, S3, S0  => 3.5
    emit16(&mut code, 0xEE81);
    emit16(&mut code, 0x2A80);
    // VFMA.F32 S4, S0, S1  => 3.5 + 2.0 * 1.5 = 6.5
    emit16(&mut code, 0xEEA0);
    emit16(&mut code, 0x2A20);
    // VMOV.F32 S5, #4.0 (imm8=0x10) -> VSQRT.F32 S5, S5 => 2.0
    emit16(&mut code, 0xEEF1);
    emit16(&mut code, 0x2A00);
    emit16(&mut code, 0xEEF1);
    emit16(&mut code, 0x2AE2);
    // VNEG.F32 S6, S4 => -6.5; VABS.F32 S7, S6 => 6.5
    emit16(&mut code, 0xEEB1);
    emit16(&mut code, 0x3A42);
    emit16(&mut code, 0xEEF0);
    emit16(&mut code, 0x3AC3);
    // VCMP.F32 S7, S4 (equal => FPSCR Z=1, C=1); VMRS APSR_nzcv, FPSCR
    emit16(&mut code, 0xEEF4);
    emit16(&mut code, 0x3A42);
    emit16(&mut code, 0xEEF1);
    emit16(&mut code, 0xFA10);
    // VCVT.S32.F32 S8, S4 => 6; VMOV R0, S8
    emit16(&mut code, 0xEEBD);
    emit16(&mut code, 0x4AC2);
    emit16(&mut code, 0xEE14);
    emit16(&mut code, 0x0A10);
    // VPUSH {S0-S1}; SUB SP, #4; VSTR S4, [SP, #0]; VLDR S9, [SP, #0]; ADD SP, #4; VPOP {S0-S1}
    emit16(&mut code, 0xED2D);
    emit16(&mut code, 0x0A02);
    emit16(&mut code, 0xB081);
    emit16(&mut code, 0xED8D);
    emit16(&mut code, 0x2A00);
    emit16(&mut code, 0xEDDD); // VLDR S9, [SP, #0]
    emit16(&mut code, 0x4A00);
    emit16(&mut code, 0xB001);
    emit16(&mut code, 0xECBD); // VPOP {S0-S1}
    emit16(&mut code, 0x0A02);
    // Loop forever after completing sequence
    emit16(&mut code, 0xE7FE);

    let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    // Install IRQ 0 handler at 0x0800_0200: clobber S0 and return via BX LR (EXC_RETURN 0xFFFF_FFE9)
    bin[16 * 4..16 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes());
    let isr = [
        0xEEB7u16, 0x0A08, // VMOV.F32 S0, #1.5 (clobber main thread's S0)
        0x4770, // BX LR
    ];
    for (i, hw) in isr.iter().enumerate() {
        bin[0x200 + i * 2..0x200 + i * 2 + 2].copy_from_slice(&hw.to_le_bytes());
    }

    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.bus_write32(0xE000_ED88, 0x00F0_0000); // enable CP10/CP11
    mcu.run_cycles(80);
    assert_eq!(mcu.faulted, None);
    assert_eq!(f32::from_bits(mcu.regs.s[0]), 2.0);
    assert_eq!(f32::from_bits(mcu.regs.s[1]), 1.5);
    assert_eq!(f32::from_bits(mcu.regs.s[2]), 3.5);
    assert_eq!(f32::from_bits(mcu.regs.s[3]), 7.0);
    assert_eq!(f32::from_bits(mcu.regs.s[4]), 6.5);
    assert_eq!(f32::from_bits(mcu.regs.s[5]), 2.0);
    assert_eq!(f32::from_bits(mcu.regs.s[6]), -6.5);
    assert_eq!(f32::from_bits(mcu.regs.s[7]), 6.5);
    assert_eq!(f32::from_bits(mcu.regs.s[9]), 6.5);
    assert_eq!(mcu.regs.reg(0), 6);
    assert!(mcu.regs.flag_z() && mcu.regs.flag_c());
    assert_ne!(mcu.regs.control & 0x04, 0); // FPCA set

    // Verify disassembler recognizes FPv4-SP instructions
    let dis = |w1: u16, w2: u16| {
        let mem = [
            (w1 & 0xFF) as u8,
            (w1 >> 8) as u8,
            (w2 & 0xFF) as u8,
            (w2 >> 8) as u8,
        ];
        let r16 = |a: u32| u16::from_le_bytes([mem[a as usize], mem[a as usize + 1]]);
        crate::disasm::disasm_thumb_at(0, &r16)
    };
    assert_eq!(dis(0xEE30, 0x1A20).mnemonic, "VADD.F32");
    assert_eq!(dis(0xEE61, 0x1A00).mnemonic, "VMUL.F32");
    assert_eq!(dis(0xEEF1, 0x2AE2).mnemonic, "VSQRT.F32");
    assert_eq!(dis(0xED2D, 0x0A02).mnemonic, "VPUSH");
    assert_eq!(dis(0xED8D, 0x2A00).mnemonic, "VSTR");
    assert_eq!(dis(0xEEF1, 0xFA10).mnemonic, "VMRS");

    // Trigger IRQ 0 while FPCA == 1 -> LSPACT defers FP frame write until ISR touches FPU
    let sp_before = mcu.regs.sp();
    let expected_fpcar = (sp_before.wrapping_sub(104) & !0x07).wrapping_add(32);
    mcu.bus_write32(expected_fpcar, 0xDEAD_BEEF);
    mcu.regs.s[0] = 42.25f32.to_bits();
    mcu.bus_write32(0xE000_E100, 1); // ISER0
    mcu.bus_write32(0xE000_E200, 1); // ISPR0
    mcu.run_cycles(1);
    assert_eq!(mcu.regs.r[14], 0xFFFF_FFE9); // EXC_RETURN with FP bit cleared
    assert_eq!(mcu.regs.sp(), sp_before.wrapping_sub(104) & !0x07);
    assert_eq!(mcu.periph.scb.fpcar, expected_fpcar);
    assert_eq!(mcu.periph.scb.fpccr & 0x09, 0x09); // LSPACT | THREAD
    assert_eq!(mcu.bus_read32(expected_fpcar), 0xDEAD_BEEF); // not written yet
    mcu.run_cycles(10);
    assert_eq!(mcu.periph.scb.fpccr & 0x09, 0); // flushed & cleared on return
    assert_eq!(mcu.bus_read32(expected_fpcar), 42.25f32.to_bits());
    assert_eq!(f32::from_bits(mcu.regs.s[0]), 42.25);
    assert_eq!(mcu.regs.sp(), sp_before);
    assert_ne!(mcu.regs.control & 0x04, 0);
}

#[test]
fn cortex_m4f_lazy_stacking_skip_nested_and_eager_modes() {
    let profile = find_arm_cm_profile("stm32f407zet6").unwrap();
    let mut mcu = ArmCmMcu::with_profile(profile);

    let mut code = Vec::new();
    emit16(&mut code, 0xE7FE); // loop forever in Thread mode
    let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
    // IRQ 0 at 0x0800_0200: NOP; BX LR (no FPU ops; NOP gives a safe window for nested IRQ preemption)
    bin[16 * 4..16 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes());
    bin[0x200..0x202].copy_from_slice(&0xBF00u16.to_le_bytes());
    bin[0x202..0x204].copy_from_slice(&0x4770u16.to_le_bytes());
    // IRQ 1 at 0x0800_0240: no FPU ops, just BX LR
    bin[17 * 4..17 * 4 + 4].copy_from_slice(&0x0800_0241u32.to_le_bytes());
    bin[0x240..0x242].copy_from_slice(&0x4770u16.to_le_bytes());
    // IRQ 2 at 0x0800_0280: executes VMOV.F32 S0, #1.5 then BX LR
    bin[18 * 4..18 * 4 + 4].copy_from_slice(&0x0800_0281u32.to_le_bytes());
    let isr_fp = [0xEEB7u16, 0x0A08, 0x4770];
    for (i, hw) in isr_fp.iter().enumerate() {
        bin[0x280 + i * 2..0x280 + i * 2 + 2].copy_from_slice(&hw.to_le_bytes());
    }

    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.bus_write32(0xE000_ED88, 0x00F0_0000); // CP10/CP11
    mcu.bus_write32(0xE000_E100, 0b111); // enable IRQ0, IRQ1, IRQ2
                                         // Priorities: IRQ0 = 0x80 (low), IRQ1/IRQ2 = 0x40 (high)
    mcu.bus_write8(0xE000_E400, 0x80);
    mcu.bus_write8(0xE000_E401, 0x40);
    mcu.bus_write8(0xE000_E402, 0x40);

    // 1) Lazy mode (LSPEN=1), handler never uses FPU -> never writes or reads FP slot.
    mcu.regs.control |= 0x04; // FPCA=1
    mcu.regs.s[0] = 12.5f32.to_bits();
    mcu.regs.fpscr = 0x6000_0000;
    let sp0 = mcu.regs.sp();
    let fpcar0 = (sp0.wrapping_sub(104) & !0x07).wrapping_add(32);
    mcu.bus_write32(fpcar0, 0xCAFE_BABE);
    mcu.bus_write32(fpcar0.wrapping_add(64), 0x1234_5678);
    mcu.bus_write32(0xE000_E200, 1); // pend IRQ0
    mcu.run_cycles(1);
    assert_eq!(mcu.periph.scb.fpccr & 0x09, 0x09); // LSPACT | THREAD
    assert_eq!(mcu.periph.scb.fpcar, fpcar0);
    assert_eq!(mcu.bus_read32(fpcar0), 0xCAFE_BABE);
    assert_eq!(mcu.bus_read32(fpcar0.wrapping_add(64)), 0x1234_5678);
    // Nest IRQ1 (no FPU) inside IRQ0 -> must preserve LSPACT and FPCAR.
    mcu.bus_write32(0xE000_E200, 1 << 1); // pend IRQ1
    mcu.run_cycles(1);
    assert_eq!(mcu.regs.current_exception(), 17);
    assert_eq!(mcu.regs.r[14], 0xFFFF_FFF1); // standard 32B frame
    assert_eq!(mcu.periph.scb.fpccr & 0x09, 0x09);
    assert_eq!(mcu.periph.scb.fpcar, fpcar0);
    // Return from IRQ1 and IRQ0 -> live S0/FPSCR stay untouched despite sentinel memory.
    mcu.run_cycles(4);
    assert_eq!(mcu.regs.current_exception(), 0);
    assert_eq!(mcu.periph.scb.fpccr & 0x09, 0);
    assert_eq!(mcu.bus_read32(fpcar0), 0xCAFE_BABE);
    assert_eq!(f32::from_bits(mcu.regs.s[0]), 12.5);
    assert_eq!(mcu.regs.fpscr, 0x6000_0000);
    assert_eq!(mcu.regs.sp(), sp0);
    assert_ne!(mcu.regs.control & 0x04, 0);

    // 2) Nested preemption where inner IRQ2 uses FPU -> flushes Thread state to IRQ0's FPCAR
    //    and loads FPDSCR into ISR's FPSCR, then IRQ0 return restores Thread's S0 & FPSCR.
    mcu.bus_write32(0xE000_EF3C, 0x01C0_0000); // FPDSCR: FZ | RMode=RZ
    mcu.regs.s[0] = 99.0f32.to_bits();
    mcu.regs.fpscr = 0x4000_0000;
    mcu.bus_write32(fpcar0, 0xDEAD_C0DE);
    mcu.bus_write32(0xE000_E200, 1); // pend IRQ0
    mcu.run_cycles(1);
    assert_eq!(mcu.periph.scb.fpccr & 0x09, 0x09);
    assert_eq!(mcu.bus_read32(fpcar0), 0xDEAD_C0DE);
    mcu.bus_write32(0xE000_E200, 1 << 2); // pend IRQ2 (uses FPU)
    mcu.run_cycles(1); // enter IRQ2
    assert_eq!(mcu.regs.current_exception(), 18);
    assert_eq!(mcu.periph.scb.fpccr & 1, 1); // still deferred until FP insn
    mcu.run_cycles(1); // execute VMOV.F32 S0, #1.5 -> triggers flush
    assert_eq!(mcu.periph.scb.fpccr & 0x09, 0);
    assert_eq!(mcu.bus_read32(fpcar0), 99.0f32.to_bits());
    assert_eq!(mcu.bus_read32(fpcar0.wrapping_add(64)), 0x4000_0000);
    assert_eq!(mcu.regs.fpscr, 0x01C0_0000); // FPDSCR applied to ISR
    assert_eq!(f32::from_bits(mcu.regs.s[0]), 1.5);
    mcu.run_cycles(4); // return IRQ2 -> IRQ0 -> Thread
    assert_eq!(mcu.regs.current_exception(), 0);
    assert_eq!(f32::from_bits(mcu.regs.s[0]), 99.0);
    assert_eq!(mcu.regs.fpscr, 0x4000_0000);
    assert_eq!(mcu.regs.sp(), sp0);

    // 3) Eager mode (LSPEN=0) -> writes FP frame and applies FPDSCR immediately on entry.
    mcu.bus_write32(0xE000_EF34, 0x8000_0000); // ASPEN only (LSPEN=0)
    mcu.regs.s[0] = 7.25f32.to_bits();
    mcu.regs.fpscr = 0x2000_0000;
    mcu.bus_write32(fpcar0, 0x1111_2222);
    mcu.bus_write32(0xE000_E200, 1); // pend IRQ0 (no FPU ops)
    mcu.run_cycles(1);
    assert_eq!(mcu.periph.scb.fpccr & 1, 0);
    assert_eq!(mcu.bus_read32(fpcar0), 7.25f32.to_bits());
    assert_eq!(mcu.bus_read32(fpcar0.wrapping_add(64)), 0x2000_0000);
    assert_eq!(mcu.regs.fpscr, 0x01C0_0000);
    mcu.run_cycles(2); // return IRQ0 -> restores S0 and FPSCR from stack
    assert_eq!(mcu.regs.current_exception(), 0);
    assert_eq!(f32::from_bits(mcu.regs.s[0]), 7.25);
    assert_eq!(mcu.regs.fpscr, 0x2000_0000);
    assert_eq!(mcu.regs.sp(), sp0);
}

#[test]
fn wire_v2_fpu_tlv_and_write_register_match_variant() {
    use pulse_core::wire::{decode_wire_v2, TlvType};

    let mut f0 = ArmCmMcu::with_profile(&PROFILE_STM32F030);
    f0.write_register_or_mem(0, 32, 1.5f32.to_bits());
    assert_eq!(f0.regs.s[0], 0);
    let f0_raw = f0.pack_frame(0);
    let f0_dec = decode_wire_v2(&f0_raw).expect("f0 frame");
    assert!(!f0_dec
        .tlvs
        .iter()
        .any(|t| t.raw_type == TlvType::FpuRegsArmCm as u8));

    let mut f4 = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    f4.write_register_or_mem(0, 20, 0x60);
    f4.write_register_or_mem(0, 32, 2.5f32.to_bits());
    f4.write_register_or_mem(0, 63, (-3.75f32).to_bits());
    f4.write_register_or_mem(0, 64, 0x8040_0001);
    assert_eq!(f4.regs.basepri, 0x60);

    let f4_raw = f4.pack_frame(0);
    let f4_dec = decode_wire_v2(&f4_raw).expect("f4 frame");
    let fpu_tlv = f4_dec
        .tlvs
        .iter()
        .find(|t| t.raw_type == TlvType::FpuRegsArmCm as u8)
        .expect("STM32F407 should emit FpuRegsArmCm TLV");
    assert_eq!(fpu_tlv.payload.len(), 136);
    let read_u32 = |off: usize| -> u32 {
        u32::from_le_bytes([
            fpu_tlv.payload[off],
            fpu_tlv.payload[off + 1],
            fpu_tlv.payload[off + 2],
            fpu_tlv.payload[off + 3],
        ])
    };
    assert_eq!(read_u32(0), 2.5f32.to_bits());
    assert_eq!(read_u32(31 * 4), (-3.75f32).to_bits());
    assert_eq!(read_u32(128), 0x8040_0001);
    assert_eq!(read_u32(132), 0xC000_0000);
}

#[test]
fn stm32f4_call_stack_and_locals_support_ccm_ram() {
    use pulse_core::debug_map::{DebugMap, LocalVar, LocalVarLocation};
    use pulse_core::machine::McuCore;

    let mut f4 = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    let mut dbg = DebugMap::default();
    dbg.add_func_symbol("caller", 0x0800_0200, 0x0800_0220);
    dbg.add_func_symbol("callee", 0x0800_0300, 0x0800_0340);
    dbg.locals.push(LocalVar {
        name: "ccm_var".into(),
        func: "callee".into(),
        location: LocalVarLocation::FbReg(-4),
        size: 4,
        is_param: false,
    });
    dbg.locals.push(LocalVar {
        name: "ccm_global".into(),
        func: "caller".into(),
        location: LocalVarLocation::Sram(0x1000_0100),
        size: 4,
        is_param: false,
    });
    dbg.finalize();

    let sp = 0x1000_0400u32;
    f4.regs.set_pc(0x0800_0310);
    f4.regs.set_sp(sp);
    f4.regs.set_reg(14, 0x0800_0211);
    f4.bus_write32(sp - 4, 0x1234_5678);
    f4.bus_write32(sp, 0x0800_0209); // stacked return addr in CCM
    f4.bus_write32(0x1000_0100, 0xCAFE_BABE);

    let stack = f4.call_stack(&dbg, 8);
    assert!(stack.len() >= 2);
    assert_eq!(stack[0].func, "callee");
    assert_eq!(stack[1].func, "caller");

    let locals0 = f4.frame_locals(&dbg, 0);
    assert_eq!(locals0.len(), 1);
    assert_eq!(locals0[0].value, Some(0x1234_5678));

    let locals1 = f4.frame_locals(&dbg, 1);
    assert_eq!(locals1.len(), 1);
    assert_eq!(locals1[0].value, Some(0xCAFE_BABE));
}

#[test]
fn instruction_fetch_skips_read_watchpoint_and_rawbin_ram_preserved() {
    let mut bin = vec![0xFFu8; 0x120];
    bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes()); // MSP
    bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes()); // Reset_Handler
    bin[0x100..0x102].copy_from_slice(&0x2001u16.to_le_bytes()); // MOVS R0, #1
    bin[0x102..0x104].copy_from_slice(&0x4901u16.to_le_bytes()); // LDR R1, [PC, #4] -> 0x0800_0108
    bin[0x104..0x106].copy_from_slice(&0xE7FEu16.to_le_bytes()); // B .
    bin[0x108..0x10C].copy_from_slice(&0xDEAD_BEEFu32.to_le_bytes());

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    // Read watchpoint on instruction address 0x0800_0100 must NOT trigger on fetch
    assert!(mcu.set_watchpoint(0x0800_0100, 2, WatchpointKind::Read, true));
    mcu.step();
    assert_eq!(mcu.regs.reg(0), 1);
    assert!(mcu.take_watchpoint_hit().is_none());

    // Read watchpoint on literal pool 0x0800_0108 MUST trigger on LDR
    assert!(mcu.set_watchpoint(0x0800_0108, 4, WatchpointKind::Read, true));
    mcu.step();
    assert_eq!(mcu.regs.reg(1), 0xDEAD_BEEF);
    assert!(matches!(
        mcu.take_watchpoint_hit(),
        Some(WatchpointHit {
            addr: 0x0800_0108,
            ..
        })
    ));

    // RawBin targeting SRAM must NOT be cleared by reset()
    let payload = [0x11u8, 0x22, 0x33, 0x44];
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &payload,
        base_addr: 0x2000_0100,
    })
    .unwrap();
    assert_eq!(mcu.read_memory(2, 0x2000_0100, 4), payload);

    mcu.set_bus_device_param(0, "temp_mc", 30_500.0);
    assert!(mcu.bus_device_state(0).contains("temp_mc=30500"));
}

#[test]
fn stm32_spi1_drives_st7789_tft_display() {
    use pulse_core::display::{SpiTftBinding, TftController, TftDirtyRect};

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    let mut cfg = TftController::St7789.default_config();
    cfg.width = 16;
    cfg.height = 16;
    cfg.invert_default = false;
    // CS = PA4 (4), DC = PA3 (3), RST = None, BL = None
    mcu.attach_tft(SpiTftBinding::new(1, Some(4), 3, None, None, cfg));

    let gpioa_odr = 0x4001_080C;
    let spi1_dr = 0x4001_300C;

    let send = |m: &mut ArmCmMcu, is_data: bool, byte: u8| {
        let odr = if is_data { 1 << 3 } else { 0 }; // CS(PA4)=0, DC(PA3)=is_data
        m.write_register_or_mem(2, gpioa_odr, odr);
        m.write_register_or_mem(2, spi1_dr, byte as u32);
    };

    send(&mut mcu, false, 0x11); // SLPOUT
    send(&mut mcu, false, 0x29); // DISPON
    let _ = mcu.take_tft_dirty_rgba();

    send(&mut mcu, false, 0x2A); // CASET
    for b in [0, 1, 0, 2] {
        send(&mut mcu, true, b);
    }
    send(&mut mcu, false, 0x2B); // RASET
    for b in [0, 2, 0, 3] {
        send(&mut mcu, true, b);
    }
    send(&mut mcu, false, 0x2C); // RAMWR
    for _ in 0..4 {
        send(&mut mcu, true, 0x07); // 绿色 RGB565 (0x07E0)
        send(&mut mcu, true, 0xE0);
    }

    // CS 拉高后应忽略字节
    mcu.write_register_or_mem(2, gpioa_odr, (1 << 4) | (1 << 3));
    mcu.write_register_or_mem(2, spi1_dr, 0xFF);

    let (rect, rgba) = mcu.take_tft_dirty_rgba().expect("expected tft dirty rect");
    assert_eq!(
        rect,
        TftDirtyRect {
            x: 1,
            y: 2,
            width: 2,
            height: 2,
        }
    );
    assert_eq!(&rgba[0..4], &[0, 255, 0, 255]);
    assert_eq!(mcu.tft_info(), Some((16, 16, false)));
}

#[test]
fn stm32f4_fsmc_8080_drives_ili9341_tft() {
    use pulse_core::display::{SpiTftBinding, TftController, TftDirtyRect};

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    let mut cfg = TftController::Ili9341.default_config();
    cfg.width = 16;
    cfg.height = 16;
    cfg.bgr_default = false;
    mcu.attach_tft(SpiTftBinding::new(0, None, 0, None, None, cfg));

    let lcd_reg = 0x6C00_0000;
    let lcd_ram = 0x6C00_0080;

    mcu.bus_write16(lcd_reg, 0x11); // SLPOUT
    mcu.bus_write16(lcd_reg, 0x29); // DISPON
    let _ = mcu.take_tft_dirty_rgba();

    mcu.bus_write16(lcd_reg, 0x2A); // CASET
    for b in [0, 3, 0, 4] {
        mcu.bus_write16(lcd_ram, b);
    }
    mcu.bus_write16(lcd_reg, 0x2B); // RASET
    for b in [0, 5, 0, 6] {
        mcu.bus_write16(lcd_ram, b);
    }
    mcu.bus_write16(lcd_reg, 0x2C); // RAMWR
    for _ in 0..4 {
        mcu.bus_write16(lcd_ram, 0xF800); // 16-bit 纯红
    }

    let (rect, rgba) = mcu.take_tft_dirty_rgba().expect("expected fsmc dirty rect");
    assert_eq!(
        rect,
        TftDirtyRect {
            x: 3,
            y: 5,
            width: 2,
            height: 2,
        }
    );
    assert_eq!(&rgba[0..4], &[255, 0, 0, 255]);
}

#[test]
fn stm32f1_spi2_and_dma_drive_tft_display() {
    use pulse_core::display::{SpiTftBinding, TftController, TftDirtyRect};

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    let mut cfg = TftController::St7789.default_config();
    cfg.width = 16;
    cfg.height = 16;
    cfg.invert_default = false;
    // 绑定到 SPI2（bus=2），DC=PA3，CS=PA4
    mcu.attach_tft(SpiTftBinding::new(2, Some(4), 3, None, None, cfg));

    let gpioa_odr = 0x4001_080Cu32;
    let spi2_dr = 0x4000_380Cu32;

    // 写命令：CS=0, DC=0
    let send_cmd = |m: &mut ArmCmMcu, cmd: u8| {
        m.bus_write32(gpioa_odr, 0);
        m.bus_write32(spi2_dr, cmd as u32);
    };
    let send_data = |m: &mut ArmCmMcu, d: u8| {
        m.bus_write32(gpioa_odr, 1 << 3); // DC=1, CS=0
        m.bus_write32(spi2_dr, d as u32);
    };

    send_cmd(&mut mcu, 0x11); // SLPOUT
    send_cmd(&mut mcu, 0x29); // DISPON
    let _ = mcu.take_tft_dirty_rgba();

    send_cmd(&mut mcu, 0x2A); // CASET 2..=3
    for b in [0, 2, 0, 3] {
        send_data(&mut mcu, b);
    }
    send_cmd(&mut mcu, 0x2B); // RASET 1..=2
    for b in [0, 1, 0, 2] {
        send_data(&mut mcu, b);
    }
    send_cmd(&mut mcu, 0x2C); // RAMWR

    // 通过 DMA1 Channel 1 从 SRAM 批量搬运 4 个纯蓝 RGB565 像素 (0x001F -> 0x00, 0x1F) 到 SPI2->DR
    let sram_buf = 0x2000_0100u32;
    let payload: [u8; 8] = [0x00, 0x1F, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x1F];
    for (i, &b) in payload.iter().enumerate() {
        mcu.bus_write8(sram_buf + i as u32, b);
    }
    mcu.bus_write32(gpioa_odr, 1 << 3); // DC=1, CS=0
                                        // DMA1 Ch1: CPAR=0x40020010, CMAR=0x40020014, CNDTR=0x4002000C, CCR=0x40020008
    mcu.bus_write32(0x4002_0010, spi2_dr);
    mcu.bus_write32(0x4002_0014, sram_buf);
    mcu.bus_write32(0x4002_000C, 8);
    // EN(1) | DIR(1<<4: mem->periph) | MINC(1<<7)
    mcu.bus_write32(0x4002_0008, 1 | (1 << 4) | (1 << 7));

    let (rect, rgba) = mcu.take_tft_dirty_rgba().expect("expected spi2+dma dirty");
    assert_eq!(
        rect,
        TftDirtyRect {
            x: 2,
            y: 1,
            width: 2,
            height: 2,
        }
    );
    assert_eq!(&rgba[0..4], &[0, 0, 255, 255]);
    assert_eq!(&rgba[12..16], &[0, 0, 255, 255]);
}

#[test]
fn stm32f407_dma2_drives_fsmc_tft_and_tim4_fires_irq() {
    use pulse_core::display::{SpiTftBinding, TftController, TftDirtyRect};

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    let mut cfg = TftController::Ili9341.default_config();
    cfg.width = 16;
    cfg.height = 16;
    mcu.attach_tft(SpiTftBinding::new(0, None, 0, None, None, cfg));

    let lcd_reg = 0x6C00_0000u32;
    let lcd_ram = 0x6C00_0080u32;
    mcu.bus_write16(lcd_reg, 0x11);
    mcu.bus_write16(lcd_reg, 0x29);
    let _ = mcu.take_tft_dirty_rgba();

    mcu.bus_write16(lcd_reg, 0x2A);
    for b in [0, 1, 0, 2] {
        mcu.bus_write16(lcd_ram, b);
    }
    mcu.bus_write16(lcd_reg, 0x2B);
    for b in [0, 2, 0, 3] {
        mcu.bus_write16(lcd_ram, b);
    }
    mcu.bus_write16(lcd_reg, 0x2C);

    // 在 SRAM 准备 4 个纯绿 RGB565 像素 (0x07E0)
    let src = 0x2000_0200u32;
    for i in 0..4u32 {
        mcu.bus_write16(src + i * 2, 0x07E0);
    }
    // DMA2 Stream 0 (0x4002_6410): M2M (DIR=10), PSIZE=16bit(1<<11), MSIZE=16bit(1<<13), PINC(1<<9), TCIE(1<<4), EN(1)
    let dma2_s0 = 0x4002_6410u32;
    mcu.bus_write32(dma2_s0 + 0x04, 4); // S0NDTR = 4 halfwords
    mcu.bus_write32(dma2_s0 + 0x08, src); // S0PAR = SRAM source
    mcu.bus_write32(dma2_s0 + 0x0C, lcd_ram); // S0M0AR = FSMC LCD_RAM
    mcu.bus_write32(
        dma2_s0,
        (2 << 6) | (1 << 9) | (1 << 11) | (1 << 13) | (1 << 4) | 1,
    );

    let (rect, rgba) = mcu.take_tft_dirty_rgba().expect("expected dma2 fsmc dirty");
    assert_eq!(
        rect,
        TftDirtyRect {
            x: 1,
            y: 2,
            width: 2,
            height: 2,
        }
    );
    assert_eq!(&rgba[0..4], &[0, 255, 0, 255]);
    assert_ne!(mcu.bus_read32(0x4002_6400) & (1 << 5), 0); // LISR.TCIF0

    // TIM4 (0x4000_0800) ARR=10, PSC=0, DIER=1, CR1=1 => 溢出置位 UIF
    mcu.bus_write32(0x4000_0828, 0); // PSC
    mcu.bus_write32(0x4000_082C, 10); // ARR
    mcu.bus_write32(0x4000_080C, 1); // DIER
    mcu.bus_write32(0x4000_0800, 1); // CR1 CEN
    mcu.periph.sync_all(20);
    assert_ne!(mcu.bus_read32(0x4000_0810) & 1, 0); // SR.UIF
}

#[test]
fn stm32_usart3_and_rtc_f1_f4() {
    // F1 USART3 TX + RTC 秒计数
    let mut f1 = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    f1.bus_write32(0x4000_480C, (1 << 13) | (1 << 3)); // USART3 CR1: UE | TE
    f1.bus_write32(0x4000_4804, b'Z' as u32); // USART3 DR
    assert!(f1
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.channel == 2 && e.value == b'Z' as u32));

    f1.bus_write32(0x4000_2818, 0x0001); // RTC CNTH
    f1.bus_write32(0x4000_281C, 0x0020); // RTC CNTL -> 0x10020s
    f1.total_cycles += 72_000_000 * 3; // +3s
    let secs = (f1.bus_read32(0x4000_2818) << 16) | f1.bus_read32(0x4000_281C);
    assert_eq!(secs, 0x0001_0023);

    // F4 RTC BCD TR: 12:34:56 + 5s => 12:35:01
    let mut f4 = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    f4.bus_write32(0x4000_2800, 0x0012_3456);
    f4.total_cycles += 168_000_000 * 5;
    assert_eq!(f4.bus_read32(0x4000_2800), 0x0012_3501);
}

#[test]
fn arm_cm_stkalign_icsr_vectactive_and_cps_faultmask() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    let orig_sp = 0x2000_1004u32; // 4-byte aligned (not 8-byte)
    mcu.regs.msp = orig_sp;
    mcu.regs.r[13] = orig_sp;
    mcu.regs.set_pc(0x0800_0100);
    mcu.write_loaded_region(0x0800_0000 + 15 * 4, &0x0800_0201u32.to_le_bytes())
        .unwrap();

    crate::thumb::enter_exception(&mut mcu, 15);
    assert_eq!(mcu.regs.sp() & 7, 0);
    assert_eq!(mcu.periph.scb.read32(0x04) & 0x1FF, 15); // VECTACTIVE = 15

    // Set FAULTMASK via CPSID f (0xB671) and clear via CPSIE f (0xB661) without touching PRIMASK
    let mut code = Vec::new();
    code.extend_from_slice(&0xB671u16.to_le_bytes()); // CPSID f
    code.extend_from_slice(&0xB661u16.to_le_bytes()); // CPSIE f
    code.extend_from_slice(&0xB672u16.to_le_bytes()); // CPSID i
    mcu.write_loaded_region(0x0800_0200, &code).unwrap();
    mcu.step();
    assert_eq!(mcu.regs.faultmask, 1);
    assert_eq!(mcu.regs.primask, 0);
    mcu.step();
    assert_eq!(mcu.regs.faultmask, 0);
    mcu.step();
    assert_eq!(mcu.regs.primask, 1);

    // Return from exception must restore exact 4-byte-aligned SP and clear VECTACTIVE
    let exc_ret = mcu.regs.r[14];
    mcu.bus_write32(0x0800_0206, 0);
    mcu.regs.faultmask = 1;
    // Use BX LR to return
    mcu.write_loaded_region(0x0800_0206, &0x4770u16.to_le_bytes())
        .unwrap();
    mcu.regs.r[14] = exc_ret;
    mcu.step();
    assert_eq!(mcu.regs.sp(), orig_sp);
    assert_eq!(mcu.periph.scb.read32(0x04) & 0x1FF, 0);
    assert_eq!(mcu.regs.faultmask, 0);
}

#[test]
fn arm_cm_thumb2_lsr32_asr32_unaligned_sram_ldrex_strex_and_f4_dma1() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    mcu.regs.r[0] = 0x8000_0001;
    let mut code = Vec::new();
    // LSR.W r1, r0, #0 (encodes LSR #32): 0xEA4F 0x0110
    code.extend_from_slice(&0xEA4Fu16.to_le_bytes());
    code.extend_from_slice(&0x0110u16.to_le_bytes());
    // ASR.W r2, r0, #0 (encodes ASR #32): 0xEA4F 0x0220
    code.extend_from_slice(&0xEA4Fu16.to_le_bytes());
    code.extend_from_slice(&0x0220u16.to_le_bytes());
    // LDREX r4, [r3, #0]: 0xE853 0x4F00
    code.extend_from_slice(&0xE853u16.to_le_bytes());
    code.extend_from_slice(&0x4F00u16.to_le_bytes());
    // STREX r5, r6, [r3, #0]: 0xE843 0x6500
    code.extend_from_slice(&0xE843u16.to_le_bytes());
    code.extend_from_slice(&0x6500u16.to_le_bytes());
    // Second STREX without LDREX must fail (r7 = 1): 0xE843 0x6700
    code.extend_from_slice(&0xE843u16.to_le_bytes());
    code.extend_from_slice(&0x6700u16.to_le_bytes());
    mcu.write_loaded_region(0x0800_0100, &code).unwrap();
    mcu.regs.set_pc(0x0800_0100);
    mcu.regs.r[3] = 0x2000_0100;
    mcu.regs.r[6] = 0xCAFE_BABE;
    mcu.bus_write32(0x2000_0100, 0x1122_3344);
    for _ in 0..5 {
        mcu.step();
    }
    assert_eq!(mcu.regs.r[1], 0);
    assert_eq!(mcu.regs.r[2], 0xFFFF_FFFF);
    assert_eq!(mcu.regs.r[4], 0x1122_3344);
    assert_eq!(mcu.regs.r[5], 0);
    assert_eq!(mcu.bus_read32(0x2000_0100), 0xCAFE_BABE);
    assert_eq!(mcu.regs.r[7], 1);

    // Unaligned SRAM 32-bit write/read
    mcu.bus_write32(0x2000_0201, 0x1234_5678);
    assert_eq!(mcu.bus_read32(0x2000_0201), 0x1234_5678);
    assert_eq!(mcu.bus_read8(0x2000_0201), 0x78);

    // F4 DMA1 (0x4002_6000) M2M word copy
    mcu.bus_write32(0x2000_0300, 0xAABB_CCDD);
    mcu.bus_write32(0x4002_6014, 1); // S0NDTR
    mcu.bus_write32(0x4002_6018, 0x2000_0300); // S0PAR
    mcu.bus_write32(0x4002_601C, 0x2000_0320); // S0M0AR
    mcu.bus_write32(0x4002_6010, (2 << 6) | (2 << 11) | (2 << 13) | 1);
    assert_eq!(mcu.bus_read32(0x2000_0320), 0xAABB_CCDD);

    // I2C1 F4 SR2.BUSY tracks START/STOP
    assert_eq!(mcu.bus_read32(0x4000_5418) & 0x02, 0);
    mcu.bus_write32(0x4000_5400, 1 << 8); // START
    assert_ne!(mcu.bus_read32(0x4000_5418) & 0x02, 0);
    mcu.bus_write32(0x4000_5400, 1 << 9); // STOP
    assert_eq!(mcu.bus_read32(0x4000_5418) & 0x02, 0);
}

#[test]
fn arm_cm_reset_preserves_adc_analog_mv() {
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.set_pin_input(0, pulse_core::arch::PinLevel::Analog(2500)); // PA0 = ADC ch0
    mcu.reset();
    assert_eq!(mcu.periph.adc1.analog_mv[0], 2500);
}

#[test]
fn arm_cm_semihosting_write0_and_exit_when_enabled() {
    // Program @ 0x0800_0100:
    //   LDR R1, [PC, #12]   ; "OK\n\0" @ 0x0800_0110
    //   MOVS R0, #0x04      ; SYS_WRITE0
    //   BKPT #0xAB
    //   LDR R1, [PC, #12]   ; ADP_STOPPED_APPLICATION_EXIT @ 0x0800_0114
    //   MOVS R0, #0x18      ; SYS_EXIT
    //   BKPT #0xAB
    let mut bin = vec![0xFFu8; 0x120];
    bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
    bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
    bin[0x100..0x102].copy_from_slice(&0x4903u16.to_le_bytes()); // LDR R1, [PC, #12] -> 0x0800_0110
    bin[0x102..0x104].copy_from_slice(&0x2004u16.to_le_bytes()); // MOVS R0, #4
    bin[0x104..0x106].copy_from_slice(&0xBEABu16.to_le_bytes()); // BKPT #0xAB
    bin[0x106..0x108].copy_from_slice(&0x4903u16.to_le_bytes()); // LDR R1, [PC, #12] -> 0x0800_0114
    bin[0x108..0x10A].copy_from_slice(&0x2018u16.to_le_bytes()); // MOVS R0, #0x18
    bin[0x10A..0x10C].copy_from_slice(&0xBEABu16.to_le_bytes()); // BKPT #0xAB
    bin[0x110..0x114].copy_from_slice(&0x0800_0118u32.to_le_bytes());
    bin[0x114..0x118].copy_from_slice(&0x20026u32.to_le_bytes());
    bin[0x118..0x11C].copy_from_slice(b"OK\n\0");

    // Disabled: BKPT #0xAB acts as a normal breakpoint
    let mut mcu_off = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu_off
        .load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: 0x0800_0000,
        })
        .unwrap();
    assert_eq!(
        mcu_off.run_cycles(20),
        RunStatus::BreakpointHit(0x0800_0104)
    );

    // Enabled: prints "OK\n" and exits with code 0
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.set_semihosting(true);
    assert_eq!(mcu.run_cycles(40), RunStatus::SemihostExit(0));
    assert_eq!(mcu.take_semihost_output(), b"OK\n");
    assert_eq!(mcu.semihost_exit_code(), Some(0));
}

#[test]
fn arm_cm_abi_v2_spi_uart_and_can_plugins() {
    use pulse_core::ext_bus::{DeclarativeCanNode, DeclarativeSpiSlave, DeclarativeUartDevice};

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);

    // 1. SPI1 W25Qxx JEDEC ID readout
    let spi = DeclarativeSpiSlave::from_json(
        r#"{"kind":"spi","name":"w25q","channel":1,"mode":"flash","jedec":["0xEF","0x40","0x18"]}"#,
    )
    .unwrap();
    mcu.attach_spi_slave(Box::new(spi)).unwrap();
    mcu.bus_write32(0x4001_3000, (1 << 6) | (1 << 2)); // SPI1 CR1: SPE | MSTR
    mcu.bus_write32(0x4001_300C, 0x9F); // Read JEDEC ID cmd
    mcu.bus_write32(0x4001_300C, 0x00);
    assert_eq!(mcu.bus_read32(0x4001_300C) & 0xFF, 0xEF);
    mcu.bus_write32(0x4001_300C, 0x00);
    assert_eq!(mcu.bus_read32(0x4001_300C) & 0xFF, 0x40);
    mcu.bus_write32(0x4001_300C, 0x00);
    assert_eq!(mcu.bus_read32(0x4001_300C) & 0xFF, 0x18);

    // 2. USART1 AT modem plugin
    let uart = DeclarativeUartDevice::from_json(
        r#"{"kind":"uart","name":"at","channel":1,"responses":{"AT":"OK\r\n"}}"#,
    )
    .unwrap();
    mcu.attach_uart_device(Box::new(uart)).unwrap();
    for &b in b"AT\n" {
        mcu.bus_write32(0x4001_3804, b as u32); // USART1 DR
    }
    let mut got = Vec::new();
    for _ in 0..4 {
        got.push((mcu.bus_read32(0x4001_3804) & 0xFF) as u8);
    }
    assert_eq!(got, b"OK\r\n");

    // 3. CAN1 plugin reply delivery
    let can = DeclarativeCanNode::from_json(
        r#"{"kind":"can","name":"ecu","replies":{"0x123":{"id":"0x456","data":["0x11","0x22"]}}}"#,
    )
    .unwrap();
    mcu.attach_can_node(Box::new(can)).unwrap();
    const CAN1: u32 = 0x4000_6400;
    // Configure filter 0 as accept-all mask mode
    mcu.bus_write32(CAN1 + 0x200, 1); // FMR FINIT=1
    mcu.bus_write32(CAN1 + 0x20C, 1); // FS1R 32-bit
    mcu.bus_write32(CAN1 + 0x240, 0); // FR1 = 0
    mcu.bus_write32(CAN1 + 0x244, 0); // FR2 = 0
    mcu.bus_write32(CAN1 + 0x21C, 1); // FA1R enable filter 0
    mcu.bus_write32(CAN1 + 0x200, 0); // FMR FINIT=0
                                      // Transmit std ID 0x123
    mcu.bus_write32(CAN1 + 0x184, 0); // TDTR dlc=0
    mcu.bus_write32(CAN1 + 0x180, (0x123u32 << 21) | 1); // TI0R TXRQ
    assert_eq!(mcu.bus_read32(CAN1 + 0x0C) & 0x03, 1); // RF0R FMP0 == 1
    assert_eq!((mcu.bus_read32(CAN1 + 0x1B0) >> 21) & 0x7FF, 0x456);
    assert_eq!(mcu.bus_read32(CAN1 + 0x1B8) & 0xFFFF, 0x2211);
}

#[test]
fn armv6m_32bit_whitelist_and_illegal_insn_on_f0_c0_g0() {
    fn push_t32(buf: &mut Vec<u8>, hw1: u16, hw2: u16) {
        emit16(buf, hw1);
        emit16(buf, hw2);
    }

    for profile in [
        &PROFILE_STM32F030,
        &PROFILE_STM32C031C6T6,
        &PROFILE_STM32G071RBT6,
    ] {
        // 1. Whitelisted ARMv6-M 32-bit instructions execute cleanly; BASEPRI/FAULTMASK are RAZ/WI.
        let mut clean_code = Vec::new();
        // 0x100: BL 0x0800_0140 (offset = 0x3C = 60 -> imm11 = 30 = 0x1E)
        push_t32(&mut clean_code, 0xF000, 0xF81E);
        push_t32(&mut clean_code, 0xF380, 0x8810); // MSR PRIMASK, R0
        push_t32(&mut clean_code, 0xF3EF, 0x8110); // MRS R1, PRIMASK
        push_t32(&mut clean_code, 0xF380, 0x8811); // MSR BASEPRI, R0 (RAZ/WI)
        push_t32(&mut clean_code, 0xF3EF, 0x8211); // MRS R2, BASEPRI (0)
        push_t32(&mut clean_code, 0xF380, 0x8813); // MSR FAULTMASK, R0 (RAZ/WI)
        push_t32(&mut clean_code, 0xF3EF, 0x8313); // MRS R3, FAULTMASK (0)
        push_t32(&mut clean_code, 0xF3BF, 0x8F4F); // DSB SY
        push_t32(&mut clean_code, 0xF3BF, 0x8F5F); // DMB SY
        push_t32(&mut clean_code, 0xF3BF, 0x8F6F); // ISB SY
        emit16(&mut clean_code, 0xE7FE); // B .
        let mut ok_bin = make_image(
            0x0800_0100,
            0x0800_0100,
            0x0800_0100,
            0x0800_0100,
            &clean_code,
        );
        // 0x140: MOVS R4, #7; BX LR
        ok_bin[0x140..0x142].copy_from_slice(&0x2407u16.to_le_bytes());
        ok_bin[0x142..0x144].copy_from_slice(&0x4770u16.to_le_bytes());
        let mut mcu = ArmCmMcu::with_profile(profile);
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &ok_bin,
            base_addr: 0x0800_0000,
        })
        .unwrap();
        mcu.regs.set_reg(0, 0x51);
        mcu.run_cycles(40);
        assert_eq!(
            mcu.faulted, None,
            "{} whitelist should not fault",
            profile.id
        );
        assert_eq!(mcu.regs.reg(4), 7, "{} BL failed", profile.id);
        assert_eq!(mcu.regs.reg(1), 1, "{} PRIMASK MRS/MSR failed", profile.id);
        assert_eq!(mcu.regs.reg(2), 0, "{} BASEPRI must be RAZ/WI", profile.id);
        assert_eq!(
            mcu.regs.reg(3),
            0,
            "{} FAULTMASK must be RAZ/WI",
            profile.id
        );
        assert_eq!(mcu.regs.basepri, 0, "{}", profile.id);
        assert_eq!(mcu.regs.faultmask, 0, "{}", profile.id);

        // 2. Illegal 32-bit & ARMv7-M 16-bit instructions escalate to HardFault (exc=3) or lockup.
        let illegal_insns: &[(&str, &[u16])] = &[
            ("MOVW", &[0xF240, 0x0001]),
            ("B.W", &[0xF000, 0xB800]),
            ("UDIV", &[0xFBB1, 0xF0F2]),
            ("LDREX", &[0xE851, 0x0F00]),
            ("CLREX", &[0xF3BF, 0x8F2F]),
            ("NOP.W", &[0xF3AF, 0x8000]),
            ("VADD.F32", &[0xEE30, 0x1A20]),
            ("UDF.W", &[0xF7F0, 0xA000]),
            ("CBZ", &[0xB100]),
            ("IT", &[0xBF08]),
            ("UDF", &[0xDE00]),
        ];
        for (name, words) in illegal_insns {
            let mut code = Vec::new();
            for &hw in *words {
                emit16(&mut code, hw);
            }
            emit16(&mut code, 0xE7FE);
            let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
            // Install HardFault vector at 0x0800_0200 (B .)
            bin[3 * 4..3 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes());
            bin[0x200..0x202].copy_from_slice(&0xE7FEu16.to_le_bytes());
            let mut m = ArmCmMcu::with_profile(profile);
            m.load_firmware(FirmwareImage::RawBin {
                data: &bin,
                base_addr: 0x0800_0000,
            })
            .unwrap();
            m.step();
            assert_eq!(
                m.regs.current_exception(),
                3,
                "{} {name} must enter HardFault",
                profile.id
            );
            assert_eq!(
                m.bus_read32(m.regs.sp() + 24),
                0x0800_0100,
                "{} {name} stacked PC mismatch",
                profile.id
            );
            assert_ne!(
                m.periph.scb.hfsr & (1 << 30),
                0,
                "{} {name} must set HFSR.FORCED",
                profile.id
            );

            // Without HardFault vector -> Lockup (faulted = Some(0x0800_0100))
            let bin_novec = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
            let mut m2 = ArmCmMcu::with_profile(profile);
            m2.load_firmware(FirmwareImage::RawBin {
                data: &bin_novec,
                base_addr: 0x0800_0000,
            })
            .unwrap();
            m2.step();
            assert_eq!(
                m2.faulted,
                Some(0x0800_0100),
                "{} {name} without vector must lockup",
                profile.id
            );
        }
    }
}

#[test]
fn svc_normal_masking_and_priority_escalation() {
    let mut code = Vec::new();
    emit16(&mut code, 0xDF00); // 0x100: SVC #0
    emit16(&mut code, 0xE7FE); // 0x102: B .

    let make_svc_img = || {
        let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &code);
        bin[3 * 4..3 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes()); // HardFault
        bin[11 * 4..11 * 4 + 4].copy_from_slice(&0x0800_0221u32.to_le_bytes()); // SVCall
        bin[16 * 4..16 * 4 + 4].copy_from_slice(&0x0800_0241u32.to_le_bytes()); // IRQ0
        bin[0x200..0x202].copy_from_slice(&0xDF00u16.to_le_bytes()); // HardFault executes SVC -> Lockup
        bin[0x220..0x222].copy_from_slice(&0x4770u16.to_le_bytes()); // SVCall: BX LR
        bin[0x240..0x242].copy_from_slice(&0xDF00u16.to_le_bytes()); // IRQ0: SVC #0
        bin[0x242..0x244].copy_from_slice(&0x4770u16.to_le_bytes()); // IRQ0: BX LR
        bin
    };

    // 1. Normal Thread SVC -> exc 11, SVCALLACT=1, stacked PC = svc_pc + 2
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &make_svc_img(),
        base_addr: 0x0800_0000,
    })
    .unwrap();
    mcu.bus_write32(0xE000_ED1C, 0x4000_0000); // SVCall prio = 0x40
    mcu.step();
    assert_eq!(mcu.regs.current_exception(), 11);
    assert_ne!(mcu.periph.scb.shcsr & (1 << 7), 0); // SVCALLACT
    assert_eq!(mcu.bus_read32(mcu.regs.sp() + 24), 0x0800_0102);
    mcu.step(); // BX LR
    assert_eq!(mcu.regs.current_exception(), 0);
    assert_eq!(mcu.periph.scb.shcsr & (1 << 7), 0);

    // 2. PRIMASK=1 -> escalates to HardFault (exc=3), HFSR.FORCED=1, stacked PC = svc_pc
    mcu.reset();
    mcu.regs.primask = 1;
    mcu.step();
    assert_eq!(mcu.regs.current_exception(), 3);
    assert_ne!(mcu.periph.scb.hfsr & (1 << 30), 0);
    assert_eq!(mcu.bus_read32(mcu.regs.sp() + 24), 0x0800_0100);
    // SVC inside HardFault -> Lockup
    mcu.step();
    assert_eq!(mcu.faulted, Some(0x0800_0200));

    // 3. BASEPRI <= SVC prio -> escalates to HardFault
    mcu.reset();
    mcu.bus_write32(0xE000_ED1C, 0x8000_0000); // SVCall prio = 0x80
    mcu.regs.basepri = 0x80;
    mcu.step();
    assert_eq!(mcu.regs.current_exception(), 3);
    assert_ne!(mcu.periph.scb.hfsr & (1 << 30), 0);
    assert_eq!(mcu.bus_read32(mcu.regs.sp() + 24), 0x0800_0100);

    // 4. Lower-priority IRQ0 (0xC0) calling SVC (0x80) nests normally
    mcu.reset();
    mcu.bus_write32(0xE000_ED1C, 0x8000_0000); // SVC prio = 0x80
    mcu.bus_write8(0xE000_E400, 0xC0); // IRQ0 prio = 0xC0
    mcu.bus_write32(0xE000_E100, 1);
    mcu.bus_write32(0xE000_E200, 1);
    crate::thumb::enter_exception(&mut mcu, 16);
    mcu.step(); // IRQ0 executes SVC #0
    assert_eq!(mcu.regs.current_exception(), 11);
    assert_eq!(mcu.active_exceptions, vec![16, 11]);
    assert_eq!(mcu.bus_read32(0xE000_ED04) & (1 << 11), 0); // RETTOBASE=0 while nested

    // 5. Same-priority IRQ0 (0x80) calling SVC (0x80) escalates to HardFault
    mcu.reset();
    mcu.bus_write32(0xE000_ED1C, 0x8000_0000); // SVC prio = 0x80
    mcu.bus_write8(0xE000_E400, 0x80); // IRQ0 prio = 0x80
    crate::thumb::enter_exception(&mut mcu, 16);
    mcu.step();
    assert_eq!(mcu.regs.current_exception(), 3);
    assert_ne!(mcu.periph.scb.hfsr & (1 << 30), 0);

    // 6. FAULTMASK=1 -> Lockup
    mcu.reset();
    mcu.regs.faultmask = 1;
    mcu.step();
    assert_eq!(mcu.faulted, Some(0x0800_0100));
}

#[test]
fn nested_exception_active_state_iabr_shcsr_and_rettobase() {
    let mut bin = make_image(
        0x0800_0100,
        0x0800_0100,
        0x0800_0100,
        0x0800_0100,
        &[0x00, 0xBF, 0xFE, 0xE7],
    );
    // UsageFault (6) @ 0x200: B .
    bin[6 * 4..6 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes());
    bin[0x200..0x202].copy_from_slice(&0xE7FEu16.to_le_bytes());
    // SVCall (11) @ 0x220: BX LR
    bin[11 * 4..11 * 4 + 4].copy_from_slice(&0x0800_0221u32.to_le_bytes());
    bin[0x220..0x222].copy_from_slice(&0x4770u16.to_le_bytes());
    // SysTick (15) @ 0x240: SVC #0; BX LR
    bin[15 * 4..15 * 4 + 4].copy_from_slice(&0x0800_0241u32.to_le_bytes());
    bin[0x240..0x242].copy_from_slice(&0xDF00u16.to_le_bytes());
    bin[0x242..0x244].copy_from_slice(&0x4770u16.to_le_bytes());
    // IRQ0 (16) @ 0x260: NOP; BX LR
    bin[16 * 4..16 * 4 + 4].copy_from_slice(&0x0800_0261u32.to_le_bytes());
    bin[0x260..0x262].copy_from_slice(&0xBF00u16.to_le_bytes());
    bin[0x262..0x264].copy_from_slice(&0x4770u16.to_le_bytes());

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    // Priorities: IRQ0=0xC0, SysTick=0x80, SVCall=0x40, UsageFault=0x20
    mcu.bus_write8(0xE000_E400, 0xC0);
    mcu.bus_write32(0xE000_ED20, 0x8000_0000); // SHPR3 SysTick=0x80
    mcu.bus_write32(0xE000_ED1C, 0x4000_0000); // SHPR2 SVCall=0x40
    mcu.bus_write32(0xE000_ED18, 0x0020_0000); // SHPR1 UsageFault=0x20
    mcu.bus_write32(0xE000_ED24, 1 << 18); // USGFAULTENA
    mcu.bus_write32(0xE000_E100, 1); // enable IRQ0

    // Enter IRQ0
    mcu.bus_write32(0xE000_E200, 1);
    mcu.step();
    assert_eq!(mcu.active_exceptions, vec![16]);
    assert_eq!(mcu.bus_read32(0xE000_E300) & 1, 1); // IABR0 bit0
    assert_ne!(mcu.bus_read32(0xE000_ED04) & (1 << 11), 0); // RETTOBASE=1

    // Re-pend IRQ0 while active -> must NOT self-preempt; pend SysTick (higher) -> preempts IRQ0
    mcu.bus_write32(0xE000_E200, 1);
    mcu.bus_write32(0xE000_ED04, 1 << 26); // PENDSTSET
    mcu.step();
    assert_eq!(mcu.active_exceptions, vec![16, 15]);
    assert_eq!(mcu.bus_read32(0xE000_ED04) & 0x1FF, 15);
    assert_eq!(mcu.bus_read32(0xE000_ED04) & (1 << 11), 0); // RETTOBASE=0
    assert_ne!(mcu.periph.scb.shcsr & (1 << 11), 0); // SYSTICKACT

    // SysTick executes SVC #0 -> 3-deep nesting
    mcu.step();
    assert_eq!(mcu.active_exceptions, vec![16, 15, 11]);
    assert_ne!(mcu.periph.scb.shcsr & (1 << 7), 0); // SVCALLACT
    assert_eq!(mcu.bus_read32(0xE000_ED04) & (1 << 11), 0);

    // Return SVC -> SysTick -> IRQ0 -> Thread
    mcu.step(); // BX LR (SVC)
    assert_eq!(mcu.active_exceptions, vec![16, 15]);
    assert_eq!(mcu.periph.scb.shcsr & (1 << 7), 0);
    assert_ne!(mcu.periph.scb.shcsr & (1 << 11), 0);
    mcu.step(); // BX LR (SysTick)
    assert_eq!(mcu.active_exceptions, vec![16]);
    assert_eq!(mcu.periph.scb.shcsr & (1 << 11), 0);
    assert_ne!(mcu.bus_read32(0xE000_ED04) & (1 << 11), 0); // RETTOBASE=1
    mcu.step(); // NOP (IRQ0)
    mcu.step(); // BX LR (IRQ0) -> exits, then immediately re-enters re-pended IRQ0
    assert_eq!(mcu.active_exceptions, vec![16]);
    assert_eq!(mcu.bus_read32(0xE000_E300) & 1, 1);
    mcu.step(); // NOP (re-entered IRQ0)
    mcu.step(); // BX LR (re-entered IRQ0) -> returns to Thread
    assert!(mcu.active_exceptions.is_empty());
    assert_eq!(mcu.bus_read32(0xE000_E300) & 1, 0); // IABR0 cleared
    assert_eq!(mcu.bus_read32(0xE000_ED04) & 0x1FF, 0);

    // Invalid EXC_RETURN (returning to Thread mode while nested without NONBASETHRDENA) -> INVPC UsageFault
    mcu.bus_write32(0xE000_E200, 1);
    mcu.step(); // enter IRQ0
    mcu.bus_write32(0xE000_ED04, 1 << 26); // pend SysTick
    mcu.step(); // enter SysTick (nested: active=[16, 15])
    mcu.regs.r[14] = 0xFFFF_FFF9; // illegal Thread return while IRQ0 still active
    mcu.regs.set_pc(0x0800_0242); // BX LR
    mcu.step();
    assert_eq!(mcu.regs.current_exception(), 6);
    assert_ne!(mcu.periph.scb.cfsr & (1 << 18), 0); // UFSR.INVPC
}

#[test]
fn usage_fault_dispatch_and_hardfault_escalation() {
    let run_case = |profile: &'static pulse_core::arch::McuProfile,
                    code: &[u16],
                    setup: &dyn Fn(&mut ArmCmMcu)| {
        let mut bytes = Vec::new();
        for &hw in code {
            emit16(&mut bytes, hw);
        }
        emit16(&mut bytes, 0xE7FE);
        let mut bin = make_image(0x0800_0100, 0x0800_0100, 0x0800_0100, 0x0800_0100, &bytes);
        bin[3 * 4..3 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes()); // HardFault
        bin[6 * 4..6 * 4 + 4].copy_from_slice(&0x0800_0221u32.to_le_bytes()); // UsageFault
        bin[0x200..0x202].copy_from_slice(&0xE7FEu16.to_le_bytes());
        bin[0x220..0x222].copy_from_slice(&0xE7FEu16.to_le_bytes());
        let mut mcu = ArmCmMcu::with_profile(profile);
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: 0x0800_0000,
        })
        .unwrap();
        setup(&mut mcu);
        mcu.step();
        mcu
    };

    // 1. UDF -> UsageFault UNDEFINSTR when USGFAULTENA=1
    let m1 = run_case(&PROFILE_STM32F407ZET6, &[0xDE00], &|m| {
        m.bus_write32(0xE000_ED24, 1 << 18); // USGFAULTENA
    });
    assert_eq!(m1.regs.current_exception(), 6);
    assert_ne!(m1.periph.scb.shcsr & (1 << 3), 0); // USGFAULTACT
    assert_ne!(m1.periph.scb.cfsr & (1 << 16), 0); // UNDEFINSTR

    // 2. CPACR disabled VFP -> UsageFault NOCP
    let m2 = run_case(&PROFILE_STM32F407ZET6, &[0xEEB7, 0x0A00], &|m| {
        m.bus_write32(0xE000_ED24, 1 << 18);
    });
    assert_eq!(m2.regs.current_exception(), 6);
    assert_ne!(m2.periph.scb.cfsr & (1 << 19), 0); // NOCP

    // 3. DIV_0_TRP + UDIV by zero -> UsageFault DIVBYZERO
    let m3 = run_case(&PROFILE_STM32F407ZET6, &[0xFBB1, 0xF0F2], &|m| {
        let ccr = m.bus_read32(0xE000_ED14);
        m.bus_write32(0xE000_ED14, ccr | (1 << 4)); // CCR.DIV_0_TRP
        m.bus_write32(0xE000_ED24, 1 << 18);
        m.regs.set_reg(1, 100);
        m.regs.set_reg(2, 0);
    });
    assert_eq!(m3.regs.current_exception(), 6);
    assert_ne!(m3.periph.scb.cfsr & (1 << 25), 0); // DIVBYZERO

    // 4. H7 double-precision VADD.F64 -> UsageFault UNDEFINSTR (single-precision FPU positioning)
    let m4 = run_case(&PROFILE_STM32H743VIT6, &[0xEE30, 0x0B01], &|m| {
        m.bus_write32(0xE000_ED88, 0x00F0_0000); // enable CP10/CP11
        m.bus_write32(0xE000_ED24, 1 << 18);
    });
    assert_eq!(m4.regs.current_exception(), 6);
    assert_ne!(m4.periph.scb.cfsr & (1 << 16), 0); // UNDEFINSTR

    // 5. Escalation to HardFault when USGFAULTENA=0 or PRIMASK=1
    let m5 = run_case(&PROFILE_STM32F407ZET6, &[0xDE00], &|_m| {});
    assert_eq!(m5.regs.current_exception(), 3);
    assert_ne!(m5.periph.scb.hfsr & (1 << 30), 0); // FORCED
    assert_ne!(m5.periph.scb.cfsr & (1 << 16), 0);

    let m6 = run_case(&PROFILE_STM32F407ZET6, &[0xDE00], &|m| {
        m.bus_write32(0xE000_ED24, 1 << 18);
        m.regs.primask = 1;
    });
    assert_eq!(m6.regs.current_exception(), 3);
    assert_ne!(m6.periph.scb.hfsr & (1 << 30), 0);
    assert_ne!(m6.periph.scb.cfsr & (1 << 16), 0);
}
