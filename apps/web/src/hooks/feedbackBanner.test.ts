import { describe, expect, it } from "vitest";
import { deriveFeedbackBanner } from "./feedbackBanner";

describe("deriveFeedbackBanner", () => {
  it("offers continue/step/disasm actions when a breakpoint is hit", () => {
    const banner = deriveFeedbackBanner({
      running: false,
      snapshot: { status: 1, pc: 0x004a },
      compileLog: null,
      status: "断点命中 PC=0x004A",
      cdbLoaded: false,
    });
    expect(banner).toMatchObject({
      kind: "warning",
      title: "断点命中",
      key: "bp:74",
    });
    expect(banner?.detail).toContain("0x004A");
    expect(banner?.actions.map((a) => a.id)).toEqual(["continue", "step", "open-disasm"]);
  });

  it("adds a source-locating action for breakpoints when .cdb debug info is loaded", () => {
    const banner = deriveFeedbackBanner({
      running: false,
      snapshot: { status: 1, pc: 0x0010 },
      compileLog: null,
      status: "断点命中 PC=0x0010",
      cdbLoaded: true,
    });
    expect(banner?.actions.map((a) => a.id)).toEqual(["continue", "step", "open-source"]);
  });

  it("shows hardware fault actions for status=2 snapshots", () => {
    const banner = deriveFeedbackBanner({
      running: false,
      snapshot: { status: 2, pc: 0x1234 },
      compileLog: null,
      status: "错误: CPU 异常停机 (Fault @ 0x1234)",
      cdbLoaded: true,
    });
    expect(banner).toMatchObject({
      kind: "error",
      title: "硬件异常停机",
      key: "fault:4660",
    });
    expect(banner?.detail).toContain("Fault @ 0x1234");
    expect(banner?.actions.map((a) => a.id)).toEqual([
      "reset",
      "open-regs",
      "open-disasm",
    ]);
  });

  it("shows runtime error actions for error statuses outside status=2", () => {
    const banner = deriveFeedbackBanner({
      running: false,
      snapshot: { status: 4, pc: 0x0000 },
      compileLog: null,
      status: "错误: QEMU 仿真进程已断开连接",
      cdbLoaded: false,
    });
    expect(banner).toMatchObject({
      kind: "error",
      title: "运行错误",
    });
    expect(banner?.detail).toBe("QEMU 仿真进程已断开连接");
    expect(banner?.actions.map((a) => a.id)).toEqual(["reset", "open-disasm"]);
  });

  it("prioritizes compile failures with build-log and source actions", () => {
    const banner = deriveFeedbackBanner({
      running: false,
      snapshot: { status: 1, pc: 0 },
      compileLog: { ok: false, title: "SDCC 编译失败 (main.c)", text: "syntax error" },
      status: "SDCC 编译失败: main.c",
      cdbLoaded: true,
    });
    expect(banner).toMatchObject({
      kind: "error",
      title: "编译失败",
      key: "compile:SDCC 编译失败 (main.c):syntax error",
    });
    expect(banner?.actions.map((a) => a.id)).toEqual(["open-build-log", "open-source"]);
  });

  it("hides banners while running or in a normal paused state", () => {
    const base = {
      compileLog: null,
      status: "已暂停",
      cdbLoaded: false,
    };
    expect(
      deriveFeedbackBanner({ ...base, running: true, snapshot: { status: 1, pc: 0 } }),
    ).toBeNull();
    expect(
      deriveFeedbackBanner({ ...base, running: false, snapshot: { status: 0, pc: 0 } }),
    ).toBeNull();
    expect(deriveFeedbackBanner({ ...base, running: false, snapshot: null })).toBeNull();
  });
});
