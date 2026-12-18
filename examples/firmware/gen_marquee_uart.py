#!/usr/bin/env python3
"""生成 examples/firmware/marquee_uart.hex（无需 sdcc 的手工汇编示例固件）。

功能：
  1. Timer1 Mode2 9600bps（11.0592MHz）串口输出 "Hello, Pulse51!\r\n"（MOVC A,@A+DPTR 查表）
  2. P1 流水灯（RL A，低电平点亮），每步约 108ms
  3. 按住 P3.2（拉低）时流水灯暂停（JNB P3.2 读引脚）
"""
import os

MSG = b"Hello, Pulse51!\r\n\x00"

code = bytearray(0x100)
labels = {}
fixups = []  # (pos, label, kind)
pc = 0


def emit(*bs):
    global pc
    for b in bs:
        code[pc] = b
        pc += 1


def label(name):
    labels[name] = pc


def rel(name):
    fixups.append((pc, name, "rel"))
    emit(0)


def abs16(name):
    fixups.append((pc, name, "abs16"))
    emit(0, 0)


# 0000: LJMP main
emit(0x02); abs16("main")
pc = 0x30
label("main")
emit(0x75, 0x89, 0x20)      # MOV TMOD,#20h   Timer1 Mode2
emit(0x75, 0x8D, 0xFD)      # MOV TH1,#FDh    9600bps @11.0592MHz
emit(0x75, 0x8B, 0xFD)      # MOV TL1,#FDh
emit(0x75, 0x98, 0x50)      # MOV SCON,#50h   Mode1 + REN
emit(0xD2, 0x8E)            # SETB TR1
emit(0x90); abs16("msg")    # MOV DPTR,#msg
label("send")
emit(0xE4)                  # CLR A
emit(0x93)                  # MOVC A,@A+DPTR
emit(0x60); rel("done")     # JZ done
emit(0xF5, 0x99)            # MOV SBUF,A
label("wait")
emit(0x30, 0x99); rel("wait")  # JNB TI,wait
emit(0xC2, 0x99)            # CLR TI
emit(0xA3)                  # INC DPTR
emit(0x80); rel("send")     # SJMP send
label("done")
emit(0x74, 0xFE)            # MOV A,#FEh
label("loop")
emit(0xF5, 0x90)            # MOV P1,A
emit(0x30, 0xB2); rel("skip")  # JNB P3.2,skip  （按键按下则不移位）
emit(0x23)                  # RL A
label("skip")
emit(0x7F, 200)             # MOV R7,#200
label("d1")
emit(0x7E, 250)             # MOV R6,#250
label("d2")
emit(0xDE); rel("d2")       # DJNZ R6,d2
emit(0xDF); rel("d1")       # DJNZ R7,d1
emit(0x80); rel("loop")     # SJMP loop
label("msg")
emit(*MSG)
end = pc

for pos, name, kind in fixups:
    target = labels[name]
    if kind == "rel":
        off = target - (pos + 1)
        assert -128 <= off <= 127, name
        code[pos] = off & 0xFF
    else:
        code[pos] = target >> 8
        code[pos + 1] = target & 0xFF


def hex_records(data, start, end):
    lines = []
    for addr in range(start, end, 16):
        chunk = data[addr:min(addr + 16, end)]
        rec = bytes([len(chunk), addr >> 8, addr & 0xFF, 0]) + chunk
        csum = (-sum(rec)) & 0xFF
        lines.append(":" + rec.hex().upper() + f"{csum:02X}")
    return lines


lines = hex_records(code, 0x0000, 0x0003) + hex_records(code, 0x0030, end) + [":00000001FF"]
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "marquee_uart.hex")
with open(out, "w") as f:
    f.write("\n".join(lines) + "\n")
print(f"wrote {out} ({3 + end - 0x30} bytes)")
