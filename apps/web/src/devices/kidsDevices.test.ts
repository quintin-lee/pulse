import { describe, expect, it } from "vitest";
import { EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import { extractBoardBlockContext } from "../blocks/boardContext";
import { generateBlockC } from "../blocks/codegen";
import { compileBlocksTo8051 } from "../blocks/compiler8051";
import { BLOCK_TEMPLATES } from "../blocks/templates";
import { validateBlockProgram } from "../blocks/treeOps";
import { BOARD_PRESETS } from "../board/presets";
import { runProgramScenario } from "../lessons/grader";
import { EnvSensorDevice } from "./envSensor";
import { ServoSg90Device } from "./servoSg90";
import { TrafficLightDevice } from "./trafficLight";

function makeSnap(pins: number[], archId = 0): CpuSnapshot {
  const arr = new Uint8Array(4);
  for (let i = 0; i < Math.min(4, pins.length); i++) arr[i] = pins[i];
  return {
    pc: 0,
    a: 0,
    b: 0,
    dptr: 0,
    sp: 7,
    psw: 0,
    regs: new Uint8Array(8),
    pins: arr,
    totalCycles: 0n,
    status: 0,
    archId,
  } as unknown as CpuSnapshot;
}

describe("kids-friendly peripherals", () => {
  it("TrafficLightDevice updates from direct control and pin timeline", () => {
    const dev = new TrafficLightDevice({
      id: "trf",
      red: "P1.0",
      yellow: "P1.1",
      green: "P1.2",
      activeLow: true,
      x: 0,
      y: 0,
    });
    dev.setDirect(true, false, true);
    expect(dev.getSnapshot()).toMatchObject({ red: 1, yellow: 0, green: 1 });

    dev.reset();
    // activeLow: bit 0 = 0 (red ON), bit 1 = 1 (yellow OFF), bit 2 = 0 (green ON)
    const p1 = 0b1111_1010;
    const snap = makeSnap([0xff, p1, 0xff, 0xff]);
    dev.update([], new Uint8Array([0xff, p1, 0xff, 0xff]), snap, 0);
    expect(dev.getSnapshot().red).toBe(1);
    expect(dev.getSnapshot().yellow).toBe(0);
    expect(dev.getSnapshot().green).toBe(1);
  });

  it("ServoSg90Device decodes 500/1500/2500us pulses to 0/90/180 degrees", () => {
    const clockHz = 12_000_000;
    const cpm = 12; // 1 machine cycle = 1us
    const dev = new ServoSg90Device({
      id: "srv",
      pwm: "P1.3",
      initialAngle: 90,
      clockHz,
      cyclesPerMachine: cpm,
      x: 0,
      y: 0,
    });

    const runPulse = (pulseUs: number) => {
      const prev = new Uint8Array([0xff, 0x00, 0xff, 0xff]);
      const events: SimEvent[] = [
        { cycleOffset: 100, kind: EventKind.PinChange, port: 1, value: 0x08 },
        { cycleOffset: 100 + pulseUs, kind: EventKind.PinChange, port: 1, value: 0x00 },
      ];
      const snap = makeSnap([0xff, 0x00, 0xff, 0xff]);
      for (let i = 0; i < 30; i++) {
        dev.update(i === 0 ? events : [], prev, snap, 4000);
      }
    };

    runPulse(500);
    expect(Math.round(dev.getSnapshot().targetAngle)).toBe(0);
    expect(Math.round(dev.getSnapshot().angle)).toBe(0);

    runPulse(2500);
    expect(Math.round(dev.getSnapshot().targetAngle)).toBe(180);
    expect(Math.round(dev.getSnapshot().angle)).toBe(180);

    dev.setAngleDirect(45);
    expect(dev.getSnapshot().angle).toBe(45);
    expect(dev.getSnapshot().lastPulseUs).toBe(1000);
  });

  it("EnvSensorDevice supports light/distance threshold polarity and port contribution", () => {
    const light = new EnvSensorDevice({
      id: "l1",
      pin: "P3.2",
      kind: "light",
      initialValue: 30,
      threshold: 50,
      activeLow: true,
      x: 0,
      y: 0,
    });
    expect(light.isTriggered()).toBe(false);
    expect(light.portContribution(3)).toBe(0xff);
    light.setValue(80);
    expect(light.isTriggered()).toBe(true);
    expect(light.portContribution(3)).toBe(0xff & ~(1 << 2));

    const dist = new EnvSensorDevice({
      id: "d1",
      pin: "PA0",
      kind: "distance",
      initialValue: 60,
      threshold: 25,
      activeLow: true,
      x: 0,
      y: 0,
    });
    expect(dist.ownedPorts()).toEqual([]);
    expect(dist.isTriggered()).toBe(false);
    dist.setValue(10);
    expect(dist.isTriggered()).toBe(true);
    expect(dist.getMillivolts()).toBe(330);

    // Drag gesture clamping
    expect(light.onPointerDown(14, 45)).toBe(true);
    expect(light.getValue()).toBe(0);
    expect(light.onPointerMove(14 + 176)).toBe(true);
    expect(light.getValue()).toBe(100);
    expect(light.onPointerUp()).toBe(true);
  });

  it("compiles, generates multi-arch C, and runs kids-smart-gate template", () => {
    const makerBoard = BOARD_PRESETS["kids-maker-board"];
    expect(makerBoard).toBeDefined();
    const ctx = extractBoardBlockContext(makerBoard, null);
    const tpl = BLOCK_TEMPLATES.find((t) => t.id === "kids-smart-gate");
    expect(tpl).toBeDefined();
    const prog = tpl!.build(ctx);
    expect(validateBlockProgram(prog).ok).toBe(true);

    // 8051 direct compiler
    const bin = compileBlocksTo8051(prog, ctx);
    expect(bin.ok).toBe(true);
    if (bin.ok) {
      expect(bin.hex.length).toBeGreaterThan(20);
      expect(bin.warnings.filter((w) => w.includes("错误"))).toHaveLength(0);
    }

    // Multi-arch C codegen
    const c51 = generateBlockC(prog, ctx);
    expect(c51.code).toContain("pulse_servo_write");

    const armCtx = extractBoardBlockContext(BOARD_PRESETS["stm32f103-bluepill"] ?? makerBoard, {
      id: "stm32f103c8t6",
      name: "STM32F103C8T6",
      arch: "arm-cm",
      clockMode: "1T",
      defaultClockHz: 72_000_000,
    } as never);
    const cArm = generateBlockC(prog, armCtx);
    expect(cArm.code).toContain("pulse_servo_write");

    const espCtx = extractBoardBlockContext(BOARD_PRESETS["esp32-c3-mini"] ?? makerBoard, {
      id: "esp32c3",
      name: "ESP32-C3",
      arch: "riscv32",
      clockMode: "1T",
      defaultClockHz: 160_000_000,
    } as never);
    const cEsp = generateBlockC(prog, espCtx);
    expect(cEsp.code).toContain("pulse_servo_write");

    // WebBlockRunner scenario: dark vs bright
    const dark = runProgramScenario(prog, 20, (h) => h.setEnvValue(20));
    expect(dark.host.trafficLights.some((t) => t.red && !t.green)).toBe(true);
    expect(dark.host.servoAngles.includes(0)).toBe(true);

    const bright = runProgramScenario(prog, 20, (h) => h.setEnvValue(80));
    expect(bright.host.trafficLights.some((t) => t.green && !t.red)).toBe(true);
    expect(bright.host.servoAngles.includes(90)).toBe(true);
  });
});
