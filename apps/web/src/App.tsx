import { useEffect, useRef, useState, useCallback } from "preact/hooks";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  createSimulatorBackend,
  isTauriEnv,
  type SimulatorBackend,
  type CpuSnapshot,
  type FramePayload,
  type McuProfileInfo,
} from "./backend/index";
import { EventKind } from "./backend/protocol";
import { formatMemorySize } from "./backend/mcu";
import { loadBoardFromConfig, type LoadedBoard } from "./board/loader";
import { BOARD_PRESETS } from "./board/presets";
import { validateBoardConfig, type BoardConfig } from "./board/schema";
import { LogicCaptureBuffer } from "./devices/logicCapture";
import { decodeExampleBinHex, EXAMPLE_FIRMWARE } from "./examples/firmware";
import BoardBuilderModal from "./components/BoardBuilderModal";
import { parseSdccDiagnostics, type SdccDiagnostic } from "./components/cSyntax";
import DisasmPanel from "./components/DisasmPanel";
import Board3DCanvas from "./components/Board3DCanvas";
import { IconChevronDown, IconChevronUp, IconClose } from "./components/Icons";
import LogicAnalyzerDrawer from "./components/LogicAnalyzerDrawer";
import McuPickerModal from "./components/McuPickerModal";
import MemoryPanel from "./components/MemoryPanel";
import PinoutPanel from "./components/PinoutPanel";
import RegisterPanel from "./components/RegisterPanel";
import SourceDebugPanel from "./components/SourceDebugPanel";
import StatusBar from "./components/StatusBar";
import TopToolbar, { formatClockMHz } from "./components/TopToolbar";
import UartPanel from "./components/UartPanel";
import WifiNetworkPanel, { type WifiEventLogItem } from "./components/WifiNetworkPanel";

const PRESET_IDS = Object.keys(BOARD_PRESETS);

type RightTab = "regs" | "pinout" | "source" | "uart" | "wifi" | "help";
type BottomTab = "disasm" | "logic" | "build";
/** 板卡画布缩放模式：fit 自适应舞台，actual 固定 1:1 */
type ZoomMode = "fit" | "actual";
/** 板卡舞台视图模式：2D 画布 / 3D 立体开发板 */
type BoardViewMode = "2d" | "3d";
type ToastKind = "info" | "success" | "warning" | "error";

interface ToastMessage {
  id: number;
  kind: ToastKind;
  text: string;
}

const STORAGE_KEYS = {
  rightRatio: "pulse51.layout.rightRatio",
  bottomRatio: "pulse51.layout.bottomRatio",
  bottomCollapsed: "pulse51.layout.bottomCollapsed",
  boardZoom: "pulse51.layout.boardZoom",
  viewMode: "pulse51.layout.viewMode",
  speed: "pulse51.sim.speed",
} as const;

/** 分栏按窗口比例自适应；像素级下限由 CSS min/max 兜底 */
const RIGHT_RATIO = { def: 0.32, min: 0.2, max: 0.6 } as const;
const BOTTOM_RATIO = { def: 0.3, min: 0.12, max: 0.7 } as const;
/** 底部抽屉收起后的高度（标签栏 34px + 顶边框 1px） */
const DRAWER_COLLAPSED_H = 35;
/** fit 模式缩放范围 */
const FIT_SCALE = { min: 0.5, max: 2 } as const;
/** 画布外框占用：frame padding 8×2 + frame border 1×2 + canvas border 1×2 */
const FRAME_EXTRA = 20;

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  } catch {
    return fallback;
  }
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === "true";
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 忽略禁用 localStorage 的环境
  }
}

/** 从 SDCC .cdb 文本提取各源码文件可设断点行集合、行->首ROM地址映射及 ROM地址->源码位置反向映射 */
function parseCdbMaps(cdb: string): {
  validLines: Map<string, ReadonlySet<number>>;
  lineToAddr: Map<string, Map<number, number>>;
  addrToLoc: Map<number, { file: string; line: number }>;
} {
  const validLines = new Map<string, Set<number>>();
  const lineToAddr = new Map<string, Map<number, number>>();
  const addrToLoc = new Map<number, { file: string; line: number }>();

  for (const raw of cdb.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("L:C$")) continue;
    const colon = line.indexOf(":", 4);
    if (colon < 0) continue;
    const meta = line.slice(4, colon);
    const parts = meta.split("$");
    if (parts.length < 2) continue;
    const file = parts[0];
    const lineNo = parseInt(parts[1], 10);
    const addr = parseInt(line.slice(colon + 1), 16);
    if (!file || !Number.isFinite(lineNo)) continue;

    let set = validLines.get(file);
    if (!set) {
      set = new Set<number>();
      validLines.set(file, set);
    }
    set.add(lineNo);

    if (Number.isFinite(addr)) {
      let l2a = lineToAddr.get(file);
      if (!l2a) {
        l2a = new Map<number, number>();
        lineToAddr.set(file, l2a);
      }
      const prevAddr = l2a.get(lineNo);
      if (prevAddr === undefined || addr < prevAddr) {
        l2a.set(lineNo, addr);
      }
      if (!addrToLoc.has(addr)) {
        addrToLoc.set(addr, { file, line: lineNo });
      }
    }
  }
  return { validLines, lineToAddr, addrToLoc };
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 后端生命周期独立于板卡：仅首次挂载创建一次，切换板卡不销毁 Worker
  const simRef = useRef<SimulatorBackend | null>(null);
  const boardRef = useRef<LoadedBoard | null>(null);
  const boardInitRef = useRef(false);

  const [backend, setBackend] = useState<SimulatorBackend | null>(null);
  const [mcuProfiles, setMcuProfiles] = useState<McuProfileInfo[]>([]);
  const [mcuProfile, setMcuProfile] = useState<McuProfileInfo | null>(null);
  const [mcuModalOpen, setMcuModalOpen] = useState(false);
  const [boardBuilderOpen, setBoardBuilderOpen] = useState(false);

  const [presetId, setPresetId] = useState<string | null>(null);
  const [activeBoardConfig, setActiveBoardConfig] = useState<BoardConfig | null>(null);
  const [exampleId, setExampleId] = useState<string>("");
  const [dragActive, setDragActive] = useState(false);

  const [status, setStatus] = useState("初始化…");
  const [running, setRunning] = useState(false);
  const [lastSnapshot, setLastSnapshot] = useState<CpuSnapshot | null>(null);
  const [clockHz, setClockHz] = useState(11_059_200);
  const [cyclesPerMachine, setCyclesPerMachine] = useState(12);
  const [speed, setSpeed] = useState(() => readStoredNumber(STORAGE_KEYS.speed, 1, 0.1, 5));
  const [fps, setFps] = useState(0);
  const [stepDeltaCycles, setStepDeltaCycles] = useState(0);

  const [firmwareRev, setFirmwareRev] = useState(0);
  const [rightTab, setRightTab] = useState<RightTab>("regs");
  const [unreadUart, setUnreadUart] = useState(0);
  const [wifiEvents, setWifiEvents] = useState<WifiEventLogItem[]>([]);
  const [bpResetRev, setBpResetRev] = useState(0);
  const [compileLog, setCompileLog] = useState<{ title: string; ok: boolean; text: string } | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  /** 工作台可拖拽分栏比例（持久化到 localStorage） */
  const [rightRatio, setRightRatio] = useState(() =>
    readStoredNumber(STORAGE_KEYS.rightRatio, RIGHT_RATIO.def, RIGHT_RATIO.min, RIGHT_RATIO.max),
  );
  const [bottomRatio, setBottomRatio] = useState(() =>
    readStoredNumber(STORAGE_KEYS.bottomRatio, BOTTOM_RATIO.def, BOTTOM_RATIO.min, BOTTOM_RATIO.max),
  );
  const [bottomCollapsed, setBottomCollapsed] = useState(() =>
    readStoredBool(STORAGE_KEYS.bottomCollapsed, false),
  );
  const [bottomTab, setBottomTab] = useState<BottomTab>("disasm");
  const [draggingSplit, setDraggingSplit] = useState<"v" | "h" | null>(null);
  const [logicRev, setLogicRev] = useState(0);
  const [zoomMode, setZoomMode] = useState<ZoomMode>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEYS.boardZoom) === "actual" ? "actual" : "fit";
    } catch {
      return "fit";
    }
  });
  const [viewMode, setViewMode] = useState<BoardViewMode>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEYS.viewMode) === "3d" ? "3d" : "2d";
    } catch {
      return "2d";
    }
  });
  const [cameraReq, setCameraReq] = useState<{ preset: "iso" | "top"; seq: number } | null>(null);
  const [boardScale, setBoardScale] = useState(1);
  /** 每次重建板卡渲染器自增，用于触发画布缩放重算 */
  const [boardRev, setBoardRev] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const paneLeftRef = useRef<HTMLElement>(null);

  /** 启用中的断点地址集合 */
  const [breakpoints, setBreakpoints] = useState<ReadonlySet<number>>(new Set());
  /** 手动跳转目标地址（非 null 时 DisasmPanel 围绕该地址渲染而非 PC） */
  const [jumpAddr, setJumpAddr] = useState<number | null>(null);
  const jumpAddrRef = useRef<number | null>(null);
  const setJumpAddrBoth = useCallback((v: number | null) => {
    jumpAddrRef.current = v;
    setJumpAddr(v);
  }, []);

  /** C 源码调试状态 */
  const [cSource, setCSource] = useState("");
  const [cFile, setCFile] = useState("");
  const [sourceFiles, setSourceFiles] = useState<Array<{ name: string; path?: string | null; text: string }>>([]);
  const [cdbLoaded, setCdbLoaded] = useState(false);
  const [validSourceLines, setValidSourceLines] = useState<Map<string, ReadonlySet<number>>>(new Map());
  const [lineToAddrMap, setLineToAddrMap] = useState<Map<string, Map<number, number>>>(new Map());
  const [addrToLoc, setAddrToLoc] = useState<Map<number, { file: string; line: number }>>(new Map());
  const [diagnostics, setDiagnostics] = useState<SdccDiagnostic[]>([]);
  const [compiling, setCompiling] = useState(false);
  const [sourceFocusReq, setSourceFocusReq] = useState<{ file: string; line: number; seq: number } | null>(null);

  const desktopMode = isTauriEnv();
  const logicCaptureRef = useRef(new LogicCaptureBuffer());
  const bottomTabRef = useRef<BottomTab>(bottomTab);
  const bottomCollapsedRef = useRef<boolean>(bottomCollapsed);
  bottomTabRef.current = bottomTab;
  bottomCollapsedRef.current = bottomCollapsed;
  const prevStepCyclesRef = useRef<number | null>(null);
  const lastCyclesRef = useRef<number>(0);
  const frameCountRef = useRef(0);
  const pickingFileRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const pushToast = useCallback((kind: ToastKind, text: string) => {
    const id = Date.now() + Math.random();
    setToast({ id, kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  /** 1 秒定时器更新状态栏实时 FPS */
  useEffect(() => {
    const id = window.setInterval(() => {
      setFps(frameCountRef.current);
      frameCountRef.current = 0;
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  /** 拖拽左右/上下分栏交互 */
  useEffect(() => {
    if (!draggingSplit) return;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    const onMove = (e: PointerEvent) => {
      if (draggingSplit === "v") {
        const w = window.innerWidth || 1;
        const next = Math.min(RIGHT_RATIO.max, Math.max(RIGHT_RATIO.min, (w - e.clientX) / w));
        setRightRatio(next);
        writeStored(STORAGE_KEYS.rightRatio, next.toFixed(4));
      } else {
        const rect = paneLeftRef.current?.getBoundingClientRect();
        if (!rect || rect.height <= 0) return;
        const next = Math.min(
          BOTTOM_RATIO.max,
          Math.max(BOTTOM_RATIO.min, (rect.bottom - e.clientY) / rect.height),
        );
        setBottomRatio(next);
        writeStored(STORAGE_KEYS.bottomRatio, next.toFixed(4));
      }
    };

    const onUp = () => {
      setDraggingSplit(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [draggingSplit]);

  /** 板卡画布缩放：fit 模式随舞台尺寸（分栏拖拽 / 窗口缩放 / 切换板卡）自动适配 */
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || boardRev === 0 || viewMode !== "2d") return;
    const apply = () => {
      const renderer = boardRef.current?.renderer;
      if (!renderer || stage.clientWidth <= 0) return;
      let scale = 1;
      if (zoomMode === "fit") {
        const { width, height } = renderer.logicalSize;
        const cs = window.getComputedStyle(stage);
        const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
        const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
        const availW = stage.clientWidth - padX - FRAME_EXTRA;
        const availH = stage.clientHeight - padY - FRAME_EXTRA;
        const raw = Math.min(availW / width, availH / height);
        scale = Math.min(FIT_SCALE.max, Math.max(FIT_SCALE.min, Math.floor(raw * 100) / 100));
      }
      renderer.setDisplayScale(scale);
      setBoardScale(scale);
    };
    apply();
    const ro = new ResizeObserver(() => apply());
    ro.observe(stage);
    return () => ro.disconnect();
  }, [zoomMode, boardRev, viewMode]);

  /** 2D/3D 模式切换：3D 下跳过 2D 主画布绘制以节省性能，切回 2D 时立即补绘一帧 */
  useEffect(() => {
    const renderer = boardRef.current?.renderer;
    if (!renderer) return;
    renderer.skip2dPaint = viewMode === "3d";
    if (viewMode === "2d") {
      renderer.renderOnly();
    }
  }, [viewMode, boardRev]);

  /** 编译失败时自动展开底部抽屉并切到“编译输出” */
  useEffect(() => {
    if (!compileLog || compileLog.ok) return;
    setBottomTab("build");
    setBottomCollapsed((cur) => {
      if (cur) writeStored(STORAGE_KEYS.bottomCollapsed, "false");
      return false;
    });
  }, [compileLog]);

  const changeZoomMode = useCallback((mode: ZoomMode) => {
    setZoomMode(mode);
    writeStored(STORAGE_KEYS.boardZoom, mode);
  }, []);

  const changeViewMode = useCallback((mode: BoardViewMode) => {
    setViewMode(mode);
    writeStored(STORAGE_KEYS.viewMode, mode);
  }, []);

  /** 固件/板卡重载时清除全部断点与跳转 */
  const clearAllBpsOnReload = useCallback(() => {
    const sim = simRef.current;
    setBreakpoints((prev) => {
      for (const addr of prev) sim?.setBreakpoint(addr, false);
      return new Set();
    });
    setBpResetRev((r) => r + 1);
    setJumpAddrBoth(null);
  }, [setJumpAddrBoth]);

  /** 加载板卡到画布；保留后端实例，仅重建虚拟外设并切换 MCU 型号 */
  const applyBoardConfig = useCallback(
    async (config: BoardConfig, id: string | null) => {
      const canvas = canvasRef.current!;
      const sim = simRef.current!;
      if (boardRef.current) boardRef.current.dispose();

      let activeProfile: McuProfileInfo | null = null;
      let modelWarning = "";
      try {
        activeProfile = await sim.setMcuModel(config.mcu.model);
        setMcuProfile(activeProfile);
      } catch (err) {
        modelWarning = err instanceof Error ? err.message : String(err);
      }

      const cpm = activeProfile
        ? activeProfile.cyclesPerMachine
        : config.mcu.clockMode === "1T"
        ? 1
        : config.mcu.clockMode === "6T"
        ? 6
        : 12;

      sim.clockHz = config.mcu.clockHz;
      sim.cyclesPerMachine = cpm;
      setClockHz(config.mcu.clockHz);
      setCyclesPerMachine(cpm);
      setStepDeltaCycles(0);
      prevStepCyclesRef.current = null;

      const loaded = loadBoardFromConfig(canvas, config, {
        clockHz: sim.clockHz,
        cyclesPerMachine: cpm,
        setPortKeypadMask: (port, mask) => sim.setPortKeypadMask(port, mask),
        setPortIn: (port, value) => sim.setPortIn(port, value),
        setPinInput: (pinId, level, analogMv) => sim.setPinInput?.(pinId, level, analogMv),
        setBusDevices: (spec) => sim.setBusDevices(spec),
        setBusDeviceParam: (index, key, value) => sim.setBusDeviceParam(index, key, value),
        getBusDeviceState: (index) => sim.getBusDeviceState(index),
      });
      boardRef.current = loaded;
      setBoardRev((r) => r + 1);

      setActiveBoardConfig(config);
      setPresetId(id);
      setRunning(false);
      logicCaptureRef.current.reset();
      setLogicRev((r) => r + 1);
      setFirmwareRev((r) => r + 1);

      const mcuLabel = activeProfile ? activeProfile.name : config.mcu.model;
      const modeLabel = activeProfile ? activeProfile.clockMode : config.mcu.clockMode;
      const msg = modelWarning
        ? `已加载板卡: ${config.name}（MCU 提示: ${modelWarning}）`
        : `已加载板卡: ${config.name} (${mcuLabel} · ${formatClockMHz(config.mcu.clockHz)} ${modeLabel})`;
      setStatus(msg);
      if (modelWarning) pushToast("warning", msg);
    },
    [pushToast],
  );

  const loadBoard = useCallback(
    async (id: string) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      const config = BOARD_PRESETS[id];
      if (!config) {
        const msg = `未知板卡预设: ${id}`;
        setStatus(msg);
        pushToast("error", msg);
        setPresetId(null);
        return;
      }
      await applyBoardConfig(config, id);
    },
    [applyBoardConfig, pushToast],
  );

  /** 在不更换外设板卡的前提下切换 MCU 型号（保留当前固件并复位） */
  const handleSelectMcu = useCallback(
    async (modelId: string, customClockHz?: number) => {
      const sim = simRef.current;
      if (!sim || !modelId) return;
      try {
        setRunning(false);
        const profile = await sim.setMcuModel(modelId);
        const targetClock =
          customClockHz && Number.isFinite(customClockHz) && customClockHz > 0
            ? customClockHz
            : profile.defaultClockHz;

        sim.clockHz = targetClock;
        sim.cyclesPerMachine = profile.cyclesPerMachine;
        setClockHz(targetClock);
        setCyclesPerMachine(profile.cyclesPerMachine);
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;

        boardRef.current?.setClockConfig(targetClock, profile.cyclesPerMachine);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        setMcuProfile(profile);
        setMcuModalOpen(false);
        logicCaptureRef.current.reset();
        setLogicRev((r) => r + 1);
        setFirmwareRev((r) => r + 1);

        const msg = `已切换 MCU: ${profile.name} (${profile.clockMode}, ${formatClockMHz(targetClock)}, ${formatMemorySize(profile.romSize)} ROM / ${formatMemorySize(profile.iramSize)} IRAM)`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = `MCU 切换失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [clearAllBpsOnReload, pushToast],
  );

  /** 在线调节系统晶振频率 */
  const handleClockHzChange = useCallback(
    (nextHz: number) => {
      const sim = simRef.current;
      if (!sim || !Number.isFinite(nextHz) || nextHz <= 0) return;
      sim.clockHz = nextHz;
      setClockHz(nextHz);
      boardRef.current?.setClockConfig(nextHz, sim.cyclesPerMachine);
      const msg = `系统晶振已设为 ${formatClockMHz(nextHz)} (${sim.cyclesPerMachine}T)`;
      setStatus(msg);
      pushToast("info", msg);
    },
    [pushToast],
  );

  /** 全局仿真倍速调节 */
  const handleSpeedChange = useCallback((nextSpeed: number) => {
    const sim = simRef.current;
    if (sim) sim.speedMultiplier = nextSpeed;
    setSpeed(nextSpeed);
    writeStored(STORAGE_KEYS.speed, String(nextSpeed));
  }, []);

  /** 拖拽导入自定义 board.json */
  const importBoardFromFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      if (!file.name.toLowerCase().endsWith(".json")) {
        const msg = "仅支持 .json 板卡配置文件";
        setStatus(msg);
        pushToast("warning", msg);
        return;
      }
      try {
        const text = await file.text();
        const config = JSON.parse(text) as BoardConfig;
        const { warnings } = validateBoardConfig(config);
        await applyBoardConfig(config, null);
        if (warnings.length > 0) {
          const msg = `已导入板卡: ${config.name}（共享引脚提示：${warnings.join("；")}）`;
          setStatus(msg);
          pushToast("warning", msg);
        } else {
          pushToast("success", `已导入自定义板卡: ${config.name}`);
        }
      } catch (err) {
        const msg = `导入失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [applyBoardConfig, pushToast],
  );

  /** 桌面端：同步后端 .cdb 解析出的多文件源码列表与地址映射 */
  const refreshDesktopDebugInfo = useCallback(async (sim: SimulatorBackend): Promise<boolean> => {
    if (!sim.getDebugInfo) return false;
    try {
      const info = await sim.getDebugInfo();
      const loadedFiles = info.files
        .filter(
          (f): f is { name: string; path: string | null; text: string; lines: [number, number][] } =>
            Boolean(f.text),
        )
        .map((f) => ({ name: f.name, path: f.path, text: f.text }));
      setSourceFiles(loadedFiles);
      const validMap = new Map<string, ReadonlySet<number>>();
      const l2aMap = new Map<string, Map<number, number>>();
      const a2lMap = new Map<number, { file: string; line: number }>();
      for (const f of info.files) {
        validMap.set(f.name, new Set(f.lines.map(([ln]) => ln)));
        const fileL2a = new Map<number, number>();
        for (const [ln, addr] of f.lines) {
          fileL2a.set(ln, addr);
          if (!a2lMap.has(addr)) a2lMap.set(addr, { file: f.name, line: ln });
        }
        l2aMap.set(f.name, fileL2a);
      }
      setValidSourceLines(validMap);
      setLineToAddrMap(l2aMap);
      setAddrToLoc(a2lMap);
      if (loadedFiles.length > 0) {
        setCFile(loadedFiles[0].name);
        setCSource(loadedFiles[0].text);
      }
      const hasLines = info.files.some((f) => f.lines.length > 0);
      setCdbLoaded(hasLines);
      return hasLines;
    } catch {
      return false;
    }
  }, []);

  /** 桌面端：通过本地路径加载固件 */
  const loadDesktopHexPath = useCallback(
    async (path: string) => {
      const sim = simRef.current;
      if (!sim?.loadHexFile) return;
      try {
        setRunning(false);
        await sim.loadHexFile(path, true);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        setSourceFiles([]);
        setValidSourceLines(new Map());
        setLineToAddrMap(new Map());
        setAddrToLoc(new Map());
        setDiagnostics([]);
        setCSource("");
        setCFile("");
        setCompileLog(null);
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        setLogicRev((r) => r + 1);
        const hasCdb = await refreshDesktopDebugInfo(sim);
        setFirmwareRev((r) => r + 1);
        const fileName = path.split(/[\\/]/).pop() ?? path;
        const msg = `已加载固件 (热重载已开启): ${fileName}${hasCdb ? " + .cdb" : ""}`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = `固件加载失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [clearAllBpsOnReload, refreshDesktopDebugInfo, pushToast],
  );

  /** 桌面端：调用本地 SDCC 编译 .c 并自动加载 .ihx / .cdb / 源码 */
  const compileDesktopCPath = useCallback(
    async (cPath: string) => {
      const sim = simRef.current;
      if (!sim?.compileAndLoadC) return;
      const fileName = cPath.split(/[\\/]/).pop() ?? cPath;
      setStatus(`正在使用 sdcc 编译 ${fileName}…`);
      setCompileLog(null);
      setDiagnostics([]);
      setCompiling(true);
      try {
        setRunning(false);
        const res = await sim.compileAndLoadC(cPath);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        await refreshDesktopDebugInfo(sim);
        setCdbLoaded(res.cdb_loaded);
        setDiagnostics(parseSdccDiagnostics(res.log));
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        setLogicRev((r) => r + 1);
        setFirmwareRev((r) => r + 1);
        if (res.log.trim().length > 0) {
          setCompileLog({ title: `SDCC 编译输出 (${fileName})`, ok: true, text: res.log });
        }
        const msg = `编译并加载成功: ${fileName}${res.cdb_loaded ? " (已加载 .cdb 源码调试)" : ""}`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setDiagnostics(parseSdccDiagnostics(msg));
        setCompileLog({ title: `SDCC 编译失败 (${fileName})`, ok: false, text: msg });
        setStatus(`SDCC 编译失败: ${fileName}（详见编译日志）`);
        pushToast("error", `SDCC 编译失败: ${fileName}`);
      } finally {
        setCompiling(false);
      }
    },
    [clearAllBpsOnReload, refreshDesktopDebugInfo, pushToast],
  );

  /** 桌面端内置编辑器：保存当前修改并调用 sdcc 编译加载 */
  const handleSaveAndCompileC = useCallback(
    async (fileName: string, content: string, filePath?: string | null): Promise<boolean> => {
      const sim = simRef.current;
      if (!sim?.saveAndCompileC) return false;
      setCompiling(true);
      setStatus(`正在保存并编译 ${fileName}…`);
      setCompileLog(null);
      setDiagnostics([]);
      try {
        setRunning(false);
        const res = await sim.saveAndCompileC(fileName, content, filePath);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        const hasCdb = await refreshDesktopDebugInfo(sim);
        if (!hasCdb) {
          setCFile(fileName);
          setCSource(content);
          setSourceFiles([{ name: fileName, path: filePath ?? null, text: content }]);
        }
        setCdbLoaded(res.cdb_loaded);
        setDiagnostics(parseSdccDiagnostics(res.log));
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        setLogicRev((r) => r + 1);
        setFirmwareRev((r) => r + 1);
        if (res.log.trim().length > 0) {
          setCompileLog({ title: `SDCC 编译输出 (${fileName})`, ok: true, text: res.log });
        }
        const msg = `保存并编译成功: ${fileName}${res.cdb_loaded ? " (已更新 .cdb 源码映射)" : ""}`;
        setStatus(msg);
        pushToast("success", msg);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setDiagnostics(parseSdccDiagnostics(msg));
        setCompileLog({ title: `SDCC 编译失败 (${fileName})`, ok: false, text: msg });
        setStatus(`SDCC 编译失败: ${fileName}（已在源码行标红）`);
        pushToast("error", `SDCC 编译失败: ${fileName}`);
        return false;
      } finally {
        setCompiling(false);
      }
    },
    [clearAllBpsOnReload, refreshDesktopDebugInfo, pushToast],
  );

  /** 内置编辑器纯本地更新源码内容（Web 端或新建模板） */
  const handleSourceChange = useCallback((fileName: string, content: string) => {
    setCFile(fileName);
    setCSource(content);
    setSourceFiles((prev) => {
      if (prev.length === 0) return [{ name: fileName, text: content }];
      const exists = prev.some((f) => f.name === fileName);
      return exists
        ? prev.map((f) => (f.name === fileName ? { ...f, text: content } : f))
        : [...prev, { name: fileName, text: content }];
    });
    setDiagnostics([]);
    setStatus(`已更新源码缓冲区: ${fileName}`);
  }, []);

  const handleOpenFirmwareClick = useCallback(async () => {
    const sim = simRef.current;
    if (desktopMode && sim?.pickFile) {
      if (pickingFileRef.current) return;
      pickingFileRef.current = true;
      try {
        const path = await sim.pickFile("选择固件 (.hex / .ihx / .elf / .bin)", "MCU Firmware", ["hex", "ihx", "elf", "bin"]);
        if (path) {
          const lower = path.toLowerCase();
          if ((lower.endsWith(".elf") || lower.endsWith(".bin")) && sim.loadFirmwareFile) {
            setRunning(false);
            const fmt = lower.endsWith(".elf") ? "elf" : "bin";
            await sim.loadFirmwareFile(path, fmt, mcuProfile?.id, mcuProfile?.flashBase);
            boardRef.current?.renderer.reset();
            boardRef.current?.syncInputs();
            clearAllBpsOnReload();
            setLogicRev((r) => r + 1);
            setFirmwareRev((r) => r + 1);
            const fileName = path.split(/[\\/]/).pop() ?? path;
            pushToast("success", `已加载固件: ${fileName}`);
          } else {
            await loadDesktopHexPath(path);
          }
        }
      } catch (err) {
        const msg = `打开固件失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      } finally {
        pickingFileRef.current = false;
      }
      return;
    }
    fileInputRef.current?.click();
  }, [desktopMode, loadDesktopHexPath, mcuProfile, clearAllBpsOnReload, pushToast]);

  const handleCompileCClick = useCallback(async () => {
    const sim = simRef.current;
    if (!sim?.pickFile || compiling || pickingFileRef.current) return;
    pickingFileRef.current = true;
    let path: string | null = null;
    try {
      path = await sim.pickFile("选择 8051 C 源文件 (.c)", "C 源文件", ["c"]);
    } catch (err) {
      const msg = `打开文件选择框失败: ${err instanceof Error ? err.message : String(err)}`;
      setStatus(msg);
      pushToast("error", msg);
      return;
    } finally {
      pickingFileRef.current = false;
    }
    if (path) await compileDesktopCPath(path);
  }, [compileDesktopCPath, compiling, pushToast]);

  const handleSelectSourceFile = useCallback(
    (name: string) => {
      const found = sourceFiles.find((f) => f.name === name);
      if (found) {
        setCFile(found.name);
        setCSource(found.text);
      }
    },
    [sourceFiles],
  );

  /** 统一导入浏览器文件（拖拽与按钮选择共用） */
  const importBrowserFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      const name = file.name.toLowerCase();
      if (name.endsWith(".json")) {
        await importBoardFromFile(file);
        return;
      }
      if (name.endsWith(".hex") || name.endsWith(".ihx") || name.endsWith(".elf") || name.endsWith(".bin")) {
        if (!sim) return;
        try {
          setRunning(false);
          if (name.endsWith(".elf") || name.endsWith(".bin")) {
            if (!sim.loadFirmwareBytes) {
              throw new Error("当前后端不支持加载二进制固件");
            }
            const bytes = new Uint8Array(await file.arrayBuffer());
            const isElf = name.endsWith(".elf") || (bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46);
            await sim.loadFirmwareBytes(isElf ? "elf" : "bin", bytes, mcuProfile?.flashBase ?? 0);
          } else {
            const hexText = await file.text();
            await sim.loadHex(hexText);
          }
          boardRef.current?.renderer.reset();
          boardRef.current?.syncInputs();
          clearAllBpsOnReload();
          setSourceFiles([]);
          setValidSourceLines(new Map());
          setLineToAddrMap(new Map());
          setAddrToLoc(new Map());
          setDiagnostics([]);
          setCSource("");
          setCFile("");
          setCdbLoaded(false);
          setCompileLog(null);
          setStepDeltaCycles(0);
          prevStepCyclesRef.current = null;
          logicCaptureRef.current.reset();
          setLogicRev((r) => r + 1);
          setFirmwareRev((r) => r + 1);
          const msg = `已加载固件: ${file.name}`;
          setStatus(msg);
          pushToast("success", msg);
        } catch (err) {
          const msg = `固件加载失败: ${err instanceof Error ? err.message : String(err)}`;
          setStatus(msg);
          pushToast("error", msg);
        }
        return;
      }
      if (name.endsWith(".cdb")) {
        if (!sim || !sim.loadCdb) return;
        try {
          const cdbText = await file.text();
          sim.loadCdb(cdbText);
          const maps = parseCdbMaps(cdbText);
          setValidSourceLines(maps.validLines);
          setLineToAddrMap(maps.lineToAddr);
          setAddrToLoc(maps.addrToLoc);
          setCdbLoaded(true);
          const msg = `已加载调试信息: ${file.name}`;
          setStatus(msg);
          pushToast("success", msg);
        } catch (err) {
          const msg = `调试信息加载失败: ${err instanceof Error ? err.message : String(err)}`;
          setStatus(msg);
          pushToast("error", msg);
        }
        return;
      }
      if (name.endsWith(".c")) {
        try {
          const cText = await file.text();
          setCSource(cText);
          setCFile(file.name);
          setSourceFiles([{ name: file.name, text: cText }]);
          setRightTab("source");
          const msg = `已导入 C 源码: ${file.name}`;
          setStatus(msg);
          pushToast("info", msg);
        } catch (err) {
          const msg = `C 源码导入失败: ${err instanceof Error ? err.message : String(err)}`;
          setStatus(msg);
          pushToast("error", msg);
        }
        return;
      }
      const msg = "不支持的文件类型：仅支持 .json / .hex / .ihx / .elf / .bin / .cdb / .c";
      setStatus(msg);
      pushToast("warning", msg);
    },
    [importBoardFromFile, clearAllBpsOnReload, mcuProfile, pushToast],
  );

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      e.preventDefault();
      setDragActive(false);
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      for (let i = 0; i < files.length; i++) {
        await importBrowserFile(files[i]);
      }
    },
    [importBrowserFile],
  );

  /** 加载示例固件 */
  const loadExample = useCallback(
    async (id: string) => {
      const sim = simRef.current;
      if (!sim || !id) return;
      setExampleId(id);
      const ex = EXAMPLE_FIRMWARE.find((e) => e.id === id);
      if (!ex) return;
      if (ex.recommendedBoard && ex.recommendedBoard !== presetId) {
        await loadBoard(ex.recommendedBoard);
      }
      try {
        setRunning(false);
        if (ex.format === "bin" && ex.binHex) {
          if (!sim.loadFirmwareBytes) {
            throw new Error("当前后端不支持加载二进制固件");
          }
          const bytes = decodeExampleBinHex(ex.binHex);
          await sim.loadFirmwareBytes("bin", bytes, ex.baseAddr ?? 0);
        } else {
          await sim.loadHex(ex.hexText);
        }
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        if (ex.cdbText && sim.loadCdb) {
          sim.loadCdb(ex.cdbText);
          const maps = parseCdbMaps(ex.cdbText);
          setValidSourceLines(maps.validLines);
          setLineToAddrMap(maps.lineToAddr);
          setAddrToLoc(maps.addrToLoc);
          setCdbLoaded(true);
        } else {
          sim.loadCdb?.("");
          setValidSourceLines(new Map());
          setLineToAddrMap(new Map());
          setAddrToLoc(new Map());
          setCdbLoaded(false);
        }
        setDiagnostics([]);
        setCFile(ex.sourceFile);
        setCSource(ex.sourceCode);
        setSourceFiles([{ name: ex.sourceFile, text: ex.sourceCode }]);
        setCompileLog(null);
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        setLogicRev((r) => r + 1);
        setFirmwareRev((r) => r + 1);
        const msg = ex.cdbText
          ? `已加载示例: ${ex.name} (含 C 源码与 .cdb)`
          : `已加载示例: ${ex.name} (含 C 参考源码)`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = `示例加载失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [loadBoard, presetId, clearAllBpsOnReload, pushToast],
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleFileInput = useCallback(
    (e: Event) => {
      const input = e.currentTarget as HTMLInputElement;
      const files = input.files;
      if (files) {
        void (async () => {
          for (let i = 0; i < files.length; i++) {
            await importBrowserFile(files[i]);
          }
        })();
      }
      input.value = "";
    },
    [importBrowserFile],
  );

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    setDragActive(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragActive(false);
  }, []);

  /** 仿真控制动作（按钮与快捷键共用） */
  const handlePlay = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    prevStepCyclesRef.current = null;
    setStepDeltaCycles(0);
    setJumpAddrBoth(null);
    sim.play();
    setRunning(true);
  }, [setJumpAddrBoth]);

  const handlePause = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    sim.pause();
    boardRef.current?.pause();
    setRunning(false);
  }, []);

  const handleStep = useCallback(
    (useSourceStep = false) => {
      const sim = simRef.current;
      if (!sim) return;
      prevStepCyclesRef.current = lastCyclesRef.current;
      setJumpAddrBoth(null);
      setRunning(false);
      if (useSourceStep && cdbLoaded) void sim.stepSource(1);
      else sim.step();
    },
    [cdbLoaded, setJumpAddrBoth],
  );

  const handleStepSource = useCallback(
    (mode: 0 | 1 | 2) => {
      const sim = simRef.current;
      if (!sim) return;
      prevStepCyclesRef.current = lastCyclesRef.current;
      setJumpAddrBoth(null);
      setRunning(false);
      void sim.stepSource(mode);
    },
    [setJumpAddrBoth],
  );

  const handleManualSnapshotRefresh = useCallback((snap: CpuSnapshot) => {
    setLastSnapshot(snap);
    boardRef.current?.renderer.onFrame({ snapshot: snap, events: [], frameCycles: 0 });
  }, []);

  const handleReset = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    prevStepCyclesRef.current = null;
    setStepDeltaCycles(0);
    sim.reset();
    boardRef.current?.renderer.reset();
    boardRef.current?.syncInputs();
    logicCaptureRef.current.reset();
    setLogicRev((r) => r + 1);
    setRunning(false);
    setJumpAddrBoth(null);
    setFirmwareRev((r) => r + 1);
  }, [setJumpAddrBoth]);

  /** 切换某地址断点 */
  const toggleBreakpoint = useCallback((addr: number) => {
    const sim = simRef.current;
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (next.has(addr)) {
        next.delete(addr);
        sim?.setBreakpoint(addr, false);
      } else {
        next.add(addr);
        sim?.setBreakpoint(addr, true);
      }
      return next;
    });
  }, []);

  const clearBreakpoints = useCallback(() => {
    const sim = simRef.current;
    setBreakpoints((prev) => {
      for (const addr of prev) sim?.setBreakpoint(addr, false);
      return new Set();
    });
    setBpResetRev((r) => r + 1);
    setJumpAddrBoth(null);
  }, [setJumpAddrBoth]);

  const syncBreakpointSet = useCallback((addr: number, enabled: boolean) => {
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (enabled) next.add(addr);
      else next.delete(addr);
      return next;
    });
  }, []);

  const handleJumpTo = useCallback(
    (addr: number) => {
      setBottomTab("disasm");
      setJumpAddrBoth(addr);
      if (bottomCollapsed) {
        setBottomCollapsed(false);
        writeStored(STORAGE_KEYS.bottomCollapsed, "false");
      }
    },
    [setJumpAddrBoth, bottomCollapsed],
  );

  /** 反汇编 -> C 源码联动跳转 */
  const handleJumpToSource = useCallback(
    (file: string, line: number) => {
      setRightTab("source");
      const found = sourceFiles.find((sf) => sf.name === file);
      if (found && found.name !== cFile) {
        setCFile(found.name);
        setCSource(found.text);
      }
      setSourceFocusReq({ file, line, seq: Date.now() });
    },
    [sourceFiles, cFile],
  );

  const handleUartTxBytes = useCallback(
    (count: number) => {
      if (rightTab !== "uart") {
        setUnreadUart((n) => n + count);
      }
    },
    [rightTab],
  );

  const selectRightTab = useCallback((tab: RightTab) => {
    setRightTab(tab);
    if (tab === "uart") setUnreadUart(0);
  }, []);

  const toggleBottomCollapsed = useCallback(() => {
    setBottomCollapsed((cur) => {
      const next = !cur;
      writeStored(STORAGE_KEYS.bottomCollapsed, String(next));
      return next;
    });
  }, []);

  /** 键盘快捷键（模态窗打开时交由模态窗自行处理 Escape） */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (mcuModalOpen || boardBuilderOpen) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const sim = simRef.current;
      if (!sim) return;
      if (e.key === "F5" && !e.shiftKey) {
        e.preventDefault();
        if (running) handlePause();
        else handlePlay();
      } else if (e.key === "F5" && e.shiftKey) {
        e.preventDefault();
        handleReset();
      } else if (e.key === "F10") {
        e.preventDefault();
        handleStep(cdbLoaded);
      } else if (e.key === "F11" && cdbLoaded) {
        e.preventDefault();
        handleStepSource(e.shiftKey ? 2 : 0);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [running, cdbLoaded, mcuModalOpen, boardBuilderOpen, handlePlay, handlePause, handleReset, handleStep, handleStepSource]);

  /** 断点命中后自动定位反汇编面板 */
  const onBreakpointHit = useCallback(
    (bpPc: number) => {
      const msg = `断点命中 PC=0x${bpPc.toString(16).toUpperCase().padStart(4, "0")}`;
      setStatus(msg);
      pushToast("warning", msg);
      boardRef.current?.pause();
      setRunning(false);
      setBottomTab("disasm");
      setJumpAddrBoth(bpPc);
      setBottomCollapsed((cur) => {
        if (cur) writeStored(STORAGE_KEYS.bottomCollapsed, "false");
        return false;
      });
    },
    [setJumpAddrBoth, pushToast],
  );
  const onBreakpointHitRef = useRef(onBreakpointHit);
  onBreakpointHitRef.current = onBreakpointHit;

  // 后端初始化
  useEffect(() => {
    const sim = createSimulatorBackend();
    simRef.current = sim;
    sim.speedMultiplier = speed;

    logicCaptureRef.current.onTriggerHit = (cyc) => {
      setLogicRev((r) => r + 1);
      pushToast("info", `逻辑分析仪触发命中并冻结 (cycle ${cyc.toLocaleString()})`);
    };

    sim.onReady = () => {
      setStatus("就绪");
      void (async () => {
        try {
          const list = await sim.listMcuProfiles();
          setMcuProfiles(list);
        } catch {
          // 忽略列表获取失败
        }
        if (!boardInitRef.current && canvasRef.current) {
          boardInitRef.current = true;
          const config = BOARD_PRESETS[PRESET_IDS[0]];
          if (config) {
            await loadBoard(PRESET_IDS[0]);
            return;
          }
        }
        sim.reset();
        try {
          const prof = await sim.getMcuProfile();
          setMcuProfile(prof);
          setCyclesPerMachine(prof.cyclesPerMachine);
        } catch {
          // ignore
        }
      })();
    };

    sim.onFrame = (payload: FramePayload) => {
      frameCountRef.current++;
      const totalCyc = Number(payload.snapshot.totalCycles);
      lastCyclesRef.current = totalCyc;
      if (prevStepCyclesRef.current !== null) {
        const delta = totalCyc - prevStepCyclesRef.current;
        setStepDeltaCycles(delta > 0 ? delta : 0);
        prevStepCyclesRef.current = null;
      }
      setLastSnapshot(payload.snapshot);
      const newWifi = payload.events.filter((ev) => ev.kind === EventKind.WifiEvent);
      if (newWifi.length > 0) {
        setWifiEvents((prev) => {
          const added = newWifi.map((ev, idx) => {
            const sub = ev.pinOrSub ?? 0;
            const ip = [
              (ev.value >>> 24) & 0xff,
              (ev.value >>> 16) & 0xff,
              (ev.value >>> 8) & 0xff,
              ev.value & 0xff,
            ].join(".");
            const label =
              sub === 1
                ? `STA CONNECTED (${ip})`
                : sub === 2
                  ? "STA AUTH_FAIL"
                  : sub === 3
                    ? `SCAN_DONE (found=${ev.value})`
                    : "STA DISCONNECTED";
            return { id: Date.now() + idx + Math.random(), sub, value: ev.value, label };
          });
          return [...added, ...prev].slice(0, 100);
        });
      }
      logicCaptureRef.current.pushFrame(payload);
      if (!bottomCollapsedRef.current && bottomTabRef.current === "logic") {
        setLogicRev((r) => r + 1);
      }
      if (boardRef.current) {
        boardRef.current.renderer.onFrame(payload);
      }
    };

    sim.onBreakpoint = (bpPc: number) => onBreakpointHitRef.current(bpPc);

    sim.onError = (msg: string) => {
      setStatus(`错误: ${msg}`);
      pushToast("error", `错误: ${msg}`);
      sim.pause();
      boardRef.current?.pause();
      setRunning(false);
    };

    sim.onHexReloaded = ({ path, bytes }) => {
      const fileName = path.split(/[\\/]/).pop() ?? path;
      boardRef.current?.renderer.reset();
      boardRef.current?.syncInputs();
      void refreshDesktopDebugInfo(sim);
      setStepDeltaCycles(0);
      prevStepCyclesRef.current = null;
      logicCaptureRef.current.reset();
      setLogicRev((r) => r + 1);
      setFirmwareRev((r) => r + 1);
      const msg = `已热重载固件: ${fileName} (${bytes} B)`;
      setStatus(msg);
      pushToast("info", msg);
    };

    setBackend(sim);

    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      boardInitRef.current = false;
      sim.dispose();
      simRef.current = null;
      boardRef.current?.dispose();
      boardRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 桌面端原生文件拖拽支持 */
  useEffect(() => {
    if (!desktopMode) return;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setDragActive(true);
        } else if (event.payload.type === "leave") {
          setDragActive(false);
        } else if (event.payload.type === "drop") {
          setDragActive(false);
          const sim = simRef.current;
          for (const path of event.payload.paths) {
            const lower = path.toLowerCase();
            if (lower.endsWith(".c")) {
              await compileDesktopCPath(path);
            } else if (lower.endsWith(".hex") || lower.endsWith(".ihx")) {
              await loadDesktopHexPath(path);
            } else if ((lower.endsWith(".elf") || lower.endsWith(".bin")) && sim?.loadFirmwareFile) {
              setRunning(false);
              await sim.loadFirmwareFile(path, lower.endsWith(".elf") ? "elf" : "bin", mcuProfile?.id, mcuProfile?.flashBase);
              boardRef.current?.renderer.reset();
              boardRef.current?.syncInputs();
              clearAllBpsOnReload();
              setLogicRev((r) => r + 1);
              setFirmwareRev((r) => r + 1);
              pushToast("success", `已加载固件: ${path.split(/[\\/]/).pop() ?? path}`);
            } else if (lower.endsWith(".json") && sim?.readBoardJson) {
              try {
                const jsonText = await sim.readBoardJson(path);
                const config = JSON.parse(jsonText) as BoardConfig;
                const { warnings } = validateBoardConfig(config);
                await applyBoardConfig(config, null);
                if (warnings.length > 0) {
                  const msg = `已导入板卡: ${config.name}（共享引脚提示：${warnings.join("；")}）`;
                  setStatus(msg);
                  pushToast("warning", msg);
                } else {
                  pushToast("success", `已导入板卡: ${config.name}`);
                }
              } catch (err) {
                const msg = `板卡导入失败: ${err instanceof Error ? err.message : String(err)}`;
                setStatus(msg);
                pushToast("error", msg);
              }
            }
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [desktopMode, compileDesktopCPath, loadDesktopHexPath, applyBoardConfig, clearAllBpsOnReload, mcuProfile, pushToast]);

  /** 编译输出标签：桌面端常驻，Web 端仅在有日志时出现 */
  const showBuildTab = desktopMode || compileLog !== null;
  const activeBottomTab: BottomTab = bottomTab === "build" && !showBuildTab ? "disasm" : bottomTab;

  const activePcHex = (jumpAddr ?? lastSnapshot?.pc ?? 0)
    .toString(16)
    .toUpperCase()
    .padStart(4, "0");

  const toastStyle = (() => {
    if (!toast) return null;
    if (toast.kind === "success")
      return { bg: "rgba(22, 163, 74, 0.22)", border: "#22c55e", color: "#bbf7d0" };
    if (toast.kind === "warning")
      return { bg: "rgba(245, 158, 11, 0.22)", border: "#f59e0b", color: "#fde68a" };
    if (toast.kind === "error")
      return { bg: "rgba(220, 38, 38, 0.24)", border: "#ef4444", color: "#fecaca" };
    return { bg: "rgba(59, 130, 246, 0.2)", border: "#3b82f6", color: "#bfdbfe" };
  })();

  return (
    <div className="app-shell">
      <TopToolbar
        backendReady={backend !== null}
        desktopMode={desktopMode}
        compiling={compiling}
        running={running}
        exampleId={exampleId}
        presetId={presetId}
        mcuProfile={mcuProfile}
        clockHz={clockHz}
        speed={speed}
        cdbLoaded={cdbLoaded}
        onSelectExample={(v) => {
          if (v) void loadExample(v);
          else setExampleId("");
        }}
        onOpenFirmware={() => void handleOpenFirmwareClick()}
        onCompileC={() => void handleCompileCClick()}
        onSelectBoard={(id) => void loadBoard(id)}
        onOpenBoardBuilder={() => setBoardBuilderOpen(true)}
        onOpenMcuPicker={() => setMcuModalOpen(true)}
        onClockHzChange={handleClockHzChange}
        onPlay={handlePlay}
        onPause={handlePause}
        onStep={() => handleStep(cdbLoaded)}
        onReset={handleReset}
        onSpeedChange={handleSpeedChange}
      />

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".json,.hex,.ihx,.elf,.bin,.cdb,.c"
        style={{ display: "none" }}
        onChange={handleFileInput}
      />

      <main
        className="workspace-main"
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {dragActive && (
          <div
            style={{
              position: "absolute",
              inset: 12,
              zIndex: 900,
              border: "2px dashed var(--accent)",
              borderRadius: 10,
              background: "rgba(11, 14, 20, 0.86)",
              color: "#60a5fa",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 15,
              fontWeight: 600,
              pointerEvents: "none",
            }}
          >
            松手以导入 board.json / .hex / .ihx / .elf / .bin / .cdb / .c
          </div>
        )}

        {/* 左侧主区：自适应缩放的虚拟开发板舞台 + 底部可缩放抽屉 */}
        <section className="pane-left" ref={paneLeftRef}>
          <div className="board-stage-wrap">
            <div
              className="board-stage"
              ref={stageRef}
              style={{ display: viewMode === "2d" ? undefined : "none" }}
            >
              <div className="board-canvas-frame">
                <canvas ref={canvasRef} className="board-canvas" />
              </div>
            </div>
            {viewMode === "3d" && (
              <Board3DCanvas
                board={boardRef.current}
                config={activeBoardConfig}
                mcuLabel={mcuProfile?.name ?? activeBoardConfig?.mcu.model ?? "STC89C52RC"}
                clockLabel={formatClockMHz(clockHz)}
                boardRev={boardRev}
                cameraReq={cameraReq}
              />
            )}
            {activeBoardConfig && (
              <div className="zoom-control" title="视图与板卡缩放">
                <button
                  type="button"
                  className={`zoom-btn${viewMode === "2d" ? " active" : ""}`}
                  onClick={() => changeViewMode("2d")}
                  title="切换到 2D 平面开发板画布"
                >
                  2D
                </button>
                <button
                  type="button"
                  className={`zoom-btn${viewMode === "3d" ? " active" : ""}`}
                  onClick={() => changeViewMode("3d")}
                  title="切换到 3D 交互开发板模型"
                >
                  3D
                </button>
                <span className="zoom-divider" />
                {viewMode === "2d" ? (
                  <>
                    <span className="zoom-value">{Math.round(boardScale * 100)}%</span>
                    <button
                      type="button"
                      className={`zoom-btn${zoomMode === "fit" ? " active" : ""}`}
                      onClick={() => changeZoomMode("fit")}
                      title="按可用空间自动缩放板卡"
                    >
                      适应
                    </button>
                    <button
                      type="button"
                      className={`zoom-btn${zoomMode === "actual" ? " active" : ""}`}
                      onClick={() => changeZoomMode("actual")}
                      title="按 board.json 原始尺寸 1:1 显示"
                    >
                      1:1
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="zoom-btn"
                      onClick={() =>
                        setCameraReq((r) => ({ preset: "iso", seq: (r?.seq ?? 0) + 1 }))
                      }
                      title="复位到 3/4 斜视视角"
                    >
                      斜视
                    </button>
                    <button
                      type="button"
                      className="zoom-btn"
                      onClick={() =>
                        setCameraReq((r) => ({ preset: "top", seq: (r?.seq ?? 0) + 1 }))
                      }
                      title="切换到正上方俯视视角"
                    >
                      俯视
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {!bottomCollapsed && (
            <div
              className={`split-handle-h${draggingSplit === "h" ? " dragging" : ""}`}
              onPointerDown={() => setDraggingSplit("h")}
              title="上下拖拽调整底部面板高度"
            />
          )}

          <div
            className={`bottom-drawer${bottomCollapsed ? "" : " expanded"}`}
            style={{ height: bottomCollapsed ? DRAWER_COLLAPSED_H : `${bottomRatio * 100}%` }}
          >
            <div className="bottom-drawer-header">
              <div className="tab-bar">
                {(
                  [
                    { id: "disasm", label: "反汇编" },
                    { id: "logic", label: "逻辑分析仪" },
                    ...(showBuildTab ? [{ id: "build", label: "编译输出" }] : []),
                  ] as Array<{ id: BottomTab; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    className={`tab-btn${activeBottomTab === tab.id && !bottomCollapsed ? " active" : ""}`}
                    onClick={() => {
                      setBottomTab(tab.id);
                      if (bottomCollapsed) toggleBottomCollapsed();
                    }}
                  >
                    <span>{tab.label}</span>
                    {tab.id === "build" && compileLog && (
                      <span
                        className="tab-dot"
                        style={{ background: compileLog.ok ? "var(--warning)" : "var(--danger)" }}
                      />
                    )}
                  </button>
                ))}
              </div>
              <div className="drawer-meta">
                {activeBottomTab === "disasm" && (
                  <>
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                        color: jumpAddr !== null ? "#fbbf24" : "var(--text-secondary)",
                      }}
                    >
                      {jumpAddr !== null ? `查看 0x${activePcHex}` : `PC 0x${activePcHex}`}
                    </span>
                    {breakpoints.size > 0 && (
                      <span
                        style={{
                          padding: "0 6px",
                          borderRadius: 9,
                          background: "rgba(239,68,68,0.18)",
                          color: "#f87171",
                          fontSize: 10,
                        }}
                      >
                        {breakpoints.size} 断点
                      </span>
                    )}
                  </>
                )}
                {activeBottomTab === "logic" && (
                  <span
                    style={{
                      fontSize: 11,
                      color: "var(--text-muted)",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    P0–P3 全端口边沿采样 · 滚轮缩放 · 左键设 A/B 游标测频
                  </span>
                )}
                {activeBottomTab === "build" && compileLog && (
                  <strong
                    style={{
                      fontSize: 11,
                      color: compileLog.ok ? "#fbbf24" : "#f87171",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {compileLog.title}
                  </strong>
                )}
              </div>
              <div className="drawer-actions">
                {activeBottomTab === "build" && compileLog && !bottomCollapsed && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setCompileLog(null)}
                    title="清除编译输出"
                  >
                    清除
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={toggleBottomCollapsed}
                  title={bottomCollapsed ? "展开底部面板" : "收起底部面板"}
                >
                  {bottomCollapsed ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                  <span>{bottomCollapsed ? "展开" : "收起"}</span>
                </button>
              </div>
            </div>

            {!bottomCollapsed && backend && (
              <div className="bottom-drawer-body">
                {activeBottomTab === "disasm" && (
                  <DisasmPanel
                    backend={backend}
                    snapshot={lastSnapshot}
                    running={running}
                    revision={firmwareRev}
                    breakpoints={breakpoints}
                    onToggleBreakpoint={toggleBreakpoint}
                    onClearBreakpoints={clearBreakpoints}
                    onJumpTo={handleJumpTo}
                    onBackToPc={() => setJumpAddrBoth(null)}
                    onStepInstruction={() => handleStep(false)}
                    jumpAddr={jumpAddr}
                    addrToLoc={addrToLoc}
                    onJumpToSource={handleJumpToSource}
                  />
                )}
                {activeBottomTab === "logic" && (
                  <LogicAnalyzerDrawer
                    capture={logicCaptureRef.current}
                    revision={logicRev}
                    clockHz={clockHz}
                    cyclesPerMachine={cyclesPerMachine}
                    boardConfig={activeBoardConfig}
                    mcuProfile={mcuProfile}
                  />
                )}
                {activeBottomTab === "build" &&
                  (compileLog ? (
                    <pre className="build-log">{compileLog.text}</pre>
                  ) : (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", padding: "6px 2px" }}>
                      暂无编译输出。使用顶部“编译 .c”或在源码页 Ctrl+S 保存编译后，SDCC 日志会显示在这里。
                    </div>
                  ))}
              </div>
            )}
          </div>
        </section>

        {/* 左右分栏拖拽条 */}
        <div
          className={`split-handle-v${draggingSplit === "v" ? " dragging" : ""}`}
          onPointerDown={() => setDraggingSplit("v")}
          title="左右拖拽调整检查面板宽度"
        />

        {/* 右侧检查工作区 */}
        <aside className="pane-right" style={{ width: `${rightRatio * 100}%` }}>
          <div className="tab-bar tab-bar-top tab-bar-fill">
            {(
              [
                { id: "regs", label: "寄存器" },
                { id: "pinout", label: "芯片引脚" },
                { id: "source", label: "源码", dot: cdbLoaded },
                { id: "uart", label: "串口", badge: unreadUart },
                ...(mcuProfile?.supportsWifi || mcuProfile?.runtimeEngine === "qemu"
                  ? ([{ id: "wifi", label: "网络" }] as const)
                  : []),
                { id: "help", label: "说明" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`tab-btn${rightTab === tab.id ? " active" : ""}`}
                onClick={() => selectRightTab(tab.id)}
              >
                <span>{tab.label}</span>
                {"dot" in tab && tab.dot && (
                  <span className="tab-dot" style={{ background: "var(--success)" }} title="已加载 .cdb 调试信息" />
                )}
                {"badge" in tab && tab.badge > 0 && (
                  <span className="tab-badge">{tab.badge > 99 ? "99+" : tab.badge}</span>
                )}
              </button>
            ))}
          </div>

          <div className="right-tab-body">
            {/* 寄存器 + 内存（常驻挂载保持状态） */}
            <div
              style={{
                display: rightTab === "regs" ? "flex" : "none",
                flexDirection: "column",
                gap: 14,
              }}
            >
              {backend && (
                <RegisterPanel
                  backend={backend}
                  snapshot={lastSnapshot}
                  running={running}
                  mcuProfile={mcuProfile}
                  onSnapshotRefresh={handleManualSnapshotRefresh}
                />
              )}
              <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 12 }}>
                <h2 style={{ fontSize: 14, margin: "0 0 8px", color: "var(--cyan)" }}>
                  内存查看器
                </h2>
                {backend && (
                  <MemoryPanel
                    backend={backend}
                    snapshot={lastSnapshot}
                    running={running}
                    mcuProfile={mcuProfile}
                    revision={firmwareRev}
                    onSnapshotRefresh={handleManualSnapshotRefresh}
                  />
                )}
              </div>
            </div>

            {/* 芯片引脚图 + 板卡连线检查 (P1) */}
            <div
              style={{
                display: rightTab === "pinout" ? "flex" : "none",
                flexDirection: "column",
                gap: 10,
              }}
            >
              {backend && (
                <PinoutPanel
                  backend={backend}
                  snapshot={lastSnapshot}
                  running={running}
                  mcuProfile={mcuProfile}
                  boardConfig={activeBoardConfig}
                  clockHz={clockHz}
                  onOpenMcuPicker={() => setMcuModalOpen(true)}
                  onSnapshotRefresh={handleManualSnapshotRefresh}
                />
              )}
            </div>

            {/* 源码调试 + Watch */}
            <div
              style={{
                display: rightTab === "source" ? "flex" : "none",
                flexDirection: "column",
                gap: 10,
              }}
            >
              {backend && (
                <SourceDebugPanel
                  backend={backend}
                  snapshot={lastSnapshot}
                  running={running}
                  revision={firmwareRev}
                  cSource={cSource}
                  cFile={cFile}
                  sourceFiles={sourceFiles}
                  onSelectFile={handleSelectSourceFile}
                  cdbLoaded={cdbLoaded}
                  validLines={validSourceLines.get(cFile)}
                  lineToAddr={lineToAddrMap.get(cFile)}
                  breakpoints={breakpoints}
                  focusRequest={sourceFocusReq}
                  diagnostics={diagnostics}
                  desktopMode={desktopMode}
                  compiling={compiling}
                  bpResetRev={bpResetRev}
                  onSyncBreakpoint={syncBreakpointSet}
                  onJumpToDisasm={handleJumpTo}
                  onStepSource={handleStepSource}
                  onSaveAndCompile={handleSaveAndCompileC}
                  onSourceChange={handleSourceChange}
                />
              )}
            </div>

            {/* 串口终端 */}
            <div
              style={{
                display: rightTab === "uart" ? "flex" : "none",
                flexDirection: "column",
                gap: 10,
              }}
            >
              {backend && (
                <UartPanel
                  backend={backend}
                  snapshot={lastSnapshot}
                  clockHz={clockHz}
                  mcuProfile={mcuProfile}
                  onTxBytes={handleUartTxBytes}
                />
              )}
            </div>

            {/* Wi-Fi 与虚拟网络（ESP32 QEMU / Wi-Fi MCU） */}
            <div
              style={{
                display: rightTab === "wifi" ? "flex" : "none",
                flexDirection: "column",
                gap: 10,
              }}
            >
              {backend && (
                <WifiNetworkPanel
                  backend={backend}
                  snapshot={lastSnapshot}
                  mcuProfile={mcuProfile}
                  desktopMode={desktopMode}
                  defaultSsid={activeBoardConfig?.network?.defaultSsid}
                  wifiEvents={wifiEvents}
                />
              )}
            </div>

            {/* 说明 */}
            <div
              style={{
                display: rightTab === "help" ? "flex" : "none",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <h2 style={{ fontSize: 14, margin: 0, color: "var(--cyan)" }}>使用说明</h2>
              <ul
                style={{
                  fontSize: 12,
                  color: "var(--text-primary)",
                  lineHeight: "1.65",
                  margin: 0,
                  paddingLeft: 16,
                }}
              >
                <li>
                  <strong>工作台布局：</strong> 左右/上下分割线可拖拽，尺寸按窗口比例自动保存；板卡舞台右下角支持在 2D（适应 / 1:1）与 3D 交互开发板（斜视 / 俯视、自由旋转缩放、直接点击器件）之间一键切换；顶部工具栏集中管理固件、MCU、晶振频率与全局仿真倍速，窄屏时按钮只显示图标
                </li>
                <li>
                  <strong>MCU 与晶振配置：</strong> 点击顶部芯片按钮（或底栏型号标签）打开 MCU 规格弹窗；支持在线调整晶振频率并保留已加载固件
                </li>
                <li>
                  <strong>SFR 位域解码：</strong> 在“寄存器”标签页单击核心 SFR（如 TMOD、IE、SCON、T2CON、AUXR、WDT_CONTR），可查看每位功能及配置摘要，暂停态可直接点击翻转位
                </li>
                <li>
                  <strong>芯片引脚与连线：</strong> 在“芯片引脚”标签页查看实时 DIP-40 电平、板卡外设连线映射，支持悬停外设高亮引脚及暂停态翻转端口 Latch 位
                </li>
                <li>
                  <strong>C 源码编辑与双向联动：</strong> “源码”页支持语法高亮、内置编辑器（桌面端 Ctrl+S 保存并用 sdcc 编译重载、Web 端应用/导出 .c），点击行末地址可跳反汇编，点击反汇编行源码标签可跳回 C 行
                </li>
                <li>
                  <strong>多通道逻辑分析仪与板卡编辑器：</strong> 底部抽屉可在反汇编、跨端口多通道波形采集（支持边沿触发与 A/B 游标测频）与 SDCC 编译输出之间切换；顶部“编辑板卡”支持可视化拖拽编排外设并导出 board.json
                </li>
                <li>
                  <strong>虚拟外设：</strong> led-array、seven-seg-4、lcd1602、matrix-keypad、push-buttons、dip-switch、buzzer、logic-analyzer（滚轮缩放时间轴）、led-matrix-8x8、shift-595、stepper、rgb-led、dc-motor、rotary-encoder、ds18b20、at24c02、ds1302、oled-ssd1306、ws2812-strip、adc-pot
                </li>
                <li>
                  <strong>本地与桌面编译：</strong> 拖拽 .hex/.ihx/.elf/.bin/.cdb/.c/.json 到窗口即可导入；桌面端支持 sdcc 一键编译及固件变更热重载
                </li>
                <li>
                  <strong>快捷键：</strong> F5 运行/暂停 · Shift+F5 复位 · F10 单步/步过 · F11 步入 · Shift+F11 跳出
                </li>
              </ul>
              <p style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                当前运行后端：{desktopMode ? "Tauri 原生桌面后端" : "WebAssembly (Worker) 后端"}
              </p>
            </div>
          </div>
        </aside>
      </main>

      <StatusBar
        desktopMode={desktopMode}
        running={running}
        status={status}
        snapshot={lastSnapshot}
        mcuProfile={mcuProfile}
        clockHz={clockHz}
        cyclesPerMachine={cyclesPerMachine}
        speed={speed}
        fps={fps}
        stepDeltaCycles={stepDeltaCycles}
        onOpenMcuPicker={() => setMcuModalOpen(true)}
      />

      <McuPickerModal
        open={mcuModalOpen}
        profiles={mcuProfiles}
        currentProfile={mcuProfile}
        currentClockHz={clockHz}
        onClose={() => setMcuModalOpen(false)}
        onApply={(modelId, customClockHz) => void handleSelectMcu(modelId, customClockHz)}
      />

      <BoardBuilderModal
        open={boardBuilderOpen}
        initialConfig={activeBoardConfig}
        onClose={() => setBoardBuilderOpen(false)}
        onApply={(cfg) => {
          setBoardBuilderOpen(false);
          void applyBoardConfig(cfg, null);
          pushToast("success", `已应用自定义板卡: ${cfg.name}`);
        }}
      />

      {toast && toastStyle && (
        <div
          className="toast-overlay"
          style={{
            background: toastStyle.bg,
            border: `1px solid ${toastStyle.border}`,
            color: toastStyle.color,
          }}
        >
          <span style={{ flex: 1 }}>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            style={{
              background: "transparent",
              border: "none",
              color: "inherit",
              cursor: "pointer",
              padding: 2,
              display: "flex",
              alignItems: "center",
            }}
            aria-label="关闭通知"
          >
            <IconClose size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
