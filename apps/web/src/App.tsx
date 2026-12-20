import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import {
  createSimulatorBackend,
  isTauriEnv,
  type CpuSnapshot,
  type FramePayload,
  type GdbServerStatus,
  type McuProfileInfo,
  type SimulatorBackend,
} from "./backend/index";
import { formatMemorySize } from "./backend/mcu";
import { EventKind } from "./backend/protocol";
import { loadBoardFromConfig, type LoadedBoard } from "./board/loader";
import { BOARD_PRESETS } from "./board/presets";
import type { BoardConfig } from "./board/schema";
import Board3DCanvas from "./components/Board3DCanvas";
import type { ComponentType } from "preact";
import type { BoardBuilderModalProps } from "./components/boardBuilder/BoardBuilderModal";
import DisasmPanel from "./components/DisasmPanel";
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
import { LogicCaptureBuffer } from "./devices/logicCapture";
import {
  DRAWER_COLLAPSED_H,
  STORAGE_KEYS,
  readStoredNumber,
  writeStored,
} from "./hooks/storage";
import { useDebuggerState } from "./hooks/useDebuggerState";
import { useFirmwareActions } from "./hooks/useFirmwareActions";
import { useToast } from "./hooks/useToast";
import { useWorkbenchLayout, type BottomTab } from "./hooks/useWorkbenchLayout";

const PRESET_IDS = Object.keys(BOARD_PRESETS);

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 后端生命周期独立于板卡：仅首次挂载创建一次，切换板卡不销毁 Worker
  const simRef = useRef<SimulatorBackend | null>(null);
  const boardRef = useRef<LoadedBoard | null>(null);
  const boardInitRef = useRef(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const paneLeftRef = useRef<HTMLElement>(null);

  const [backend, setBackend] = useState<SimulatorBackend | null>(null);
  const [mcuProfiles, setMcuProfiles] = useState<McuProfileInfo[]>([]);
  const [mcuProfile, setMcuProfile] = useState<McuProfileInfo | null>(null);
  const [mcuModalOpen, setMcuModalOpen] = useState(false);
  const [boardBuilderOpen, setBoardBuilderOpen] = useState(false);
  const [BoardBuilderComp, setBoardBuilderComp] = useState<ComponentType<BoardBuilderModalProps> | null>(null);

  useEffect(() => {
    if (!boardBuilderOpen || BoardBuilderComp) return;
    void import("./components/boardBuilder/BoardBuilderModal").then((mod) => {
      setBoardBuilderComp(() => mod.default);
    });
  }, [boardBuilderOpen, BoardBuilderComp]);

  const [presetId, setPresetId] = useState<string | null>(null);
  const [activeBoardConfig, setActiveBoardConfig] = useState<BoardConfig | null>(null);

  const [status, setStatus] = useState("初始化…");
  const [running, setRunning] = useState(false);
  const [lastSnapshot, setLastSnapshot] = useState<CpuSnapshot | null>(null);
  const [clockHz, setClockHz] = useState(11_059_200);
  const [cyclesPerMachine, setCyclesPerMachine] = useState(12);
  const [speed, setSpeed] = useState(() => readStoredNumber(STORAGE_KEYS.speed, 1, 0.1, 5));
  const [fps, setFps] = useState(0);
  const [stepDeltaCycles, setStepDeltaCycles] = useState(0);

  const [firmwareRev, setFirmwareRev] = useState(0);
  const [logicRev, setLogicRev] = useState(0);
  /** 每次重建板卡渲染器自增，用于触发画布缩放重算 */
  const [boardRev, setBoardRev] = useState(0);
  const [wifiEvents, setWifiEvents] = useState<WifiEventLogItem[]>([]);
  const [gdbStatus, setGdbStatus] = useState<GdbServerStatus | null>(null);

  const bumpLogicRev = useCallback(() => setLogicRev((r) => r + 1), []);
  const bumpFirmwareRev = useCallback(() => setFirmwareRev((r) => r + 1), []);

  const desktopMode = isTauriEnv();
  const logicCaptureRef = useRef(new LogicCaptureBuffer());
  const prevStepCyclesRef = useRef<number | null>(null);
  const lastCyclesRef = useRef<number>(0);
  const frameCountRef = useRef(0);

  const { toast, toastStyle, pushToast, dismissToast } = useToast();

  const layout = useWorkbenchLayout({
    stageRef,
    paneLeftRef,
    boardRef,
    boardRev,
  });

  const dbg = useDebuggerState({
    simRef,
    boardRef,
    pushToast,
    openBottomTab: layout.openBottomTab,
    setRightTab: layout.setRightTab,
    setRunning,
    setStatus,
  });

  /** 1 秒定时器更新状态栏实时 FPS */
  useEffect(() => {
    const id = window.setInterval(() => {
      setFps(frameCountRef.current);
      frameCountRef.current = 0;
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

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
      dbg.clearAllBpsOnReload();
      dbg.resetSourceDebugState();
      if (desktopMode && sim.getGdbServerStatus) {
        void sim.getGdbServerStatus().then(setGdbStatus).catch(() => {});
      }
      logicCaptureRef.current.reset();
      bumpLogicRev();
      bumpFirmwareRev();

      const mcuLabel = activeProfile ? activeProfile.name : config.mcu.model;
      const modeSuffix =
        (activeProfile?.arch ?? "mcs51") === "mcs51"
          ? ` ${activeProfile ? activeProfile.clockMode : config.mcu.clockMode}`
          : "";
      const msg = modelWarning
        ? `已加载板卡: ${config.name}（MCU 提示: ${modelWarning}）`
        : `已加载板卡: ${config.name} (${mcuLabel} · ${formatClockMHz(config.mcu.clockHz)}${modeSuffix})`;
      setStatus(msg);
      if (modelWarning) pushToast("warning", msg);
    },
    [dbg, desktopMode, pushToast, bumpLogicRev, bumpFirmwareRev],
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
        dbg.clearAllBpsOnReload();
        setMcuProfile(profile);
        setMcuModalOpen(false);
        if (desktopMode && sim.getGdbServerStatus) {
          void sim.getGdbServerStatus().then(setGdbStatus).catch(() => {});
        }
        logicCaptureRef.current.reset();
        bumpLogicRev();
        bumpFirmwareRev();

        const memLabel =
          profile.arch === "mcs51"
            ? `${formatMemorySize(profile.romSize)} ROM / ${formatMemorySize(profile.iramSize)} IRAM`
            : `${formatMemorySize(profile.romSize)} Flash / ${formatMemorySize(profile.iramSize)} SRAM`;
        const modePart = profile.arch === "mcs51" ? `${profile.clockMode}, ` : "";
        const msg = `已切换 MCU: ${profile.name} (${modePart}${formatClockMHz(targetClock)}, ${memLabel})`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = `MCU 切换失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [dbg, desktopMode, bumpLogicRev, bumpFirmwareRev, pushToast],
  );

  /** 在线调节系统晶振频率 */
  const handleClockHzChange = useCallback(
    (nextHz: number) => {
      const sim = simRef.current;
      if (!sim || !Number.isFinite(nextHz) || nextHz <= 0) return;
      sim.clockHz = nextHz;
      setClockHz(nextHz);
      boardRef.current?.setClockConfig(nextHz, sim.cyclesPerMachine);
      const tSuffix = (mcuProfile?.arch ?? "mcs51") === "mcs51" ? ` (${sim.cyclesPerMachine}T)` : "";
      const msg = `系统时钟已设为 ${formatClockMHz(nextHz)}${tSuffix}`;
      setStatus(msg);
      pushToast("info", msg);
    },
    [mcuProfile?.arch, pushToast],
  );

  /** 全局仿真倍速调节 */
  const handleSpeedChange = useCallback((nextSpeed: number) => {
    const sim = simRef.current;
    if (sim) sim.speedMultiplier = nextSpeed;
    setSpeed(nextSpeed);
    writeStored(STORAGE_KEYS.speed, String(nextSpeed));
  }, []);

  /** 桌面端启停本地 GDB RSP Server */
  const handleToggleGdbServer = useCallback(async () => {
    const sim = simRef.current;
    if (!sim) return;
    try {
      if (gdbStatus?.running) {
        if (!sim.stopGdbServer) return;
        const st = await sim.stopGdbServer();
        setGdbStatus(st);
        const msg = "本地 GDB RSP Server 已停止";
        setStatus(msg);
        pushToast("info", msg);
      } else {
        if (!sim.startGdbServer) return;
        const st = await sim.startGdbServer(3333);
        setGdbStatus(st);
        const msg = `GDB RSP Server 已启动: target remote ${st.address}`;
        setStatus(msg);
        pushToast("success", msg);
      }
    } catch (err) {
      const msg = `GDB 服务操作失败: ${err instanceof Error ? err.message : String(err)}`;
      setStatus(msg);
      pushToast("error", msg);
    }
  }, [gdbStatus?.running, pushToast]);

  const fw = useFirmwareActions({
    desktopMode,
    simRef,
    canvasRef,
    boardRef,
    logicCaptureRef,
    prevStepCyclesRef,
    mcuProfile,
    presetId,
    compiling: dbg.compiling,
    applyBoardConfig,
    loadBoard,
    pushToast,
    setStatus,
    setRunning,
    setRightTab: layout.setRightTab,
    setStepDeltaCycles,
    bumpLogicRev,
    bumpFirmwareRev,
    clearAllBpsOnReload: dbg.clearAllBpsOnReload,
    clearCdbMaps: dbg.clearCdbMaps,
    applyCdbText: dbg.applyCdbText,
    resetSourceDebugState: dbg.resetSourceDebugState,
    refreshDesktopDebugInfo: dbg.refreshDesktopDebugInfo,
    setCSource: dbg.setCSource,
    setCFile: dbg.setCFile,
    setSourceFiles: dbg.setSourceFiles,
    setCdbLoaded: dbg.setCdbLoaded,
    setDiagnostics: dbg.setDiagnostics,
    setCompiling: dbg.setCompiling,
    setCompileLog: dbg.setCompileLog,
  });

  /** 仿真控制动作（按钮与快捷键共用） */
  const handlePlay = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    prevStepCyclesRef.current = null;
    setStepDeltaCycles(0);
    dbg.setJumpAddrBoth(null);
    sim.play();
    setRunning(true);
  }, [dbg]);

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
      dbg.setJumpAddrBoth(null);
      setRunning(false);
      if (useSourceStep && dbg.cdbLoaded) void sim.stepSource(1);
      else sim.step();
    },
    [dbg],
  );

  const handleStepSource = useCallback(
    (mode: 0 | 1 | 2) => {
      const sim = simRef.current;
      if (!sim) return;
      prevStepCyclesRef.current = lastCyclesRef.current;
      dbg.setJumpAddrBoth(null);
      setRunning(false);
      void sim.stepSource(mode);
    },
    [dbg],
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
    bumpLogicRev();
    setRunning(false);
    dbg.setJumpAddrBoth(null);
    bumpFirmwareRev();
  }, [dbg, bumpLogicRev, bumpFirmwareRev]);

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
        handleStep(dbg.cdbLoaded);
      } else if (e.key === "F11" && dbg.cdbLoaded) {
        e.preventDefault();
        handleStepSource(e.shiftKey ? 2 : 0);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    running,
    dbg.cdbLoaded,
    mcuModalOpen,
    boardBuilderOpen,
    handlePlay,
    handlePause,
    handleReset,
    handleStep,
    handleStepSource,
  ]);

  // 后端初始化
  useEffect(() => {
    const sim = createSimulatorBackend();
    simRef.current = sim;
    sim.speedMultiplier = speed;

    logicCaptureRef.current.onTriggerHit = (cyc) => {
      bumpLogicRev();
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
        if (desktopMode && sim.getGdbServerStatus) {
          void sim.getGdbServerStatus().then(setGdbStatus).catch(() => {});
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
      if (!layout.bottomCollapsedRef.current && layout.bottomTabRef.current === "logic") {
        bumpLogicRev();
      }
      if (boardRef.current) {
        boardRef.current.renderer.onFrame(payload);
      }
    };

    sim.onBreakpoint = (bpPc: number) => dbg.onBreakpointHitRef.current(bpPc);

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
      void dbg.refreshDesktopDebugInfo(sim);
      setStepDeltaCycles(0);
      prevStepCyclesRef.current = null;
      logicCaptureRef.current.reset();
      bumpLogicRev();
      bumpFirmwareRev();
      const msg = `已热重载固件: ${fileName} (${bytes} B)`;
      setStatus(msg);
      pushToast("info", msg);
    };

    setBackend(sim);

    return () => {
      boardInitRef.current = false;
      sim.dispose();
      simRef.current = null;
      boardRef.current?.dispose();
      boardRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 编译输出标签：桌面端常驻，Web 端仅在有日志时出现 */
  const showBuildTab = desktopMode || dbg.compileLog !== null;
  const activeBottomTab: BottomTab =
    layout.bottomTab === "build" && !showBuildTab ? "disasm" : layout.bottomTab;

  const activePcVal = dbg.jumpAddr ?? lastSnapshot?.pc ?? 0;
  const activePcHex = activePcVal
    .toString(16)
    .toUpperCase()
    .padStart((mcuProfile?.arch ?? "mcs51") !== "mcs51" ? 8 : 4, "0");

  useEffect(() => {
    const hasWifiTab = Boolean(mcuProfile?.supportsWifi || mcuProfile?.runtimeEngine === "qemu");
    if (layout.rightTab === "wifi" && !hasWifiTab) {
      layout.selectRightTab("regs");
    }
  }, [layout.rightTab, layout.selectRightTab, mcuProfile?.supportsWifi, mcuProfile?.runtimeEngine]);

  return (
    <div className="app-shell">
      <TopToolbar
        backendReady={backend !== null}
        desktopMode={desktopMode}
        compiling={dbg.compiling}
        running={running}
        exampleId={fw.exampleId}
        presetId={presetId}
        mcuProfile={mcuProfile}
        clockHz={clockHz}
        speed={speed}
        cdbLoaded={dbg.cdbLoaded}
        onSelectExample={(v) => {
          if (v) void fw.loadExample(v);
          else fw.setExampleId("");
        }}
        onOpenFirmware={() => void fw.handleOpenFirmwareClick()}
        onCompileC={() => void fw.handleCompileCClick()}
        onSelectBoard={(id) => void loadBoard(id)}
        onOpenBoardBuilder={() => setBoardBuilderOpen(true)}
        onOpenMcuPicker={() => setMcuModalOpen(true)}
        onClockHzChange={handleClockHzChange}
        onPlay={handlePlay}
        onPause={handlePause}
        onStep={() => handleStep(dbg.cdbLoaded)}
        onReset={handleReset}
        onSpeedChange={handleSpeedChange}
      />

      <input
        ref={fw.fileInputRef}
        type="file"
        multiple
        accept=".json,.hex,.ihx,.elf,.bin,.cdb,.c"
        style={{ display: "none" }}
        onChange={fw.handleFileInput}
      />

      <main
        className="workspace-main"
        onDragOver={fw.handleDragOver}
        onDragLeave={fw.handleDragLeave}
        onDrop={fw.handleDrop}
      >
        {fw.dragActive && (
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
              style={{ display: layout.viewMode === "2d" ? undefined : "none" }}
            >
              <div className="board-canvas-frame">
                <canvas ref={canvasRef} className="board-canvas" />
              </div>
            </div>
            {layout.viewMode === "3d" && (
              <Board3DCanvas
                board={boardRef.current}
                config={activeBoardConfig}
                mcuLabel={mcuProfile?.name ?? activeBoardConfig?.mcu.model ?? "STC89C52RC"}
                clockLabel={formatClockMHz(clockHz)}
                boardRev={boardRev}
                cameraReq={layout.cameraReq}
              />
            )}
            {activeBoardConfig && (
              <div className="zoom-control" title="视图与板卡缩放">
                <button
                  type="button"
                  className={`zoom-btn${layout.viewMode === "2d" ? " active" : ""}`}
                  onClick={() => layout.changeViewMode("2d")}
                  title="切换到 2D 平面开发板画布"
                >
                  2D
                </button>
                <button
                  type="button"
                  className={`zoom-btn${layout.viewMode === "3d" ? " active" : ""}`}
                  onClick={() => layout.changeViewMode("3d")}
                  title="切换到 3D 交互开发板模型"
                >
                  3D
                </button>
                <span className="zoom-divider" />
                {layout.viewMode === "2d" ? (
                  <>
                    <span className="zoom-value">{Math.round(layout.boardScale * 100)}%</span>
                    <button
                      type="button"
                      className={`zoom-btn${layout.zoomMode === "fit" ? " active" : ""}`}
                      onClick={() => layout.changeZoomMode("fit")}
                      title="按可用空间自动缩放板卡"
                    >
                      适应
                    </button>
                    <button
                      type="button"
                      className={`zoom-btn${layout.zoomMode === "actual" ? " active" : ""}`}
                      onClick={() => layout.changeZoomMode("actual")}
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
                        layout.setCameraReq((r) => ({ preset: "iso", seq: (r?.seq ?? 0) + 1 }))
                      }
                      title="复位到 3/4 斜视视角"
                    >
                      斜视
                    </button>
                    <button
                      type="button"
                      className="zoom-btn"
                      onClick={() =>
                        layout.setCameraReq((r) => ({ preset: "top", seq: (r?.seq ?? 0) + 1 }))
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

          {!layout.bottomCollapsed && (
            <div
              className={`split-handle-h${layout.draggingSplit === "h" ? " dragging" : ""}`}
              onPointerDown={() => layout.setDraggingSplit("h")}
              title="上下拖拽调整底部面板高度"
            />
          )}

          <div
            className={`bottom-drawer${layout.bottomCollapsed ? "" : " expanded"}`}
            style={{
              height: layout.bottomCollapsed ? DRAWER_COLLAPSED_H : `${layout.bottomRatio * 100}%`,
            }}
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
                    className={`tab-btn${activeBottomTab === tab.id && !layout.bottomCollapsed ? " active" : ""}`}
                    onClick={() => {
                      layout.setBottomTab(tab.id);
                      if (layout.bottomCollapsed) layout.toggleBottomCollapsed();
                    }}
                  >
                    <span>{tab.label}</span>
                    {tab.id === "build" && dbg.compileLog && (
                      <span
                        className="tab-dot"
                        style={{
                          background: dbg.compileLog.ok ? "var(--warning)" : "var(--danger)",
                        }}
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
                        color: dbg.jumpAddr !== null ? "#fbbf24" : "var(--text-secondary)",
                      }}
                    >
                      {dbg.jumpAddr !== null ? `查看 0x${activePcHex}` : `PC 0x${activePcHex}`}
                    </span>
                    {dbg.breakpoints.size > 0 && (
                      <span
                        style={{
                          padding: "0 6px",
                          borderRadius: 9,
                          background: "rgba(239,68,68,0.18)",
                          color: "#f87171",
                          fontSize: 10,
                        }}
                      >
                        {dbg.breakpoints.size} 断点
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
                    {mcuProfile?.arch === "arm-cm"
                      ? "PA–PI GPIO 边沿采样"
                      : mcuProfile?.arch === "riscv32" || mcuProfile?.arch === "xtensa"
                        ? "GPIO 全引脚边沿采样"
                        : "P0–P3 全端口边沿采样"}{" "}
                    · 滚轮缩放 · 左键设 A/B 游标测频
                  </span>
                )}
                {activeBottomTab === "build" && dbg.compileLog && (
                  <strong
                    style={{
                      fontSize: 11,
                      color: dbg.compileLog.ok ? "#fbbf24" : "#f87171",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {dbg.compileLog.title}
                  </strong>
                )}
              </div>
              <div className="drawer-actions">
                {activeBottomTab === "build" && dbg.compileLog && !layout.bottomCollapsed && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => dbg.setCompileLog(null)}
                    title="清除编译输出"
                  >
                    清除
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={layout.toggleBottomCollapsed}
                  title={layout.bottomCollapsed ? "展开底部面板" : "收起底部面板"}
                >
                  {layout.bottomCollapsed ? (
                    <IconChevronUp size={12} />
                  ) : (
                    <IconChevronDown size={12} />
                  )}
                  <span>{layout.bottomCollapsed ? "展开" : "收起"}</span>
                </button>
              </div>
            </div>

            {!layout.bottomCollapsed && backend && (
              <div className="bottom-drawer-body">
                {activeBottomTab === "disasm" && (
                  <DisasmPanel
                    backend={backend}
                    snapshot={lastSnapshot}
                    running={running}
                    revision={firmwareRev}
                    breakpoints={dbg.breakpoints}
                    onToggleBreakpoint={dbg.toggleBreakpoint}
                    onClearBreakpoints={dbg.clearBreakpoints}
                    onJumpTo={dbg.handleJumpTo}
                    onBackToPc={() => dbg.setJumpAddrBoth(null)}
                    onStepInstruction={() => handleStep(false)}
                    jumpAddr={dbg.jumpAddr}
                    addrToLoc={dbg.addrToLoc}
                    onJumpToSource={dbg.handleJumpToSource}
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
                  (dbg.compileLog ? (
                    <pre className="build-log">{dbg.compileLog.text}</pre>
                  ) : (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", padding: "6px 2px" }}>
                      暂无编译输出。使用顶部“编译 .c”或在源码页 Ctrl+S 保存编译后，编译器日志会显示在这里。
                    </div>
                  ))}
              </div>
            )}
          </div>
        </section>

        {/* 左右分栏拖拽条 */}
        <div
          className={`split-handle-v${layout.draggingSplit === "v" ? " dragging" : ""}`}
          onPointerDown={() => layout.setDraggingSplit("v")}
          title="左右拖拽调整检查面板宽度"
        />

        {/* 右侧检查工作区 */}
        <aside className="pane-right" style={{ width: `${layout.rightRatio * 100}%` }}>
          <div className="tab-bar tab-bar-top tab-bar-fill">
            {(
              [
                { id: "regs", label: "寄存器" },
                { id: "pinout", label: "芯片引脚" },
                { id: "source", label: "源码", dot: dbg.cdbLoaded },
                { id: "uart", label: "串口", badge: layout.unreadUart },
                ...(mcuProfile?.supportsWifi || mcuProfile?.runtimeEngine === "qemu"
                  ? ([{ id: "wifi", label: "网络" }] as const)
                  : []),
                { id: "help", label: "说明" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`tab-btn${layout.rightTab === tab.id ? " active" : ""}`}
                onClick={() => layout.selectRightTab(tab.id)}
              >
                <span>{tab.label}</span>
                {"dot" in tab && tab.dot && (
                  <span
                    className="tab-dot"
                    style={{ background: "var(--success)" }}
                    title="已加载源码调试信息 (.cdb / DWARF)"
                  />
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
                display: layout.rightTab === "regs" ? "flex" : "none",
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
                display: layout.rightTab === "pinout" ? "flex" : "none",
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
                display: layout.rightTab === "source" ? "flex" : "none",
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
                  cSource={dbg.cSource}
                  cFile={dbg.cFile}
                  sourceFiles={dbg.sourceFiles}
                  onSelectFile={dbg.handleSelectSourceFile}
                  cdbLoaded={dbg.cdbLoaded}
                  validLines={dbg.validSourceLines.get(dbg.cFile)}
                  lineToAddr={dbg.lineToAddrMap.get(dbg.cFile)}
                  breakpoints={dbg.breakpoints}
                  focusRequest={dbg.sourceFocusReq}
                  diagnostics={dbg.diagnostics}
                  desktopMode={desktopMode}
                  mcuProfile={mcuProfile}
                  compiling={dbg.compiling}
                  bpResetRev={dbg.bpResetRev}
                  onSyncBreakpoint={dbg.syncBreakpointSet}
                  onJumpToDisasm={dbg.handleJumpTo}
                  onStepSource={handleStepSource}
                  onSaveAndCompile={fw.handleSaveAndCompileC}
                  onSourceChange={dbg.handleSourceChange}
                />
              )}
            </div>

            {/* 串口终端 */}
            <div
              style={{
                display: layout.rightTab === "uart" ? "flex" : "none",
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
                  onTxBytes={layout.handleUartTxBytes}
                />
              )}
            </div>

            {/* Wi-Fi 与虚拟网络（ESP32 QEMU / Wi-Fi MCU） */}
            <div
              style={{
                display: layout.rightTab === "wifi" ? "flex" : "none",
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
                display: layout.rightTab === "help" ? "flex" : "none",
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
                  <strong>芯片引脚与连线：</strong> 在“芯片引脚”标签页查看实时引脚电平与板卡外设连线映射（8051 DIP-40 / STM32 / ESP32），支持悬停外设高亮引脚及暂停态翻转输出位
                </li>
                <li>
                  <strong>C 源码编辑与双向联动：</strong> “源码”页支持语法高亮、内置编辑器（桌面端 Ctrl+S 保存并调用对应架构工具链编译重载、Web 端应用/导出 .c），点击行末地址可跳反汇编，点击反汇编行源码标签可跳回 C 行
                </li>
                <li>
                  <strong>多通道逻辑分析仪与板卡编辑器：</strong> 底部抽屉可在反汇编、多架构多通道波形采集（支持边沿触发与 A/B 游标测频）与编译器输出之间切换；顶部“编辑板卡”支持可视化拖拽编排外设并导出 board.json
                </li>
                <li>
                  <strong>虚拟外设：</strong> led-array、seven-seg-4、lcd1602、matrix-keypad、push-buttons、dip-switch、buzzer、logic-analyzer（滚轮缩放时间轴）、led-matrix-8x8、shift-595、stepper、rgb-led、dc-motor、rotary-encoder、ds18b20、at24c02、ds1302、oled-ssd1306、ws2812-strip、adc-pot
                </li>
                <li>
                  <strong>本地与桌面编译：</strong> 拖拽 .hex/.ihx/.elf/.bin/.cdb/.c/.json 到窗口即可导入；桌面端支持多架构工具链（sdcc / arm-none-eabi-gcc / riscv32-gcc / idf.py）编译及固件变更热重载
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
        gdbStatus={gdbStatus}
        onToggleGdbServer={desktopMode ? () => void handleToggleGdbServer() : undefined}
        onOpenMcuPicker={() => setMcuModalOpen(true)}
      />

      <McuPickerModal
        open={mcuModalOpen}
        profiles={mcuProfiles}
        currentProfile={mcuProfile}
        currentClockHz={clockHz}
        backend={backend}
        onClose={() => setMcuModalOpen(false)}
        onApply={(modelId, customClockHz) => void handleSelectMcu(modelId, customClockHz)}
      />

      {boardBuilderOpen && BoardBuilderComp && (
        <BoardBuilderComp
          open={boardBuilderOpen}
          initialConfig={activeBoardConfig}
          onClose={() => setBoardBuilderOpen(false)}
          onApply={(cfg) => {
            setBoardBuilderOpen(false);
            void applyBoardConfig(cfg, null);
            pushToast("success", `已应用自定义板卡: ${cfg.name}`);
          }}
        />
      )}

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
            onClick={dismissToast}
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
