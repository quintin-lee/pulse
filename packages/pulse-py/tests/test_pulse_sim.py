from pathlib import Path
import struct

from pulse_sim import Simulator

REPO_ROOT = Path(__file__).resolve().parents[3]


def test_8051_marquee_uart_tx():
    with Simulator("stc89c52rc") as sim:
        sim.load_file(REPO_ROOT / "examples/firmware/marquee_uart.hex")
        sim.run_cycles(200_000)
        assert sim.total_cycles > 0
        tx = sim.take_uart_tx()
        assert len(tx) > 0


def test_stm32f030_execution_and_mem_read():
    with Simulator("stm32f030") as sim:
        sim.load_file(REPO_ROOT / "examples/firmware/stm32f030_blink_uart.bin")
        status = sim.run_cycles(50_000)
        assert status in (0, 3)
        assert sim.total_cycles > 0
        assert len(sim.read_mem(0x0800_0000, 4, space=2)) == 4


def test_esp32c3_execution():
    with Simulator("esp32-c3") as sim:
        sim.load_file(REPO_ROOT / "examples/firmware/esp32c3_oled_rgb_adc.bin")
        sim.run_cycles(50_000)
        assert sim.total_cycles > 0


def test_stm32f103_semihosting_and_declarative_plugins():
    bin_data = bytearray(b"\xff" * 0x130)
    struct.pack_into("<I", bin_data, 0, 0x2000_2000)
    struct.pack_into("<I", bin_data, 4, 0x0800_0101)
    struct.pack_into("<HHHHHH", bin_data, 0x100, 0x4903, 0x2004, 0xBEAB, 0x4903, 0x2018, 0xBEAB)
    struct.pack_into("<II", bin_data, 0x110, 0x0800_0118, 0x20026)
    msg = b"PYTEST_OK\x00"
    bin_data[0x118 : 0x118 + len(msg)] = msg

    with Simulator("stm32f103c8t6") as sim:
        sim.load_declarative_plugin(
            {"kind": "spi", "name": "w25q", "channel": 1, "mode": "flash", "jedec": ["0xEF", "0x40", "0x18"]}
        )
        sim.load_declarative_plugin(
            {"kind": "uart", "name": "at", "channel": 1, "responses": {"AT": "OK\r\n"}}
        )
        sim.load_bytes("bin", bin_data, base_addr=0x0800_0000)
        sim.set_semihosting(True)
        status = sim.run_cycles(100)
        assert status == 4
        assert sim.semihost_exit_code == 0
        assert sim.take_semihost_output() == b"PYTEST_OK"
