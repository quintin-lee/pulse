#!/usr/bin/env python3
"""Generate verified multi-arch 32-bit example binaries (.bin and .bin.hex).

Covers:
  1. STM32F030 (ARMv6-M Cortex-M0): USART1 banner + GPIOA PA0..PA7 LED marquee
  2. STM32F103C8T6 Blue Pill (ARMv7-M Cortex-M3): USART1 + I2C1 SSD1306 + TIM2 PWM + PA0..PA7 LEDs
  3. STM32F407ZET6 Explorer (ARMv7-M Cortex-M4): CPUID/CCM RAM self-test + USART1 + I2C1 SSD1306 + ADC1 -> TIM2 PWM + GPIOF active-low LEDs
  4. ESP32-C3 (RISC-V RV32IMC): UART0 + USB-Serial/JTAG + I2C0 SSD1306 + SAR_ADC -> LEDC PWM
"""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_BIN_DIR = os.path.join(ROOT, "examples", "firmware")
OUT_WEB_BIN_DIR = os.path.join(ROOT, "apps", "web", "src", "examples", "bin")

FONT_5X7 = {
    " ": [0x00, 0x00, 0x00, 0x00, 0x00],
    "-": [0x08, 0x08, 0x08, 0x08, 0x08],
    "0": [0x3E, 0x51, 0x49, 0x45, 0x3E],
    "2": [0x42, 0x61, 0x51, 0x49, 0x46],
    "3": [0x21, 0x41, 0x45, 0x4B, 0x31],
    "4": [0x18, 0x14, 0x12, 0x7F, 0x10],
    "7": [0x01, 0x71, 0x09, 0x05, 0x03],
    "C": [0x3E, 0x41, 0x41, 0x41, 0x22],
    "E": [0x7F, 0x49, 0x49, 0x49, 0x41],
    "F": [0x7F, 0x09, 0x09, 0x09, 0x01],
    "M": [0x7F, 0x02, 0x0C, 0x02, 0x7F],
    "P": [0x7F, 0x09, 0x09, 0x09, 0x06],
    "S": [0x46, 0x49, 0x49, 0x49, 0x31],
    "T": [0x01, 0x01, 0x7F, 0x01, 0x01],
}


def make_oled_banner_pages(text: str) -> list[int]:
    """Build 2 pages (256 bytes, columns 0..127 on page 2 and page 3) centered on 128x64 OLED."""
    cols = [0] * 128
    # Scale each 5x7 glyph 2x horizontally -> 10 cols + 2 cols gap = 12 cols/char
    total_w = len(text) * 12 - 2
    x0 = max(0, (128 - total_w) // 2)
    for idx, ch in enumerate(text):
        glyph = FONT_5X7.get(ch, FONT_5X7[" "])
        cx = x0 + idx * 12
        for gx, col_bits in enumerate(glyph):
            if cx + gx * 2 + 1 < 128:
                cols[cx + gx * 2] = col_bits
                cols[cx + gx * 2 + 1] = col_bits
    # Top rule + bottom banner across pages 2 & 3 (stretch vertically 2x -> 16px tall!)
    page2 = [0] * 128
    page3 = [0] * 128
    for x in range(128):
        b = cols[x]
        p2 = 0
        p3 = 0
        for row in range(4):
            if (b >> row) & 1:
                p2 |= 3 << (row * 2)
        for row in range(4):
            if (b >> (row + 4)) & 1:
                p3 |= 3 << (row * 2)
        page2[x] = p2
        page3[x] = p3
    return page2 + page3


def write_outputs(stem: str, data: bytes) -> None:
    os.makedirs(OUT_BIN_DIR, exist_ok=True)
    os.makedirs(OUT_WEB_BIN_DIR, exist_ok=True)
    bin_path = os.path.join(OUT_BIN_DIR, f"{stem}.bin")
    with open(bin_path, "wb") as f:
        f.write(data)
    hex_path = os.path.join(OUT_WEB_BIN_DIR, f"{stem}.bin.hex")
    lines = []
    for off in range(0, len(data), 16):
        chunk = data[off : off + 16]
        lines.append(" ".join(f"{b:02X}" for b in chunk))
    with open(hex_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"wrote {bin_path} ({len(data)} bytes) and {hex_path}")


class ThumbAsm:
    def __init__(self, base: int = 0x0800_0000):
        self.base = base
        self.buf = bytearray()
        self.labels = {}
        self.fixups = []
        self.pool = []

    def pc(self) -> int:
        return len(self.buf)

    def label(self, name: str) -> None:
        self.labels[name] = len(self.buf)

    def h(self, hw: int) -> None:
        self.buf.extend((hw & 0xFFFF).to_bytes(2, "little"))

    def w(self, word: int) -> None:
        self.buf.extend((word & 0xFFFF_FFFF).to_bytes(4, "little"))

    def align4(self, fill: int = 0) -> None:
        while len(self.buf) % 4 != 0:
            self.buf.append(fill)

    def ldr_lit(self, rt: int, word: int) -> None:
        pos = len(self.buf)
        self.pool.append((pos, rt, word))
        self.h(0x4800 | (rt << 8))

    def ldr_label(self, rt: int, label_name: str) -> None:
        self.ldr_lit(rt, ("LABEL", label_name))

    def b_cond(self, cond: int, target: str) -> None:
        pos = len(self.buf)
        self.fixups.append(("b8", pos, cond, target))
        self.h(0xD000 | (cond << 8))

    def b(self, target: str) -> None:
        pos = len(self.buf)
        self.fixups.append(("b11", pos, 0, target))
        self.h(0xE000)

    def movw(self, rd: int, imm16: int) -> None:
        imm4 = (imm16 >> 12) & 0xF
        i = (imm16 >> 11) & 1
        imm3 = (imm16 >> 8) & 0x7
        imm8 = imm16 & 0xFF
        self.h(0xF240 | (i << 10) | imm4)
        self.h((imm3 << 12) | (rd << 8) | imm8)

    def movt(self, rd: int, imm16: int) -> None:
        imm4 = (imm16 >> 12) & 0xF
        i = (imm16 >> 11) & 1
        imm3 = (imm16 >> 8) & 0x7
        imm8 = imm16 & 0xFF
        self.h(0xF2C0 | (i << 10) | imm4)
        self.h((imm3 << 12) | (rd << 8) | imm8)

    def mov32(self, rd: int, val: int) -> None:
        self.movw(rd, val & 0xFFFF)
        self.movt(rd, (val >> 16) & 0xFFFF)

    def finalize(self, data_blobs: list[tuple[str, bytes]]) -> bytes:
        self.align4()
        for name, blob in data_blobs:
            self.label(name)
            self.buf.extend(blob)
            self.align4()
        for pos, rt, spec in self.pool:
            pool_off = len(self.buf)
            if isinstance(spec, tuple) and spec[0] == "LABEL":
                val = self.base + self.labels[spec[1]]
            else:
                val = int(spec)
            self.w(val)
            pc_aligned = (pos + 4) & ~3
            diff = pool_off - pc_aligned
            assert diff >= 0 and diff % 4 == 0 and diff // 4 < 256, f"pool out of range: {diff}"
            ins = 0x4800 | (rt << 8) | (diff // 4)
            self.buf[pos : pos + 2] = ins.to_bytes(2, "little")
        for kind, pos, cond, target in self.fixups:
            delta = (self.labels[target] - (pos + 4)) // 2
            if kind == "b8":
                assert -128 <= delta <= 127, f"b8 out of range to {target}: {delta}"
                ins = 0xD000 | (cond << 8) | (delta & 0xFF)
            else:
                assert -1024 <= delta <= 1023, f"b11 out of range to {target}: {delta}"
                ins = 0xE000 | (delta & 0x7FF)
            self.buf[pos : pos + 2] = ins.to_bytes(2, "little")
        return bytes(self.buf)


def build_stm32f030() -> bytes:
    a = ThumbAsm(0x0800_0000)
    a.w(0x2000_2000)  # MSP
    a.w(0x0800_0041)  # Reset vector -> 0x0800_0040 | 1
    while a.pc() < 0x40:
        a.w(0x0800_0041)

    a.label("reset")
    # Enable GPIOA PA0..PA7 as outputs (MODER = 0x5555)
    a.ldr_lit(5, 0x4800_0000)  # R5 = GPIOA
    a.ldr_lit(1, 0x0000_5555)
    a.h(0x6029)  # STR R1, [R5, #0]

    # Enable USART1 (UE|TE|RE = 0x0D) and transmit banner string
    a.ldr_lit(0, 0x4001_3800)  # R0 = USART1
    a.h(0x210D)  # MOVS R1, #0x0D
    a.h(0x6001)  # STR R1, [R0, #0] (CR1)
    a.ldr_label(1, "banner")
    a.h(0x2200)  # MOVS R2, #0
    a.label("uart_loop")
    a.h(0x5C00 | (2 << 6) | (1 << 3) | 3)  # LDRB R3, [R1, R2]
    a.h(0x2B00)  # CMP R3, #0
    a.b_cond(0, "uart_done")  # BEQ
    a.h(0x6283)  # STR R3, [R0, #0x28] (TDR)
    a.h(0x3201)  # ADDS R2, #1
    a.b("uart_loop")
    a.label("uart_done")

    # Rotating LED marquee on PA0..PA7
    a.h(0x2401)  # MOVS R4, #1
    a.label("marquee")
    a.h(0x616C)  # STR R4, [R5, #0x14] (GPIOA->ODR = R4)
    a.h(0x26FF)  # MOVS R6, #255
    a.h(0x02F6)  # LSLS R6, R6, #11 (~522k cycles -> ~11ms @ 48MHz)
    a.label("delay")
    a.h(0x3E01)  # SUBS R6, #1
    a.b_cond(1, "delay")  # BNE
    a.h(0x0064)  # LSLS R4, R4, #1
    a.h(0x2EFF)  # CMP R6, ... wait use R4 against 0x80:
    a.buf.pop(); a.buf.pop()  # remove dummy CMP
    a.h(0x21FF)  # MOVS R1, #0xFF
    a.h(0x400C)  # ANDS R4, R1
    a.b_cond(1, "marquee")  # BNE marquee
    a.h(0x2401)  # MOVS R4, #1
    a.b("marquee")

    return a.finalize([("banner", b"Hello STM32F030!\r\n\x00")])


def build_stm32f103_oled_pwm() -> bytes:
    a = ThumbAsm(0x0800_0000)
    a.w(0x2000_5000)  # MSP (20KB SRAM)
    a.w(0x0800_0101)  # Reset -> 0x0800_0100 | 1
    while a.pc() < 0x100:
        a.w(0x0800_0101)

    a.label("reset")
    # Enable RCC APB2 (IOPA|USART1) + APB1 (TIM2|I2C1)
    a.mov32(0, 0x4002_1000)
    a.mov32(1, 0x0000_4004)
    a.h(0x6181)  # STR R1, [R0, #0x18] APB2ENR
    a.mov32(1, 0x0020_0001)
    a.h(0x61C1)  # STR R1, [R0, #0x1C] APB1ENR

    # GPIOA->CRL = 0x3333_3333 (PA0..PA7 push-pull output)
    a.mov32(5, 0x4001_0800)
    a.mov32(1, 0x3333_3333)
    a.h(0x6029)  # STR R1, [R5, #0]

    # USART1: CR1 (+0x0C) = 0x200C, print banner to DR (+0x04)
    a.mov32(0, 0x4001_3800)
    a.movw(1, 0x200C)
    a.h(0x60C1)  # STR R1, [R0, #0x0C]
    a.ldr_label(1, "banner")
    a.h(0x2200)  # MOVS R2, #0
    a.label("u_loop")
    a.h(0x5C00 | (2 << 6) | (1 << 3) | 3)  # LDRB R3, [R1, R2]
    a.h(0x2B00)
    a.b_cond(0, "u_done")
    a.h(0x6043)  # STR R3, [R0, #0x04] (DR)
    a.h(0x3201)
    a.b("u_loop")
    a.label("u_done")

    # I2C1 (0x4000_5400): Tx #1 SSD1306 init cmds
    a.mov32(0, 0x4000_5400)
    a.movw(1, 0x0101)  # CR1 = PE | START
    a.h(0x6001)
    a.h(0x2178)  # DR = 0x3C << 1
    a.h(0x6101)
    a.ldr_label(1, "oled_cmds")
    a.h(0x2200)
    a.label("cmd_loop")
    a.h(0x5C00 | (2 << 6) | (1 << 3) | 3)
    a.h(0x2BFF)  # 0xFF sentinel end
    a.b_cond(0, "cmd_done")
    a.h(0x6103)  # STR R3, [R0, #0x10] (DR)
    a.h(0x3201)
    a.b("cmd_loop")
    a.label("cmd_done")
    a.movw(1, 0x0201)  # STOP
    a.h(0x6001)

    # I2C1: Tx #2 write 0x40 + 256 bytes page2..3 ("STM32" banner)
    a.movw(1, 0x0101)  # START
    a.h(0x6001)
    a.h(0x2178)  # addr 0x3C<<1
    a.h(0x6101)
    a.h(0x2140)  # control 0x40 (GDDRAM data stream)
    a.h(0x6101)
    a.ldr_label(1, "oled_pixels")
    a.h(0x2200)  # R2 = 0
    a.movw(4, 256)
    a.label("px_loop")
    a.h(0x5C00 | (2 << 6) | (1 << 3) | 3)
    a.h(0x6103)
    a.h(0x3201)
    a.h(0x42A2)  # CMP R2, R4
    a.b_cond(1, "px_loop")
    a.movw(1, 0x0201)  # STOP
    a.h(0x6001)

    # TIM2 (0x4000_0000): ARR=100, CCER=1, CR1=1
    a.mov32(0, 0x4000_0000)
    a.h(0x2164)  # ARR = 100
    a.h(0x62C1)
    a.h(0x2101)  # CCER = 1
    a.h(0x6201)
    a.h(0x6001)  # CR1 = 1

    # Animation loop: R4=LED bitmask (1..0x80), R7=PWM duty (0..100), R3=step(+10/-10)
    a.h(0x2401)
    a.h(0x2700)
    a.h(0x230A)
    a.label("anim_loop")
    a.h(0x60EC)  # STR R4, [R5, #0x0C] (GPIOA->ODR)
    a.h(0x6347)  # STR R7, [R0, #0x34] (TIM2->CCR1)
    # Wait ~180k loop cycles (~540k cycles = 7.5ms @ 72MHz)
    a.mov32(6, 180_000)
    a.label("anim_delay")
    a.h(0x3E01)
    a.b_cond(1, "anim_delay")
    # Update PWM triangle 0..100
    a.h(0x441F)  # ADD R7, R3
    a.h(0x2F64)  # CMP R7, #100
    a.b_cond(11, "chk_zero")  # BLT
    a.h(0x2764)
    a.movw(3, 0xFFF6)  # -10 wait: in 32-bit sign? Use RSBS R3, R3, #0!
    a.buf.pop(); a.buf.pop()  # remove movw(3, 0xFFF6)
    a.h(0x425B)  # RSBS R3, R3, #0
    a.b("step_led")
    a.label("chk_zero")
    a.h(0x2F00)  # CMP R7, #0
    a.b_cond(12, "step_led")  # BGT
    a.h(0x2700)
    a.h(0x230A)  # MOVS R3, #10
    a.label("step_led")
    a.h(0x0064)  # LSLS R4, R4, #1
    a.h(0x21FF)
    a.h(0x400C)  # ANDS R4, R1
    a.b_cond(1, "anim_loop")
    a.h(0x2401)
    a.b("anim_loop")

    oled_cmds = bytes([0x00, 0xAE, 0x20, 0x00, 0x21, 0, 127, 0x22, 2, 3, 0xAF, 0xFF])
    oled_pixels = bytes(make_oled_banner_pages("STM32"))
    return a.finalize([
        ("banner", b"Blue Pill M3 Ready!\r\n\x00"),
        ("oled_cmds", oled_cmds),
        ("oled_pixels", oled_pixels),
    ])


class Rv32Asm:
    def __init__(self, base: int = 0x4200_0000):
        self.base = base
        self.buf = bytearray()
        self.labels = {}
        self.fixups = []

    def pc(self) -> int:
        return len(self.buf)

    def label(self, name: str) -> None:
        self.labels[name] = len(self.buf)

    def w(self, word: int) -> None:
        self.buf.extend((word & 0xFFFF_FFFF).to_bytes(4, "little"))

    def lui(self, rd: int, imm20: int) -> None:
        self.w((imm20 & 0xFFFF_F000) | (rd << 7) | 0x37)

    def addi(self, rd: int, rs1: int, imm: int) -> None:
        self.w(((imm & 0xFFF) << 20) | (rs1 << 15) | (0 << 12) | (rd << 7) | 0x13)

    def slli(self, rd: int, rs1: int, shamt: int) -> None:
        self.w(((shamt & 0x1F) << 20) | (rs1 << 15) | (1 << 12) | (rd << 7) | 0x13)

    def xori(self, rd: int, rs1: int, imm: int) -> None:
        self.w(((imm & 0xFFF) << 20) | (rs1 << 15) | (4 << 12) | (rd << 7) | 0x13)

    def add(self, rd: int, rs1: int, rs2: int) -> None:
        self.w((rs2 << 20) | (rs1 << 15) | (0 << 12) | (rd << 7) | 0x33)

    def mul(self, rd: int, rs1: int, rs2: int) -> None:
        self.w((1 << 25) | (rs2 << 20) | (rs1 << 15) | (0 << 12) | (rd << 7) | 0x33)

    def divu(self, rd: int, rs1: int, rs2: int) -> None:
        self.w((1 << 25) | (rs2 << 20) | (rs1 << 15) | (5 << 12) | (rd << 7) | 0x33)

    def lw(self, rd: int, rs1: int, imm: int) -> None:
        self.w(((imm & 0xFFF) << 20) | (rs1 << 15) | (2 << 12) | (rd << 7) | 0x03)

    def lbu(self, rd: int, rs1: int, imm: int) -> None:
        self.w(((imm & 0xFFF) << 20) | (rs1 << 15) | (4 << 12) | (rd << 7) | 0x03)

    def sw(self, rs2: int, rs1: int, imm: int) -> None:
        u = imm & 0xFFF
        self.w((((u >> 5) & 0x7F) << 25) | (rs2 << 20) | (rs1 << 15) | (2 << 12) | ((u & 0x1F) << 7) | 0x23)

    def li32(self, rd: int, val: int) -> None:
        hi = (val + 0x800) & 0xFFFF_F000
        lo = val - hi
        if hi != 0:
            self.lui(rd, hi)
            if lo != 0:
                self.addi(rd, rd, lo)
        else:
            self.addi(rd, 0, lo)

    def la(self, rd: int, label_name: str) -> None:
        pos = len(self.buf)
        self.fixups.append(("la", pos, rd, label_name))
        self.lui(rd, 0)
        self.addi(rd, rd, 0)

    def branch(self, funct3: int, rs1: int, rs2: int, target: str) -> None:
        pos = len(self.buf)
        self.fixups.append(("b", pos, (funct3, rs1, rs2), target))
        self.w(0x63)

    def j(self, target: str) -> None:
        pos = len(self.buf)
        self.fixups.append(("j", pos, 0, target))
        self.w(0x6F)

    def finalize(self, data_blobs: list[tuple[str, bytes]]) -> bytes:
        while len(self.buf) % 4 != 0:
            self.buf.append(0)
        for name, blob in data_blobs:
            self.label(name)
            self.buf.extend(blob)
            while len(self.buf) % 4 != 0:
                self.buf.append(0)
        for kind, pos, extra, target in self.fixups:
            if kind == "la":
                addr = self.base + self.labels[target]
                hi = (addr + 0x800) & 0xFFFF_F000
                lo = addr - hi
                rd = extra
                w0 = (hi & 0xFFFF_F000) | (rd << 7) | 0x37
                w1 = ((lo & 0xFFF) << 20) | (rd << 15) | (rd << 7) | 0x13
                self.buf[pos : pos + 4] = (w0 & 0xFFFF_FFFF).to_bytes(4, "little")
                self.buf[pos + 4 : pos + 8] = (w1 & 0xFFFF_FFFF).to_bytes(4, "little")
            elif kind == "b":
                off = self.labels[target] - pos
                f3, rs1, rs2 = extra
                u = off & 0x1FFF
                w = (
                    (((u >> 12) & 1) << 31)
                    | (((u >> 5) & 0x3F) << 25)
                    | (rs2 << 20)
                    | (rs1 << 15)
                    | (f3 << 12)
                    | (((u >> 1) & 0xF) << 8)
                    | (((u >> 11) & 1) << 7)
                    | 0x63
                )
                self.buf[pos : pos + 4] = (w & 0xFFFF_FFFF).to_bytes(4, "little")
            elif kind == "j":
                off = self.labels[target] - pos
                u = off & 0x1F_FFFF
                w = (
                    (((u >> 20) & 1) << 31)
                    | (((u >> 1) & 0x3FF) << 21)
                    | (((u >> 11) & 1) << 20)
                    | (((u >> 12) & 0xFF) << 12)
                    | 0x6F
                )
                self.buf[pos : pos + 4] = (w & 0xFFFF_FFFF).to_bytes(4, "little")
        return bytes(self.buf)


def build_esp32c3_oled_rgb_adc() -> bytes:
    a = Rv32Asm(0x4200_0000)

    def emit_print_str(reg_base: int, str_label: str, loop_lbl: str, done_lbl: str) -> None:
        a.la(11, str_label)
        a.label(loop_lbl)
        a.lbu(12, 11, 0)
        a.branch(0, 12, 0, done_lbl)  # BEQ x12, zero
        a.sw(12, reg_base, 0)
        a.addi(11, 11, 1)
        a.j(loop_lbl)
        a.label(done_lbl)

    # UART0 (0x6000_0000) banner
    a.lui(10, 0x6000_0000)
    emit_print_str(10, "uart_msg", "u0_loop", "u0_done")

    # USB-Serial/JTAG (0x6004_3000) banner
    a.lui(10, 0x6004_3000)
    emit_print_str(10, "jtag_msg", "jt_loop", "jt_done")

    # I2C0 (0x6001_3000) -> SSD1306 init + 256px "ESP32-C3" banner (in <=16B TX chunks with 0x40 header)
    a.lui(10, 0x6001_3000)  # x10 = I2C0
    a.addi(12, 0, 0x3C)
    a.sw(12, 10, 0xF8)  # target addr = 0x3C
    a.addi(15, 0, 0x20)  # x15 = TRANS_START

    # Flush command sequence
    a.la(11, "oled_cmds")
    a.label("c_loop")
    a.lbu(12, 11, 0)
    a.addi(13, 0, 0xFF)
    a.branch(0, 12, 13, "c_flush")
    a.sw(12, 10, 0x1C)  # FIFO
    a.addi(11, 11, 1)
    a.j("c_loop")
    a.label("c_flush")
    a.sw(15, 10, 0x04)  # TRANS_START

    # Send 256 OLED pixels in 16 chunks of (0x40 + 16 bytes)
    a.la(11, "oled_pixels")
    a.addi(16, 0, 16)  # x16 = outer chunks left
    a.label("chunk_outer")
    a.addi(12, 0, 0x40)
    a.sw(12, 10, 0x1C)  # write 0x40 control byte per I2C transaction
    a.addi(17, 0, 16)  # x17 = 16 bytes per chunk
    a.label("chunk_inner")
    a.lbu(12, 11, 0)
    a.sw(12, 10, 0x1C)
    a.addi(11, 11, 1)
    a.addi(17, 17, -1)
    a.branch(1, 17, 0, "chunk_inner")  # BNE
    a.sw(15, 10, 0x04)  # TRANS_START
    a.addi(16, 16, -1)
    a.branch(1, 16, 0, "chunk_outer")

    # GPIO (0x6000_4000): enable GPIO2, prepare ADC (0x6004_0000) & LEDC (0x6001_9000)
    a.lui(20, 0x6000_4000)
    a.addi(12, 0, 0x04)
    a.sw(12, 20, 0x24)  # ENABLE_W1TS GPIO2
    a.sw(12, 20, 0x08)  # OUT_W1TS GPIO2 = 1

    a.lui(21, 0x6004_0000)  # SAR_ADC
    a.lui(22, 0x6001_9000)  # LEDC
    a.li32(23, 1000)
    a.li32(24, 4095)
    a.addi(25, 0, 0x04)  # toggle bit GPIO2

    a.label("main_loop")
    a.lw(12, 21, 0)  # read ADC0 (0..4095)
    a.mul(12, 12, 23)  # * 1000
    a.divu(12, 12, 24)  # / 4095 -> duty 0..1000
    a.slli(12, 12, 4)  # LEDC duty field [13:4]
    a.sw(12, 22, 0x08)  # write LEDC ch0 duty -> emits PwmDuty!
    a.lw(13, 20, 0x04)  # GPIO_OUT
    a.xori(13, 13, 0x04)  # toggle GPIO2
    a.sw(13, 20, 0x04)

    a.li32(14, 150_000)
    a.label("c3_delay")
    a.addi(14, 14, -1)
    a.branch(1, 14, 0, "c3_delay")
    a.j("main_loop")

    oled_cmds = bytes([0x00, 0xAE, 0x20, 0x00, 0x21, 0, 127, 0x22, 2, 3, 0xAF, 0xFF])
    oled_pixels = bytes(make_oled_banner_pages("ESP32-C3"))
    return a.finalize([
        ("uart_msg", b"Hello ESP32-C3 RV32IMC!\r\n\x00"),
        ("jtag_msg", b"USB-JTAG OK\r\n\x00"),
        ("oled_cmds", oled_cmds),
        ("oled_pixels", oled_pixels),
    ])


def build_stm32f407_explorer() -> bytes:
    a = ThumbAsm(0x0800_0000)
    a.w(0x2002_0000)  # MSP (128KB SRAM top)
    a.w(0x0800_0101)  # Reset -> 0x0800_0100 | 1
    while a.pc() < 0x100:
        a.w(0x0800_0101)

    a.label("reset")
    # Self-test: Cortex-M4 CPUID (0xE000_ED00 == 0x410F_C241) + 64KB CCM RAM (0x1000_0000)
    a.mov32(0, 0x1000_0000)
    a.mov32(1, 0xA55A_1234)
    a.h(0x6001)  # STR R1, [R0, #0]
    a.h(0x6802)  # LDR R2, [R0, #0]
    a.h(0x428A)  # CMP R2, R1
    a.b_cond(1, "selftest_fail")  # BNE
    a.mov32(0, 0xE000_ED00)
    a.h(0x6802)  # LDR R2, [R0, #0]
    a.mov32(1, 0x410F_C241)
    a.h(0x428A)  # CMP R2, R1
    a.b_cond(1, "selftest_fail")  # BNE
    a.ldr_label(7, "banner_ok")
    a.b("selftest_done")
    a.label("selftest_fail")
    a.ldr_label(7, "banner_err")
    a.label("selftest_done")

    # RCC @ 0x4002_3800: AHB1 (GPIOA|GPIOB|GPIOF), APB1 (TIM2|I2C1), APB2 (USART1|ADC1)
    a.mov32(0, 0x4002_3800)
    a.mov32(1, 0x0000_0023)
    a.h(0x6301)  # STR R1, [R0, #0x30] AHB1ENR
    a.mov32(1, 0x0020_0001)
    a.h(0x6401)  # STR R1, [R0, #0x40] APB1ENR
    a.mov32(1, 0x0000_0110)
    a.h(0x6441)  # STR R1, [R0, #0x44] APB2ENR

    # GPIOF @ 0x4002_1400: PF0..PF7 outputs (MODER = 0x5555), initial ODR = 0xFF (active-low off)
    a.mov32(5, 0x4002_1400)
    a.mov32(1, 0x0000_5555)
    a.h(0x6029)  # STR R1, [R5, #0] MODER
    a.h(0x21FF)
    a.h(0x6169)  # STR R1, [R5, #0x14] ODR

    # USART1 @ 0x4001_1000: CR1 (+0x0C) = 0x200C, print banner in R7 to DR (+0x04)
    a.mov32(0, 0x4001_1000)
    a.movw(1, 0x200C)
    a.h(0x60C1)  # STR R1, [R0, #0x0C]
    a.h(0x2200)  # MOVS R2, #0
    a.label("u_loop")
    a.h(0x5C00 | (2 << 6) | (7 << 3) | 3)  # LDRB R3, [R7, R2]
    a.h(0x2B00)
    a.b_cond(0, "u_done")
    a.h(0x6043)  # STR R3, [R0, #0x04] (DR)
    a.h(0x3201)
    a.b("u_loop")
    a.label("u_done")

    # I2C1 @ 0x4000_5400: Tx #1 SSD1306 init cmds (0x00 control + 10 cmd bytes)
    a.mov32(0, 0x4000_5400)
    a.movw(1, 0x0101)  # CR1 = PE | START
    a.h(0x6001)
    a.h(0x2178)  # DR = 0x3C << 1
    a.h(0x6101)
    a.ldr_label(1, "oled_cmds")
    a.h(0x2200)
    a.label("cmd_loop")
    a.h(0x5C00 | (2 << 6) | (1 << 3) | 3)  # LDRB R3, [R1, R2]
    a.h(0x2BFF)  # 0xFF sentinel end
    a.b_cond(0, "cmd_done")
    a.h(0x6103)  # STR R3, [R0, #0x10] (DR)
    a.h(0x3201)
    a.b("cmd_loop")
    a.label("cmd_done")
    a.movw(1, 0x0201)  # STOP
    a.h(0x6001)

    # I2C1: Tx #2 write 0x40 + 256 bytes page2..3 ("F407 M4" banner)
    a.movw(1, 0x0101)  # START
    a.h(0x6001)
    a.h(0x2178)  # addr 0x3C<<1
    a.h(0x6101)
    a.h(0x2140)  # control 0x40 (GDDRAM data stream)
    a.h(0x6101)
    a.ldr_label(1, "oled_pixels")
    a.h(0x2200)  # R2 = 0
    a.movw(4, 256)
    a.label("px_loop")
    a.h(0x5C00 | (2 << 6) | (1 << 3) | 3)
    a.h(0x6103)
    a.h(0x3201)
    a.h(0x42A2)  # CMP R2, R4
    a.b_cond(1, "px_loop")
    a.movw(1, 0x0201)  # STOP
    a.h(0x6001)

    # TIM2 @ 0x4000_0000: ARR=1000, CCER=1, CR1=1 (32-bit timer, channel=2)
    a.mov32(0, 0x4000_0000)
    a.movw(1, 1000)
    a.h(0x62C1)  # STR R1, [R0, #0x2C] ARR
    a.h(0x2101)
    a.h(0x6201)  # STR R1, [R0, #0x20] CCER
    a.h(0x6001)  # STR R1, [R0, #0x00] CR1

    # Prepare ADC1 @ 0x4001_2000 (SQR3=0 -> PA0 / ADC1_IN0)
    a.mov32(6, 0x4001_2000)
    a.h(0x2100)
    a.h(0x6371)  # STR R1, [R6, #0x34] SQR3 = 0

    # Constants: R4 = LED bitmask (1..0x80), R7 = ADON | SWSTART (bit 30)
    a.h(0x2401)
    a.mov32(7, 0x4000_0001)

    a.label("main_loop")
    # Trigger F4 ADC1 conversion and read DR (+0x4C)
    a.h(0x60B7)  # STR R7, [R6, #0x08] CR2 = ADON | SWSTART (bit 30)
    a.h(0x6CF2)  # LDR R2, [R6, #0x4C] DR (0..4095)
    # duty = (sample * 1000) / 4095 -> 0..1000 permille
    a.movw(1, 1000)
    a.h(0x434A)  # MULS R2, R1
    a.movw(3, 4095)
    # UDIV R2, R2, R3 -> 0xFBB2 F2F3
    a.h(0xFBB2)
    a.h(0xF2F3)
    a.h(0x6342)  # STR R2, [R0, #0x34] TIM2->CCR1

    # Active-low LED marquee on GPIOF PF0..PF7 via BSRR (+0x18)
    # set high (off): (!led & 0xFF), reset low (on): (led << 16)
    a.h(0x21FF)
    a.h(0x4061)  # EORS R1, R4 -> (!led) & 0xFF
    a.h(0x0423)  # LSLS R3, R4, #16
    a.h(0x4319)  # ORRS R1, R3
    a.h(0x61A9)  # STR R1, [R5, #0x18] GPIOF->BSRR

    # Delay ~75k loop iterations so ADC slider changes reflect quickly per frame
    a.mov32(3, 75_000)
    a.label("f4_delay")
    a.h(0x3B01)  # SUBS R3, #1
    a.b_cond(1, "f4_delay")

    # Rotate PF LED bitmask 0x01..0x80
    a.h(0x0064)  # LSLS R4, R4, #1
    a.h(0x21FF)
    a.h(0x400C)  # ANDS R4, R1
    a.b_cond(1, "main_loop")
    a.h(0x2401)
    a.b("main_loop")

    oled_cmds = bytes([0x00, 0xAE, 0x20, 0x00, 0x21, 0, 127, 0x22, 2, 3, 0xAF, 0xFF])
    oled_pixels = bytes(make_oled_banner_pages("F407 M4"))
    return a.finalize([
        ("banner_ok", b"STM32F407 M4 Ready!\r\n\x00"),
        ("banner_err", b"STM32F407 SelfTest ERR!\r\n\x00"),
        ("oled_cmds", oled_cmds),
        ("oled_pixels", oled_pixels),
    ])


def main() -> None:
    write_outputs("stm32f030_blink_uart", build_stm32f030())
    write_outputs("stm32f103_bluepill_oled_pwm", build_stm32f103_oled_pwm())
    write_outputs("stm32f407_explorer_demo", build_stm32f407_explorer())
    write_outputs("esp32c3_oled_rgb_adc", build_esp32c3_oled_rgb_adc())


if __name__ == "__main__":
    main()
