# `pulse-py` — Python SIL Testing SDK for Pulse

Zero-dependency Python `ctypes` SDK backed by Pulse's pure-Rust C-ABI shared library (`crates/pulse-ffi`).

## Build the C-ABI Library & Run Tests

```bash
cargo build -p pulse-ffi
PYTHONPATH=packages/pulse-py pytest -v packages/pulse-py/tests
```

## Example `pytest` Fixture

```python
import pytest
from pulse_sim import Simulator

@pytest.fixture
def sim():
    with Simulator("stm32f407zet6") as s:
        s.set_semihosting(True)
        yield s

def test_firmware(sim):
    sim.load_file("build/firmware.elf")
    assert sim.run_ms(50) in (0, 4)
    assert b"PASS" in sim.take_semihost_output()
```
