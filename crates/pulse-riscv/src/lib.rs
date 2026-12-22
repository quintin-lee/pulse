pub mod cpu;
pub mod disasm;
pub mod exec;
pub mod periph;
pub mod profiles;
pub mod regs;

pub use cpu::Esp32C3Mcu;
pub use profiles::{find_riscv_profile, PROFILE_ESP32_C3, RISCV_PROFILES};

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_core::arch::{McuArch, PinLevel};
    use pulse_core::events::EventKind;
    use pulse_core::firmware::FirmwareImage;
    use pulse_core::machine::WatchpointKind;
    use pulse_core::machine::{McuCore, RunStatus};
    use pulse_core::wire::{decode_wire_v2, TlvType};

    fn emit32(buf: &mut Vec<u8>, ins: u32) {
        buf.extend_from_slice(&ins.to_le_bytes());
    }

    fn emit16(buf: &mut Vec<u8>, ins: u16) {
        buf.extend_from_slice(&ins.to_le_bytes());
    }

    fn r_type(f7: u32, rs2: u32, rs1: u32, f3: u32, rd: u32, op: u32) -> u32 {
        (f7 << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op
    }

    fn i_type(imm: i32, rs1: u32, f3: u32, rd: u32, op: u32) -> u32 {
        (((imm as u32) & 0xFFF) << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op
    }

    fn s_type(imm: i32, rs2: u32, rs1: u32, f3: u32) -> u32 {
        let u = imm as u32;
        (((u >> 5) & 0x7F) << 25)
            | (rs2 << 20)
            | (rs1 << 15)
            | (f3 << 12)
            | ((u & 0x1F) << 7)
            | 0x23
    }

    fn u_type(imm20: u32, rd: u32, op: u32) -> u32 {
        (imm20 & 0xFFFF_F000) | (rd << 7) | op
    }

    #[test]
    fn rv32imc_alu_m_c_and_wire_v2_roundtrip() {
        let mut code = Vec::new();
        // ADDI x10, x0, 100 ; ADDI x11, x0, 7 ; MUL x12, x10, x11 -> 700
        emit32(&mut code, i_type(100, 0, 0, 10, 0x13));
        emit32(&mut code, i_type(7, 0, 0, 11, 0x13));
        emit32(&mut code, r_type(1, 11, 10, 0, 12, 0x33));
        // DIVU x13, x10, x11 -> 14 ; DIVU x14, x10, x0 -> u32::MAX
        emit32(&mut code, r_type(1, 11, 10, 5, 13, 0x33));
        emit32(&mut code, r_type(1, 0, 10, 5, 14, 0x33));
        // C.LI x8, 15 (0x443D) ; C.ADDI x8, 5 (0x0415) ; C.EBREAK (0x9002)
        emit16(&mut code, 0x443D);
        emit16(&mut code, 0x0415);
        emit16(&mut code, 0x9002);

        let mut mcu = Esp32C3Mcu::new();
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &code,
            base_addr: 0x4200_0000,
        })
        .unwrap();
        let status = mcu.run_cycles(20);
        assert!(matches!(status, RunStatus::BreakpointHit(_)));
        assert_eq!(mcu.regs.reg(12), 700);
        assert_eq!(mcu.regs.reg(13), 14);
        assert_eq!(mcu.regs.reg(14), u32::MAX);
        assert_eq!(mcu.regs.reg(8), 20);

        let dis = mcu.disassemble_tsv(0x4200_0000, 3);
        assert!(dis.contains("ADDI\ta0, zero, 100"));
        assert!(dis.contains("MUL\ta2, a0, a1"));

        let frame = mcu.pack_frame(1);
        let dec = decode_wire_v2(&frame).unwrap();
        assert_eq!(dec.header.arch_id, McuArch::Riscv32.arch_id());
        assert_eq!(dec.tlvs[0].raw_type, TlvType::CoreRegsRiscv32 as u8);
        assert_eq!(dec.tlvs[0].payload.len(), 144);
    }

    #[test]
    fn esp32c3_gpio_uart0_usb_jtag_i2c_pwm_and_adc() {
        let mut code = Vec::new();
        // LUI x5, 0x60004 (GPIO base) ; ADDI x6, x0, 0x04 (GPIO2) ; SW x6, +0x24(x5) ENABLE_W1TS ; SW x6, +0x08(x5) OUT_W1TS
        emit32(&mut code, u_type(0x6000_4000, 5, 0x37));
        emit32(&mut code, i_type(0x04, 0, 0, 6, 0x13));
        emit32(&mut code, s_type(0x24, 6, 5, 2));
        emit32(&mut code, s_type(0x08, 6, 5, 2));
        // LUI x5, 0x60000 (UART0) ; ADDI x6, x0, 'R' ; SW x6, 0(x5)
        emit32(&mut code, u_type(0x6000_0000, 5, 0x37));
        emit32(&mut code, i_type(b'R' as i32, 0, 0, 6, 0x13));
        emit32(&mut code, s_type(0, 6, 5, 2));
        // LUI x5, 0x60043 (USB-Serial/JTAG) ; ADDI x6, x0, 'J' ; SW x6, 0(x5)
        emit32(&mut code, u_type(0x6004_3000, 5, 0x37));
        emit32(&mut code, i_type(b'J' as i32, 0, 0, 6, 0x13));
        emit32(&mut code, s_type(0, 6, 5, 2));
        // LUI x5, 0x60040 (SAR_ADC) ; LW x15, 0(x5) (read ADC ch0)
        emit32(&mut code, u_type(0x6004_0000, 5, 0x37));
        emit32(&mut code, i_type(0, 5, 2, 15, 0x03));
        // C.EBREAK
        emit16(&mut code, 0x9002);

        let mut mcu = Esp32C3Mcu::new();
        mcu.set_pin_input(0, PinLevel::Analog(1650));
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &code,
            base_addr: 0x4200_0000,
        })
        .unwrap();
        mcu.run_cycles(50);

        assert!(mcu
            .periph
            .events
            .iter()
            .any(|e| e.kind == EventKind::PinChange && e.pin_or_sub == 2 && e.value == 1));
        assert!(mcu
            .periph
            .events
            .iter()
            .any(|e| e.kind == EventKind::UartTx && e.channel == 0 && e.value == b'R' as u32));
        assert!(mcu
            .periph
            .events
            .iter()
            .any(|e| e.kind == EventKind::UartTx && e.channel == 1 && e.value == b'J' as u32));
        assert!((2040..=2055).contains(&mcu.regs.reg(15)));
    }

    #[test]
    fn esp32c3_wfi_skips_to_systimer_irq_and_loads_elf_and_0xe9() {
        // Test ELF + WFI skip + SYSTIMER IRQ + MRET
        let mut isr = Vec::new();
        // CSRRS x10, mcause, x0 (0x3420_2573) ; LUI x5, 0x60023 ; ADDI x6, x0, 1 ; SW x6, +0x6C(x5) ; MRET (0x3020_0073)
        emit32(&mut isr, 0x3420_2573);
        emit32(&mut isr, u_type(0x6002_3000, 5, 0x37));
        emit32(&mut isr, i_type(1, 0, 0, 6, 0x13));
        emit32(&mut isr, s_type(0x6C, 6, 5, 2));
        emit32(&mut isr, 0x3020_0073);

        let mut main_code = Vec::new();
        // Set mtvec = 0x4200_0200, INTERRUPT_MATRIX map src37 -> line 1, cpu_int_enable = 2, systimer target0=500, ena=1, comp0_load=1, mstatus.MIE=1, WFI
        emit32(&mut main_code, u_type(0x4200_0000, 5, 0x37));
        emit32(&mut main_code, i_type(0x200, 5, 0, 5, 0x13));
        emit32(&mut main_code, (0x305 << 20) | (5 << 15) | (1 << 12) | 0x73); // CSRRW mtvec, x5

        emit32(&mut main_code, u_type(0x600C_2000, 5, 0x37));
        emit32(&mut main_code, i_type(1, 0, 0, 6, 0x13));
        emit32(&mut main_code, s_type(37 * 4, 6, 5, 2)); // irq_map[37] = 1
        emit32(&mut main_code, i_type(2, 0, 0, 6, 0x13));
        emit32(&mut main_code, s_type(0x104, 6, 5, 2)); // cpu_int_enable = bit 1

        emit32(&mut main_code, u_type(0x6002_3000, 5, 0x37));
        emit32(&mut main_code, i_type(50, 0, 0, 6, 0x13)); // 50 ticks * 10 = 500 cycles
        emit32(&mut main_code, s_type(0x20, 6, 5, 2)); // TARGET0_LO = 50
        emit32(&mut main_code, i_type(1, 0, 0, 6, 0x13));
        emit32(&mut main_code, s_type(0x64, 6, 5, 2)); // INT_ENA = 1
        emit32(&mut main_code, s_type(0x50, 6, 5, 2)); // COMP0_LOAD = 1
        emit32(
            &mut main_code,
            (0x300 << 20) | (0x08 << 15) | (6 << 12) | 0x73,
        ); // CSRRSI mstatus, 8
        emit32(&mut main_code, 0x1050_0073); // WFI
        emit16(&mut main_code, 0x9002); // C.EBREAK

        // Pack 0xE9 ESP32-C3 image with 2 segments
        let mut esp_img = vec![0u8; 24];
        esp_img[0] = 0xE9;
        esp_img[1] = 2;
        esp_img[4..8].copy_from_slice(&0x4200_0000u32.to_le_bytes());
        esp_img.extend_from_slice(&0x4200_0000u32.to_le_bytes());
        esp_img.extend_from_slice(&(main_code.len() as u32).to_le_bytes());
        esp_img.extend_from_slice(&main_code);
        esp_img.extend_from_slice(&0x4200_0200u32.to_le_bytes());
        esp_img.extend_from_slice(&(isr.len() as u32).to_le_bytes());
        esp_img.extend_from_slice(&isr);

        let mut mcu = Esp32C3Mcu::new();
        mcu.load_firmware(FirmwareImage::EspFlashImage(&esp_img))
            .unwrap();
        let st = mcu.run_cycles(2000);
        assert!(matches!(st, RunStatus::BreakpointHit(_)));
        assert!(
            mcu.total_cycles >= 500,
            "WFI 应快进至 500+ 周期: {}",
            mcu.total_cycles
        );
        assert_eq!(mcu.regs.reg(10), 0x8000_0001);

        // ELF32 (EM_RISCV = 243) check
        let mut elf = vec![0u8; 52];
        elf[0..4].copy_from_slice(b"\x7FELF");
        elf[4] = 1;
        elf[5] = 1;
        elf[16..18].copy_from_slice(&2u16.to_le_bytes());
        elf[18..20].copy_from_slice(&243u16.to_le_bytes());
        elf[24..28].copy_from_slice(&0x4200_0000u32.to_le_bytes());
        assert!(mcu.load_firmware(FirmwareImage::Elf(&elf)).is_ok());
    }

    #[test]
    fn interrupt_matrix_picks_highest_priority_line() {
        let mut mcu = Esp32C3Mcu::new();
        // Map src 16 (GPIO) -> line 2 (prio 2), src 32 (TIMG0) -> line 5 (prio 9)
        mcu.bus_write32(0x600C_2000 + 16 * 4, 2);
        mcu.bus_write32(0x600C_2000 + 32 * 4, 5);
        mcu.bus_write32(0x600C_2000 + 0x104, (1 << 2) | (1 << 5));
        // Priority registers follow ESP32-C3 TRM: CPU_INT_PRI_1 is at 0x118 -> 0x118 + (line - 1) * 4
        mcu.bus_write32(0x600C_2000 + 0x118 + 4, 2); // line 2
        mcu.bus_write32(0x600C_2000 + 0x118 + 16, 9); // line 5

        // Arm both GPIO2 rising edge and TIMG0 alarm
        mcu.bus_write32(0x6000_4074 + 2 * 4, 1 << 7 | (1 << 13)); // GPIO2 rising + INT_ENA
        mcu.set_pin_input(2, pulse_core::arch::PinLevel::Low);
        mcu.set_pin_input(2, pulse_core::arch::PinLevel::High);

        mcu.bus_write32(0x6001_F070, 1); // TIMG0 INT_ENA
        mcu.bus_write32(0x6001_F010, 5); // alarm = 5 ticks
        mcu.bus_write32(0x6001_F000, (1 << 31) | (1 << 30) | (2 << 13) | (1 << 10)); // EN|INC|DIV=2|ALARM_EN
        mcu.periph.sync_to_cycle(100, 0);

        assert_eq!(mcu.periph.highest_pending_cpu_irq(), Some(5));

        // Priority 0 disables line 5 -> falls back to line 2
        mcu.bus_write32(0x600C_2000 + 0x118 + 16, 0);
        assert_eq!(mcu.periph.highest_pending_cpu_irq(), Some(2));
    }

    #[test]
    fn timg0_alarm_fires_and_triggers_cpu_irq() {
        let mut isr = Vec::new();
        // CSRRS x10, mcause, x0 ; LUI x5, 0x6001F ; ADDI x6, x0, 1 ; SW x6, +0x7C(x5) ; MRET
        emit32(&mut isr, 0x3420_2573);
        emit32(&mut isr, u_type(0x6001_F000, 5, 0x37));
        emit32(&mut isr, i_type(1, 0, 0, 6, 0x13));
        emit32(&mut isr, s_type(0x7C, 6, 5, 2));
        emit32(&mut isr, 0x3020_0073);

        let mut main_code = Vec::new();
        emit32(&mut main_code, u_type(0x4200_0000, 5, 0x37));
        emit32(&mut main_code, i_type(0x200, 5, 0, 5, 0x13));
        emit32(&mut main_code, (0x305 << 20) | (5 << 15) | (1 << 12) | 0x73); // mtvec = 0x4200_0200
        emit32(&mut main_code, u_type(0x600C_2000, 5, 0x37));
        emit32(&mut main_code, i_type(3, 0, 0, 6, 0x13));
        emit32(&mut main_code, s_type(32 * 4, 6, 5, 2)); // src 32 -> line 3
        emit32(&mut main_code, i_type(1 << 3, 0, 0, 6, 0x13));
        emit32(&mut main_code, s_type(0x104, 6, 5, 2)); // cpu_int_enable = bit 3
        emit32(
            &mut main_code,
            (0x300 << 20) | (0x08 << 15) | (6 << 12) | 0x73,
        ); // mstatus.MIE = 1
        emit32(&mut main_code, 0x1050_0073); // WFI
        emit16(&mut main_code, 0x9002); // C.EBREAK

        let mut mcu = Esp32C3Mcu::new();
        let mut esp_img = vec![0u8; 24];
        esp_img[0] = 0xE9;
        esp_img[1] = 2;
        esp_img[4..8].copy_from_slice(&0x4200_0000u32.to_le_bytes());
        esp_img.extend_from_slice(&0x4200_0000u32.to_le_bytes());
        esp_img.extend_from_slice(&(main_code.len() as u32).to_le_bytes());
        esp_img.extend_from_slice(&main_code);
        esp_img.extend_from_slice(&0x4200_0200u32.to_le_bytes());
        esp_img.extend_from_slice(&(isr.len() as u32).to_le_bytes());
        esp_img.extend_from_slice(&isr);
        mcu.load_firmware(FirmwareImage::EspFlashImage(&esp_img))
            .unwrap();

        mcu.bus_write32(0x6001_F070, 1); // INT_ENA
        mcu.bus_write32(0x6001_F010, 25); // alarm = 25 ticks -> 100 cycles
        mcu.bus_write32(0x6001_F000, (1 << 31) | (1 << 30) | (2 << 13) | (1 << 10));
        let st = mcu.run_cycles(500);
        assert!(matches!(st, RunStatus::BreakpointHit(_)));
        assert_eq!(mcu.regs.reg(10), 0x8000_0003);
        assert_eq!(mcu.bus_read32(0x6001_F074) & 1, 0);
    }

    #[test]
    fn gpio_edge_interrupt_sets_status_and_triggers_irq() {
        let mut mcu = Esp32C3Mcu::new();
        mcu.bus_write32(0x600C_2000 + 16 * 4, 4); // src 16 (GPIO) -> line 4
        mcu.bus_write32(0x600C_2000 + 0x104, 1 << 4);
        mcu.bus_write32(0x6000_4074 + 5 * 4, (2 << 7) | (1 << 13)); // GPIO5 falling edge + int_ena

        mcu.set_pin_input(5, pulse_core::arch::PinLevel::High);
        assert_eq!(mcu.bus_read32(0x6000_4044), 0);

        mcu.set_pin_input(5, pulse_core::arch::PinLevel::Low);
        assert_ne!(mcu.bus_read32(0x6000_4044) & (1 << 5), 0);
        assert_eq!(mcu.periph.highest_pending_cpu_irq(), Some(4));

        // Clear via W1TC
        mcu.bus_write32(0x6000_404C, 1 << 5);
        assert_eq!(mcu.bus_read32(0x6000_4044), 0);
        assert_eq!(mcu.periph.highest_pending_cpu_irq(), None);
    }

    #[test]
    fn mmio_peek_reads_esp32c3_peripherals_without_side_effects() {
        let mut mcu = Esp32C3Mcu::new();
        assert!(mcu.uart_inject_rx(b'K'));
        mcu.bus_write32(0x6001_F010, 0x1234); // TIMG0 alarm

        let uart_rx = mcu.read_memory(2, 0x6000_0000, 4);
        assert_eq!(u32::from_le_bytes(uart_rx.try_into().unwrap()), b'K' as u32);
        // RX FIFO must still retain 'K' after side-effect-free peek
        assert_eq!(mcu.periph.uart0_rx.len(), 1);
        assert_eq!(mcu.bus_read32(0x6000_0000), b'K' as u32);

        let alarm = mcu.read_memory(2, 0x6001_F010, 4);
        assert_eq!(u32::from_le_bytes(alarm.try_into().unwrap()), 0x1234);
    }

    #[test]
    fn esp32c3_spi2_gpspi_transfer_and_irq() {
        let mut mcu = Esp32C3Mcu::new();
        // Route SPI2 IRQ source 19 -> CPU line 6
        mcu.bus_write32(0x600C_2000 + 19 * 4, 6);
        mcu.bus_write32(0x600C_2000 + 0x104, 1 << 6);

        mcu.periph.inject_spi2_rx(0x41);
        mcu.periph.inject_spi2_rx(0x42);
        mcu.periph.inject_spi2_rx(0x43);

        // SPI_W0 = [0x11, 0x22, 0x33], MS_DLEN = 23 (24 bits = 3 bytes)
        mcu.bus_write32(0x6002_4098, 0x0033_2211);
        mcu.bus_write32(0x6002_401C, 23);
        mcu.bus_write32(0x6002_4010, (1 << 27) | (1 << 28)); // USR_MOSI | USR_MISO
        mcu.bus_write32(0x6002_4034, 1 << 12); // TRANS_DONE_INT_ENA
        mcu.bus_write32(0x6002_4000, 1 << 24); // SPI_USR trigger

        assert_eq!(mcu.bus_read32(0x6002_4000) & (1 << 24), 0); // auto-cleared
        let spi_tx: Vec<u32> = mcu
            .periph
            .events
            .iter()
            .filter(|e| e.kind == EventKind::SpiXfer && e.channel == 2)
            .map(|e| e.value)
            .collect();
        assert_eq!(spi_tx, vec![0x11, 0x22, 0x33]);
        assert_eq!(mcu.bus_read32(0x6002_4098) & 0x00FF_FFFF, 0x0043_4241);
        assert_ne!(mcu.bus_read32(0x6002_403C) & (1 << 12), 0);
        assert_eq!(mcu.periph.highest_pending_cpu_irq(), Some(6));

        // Clear TRANS_DONE via W1C
        mcu.bus_write32(0x6002_4038, 1 << 12);
        assert_eq!(mcu.periph.highest_pending_cpu_irq(), None);
    }

    #[test]
    fn esp32c3_i2c0_bidirectional_at24c02_and_lm75_readback() {
        let mut mcu = Esp32C3Mcu::new();
        // Write AT24C02 @0x50 word 0x20 = [0x42, 0x99]
        mcu.bus_write32(0x6001_30F8, 0x50);
        mcu.bus_write32(0x6001_301C, 0x20);
        mcu.bus_write32(0x6001_301C, 0x42);
        mcu.bus_write32(0x6001_301C, 0x99);
        mcu.bus_write32(0x6001_3004, 1 << 5); // TRANS_START

        // Reset MCU and read back persisted EEPROM bytes
        mcu.reset();
        mcu.bus_write32(0x6001_30F8, 0x50);
        mcu.bus_write32(0x6001_301C, 0x20); // set pointer
        mcu.bus_write32(0x6001_3058, (3 << 11) | 2); // CMD0 = READ 2 bytes
        mcu.bus_write32(0x6001_3004, 1 << 5); // TRANS_START
        assert_ne!(mcu.bus_read32(0x6001_3058) & (1 << 31), 0); // COMMAND_DONE
        assert_eq!(mcu.bus_read32(0x6001_301C), 0x42);
        assert_eq!(mcu.bus_read32(0x6001_301C), 0x99);

        // Read LM75 @0x48 temperature (+25.5C -> 0x19, 0x80)
        mcu.periph.i2c0_bus.temp_sensor.temp_mc = 25_500;
        mcu.bus_write32(0x6001_30F8, 0x48);
        mcu.bus_write32(0x6001_301C, 0x00);
        mcu.bus_write32(0x6001_3058, (3 << 11) | 2);
        mcu.bus_write32(0x6001_3004, 1 << 5);
        assert_eq!(mcu.bus_read32(0x6001_301C), 0x19);
        assert_eq!(mcu.bus_read32(0x6001_301C), 0x80);
    }

    #[test]
    fn fetch_skips_watchpoint_ebreak_resumes_and_debug_writes_mmio() {
        let mut code = Vec::new();
        // C.LI a0, 1 (0x4505) ; C.EBREAK (0x9002) ; C.LI a0, 2 (0x4509) ; C.EBREAK (0x9002)
        emit16(&mut code, 0x4505);
        emit16(&mut code, 0x9002);
        emit16(&mut code, 0x4509);
        emit16(&mut code, 0x9002);

        let mut mcu = Esp32C3Mcu::new();
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &code,
            base_addr: 0x4200_0000,
        })
        .unwrap();
        assert!(mcu.set_watchpoint(0x4200_0000, 2, WatchpointKind::Read, true));

        let st1 = mcu.run_cycles(20);
        assert!(matches!(st1, RunStatus::BreakpointHit(_)));
        assert!(mcu.take_watchpoint_hit().is_none());
        assert_eq!(mcu.regs.reg(10), 1);
        assert!(mcu
            .periph
            .events
            .iter()
            .any(|e| e.kind == EventKind::BreakpointHit));

        // Continuing past EBREAK must execute subsequent instruction
        let st2 = mcu.run_cycles(20);
        assert!(matches!(st2, RunStatus::BreakpointHit(_)));
        assert_eq!(mcu.regs.reg(10), 2);

        // Debug write to GPIO_ENABLE (0x6000_4020) via space=2 MMIO
        mcu.write_register_or_mem(2, 0x6000_4020, 0x04);
        assert_eq!(mcu.bus_read32(0x6000_4020) & 0x04, 0x04);

        mcu.set_bus_device_param(0, "temp_mc", -12_000.0);
        assert!(mcu.bus_device_state(0).contains("temp_mc=-12000"));
    }

    #[test]
    fn esp32c3_spi2_drives_gc9a01_tft_display() {
        use pulse_core::display::{SpiTftBinding, TftController, TftDirtyRect};

        let mut mcu = Esp32C3Mcu::new();
        let mut cfg = TftController::Gc9a01.default_config();
        cfg.width = 16;
        cfg.height = 16;
        cfg.invert_default = false;
        cfg.bgr_default = false;
        // CS = GPIO7, DC = GPIO2
        mcu.attach_tft(SpiTftBinding::new(2, Some(7), 2, None, None, cfg));

        let send_bytes = |m: &mut Esp32C3Mcu, is_data: bool, bytes: &[u8]| {
            // GPIO_ENABLE
            m.bus_write32(0x6000_4020, (1 << 7) | (1 << 2));
            // GPIO_OUT: CS(7)=0, DC(2)=is_data
            m.bus_write32(0x6000_4004, if is_data { 1 << 2 } else { 0 });
            // SPI2 W0..
            let mut w0 = 0u32;
            for (i, &b) in bytes.iter().take(4).enumerate() {
                w0 |= (b as u32) << (i * 8);
            }
            m.bus_write32(0x6002_4098, w0);
            m.bus_write32(0x6002_401C, (bytes.len() * 8 - 1) as u32); // MS_DLEN
            m.bus_write32(0x6002_4000, 1 << 24); // SPI_USR trigger
        };

        send_bytes(&mut mcu, false, &[0x11]); // SLPOUT
        send_bytes(&mut mcu, false, &[0x29]); // DISPON
        let _ = mcu.take_tft_dirty_rgba();

        send_bytes(&mut mcu, false, &[0x2A]);
        send_bytes(&mut mcu, true, &[0, 7, 0, 8]);
        send_bytes(&mut mcu, false, &[0x2B]);
        send_bytes(&mut mcu, true, &[0, 7, 0, 8]);
        send_bytes(&mut mcu, false, &[0x2C]);
        send_bytes(&mut mcu, true, &[0x00, 0x1F, 0x00, 0x1F]); // 2px 纯蓝

        let (rect, rgba) = mcu.take_tft_dirty_rgba().expect("expected tft dirty rect");
        assert_eq!(
            rect,
            TftDirtyRect {
                x: 7,
                y: 7,
                width: 2,
                height: 1,
            }
        );
        assert_eq!(&rgba[0..4], &[0, 0, 255, 255]);
        assert_eq!(mcu.tft_info(), Some((16, 16, true)));
    }

    #[test]
    fn esp32c3_gdma_transfers_lldesc_to_spi2_tft() {
        use pulse_core::display::{SpiTftBinding, TftController, TftDirtyRect};

        let mut mcu = Esp32C3Mcu::new();
        let mut cfg = TftController::Gc9a01.default_config();
        cfg.width = 16;
        cfg.height = 16;
        cfg.invert_default = false;
        cfg.bgr_default = false;
        mcu.attach_tft(SpiTftBinding::new(2, Some(7), 2, None, None, cfg));

        let gpio_enable = 0x6000_4020u32;
        let gpio_out = 0x6000_4004u32;
        let spi2_base = 0x6002_4000u32;
        mcu.bus_write32(gpio_enable, (1 << 2) | (1 << 7));

        let send_cmd = |m: &mut Esp32C3Mcu, cmd: u8| {
            m.bus_write32(gpio_out, 0); // CS=0, DC=0
            m.bus_write32(spi2_base + 0x98, cmd as u32);
            m.bus_write32(spi2_base + 0x1C, 7);
            m.bus_write32(spi2_base, 1 << 24);
        };
        let send_data = |m: &mut Esp32C3Mcu, bytes: &[u8]| {
            m.bus_write32(gpio_out, 1 << 2); // CS=0, DC=1
            let mut w = 0u32;
            for (i, &b) in bytes.iter().enumerate() {
                w |= (b as u32) << (i * 8);
            }
            m.bus_write32(spi2_base + 0x98, w);
            m.bus_write32(spi2_base + 0x1C, (bytes.len() as u32) * 8 - 1);
            m.bus_write32(spi2_base, 1 << 24);
        };

        send_cmd(&mut mcu, 0x11);
        send_cmd(&mut mcu, 0x29);
        let _ = mcu.take_tft_dirty_rgba();

        send_cmd(&mut mcu, 0x2A);
        send_data(&mut mcu, &[0, 3, 0, 4]);
        send_cmd(&mut mcu, 0x2B);
        send_data(&mut mcu, &[0, 3, 0, 4]);
        send_cmd(&mut mcu, 0x2C);

        // 在 SRAM 放 4 像素纯红 (0xF800 -> 0xF8, 0x00) + 1 个 lldesc_t 描述符
        let buf_addr = 0x3FC8_1000u32;
        let pixels: [u8; 8] = [0xF8, 0x00, 0xF8, 0x00, 0xF8, 0x00, 0xF8, 0x00];
        for (i, &b) in pixels.iter().enumerate() {
            mcu.bus_write8(buf_addr + i as u32, b);
        }
        let desc_addr = 0x3FC8_0800u32;
        // word0: size=8 | length=8<<12 | eof(1<<30) | owner(1<<31)
        mcu.bus_write32(desc_addr, 8 | (8 << 12) | (1 << 30) | (1 << 31));
        mcu.bus_write32(desc_addr + 4, buf_addr);
        mcu.bus_write32(desc_addr + 8, 0);

        mcu.bus_write32(gpio_out, 1 << 2); // CS=0, DC=1
        mcu.bus_write32(0x6003_F0A0, 0); // PERI_SEL = SPI2
        mcu.bus_write32(0x6003_F080, (1 << 29) | (desc_addr & 0xF_FFFF)); // OUTLINK_START

        let (rect, rgba) = mcu.take_tft_dirty_rgba().expect("expected gdma dirty");
        assert_eq!(
            rect,
            TftDirtyRect {
                x: 3,
                y: 3,
                width: 2,
                height: 2,
            }
        );
        assert_eq!(&rgba[0..4], &[255, 0, 0, 255]);
        assert_ne!(mcu.bus_read32(0x6003_F000) & (1 << 3), 0); // OUT_EOF
    }

    #[test]
    fn esp32c3_uart1_and_rmt_ws2812_decode() {
        let mut mcu = Esp32C3Mcu::new();
        // UART1 TX
        mcu.bus_write32(0x6001_0000, b'A' as u32);
        assert!(mcu
            .periph
            .events
            .iter()
            .any(|e| e.kind == EventKind::UartTx && e.channel == 2 && e.value == b'A' as u32));

        // RMT Ch0 RAM: 编码 1 字节 0xA5 (1010_0101), bit=1 => d0=80,d1=45; bit=0 => d0=40,d1=85
        let bits = 0xA5u8;
        for i in 0..8u32 {
            let b = (bits >> (7 - i)) & 1;
            let sym = if b != 0 {
                (1u32 << 15) | 80 | (45 << 16)
            } else {
                (1u32 << 15) | 40 | (85 << 16)
            };
            mcu.bus_write32(0x6001_6800 + i * 4, sym);
        }
        mcu.bus_write32(0x6001_6800 + 32, 0); // end marker
        mcu.bus_write32(0x6001_6020, 1); // TX_START
        assert!(mcu
            .periph
            .events
            .iter()
            .any(|e| e.kind == EventKind::SpiXfer && e.channel == 3 && e.value == 0xA5));
        assert_ne!(mcu.bus_read32(0x6001_6038) & 1, 0); // CH0_TX_END
    }

    #[test]
    fn esp32c3_io_mux_base_entry_reset_boundary_bp_uart1_rx_and_c_jal() {
        use pulse_core::debug_map::{DebugMap, SourceStepMode};
        let mut mcu = Esp32C3Mcu::new();
        // IO_MUX_PIN_CTRL (0x6000_9000) must not underflow
        mcu.bus_write32(0x6000_9000, 0x1234);
        assert_eq!(mcu.bus_read32(0x6000_9000), 0x1234);

        // UART1 RX FIFO pop
        mcu.periph.uart1_rx.push_back(b'Q');
        assert_eq!(mcu.bus_read32(0x6001_0000), b'Q' as u32);
        assert_eq!(mcu.bus_read32(0x6001_0000), 0);

        // reset() preserves loaded entry PC
        let mut code = Vec::new();
        emit32(&mut code, i_type(1, 0, 0, 10, 0x13)); // ADDI a0, zero, 1 at 0x4200_0100
        emit32(&mut code, i_type(2, 0, 0, 11, 0x13)); // ADDI a1, zero, 2 at 0x4200_0104
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &code,
            base_addr: 0x4200_0100,
        })
        .unwrap();
        assert_eq!(mcu.pc(), 0x4200_0100);
        // Breakpoint hit at exact budget boundary (1 cycle)
        mcu.set_breakpoint(0x4200_0104, true);
        assert_eq!(mcu.run_cycles(1), RunStatus::BreakpointHit(0x4200_0104));
        mcu.reset();
        assert_eq!(mcu.pc(), 0x4200_0100);

        // C.JAL is recognized as a call by step_source(Over)
        let mut call_code = Vec::new();
        // 0x4200_0000: C.JAL +4 -> 0x4200_0004 (encoding: 0x2011)
        emit16(&mut call_code, 0x2011);
        // 0x4200_0002: C.NOP
        emit16(&mut call_code, 0x0001);
        // 0x4200_0004: C.ADDI a0, 7 ; C.JR ra (0x8082)
        emit16(&mut call_code, 0x051D);
        emit16(&mut call_code, 0x8082);
        mcu.set_breakpoint(0x4200_0104, false);
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &call_code,
            base_addr: 0x4200_0000,
        })
        .unwrap();
        let mut dbg = DebugMap::default();
        dbg.add_line(0x4200_0000, "main.c".to_string(), 1);
        dbg.add_line(0x4200_0002, "main.c".to_string(), 2);
        dbg.add_line(0x4200_0004, "main.c".to_string(), 10);
        mcu.step_source(&dbg, SourceStepMode::Over, 20);
        assert_eq!(mcu.pc(), 0x4200_0002);
        assert_eq!(mcu.regs.reg(10), 7);
    }

    #[test]
    fn esp32c3_reset_preserves_ext_pin_and_analog_mv() {
        let mut mcu = Esp32C3Mcu::new();
        mcu.set_pin_input(2, PinLevel::Low);
        mcu.set_pin_input(0, PinLevel::Analog(2800));
        mcu.reset();
        assert_eq!(mcu.periph.gpio_ext_in & (1 << 2), 0);
        assert_eq!(mcu.periph.analog_mv[0], 2800);
    }

    #[test]
    fn esp32c3_semihosting_magic_sequence_write0_and_exit() {
        // Semihosting magic sequence:
        //   0x01F0_1013 (slli x0, x0, 0x1f)
        //   0x0010_0073 (ebreak)
        //   0x4070_5013 (srai x0, x0, 7)
        let mut code = Vec::new();
        let emit32 = |buf: &mut Vec<u8>, ins: u32| buf.extend_from_slice(&ins.to_le_bytes());
        // First call: SYS_WRITE0 (a0=4, a1=0x3FC8_0020)
        emit32(&mut code, 0x01F0_1013);
        emit32(&mut code, 0x0010_0073);
        emit32(&mut code, 0x4070_5013);
        // Second call: SYS_EXIT (a0=0x18, a1=0x20026)
        emit32(&mut code, 0x01F0_1013);
        emit32(&mut code, 0x0010_0073);
        emit32(&mut code, 0x4070_5013);

        let mut mcu = Esp32C3Mcu::new();
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &code,
            base_addr: 0x4200_0000,
        })
        .unwrap();
        for (i, &b) in b"RV32\0".iter().enumerate() {
            mcu.write_register_or_mem(2, 0x3FC8_0020 + i as u32, b as u32);
        }
        mcu.regs.set_reg(10, 0x04); // a0 = SYS_WRITE0
        mcu.regs.set_reg(11, 0x3FC8_0020); // a1 = msg ptr
        mcu.set_semihosting(true);

        // Execute first semihost call (step through 3 instructions -> hits EBREAK on 2nd)
        mcu.step(); // slli
        mcu.step(); // ebreak -> semihost executes and jumps pc past srai
        assert_eq!(mcu.pc(), 0x4200_000C);
        assert_eq!(mcu.take_semihost_output(), b"RV32");

        // Second call: SYS_EXIT with ADP_STOPPED_APPLICATION_EXIT
        mcu.regs.set_reg(10, 0x18);
        mcu.regs.set_reg(11, 0x20026);
        assert_eq!(mcu.run_cycles(20), RunStatus::SemihostExit(0));
        assert_eq!(mcu.semihost_exit_code(), Some(0));
    }
}
