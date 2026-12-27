import { describe, expect, it, vi } from "vitest";
import { BOARD_PRESETS } from "../board/presets";
import { EXAMPLE_FIRMWARE } from "../examples/firmware";
import type { BoardConfig } from "../board/schema";
import type { McuProfileInfo } from "../backend/index";
import { buildPaletteCommands, type PaletteCommandDeps } from "./paletteCommands";
import type { RightTabItem } from "./rightTabs";

function mockDeps(overrides: Partial<PaletteCommandDeps> = {}): PaletteCommandDeps {
  return {
    backendReady: true,
    running: false,
    cdbLoaded: false,
    viewMode: "2d",
    bottomCollapsed: false,
    focusMode: false,
    uiMode: "pro",
    theme: "dark",
    largeFont: false,
    notificationsOpen: false,
    unreadCount: 0,
    showBuildTab: false,
    desktopMode: false,
    activeBoardConfig: { version: "1.0", id: "minimal-led", name: "x", mcu: { model: "at89c51", clockHz: 1, clockMode: "12T" }, canvas: { width: 100, height: 100 }, devices: [] } as BoardConfig,
    mcuProfile: { id: "at89c51", name: "AT89C51", vendor: "Atmel", arch: "mcs51", family: "", description: "", defaultClockHz: 11_059_200, clockMode: "12T", cyclesPerMachine: 12, romSize: 4096, iramSize: 128, xramSize: 0, hasExternalBus: false, portCount: 4, pinCount: 32, irqCount: 5, supportsWifi: false, runtimeEngine: "rust-native", features: { arch: "mcs51" }, sfrs: [] } as unknown as McuProfileInfo,
    rightTabItems: [
      { id: "regs", label: "寄存器", paletteLabel: "切换到寄存器面板", keywords: "register", shortcut: "Alt+1" },
    ] as ReadonlyArray<RightTabItem>,
    handlePlay: vi.fn(),
    handlePause: vi.fn(),
    handleStep: vi.fn(),
    handleReset: vi.fn(),
    handleExportProject: vi.fn(),
    handleOpenFirmwareClick: vi.fn(),
    loadExample: vi.fn(),
    loadBoard: vi.fn(),
    changeViewMode: vi.fn(),
    changeZoomMode: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    toggleBottomCollapsed: vi.fn(),
    toggleFocusMode: vi.fn(),
    toggleUiMode: vi.fn(),
    toggleTheme: vi.fn(),
    toggleLargeFont: vi.fn(),
    selectRightTab: vi.fn(),
    openBottomTab: vi.fn(),
    resetLayout: vi.fn(),
    setNotificationsOpen: vi.fn(),
    setPluginsModalOpen: vi.fn(),
    setLessonsModalOpen: vi.fn(),
    setShareModalOpen: vi.fn(),
    setMcuModalOpen: vi.fn(),
    setBoardBuilderOpen: vi.fn(),
    openProjectImport: vi.fn(),
    ...overrides,
  };
}

function find(cmds: ReturnType<typeof buildPaletteCommands>, id: string) {
  const c = cmds.find((x) => x.id === id);
  expect(c, `missing command ${id}`).toBeTruthy();
  return c!;
}

describe("buildPaletteCommands", () => {
  it("builds all static commands plus one entry per board preset and example", () => {
    const cmds = buildPaletteCommands(mockDeps());
    const presetCount = Object.keys(BOARD_PRESETS).length;
    const ids = new Set(cmds.map((c) => c.id));
    expect(ids.size).toBe(cmds.length);
    for (const id of Object.keys(BOARD_PRESETS)) {
      expect(ids.has(`board-${id}`)).toBe(true);
    }
    for (const ex of EXAMPLE_FIRMWARE) {
      expect(ids.has(`ex-${ex.id}`)).toBe(true);
    }
    expect(cmds.length).toBeGreaterThanOrEqual(20 + presetCount + EXAMPLE_FIRMWARE.length);
  });

  it("disables backend-dependent commands when the backend is not ready", () => {
    const cmds = buildPaletteCommands(mockDeps({ backendReady: false }));
    for (const id of ["sim-toggle", "sim-step", "sim-reset", "hw-mcu", "hw-builder", "proj-export", "proj-import", "fw-open"]) {
      const c = find(cmds, id);
      expect(c.disabled, id).toBe(true);
      expect(c.disabledReason).toBeTruthy();
    }
    const toggle = find(cmds, "sim-toggle");
    toggle.run();
    // 后端未就绪时点击也不该越过 disabled 检查；这里只断言 run 仍是原回调（由 UI 拦截）
    expect(toggle.disabled).toBe(true);
  });

  it("flips sim-toggle label and step behavior with running and cdbLoaded", () => {
    const deps = mockDeps({ running: false });
    let cmds = buildPaletteCommands(deps);
    expect(find(cmds, "sim-toggle").label).toBe("运行仿真");
    expect(find(cmds, "sim-step").label).toBe("单条指令步进");
    expect(find(cmds, "sim-step").disabled).toBe(false);

    const pauseDeps = mockDeps({ running: true, cdbLoaded: true });
    cmds = buildPaletteCommands(pauseDeps);
    expect(find(cmds, "sim-toggle").label).toBe("暂停仿真");
    expect(find(cmds, "sim-step").label).toBe("源码步过");
    expect(find(cmds, "sim-step").disabled).toBe(true);
    expect(find(cmds, "sim-step").disabledReason).toContain("运行中");
    // disabled 由 UI 阻止触发；命令本身仍携带 cdbLoaded=true 的源码步过语义
    find(cmds, "sim-step").run();
    expect(pauseDeps.handleStep).toHaveBeenCalledWith(true);
  });

  it("gates 2D zoom commands on viewMode and includes build tab only when enabled", () => {
    const d3 = mockDeps({ viewMode: "3d" });
    const cmds3d = buildPaletteCommands(d3);
    for (const id of ["zoom-in", "zoom-out", "zoom-fit"]) {
      expect(find(cmds3d, id).disabled, id).toBe(true);
      expect(find(cmds3d, id).disabledReason).toContain("2D");
    }
    expect(cmds3d.some((c) => c.id === "bot-build")).toBe(false);

    const cmdsBuild = buildPaletteCommands(mockDeps({ showBuildTab: true }));
    expect(cmdsBuild.some((c) => c.id === "bot-build")).toBe(true);
  });

  it("hides QEMU-only presets on non-desktop and explains why", () => {
    const web = buildPaletteCommands(mockDeps({ desktopMode: false }));
    for (const id of ["board-esp32-devkitc", "board-esp32-s3-iot"]) {
      const c = find(web, id);
      expect(c.disabled, id).toBe(true);
      expect(c.disabledReason).toContain("仅桌面端 QEMU");
      expect(c.subtitle).toContain("仅桌面端 QEMU");
    }
    const desktop = buildPaletteCommands(mockDeps({ desktopMode: true }));
    expect(find(desktop, "board-esp32-devkitc").disabled).toBe(false);
  });

  it("reflects unread count in the notifications command and toggles focus only in pro mode", () => {
    const cmds = buildPaletteCommands(mockDeps({ unreadCount: 3 }));
    expect(find(cmds, "notifications-toggle").label).toContain("3 条未读");

    const kids = buildPaletteCommands(mockDeps({ uiMode: "kids" }));
    expect(find(kids, "focus-toggle").disabled).toBe(true);
    expect(find(kids, "focus-toggle").disabledReason).toContain("教学模式");

    const kidsOn = buildPaletteCommands(mockDeps({ uiMode: "kids", theme: "light", largeFont: true }));
    expect(find(kidsOn, "ui-mode-toggle").label).toBe("切回专家模式");
    expect(find(kidsOn, "ui-theme-toggle").label).toContain("暗色");
    expect(find(kidsOn, "ui-font-toggle").label).toContain("关闭");
  });

  it("maps right-tab items to commands that call selectRightTab with the tab id", () => {
    const deps = mockDeps();
    const cmds = buildPaletteCommands(deps);
    const tabCmd = find(cmds, "tab-regs");
    expect(tabCmd.group).toBe("右侧面板");
    expect(tabCmd.shortcut).toBe("Alt+1");
    tabCmd.run();
    expect(deps.selectRightTab).toHaveBeenCalledWith("regs");
  });

  it("wires example, board and firmware commands to their loaders", () => {
    const deps = mockDeps();
    const cmds = buildPaletteCommands(deps);
    find(cmds, "fw-open").run();
    expect(deps.handleOpenFirmwareClick).toHaveBeenCalled();
    const firstPreset = Object.keys(BOARD_PRESETS)[0];
    find(cmds, `board-${firstPreset}`).run();
    expect(deps.loadBoard).toHaveBeenCalledWith(firstPreset);
    const firstEx = EXAMPLE_FIRMWARE[0];
    find(cmds, `ex-${firstEx.id}`).run();
    expect(deps.loadExample).toHaveBeenCalledWith(firstEx.id);
    find(cmds, "proj-import").run();
    expect(deps.openProjectImport).toHaveBeenCalled();
  });
});
