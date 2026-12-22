"""Python SIL testing SDK wrapping Pulse's zero-dependency `pulse-ffi` shared library."""

from __future__ import annotations

import ctypes
import json
import os
import sys
from pathlib import Path
from typing import Any, Optional, Union


def _default_lib_name() -> str:
    if sys.platform == "darwin":
        return "libpulse_ffi.dylib"
    if os.name == "nt":
        return "pulse_ffi.dll"
    return "libpulse_ffi.so"


def _find_ffi_library(explicit_path: Optional[Union[str, Path]] = None) -> Path:
    if explicit_path is not None:
        return Path(explicit_path)
    env_path = os.environ.get("PULSE_FFI_LIB")
    if env_path:
        return Path(env_path)
    name = _default_lib_name()
    repo_root = Path(__file__).resolve().parents[3]
    for candidate in (
        repo_root / "target" / "release" / name,
        repo_root / "target" / "debug" / name,
    ):
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(
        f"Could not find {name}. Build it with `cargo build -p pulse-ffi` or set PULSE_FFI_LIB."
    )


def _bind_lib(path: Path) -> ctypes.CDLL:
    lib = ctypes.CDLL(str(path))
    lib.pulse_sim_new.argtypes = [ctypes.c_char_p, ctypes.c_size_t]
    lib.pulse_sim_new.restype = ctypes.c_void_p

    lib.pulse_sim_free.argtypes = [ctypes.c_void_p]
    lib.pulse_sim_free.restype = None

    lib.pulse_sim_last_error.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.pulse_sim_last_error.restype = ctypes.c_size_t

    lib.pulse_sim_load_firmware.argtypes = [
        ctypes.c_void_p,
        ctypes.c_char_p,
        ctypes.c_size_t,
        ctypes.c_char_p,
        ctypes.c_size_t,
        ctypes.c_uint32,
    ]
    lib.pulse_sim_load_firmware.restype = ctypes.c_int32

    lib.pulse_sim_reset.argtypes = [ctypes.c_void_p]
    lib.pulse_sim_reset.restype = None

    lib.pulse_sim_set_semihosting.argtypes = [ctypes.c_void_p, ctypes.c_uint8]
    lib.pulse_sim_set_semihosting.restype = None

    lib.pulse_sim_run_cycles.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
    lib.pulse_sim_run_cycles.restype = ctypes.c_int32

    lib.pulse_sim_pc.argtypes = [ctypes.c_void_p]
    lib.pulse_sim_pc.restype = ctypes.c_uint32

    lib.pulse_sim_total_cycles.argtypes = [ctypes.c_void_p]
    lib.pulse_sim_total_cycles.restype = ctypes.c_uint64

    lib.pulse_sim_semihost_exit_code.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int32)]
    lib.pulse_sim_semihost_exit_code.restype = ctypes.c_uint8

    lib.pulse_sim_take_uart_tx.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.pulse_sim_take_uart_tx.restype = ctypes.c_size_t

    lib.pulse_sim_take_semihost_out.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.pulse_sim_take_semihost_out.restype = ctypes.c_size_t

    lib.pulse_sim_send_uart_rx.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.pulse_sim_send_uart_rx.restype = ctypes.c_size_t

    lib.pulse_sim_set_pin.argtypes = [
        ctypes.c_void_p,
        ctypes.c_char_p,
        ctypes.c_size_t,
        ctypes.c_uint8,
        ctypes.c_uint16,
    ]
    lib.pulse_sim_set_pin.restype = ctypes.c_int32

    lib.pulse_sim_read_mem.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint8,
        ctypes.c_uint32,
        ctypes.c_char_p,
        ctypes.c_size_t,
    ]
    lib.pulse_sim_read_mem.restype = ctypes.c_size_t

    lib.pulse_sim_load_declarative_plugin.argtypes = [
        ctypes.c_void_p,
        ctypes.c_char_p,
        ctypes.c_size_t,
    ]
    lib.pulse_sim_load_declarative_plugin.restype = ctypes.c_int32

    lib.pulse_sim_attach_tft.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.pulse_sim_attach_tft.restype = ctypes.c_int32

    lib.pulse_sim_screenshot_ppm.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.pulse_sim_screenshot_ppm.restype = ctypes.c_int32
    return lib


class Simulator:
    """High-level Python SIL handle for a single Pulse MCU instance."""

    def __init__(self, mcu: str = "stc89c52rc", lib_path: Optional[Union[str, Path]] = None):
        self._lib = _bind_lib(_find_ffi_library(lib_path))
        mcu_b = mcu.encode("utf-8")
        handle = self._lib.pulse_sim_new(mcu_b, len(mcu_b))
        if not handle:
            raise ValueError(f"Unsupported or unknown MCU model: {mcu}")
        self._handle: Optional[int] = handle
        self.mcu = mcu

    def close(self) -> None:
        if self._handle:
            self._lib.pulse_sim_free(self._handle)
            self._handle = None

    def __enter__(self) -> "Simulator":
        return self

    def __exit__(self, *_exc: Any) -> None:
        self.close()

    def __del__(self) -> None:
        self.close()

    def _require(self) -> int:
        if not self._handle:
            raise RuntimeError("Simulator handle is already closed")
        return self._handle

    def _last_error(self) -> str:
        h = self._require()
        need = self._lib.pulse_sim_last_error(h, None, 0)
        if need == 0:
            return "unknown error"
        buf = ctypes.create_string_buffer(need)
        got = self._lib.pulse_sim_last_error(h, buf, need)
        return buf.raw[:got].decode("utf-8", errors="replace")

    def load_bytes(self, fmt: str, data: Union[bytes, bytearray], base_addr: int = 0) -> int:
        h = self._require()
        fb = fmt.encode("utf-8")
        raw = bytes(data)
        n = self._lib.pulse_sim_load_firmware(h, fb, len(fb), raw, len(raw), base_addr)
        if n < 0:
            raise RuntimeError(self._last_error())
        return int(n)

    def load_file(self, path: Union[str, Path], base_addr: Optional[int] = None) -> int:
        p = Path(path)
        ext = p.suffix.lower().lstrip(".")
        fmt = "elf" if ext == "elf" else ("hex" if ext in {"hex", "ihx", "ihex"} else "bin")
        default_base = 0x0800_0000 if self.mcu.startswith("stm32") else (
            0x4200_0000 if self.mcu.startswith("esp32") else 0
        )
        return self.load_bytes(fmt, p.read_bytes(), default_base if base_addr is None else base_addr)

    def reset(self) -> None:
        self._lib.pulse_sim_reset(self._require())

    def set_semihosting(self, enabled: bool) -> None:
        self._lib.pulse_sim_set_semihosting(self._require(), 1 if enabled else 0)

    def run_cycles(self, cycles: int) -> int:
        return int(self._lib.pulse_sim_run_cycles(self._require(), int(cycles)))

    def run_ms(self, ms: float, clock_hz: int = 168_000_000, divider: int = 1) -> int:
        cycles = max(1, int((clock_hz / max(1, divider)) * ms / 1000.0))
        return self.run_cycles(cycles)

    @property
    def pc(self) -> int:
        return int(self._lib.pulse_sim_pc(self._require()))

    @property
    def total_cycles(self) -> int:
        return int(self._lib.pulse_sim_total_cycles(self._require()))

    @property
    def semihost_exit_code(self) -> Optional[int]:
        out = ctypes.c_int32(0)
        present = self._lib.pulse_sim_semihost_exit_code(self._require(), ctypes.byref(out))
        return int(out.value) if present else None

    def _drain(self, fn: Any) -> bytes:
        h = self._require()
        chunks: list[bytes] = []
        while True:
            need = fn(h, None, 0)
            if need == 0:
                break
            buf = ctypes.create_string_buffer(need)
            got = fn(h, buf, need)
            chunks.append(buf.raw[:got])
        return b"".join(chunks)

    def take_uart_tx(self) -> bytes:
        return self._drain(self._lib.pulse_sim_take_uart_tx)

    def take_semihost_output(self) -> bytes:
        return self._drain(self._lib.pulse_sim_take_semihost_out)

    def send_uart(self, data: Union[str, bytes]) -> int:
        raw = data.encode("utf-8") if isinstance(data, str) else data
        return int(self._lib.pulse_sim_send_uart_rx(self._require(), raw, len(raw)))

    def set_pin(self, name: str, level: int = 1, analog_mv: Optional[int] = None) -> None:
        nb = name.encode("utf-8")
        if analog_mv is not None:
            raw_lvl, mv = 3, max(0, min(65535, int(analog_mv)))
        else:
            raw_lvl, mv = (1 if level else 0), 0
        rc = self._lib.pulse_sim_set_pin(self._require(), nb, len(nb), raw_lvl, mv)
        if rc != 0:
            raise ValueError(self._last_error())

    def read_mem(self, addr: int, length: int, space: int = 2) -> bytes:
        buf = ctypes.create_string_buffer(length)
        got = self._lib.pulse_sim_read_mem(self._require(), space, addr, buf, length)
        return buf.raw[:got]

    def load_declarative_plugin(self, manifest: Union[str, dict[str, Any]]) -> None:
        text = manifest if isinstance(manifest, str) else json.dumps(manifest)
        raw = text.encode("utf-8")
        rc = self._lib.pulse_sim_load_declarative_plugin(self._require(), raw, len(raw))
        if rc != 0:
            raise RuntimeError(self._last_error())

    def attach_tft(self, controller: str) -> None:
        raw = controller.encode("utf-8")
        rc = self._lib.pulse_sim_attach_tft(self._require(), raw, len(raw))
        if rc != 0:
            raise ValueError(self._last_error())

    def screenshot_ppm(self, path: Union[str, Path]) -> None:
        raw = str(path).encode("utf-8")
        rc = self._lib.pulse_sim_screenshot_ppm(self._require(), raw, len(raw))
        if rc != 0:
            raise RuntimeError(self._last_error())


__all__ = ["Simulator"]
