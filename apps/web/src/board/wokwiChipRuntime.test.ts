import { describe, expect, it } from "vitest";
import { unregisterPeripheralPlugin } from "./pluginSystem";
import { registerWokwiChipPlugin, WokwiChipInstance } from "./wokwiChipRuntime";

// Minimal WASM binary encoding helpers (no external tools required)
function uleb(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function section(id: number, body: number[]): number[] {
  return [id, ...uleb(body.length), ...body];
}

function str(s: string): number[] {
  const b = Array.from(new TextEncoder().encode(s));
  return [...uleb(b.length), ...b];
}

function i32Const(n: number): number[] {
  // signed LEB128 for small non-negative values
  const out: number[] = [0x41];
  let v = n | 0;
  let more = true;
  while (more) {
    let byte = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0)) {
      more = false;
    } else {
      byte |= 0x80;
    }
    out.push(byte);
  }
  return out;
}

/**
 * Hand-crafted valid WASM v1 module implementing Wokwi inverter chip:
 * - Data @ 0: "IN\0", @ 4: "OUT\0", @ 8: "READY\0", @ 16: "GAIN\0"
 * - Data @ 32: pin_watch_config_t { user_data=0, edge=3 (BOTH), pin_change=1 }
 * - Data @ 48: timer_config_t { user_data=0, timer_event=2 }
 * - Table[1]: on_pin_change(user_data, pin, value) -> pin_write(out_pin, value ^ 1)
 * - Table[2]: on_timer(user_data) -> pin_write(out_pin, pin_read(out_pin) ^ 1)
 * - chip_init(): inits IN/OUT/watch/timer(1000us repeat)/attr("GAIN", 5)/debug_print("READY")
 */
function buildInverterTimerWasm(): Uint8Array {
  const bytes: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

  // Type section (id=1):
  // t0: (i32,i32)->i32   (pin_init, attr_init)
  // t1: (i32,i32)->()    (pin_write)
  // t2: (i32)->i32       (pin_read, timer_init, attr_read)
  // t3: (i32,i32)->i32   (pin_watch)
  // t4: (i32,i32,i32)->() (timer_start, on_pin_change)
  // t5: (i32)->()        (debug_print, on_timer)
  // t6: ()->()           (chip_init)
  const types = [
    ...uleb(6),
    0x60, 2, 0x7f, 0x7f, 1, 0x7f, // t0
    0x60, 2, 0x7f, 0x7f, 0,       // t1
    0x60, 1, 0x7f, 1, 0x7f,       // t2
    0x60, 3, 0x7f, 0x7f, 0x7f, 0, // t3
    0x60, 1, 0x7f, 0,             // t4
    0x60, 0, 0,                   // t5
  ];
  bytes.push(...section(1, types));

  // Import section (id=2):
  // 0: env.pin_init (t0)
  // 1: env.pin_write (t1)
  // 2: env.pin_read (t2)
  // 3: env.pin_watch (t0)
  // 4: env.timer_init (t2)
  // 5: env.timer_start (t3)
  // 6: env.attr_init (t0)
  // 7: env.attr_read (t2)
  // 8: env.debug_print (t4)
  const imports = [
    ...uleb(9),
    ...str("env"), ...str("pin_init"), 0x00, 0,
    ...str("env"), ...str("pin_write"), 0x00, 1,
    ...str("env"), ...str("pin_read"), 0x00, 2,
    ...str("env"), ...str("pin_watch"), 0x00, 0,
    ...str("env"), ...str("timer_init"), 0x00, 2,
    ...str("env"), ...str("timer_start"), 0x00, 3,
    ...str("env"), ...str("attr_init"), 0x00, 0,
    ...str("env"), ...str("attr_read"), 0x00, 2,
    ...str("env"), ...str("debug_print"), 0x00, 4,
  ];
  bytes.push(...section(2, imports));

  // Function section (id=3):
  // 9: on_pin_change (t3)
  // 10: on_timer (t4)
  // 11: chip_init (t5)
  // 12: get_gain (t2 -> actually t5? make it ()->i32? reuse attr_read via global)
  bytes.push(...section(3, [...uleb(3), 3, 4, 5]));

  // Table section (id=4): funcref min=4
  bytes.push(...section(4, [1, 0x70, 0x00, 4]));

  // Memory section (id=5): min=1 page
  bytes.push(...section(5, [1, 0x00, 1]));

  // Global section (id=6): g0=out_pin, g1=attr_id (both mut i32)
  bytes.push(...section(6, [2, 0x7f, 1, 0x41, 0, 0x0b, 0x7f, 1, 0x41, 0, 0x0b]));

  // Export section (id=7)
  const exports = [
    ...uleb(4),
    ...str("memory"), 0x02, 0,
    ...str("__indirect_function_table"), 0x01, 0,
    ...str("chip_init"), 0x00, 11,
    ...str("out_pin"), 0x03, 0,
  ];
  bytes.push(...section(7, exports));

  // Element section (id=9): slot 1 = func 9, slot 2 = func 10
  bytes.push(...section(9, [1, 0, 0x41, 1, 0x0b, 2, 9, 10]));

  // Code section (id=10)
  // func 9: on_pin_change(user_data, pin, value) -> pin_write(g0, value ^ 1)
  const f9Body = [0, 0x23, 0, 0x20, 2, ...i32Const(1), 0x73, 0x10, 1, 0x0b];
  // func 10: on_timer(user_data) -> pin_write(g0, pin_read(g0) ^ 1)
  const f10Body = [0, 0x23, 0, 0x23, 0, 0x10, 2, ...i32Const(1), 0x73, 0x10, 1, 0x0b];
  // func 11: chip_init()
  const f11Body = [
    1, 1, 0x7f, // local 0: in_pin
    ...i32Const(16), ...i32Const(0), 0x10, 0, 0x21, 0, // in_pin = pin_init("IN", 0)
    ...i32Const(20), ...i32Const(1), 0x10, 0, 0x24, 0, // g0 = pin_init("OUT", 1)
    0x20, 0, ...i32Const(48), 0x10, 3, 0x1a,          // pin_watch(in_pin, 48)
    ...i32Const(64), 0x10, 4,                          // timer_id = timer_init(64)
    ...i32Const(1000), ...i32Const(1), 0x10, 5,        // timer_start(timer_id, 1000, 1)
    ...i32Const(32), ...i32Const(5), 0x10, 6, 0x24, 1, // g1 = attr_init("GAIN", 5)
    ...i32Const(24), 0x10, 8,                          // debug_print("READY")
    0x0b,
  ];
  const code = [
    ...uleb(3),
    ...uleb(f9Body.length), ...f9Body,
    ...uleb(f10Body.length), ...f10Body,
    ...uleb(f11Body.length), ...f11Body,
  ];
  bytes.push(...section(10, code));

  // Data section (id=11) — start at offset 16 so no string sits at NULL (ptr=0)
  const mem = new Uint8Array(80);
  mem.set(new TextEncoder().encode("IN\0"), 16);
  mem.set(new TextEncoder().encode("OUT\0"), 20);
  mem.set(new TextEncoder().encode("READY\0"), 24);
  mem.set(new TextEncoder().encode("GAIN\0"), 32);
  const dv = new DataView(mem.buffer);
  dv.setUint32(48, 0, true); // user_data
  dv.setUint32(52, 3, true); // EDGE_BOTH
  dv.setUint32(56, 1, true); // callback table idx = 1
  dv.setUint32(64, 0, true); // user_data
  dv.setUint32(68, 2, true); // callback table idx = 2
  bytes.push(...section(11, [1, 0, 0x41, 0, 0x0b, ...uleb(mem.length), ...mem]));

  return new Uint8Array(bytes);
}

describe("WokwiChipInstance", () => {
  it("runs pin_watch inverter, repeating timer, attr_init, and debug_print", async () => {
    const wasm = buildInverterTimerWasm();
    const chip = await WokwiChipInstance.instantiate(
      { name: "inv_timer", pins: ["IN", "OUT"] },
      wasm,
      { GAIN: 42 },
    );

    expect(chip.getDebugLogs()).toEqual(["READY"]);
    chip.setExternalPin("IN", true);
    expect(chip.getPinValue("OUT")).toBe(false);
    chip.setExternalPin("IN", false);
    expect(chip.getPinValue("OUT")).toBe(true);

    // Repeating 1000us (1_000_000 ns) timer toggles OUT
    chip.advanceNanos(1_000_000n);
    expect(chip.getPinValue("OUT")).toBe(false);
    chip.advanceNanos(1_000_000n);
    expect(chip.getPinValue("OUT")).toBe(true);
    expect(chip.getSimNanos()).toBe(2_000_000n);
  });

  it("registers and unregisters as a Pulse peripheral plugin", async () => {
    const wasm = buildInverterTimerWasm();
    const reg = await registerWokwiChipPlugin(
      { name: "Demo Chip", pins: ["IN", "OUT"] },
      wasm,
      "demo.wasm",
    );
    expect(reg.type).toBe("plugin:wokwi-demo-chip");
    expect(unregisterPeripheralPlugin(reg.type)).toBe(true);
  });
});
