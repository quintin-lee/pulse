import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import {
  createSimulatorBackend,
  type CpuSnapshot,
  type FramePayload,
  type GdbServerStatus,
  type McuProfileInfo,
  type SimulatorBackend,
} from "../backend/index";
import { formatMemorySize } from "../backend/mcu";
import { EventKind } from "../backend/protocol";
import { loadBoardFromConfig, type LoadedBoard } from "../board/loader";
import { BOARD_PRESETS } from "../board/presets";
import type { BoardConfig } from "../board/schema";
import { formatClockMHz } from "../components/TopToolbar";
import type { WifiEventLogItem } from "../components/WifiNetworkPanel";
import type { LogicCaptureBuffer } from "../devices/logicCapture";
import {
  STORAGE_KEYS,
  readStoredNumber,
  resolveEmbedConfig,
  resolveInitialUiMode,
  writeStored,
} from "./storage";
import type { ToastKind } from "./useToast";
import type { BottomTab } from "./useWorkbenchLayout";

const PRESET_IDS = Object.keys(BOARD_PRESETS);

interface UseSimRuntimeParams {
  desktopMode: boolean;
  canvasRef: RefObject<HTMLCanvasElement>;
  simRef: RefObject<SimulatorBackend | null>;
  boardRef: RefObject<LoadedBoard | null>;
  logicCaptureRef: { current: LogicCaptureBuffer };
  prevStepCyclesRef: { current: number | null };
  bottomCollapsedRef: { current: boolean };
  bottomTabRef: { current: BottomTab };
  status: string;
  setStatus: (s: string) => void;
  running: boolean;
  setRunning: (v: boolean) => void;
  setBoardRev: (fn: (r: number) => number) => void;
  mcuModalOpen: boolean;
  boardBuilderOpen: boolean;
  commandPaletteOpen?: boolean;
  setMcuModalOpen: (open: boolean) => void;
  cdbLoaded: boolean;
  onBreakpointHitRef: { current: (pc: number) => void };
  clearAllBpsOnReload: () => void;
  resetSourceDebugState: () => void;
  setJumpAddrBoth: (addr: number | null) => void;
  refreshDesktopDebugInfo: (sim: SimulatorBackend) => Promise<boolean>;
  onUartTxBytes?: (bytes: number[]) => void;
  onBoardReloaded?: () => void;
  pushToast: (kind: ToastKind, text: string) => void;
}

/** 管理仿真后端生命周期、板卡切换、MCU/时钟/倍速/GDB 控制与全局调试快捷键 */
export function useSimRuntime({
  desktopMode,
  canvasRef,
  simRef,
  boardRef,
  logicCaptureRef,
  prevStepCyclesRef,
  bottomCollapsedRef,
  bottomTabRef,
  setStatus,
  running,
  setRunning,
  setBoardRev,
  mcuModalOpen,
  boardBuilderOpen,
  commandPaletteOpen = false,
  setMcuModalOpen,
  cdbLoaded,
  onBreakpointHitRef,
  clearAllBpsOnReload,
  resetSourceDebugState,
  setJumpAddrBoth,
  refreshDesktopDebugInfo,
  onUartTxBytes,
  onBoardReloaded,
  pushToast,
}: UseSimRuntimeParams) {
  const boardInitRef = useRef(false);
  const lastCyclesRef = useRef(0);
  const frameCountRef = useRef(0);
  const runningRef = useRef(running);
  runningRef.current = running;
  const onUartTxBytesRef = useRef(onUartTxBytes);
  onUartTxBytesRef.current = onUartTxBytes;
  const lastUiSnapTsRef = useRef(0);

  const [backend, setBackend] = useState<SimulatorBackend | null>(null);
  const [mcuProfiles, setMcuProfiles] = useState<McuProfileInfo[]>([]);
  const [mcuProfile, setMcuProfile] = useState<McuProfileInfo | null>(null);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [activeBoardConfig, setActiveBoardConfig] = useState<BoardConfig | null>(null);

  const [lastSnapshot, setLastSnapshot] = useState<CpuSnapshot | null>(null);
  const [clockHz, setClockHz] = useState(11_059_200);
  const [cyclesPerMachine, setCyclesPerMachine] = useState(12);
  const [speed, setSpeed] = useState(() => readStoredNumber(STORAGE_KEYS.speed, 1, 0.1, 5));
  const [fps, setFps] = useState(0);
  const [stepDeltaCycles, setStepDeltaCycles] = useState(0);

  const [firmwareRev, setFirmwareRev] = useState(0);
  const [logicRev, setLogicRev] = useState(0);
  const [wifiEvents, setWifiEvents] = useState<WifiEventLogItem[]>([]);
  const [gdbStatus, setGdbStatus] = useState<GdbServerStatus | null>(null);

  const bumpLogicRev = useCallback(() => setLogicRev((r) => r + 1), []);
  const bumpFirmwareRev = useCallback(() => setFirmwareRev((r) => r + 1), []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setFps(frameCountRef.current);
      frameCountRef.current = 0;
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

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
        loadDeclarativePlugin: (manifestJson) =>
          sim.loadDeclarativePlugin
            ? sim.loadDeclarativePlugin(manifestJson)
            : Promise.resolve("{}"),
        clearPlugins: () => sim.clearPlugins?.(),
        attachTft: (params) => sim.attachTft?.(params),
        detachTft: () => sim.detachTft?.(),
        takeTftDirtyFrame: () => (sim.takeTftDirtyFrame ? sim.takeTftDirtyFrame() : Promise.resolve(null)),
      });
      boardRef.current = loaded;
      setBoardRev((r) => r + 1);

      setActiveBoardConfig(config);
      setPresetId(id);
      setRunning(false);
      clearAllBpsOnReload();
      resetSourceDebugState();
      if (desktopMode && sim.getGdbServerStatus) {
        void sim.getGdbServerStatus().then(setGdbStatus).catch(() => {});
      }
      logicCaptureRef.current.reset();
      bumpLogicRev();
      bumpFirmwareRev();
      onBoardReloaded?.();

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
    [
      canvasRef,
      simRef,
      boardRef,
      logicCaptureRef,
      prevStepCyclesRef,
      clearAllBpsOnReload,
      resetSourceDebugState,
      desktopMode,
      pushToast,
      bumpLogicRev,
      bumpFirmwareRev,
    ],
  );

  const loadBoard = useCallback(
    async (id: string) => {
      if (!simRef.current || !canvasRef.current) return;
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
    [simRef, canvasRef, applyBoardConfig, pushToast],
  );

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
    [
      simRef,
      boardRef,
      logicCaptureRef,
      prevStepCyclesRef,
      clearAllBpsOnReload,
      setMcuModalOpen,
      desktopMode,
      bumpLogicRev,
      bumpFirmwareRev,
      pushToast,
    ],
  );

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
    [simRef, boardRef, mcuProfile?.arch, pushToast],
  );

  const handleSpeedChange = useCallback(
    (nextSpeed: number) => {
      const sim = simRef.current;
      if (sim) sim.speedMultiplier = nextSpeed;
      setSpeed(nextSpeed);
      writeStored(STORAGE_KEYS.speed, String(nextSpeed));
    },
    [simRef],
  );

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
  }, [simRef, gdbStatus?.running, pushToast]);

  const handlePlay = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    prevStepCyclesRef.current = null;
    setStepDeltaCycles(0);
    setJumpAddrBoth(null);
    sim.play();
    runningRef.current = true;
    setRunning(true);
  }, [simRef, prevStepCyclesRef, setJumpAddrBoth]);

  const handlePause = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    sim.pause();
    boardRef.current?.pause();
    runningRef.current = false;
    lastUiSnapTsRef.current = 0;
    setRunning(false);
  }, [simRef, boardRef]);

  const handleStep = useCallback(
    (useSourceStep = false) => {
      const sim = simRef.current;
      if (!sim) return;
      prevStepCyclesRef.current = lastCyclesRef.current;
      setJumpAddrBoth(null);
      runningRef.current = false;
      lastUiSnapTsRef.current = 0;
      setRunning(false);
      if (useSourceStep && cdbLoaded) void sim.stepSource(1);
      else sim.step();
    },
    [simRef, prevStepCyclesRef, setJumpAddrBoth, cdbLoaded],
  );

  const handleStepSource = useCallback(
    (mode: 0 | 1 | 2) => {
      const sim = simRef.current;
      if (!sim) return;
      prevStepCyclesRef.current = lastCyclesRef.current;
      setJumpAddrBoth(null);
      runningRef.current = false;
      lastUiSnapTsRef.current = 0;
      setRunning(false);
      void sim.stepSource(mode);
    },
    [simRef, prevStepCyclesRef, setJumpAddrBoth],
  );

  const handleManualSnapshotRefresh = useCallback(
    (snap: CpuSnapshot) => {
      setLastSnapshot(snap);
      boardRef.current?.renderer.onFrame({ snapshot: snap, events: [], frameCycles: 0 });
    },
    [boardRef],
  );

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
    runningRef.current = false;
    lastUiSnapTsRef.current = 0;
    setRunning(false);
    setJumpAddrBoth(null);
    bumpFirmwareRev();
  }, [simRef, boardRef, logicCaptureRef, prevStepCyclesRef, setJumpAddrBoth, bumpLogicRev, bumpFirmwareRev]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (mcuModalOpen || boardBuilderOpen || commandPaletteOpen) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      if (!simRef.current) return;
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
  }, [
    simRef,
    running,
    cdbLoaded,
    mcuModalOpen,
    boardBuilderOpen,
    commandPaletteOpen,
    handlePlay,
    handlePause,
    handleReset,
    handleStep,
    handleStepSource,
  ]);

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
          let initialPresetId = PRESET_IDS[0];
          try {
            const embedCfg = resolveEmbedConfig(window.location.search);
            const initialMode = resolveInitialUiMode(
              window.location.search,
              window.localStorage.getItem(STORAGE_KEYS.uiMode),
            );
            if (embedCfg.board && BOARD_PRESETS[embedCfg.board]) {
              initialPresetId = embedCfg.board;
            } else if (initialMode === "kids" && BOARD_PRESETS["kids-starter-board"]) {
              initialPresetId = "kids-starter-board";
            }
          } catch {
            // ignore
          }
          const config = BOARD_PRESETS[initialPresetId];
          if (config) {
            await loadBoard(initialPresetId);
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
      const nowTs = performance.now();
      if (
        !runningRef.current ||
        payload.snapshot.status !== 0 ||
        nowTs - lastUiSnapTsRef.current >= 66
      ) {
        lastUiSnapTsRef.current = nowTs;
        setLastSnapshot(payload.snapshot);
      }
      const newWifi = payload.events.filter((ev) => ev.kind === EventKind.WifiEvent);
      if (onUartTxBytesRef.current) {
        const txBytes: number[] = [];
        for (const ev of payload.events) {
          if (ev.kind === EventKind.UartTx) {
            txBytes.push(ev.value & 0xff);
          }
        }
        if (txBytes.length > 0) {
          onUartTxBytesRef.current(txBytes);
        }
      }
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
        bumpLogicRev();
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
      runningRef.current = false;
      lastUiSnapTsRef.current = 0;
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

  return {
    backend,
    mcuProfiles,
    mcuProfile,
    presetId,
    activeBoardConfig,
    lastSnapshot,
    clockHz,
    cyclesPerMachine,
    speed,
    fps,
    stepDeltaCycles,
    setStepDeltaCycles,
    firmwareRev,
    logicRev,
    wifiEvents,
    gdbStatus,
    bumpLogicRev,
    bumpFirmwareRev,
    applyBoardConfig,
    loadBoard,
    handleSelectMcu,
    handleClockHzChange,
    handleSpeedChange,
    handleToggleGdbServer,
    handlePlay,
    handlePause,
    handleStep,
    handleStepSource,
    handleManualSnapshotRefresh,
    handleReset,
  };
}
