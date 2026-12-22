import type { ComponentType } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { isTauriEnv, type SimulatorBackend } from "./backend/index";
import { extractBoardBlockContext, type BoardBlockContext } from "./blocks/boardContext";
import { BLOCK_TEMPLATES } from "./blocks/templates";
import { resolveTraceDeviceId } from "./blocks/traceUtils";
import { WebBlockRunner, createBoardRunnerHost } from "./blocks/webRunner";
import { programUsesBuzzer } from "./blocks/friendlyMessages";
import {
  createDraft,
  deleteDraft,
  duplicateDraft,
  getActiveDraft,
  loadDraftStore,
  renameDraft,
  saveDraftStore,
  selectDraft,
  updateActiveDraftProgram,
  type BlockDraftStore,
} from "./blocks/draftStore";
import type { BlockProgram, GeneratedCResult } from "./blocks/types";
import { getDeviceDescriptor, getDeviceSize } from "./board/deviceRegistry";
import { restorePersistedPlugins } from "./board/pluginSystem";
import type { LoadedBoard } from "./board/loader";
import { BOARD_PRESETS } from "./board/presets";
import { parseProjectBundle, serializeProjectBundle } from "./board/projectBundle";
import { decodeSharePayload } from "./board/shareLink";
import {
  LESSONS_CATALOG,
  loadCompletedLessons,
  markLessonCompleted,
  type LessonCheckResult,
  type LessonDef,
} from "./lessons/catalog";
import { cloneBlockProgram } from "./blocks/treeOps";
import { EXAMPLE_FIRMWARE } from "./examples/firmware";
import { BOTTOM_RATIO, RIGHT_RATIO, STORAGE_KEYS, resolveEmbedConfig } from "./hooks/storage";
import type { PaletteCommand } from "./hooks/interactionUtils";
import Board3DCanvas from "./components/Board3DCanvas";
import type { BoardBuilderModalProps } from "./components/boardBuilder/BoardBuilderModal";
import CommandPaletteModal, { type CommandPaletteMode } from "./components/CommandPaletteModal";
import { IconClose } from "./components/Icons";
import McuPickerModal from "./components/McuPickerModal";
import LessonsModal from "./components/LessonsModal";
import PeripheralPluginsModal from "./components/PeripheralPluginsModal";
import ShareModal from "./components/ShareModal";
import StatusBar from "./components/StatusBar";
import TopToolbar, { SPEED_STEPS, formatClockMHz } from "./components/TopToolbar";
import WorkbenchBottomDrawer from "./components/WorkbenchBottomDrawer";
import WorkbenchRightPane from "./components/WorkbenchRightPane";
import { LogicCaptureBuffer } from "./devices/logicCapture";
import { useDebuggerState } from "./hooks/useDebuggerState";
import { useFirmwareActions } from "./hooks/useFirmwareActions";
import { useSimRuntime } from "./hooks/useSimRuntime";
import { formatNotificationTime, getToastStyle, useToast } from "./hooks/useToast";
import { deriveFeedbackBanner, type FeedbackBannerActionId } from "./hooks/feedbackBanner";
import { pickRecommendedExamples } from "./hooks/emptyStageExamples";
import {
  clampContextMenuPos,
  hitTestBoardDevice,
  programReferencesDevice,
  resolveDeviceContextInfo,
  type BoardPinTarget,
  type DeviceContextInfo,
} from "./hooks/boardContextMenu";
import { getCompactPanelLabel, resolveCompactPaneVisibility } from "./hooks/responsiveView";
import { buildRightTabItems, resolveAltTabTarget } from "./hooks/rightTabs";
import { useWorkbenchLayout, type BottomTab } from "./hooks/useWorkbenchLayout";

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 后端生命周期独立于板卡：仅首次挂载创建一次，切换板卡不销毁 Worker
  const simRef = useRef<SimulatorBackend | null>(null);
  const boardRef = useRef<LoadedBoard | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const boardStageWrapRef = useRef<HTMLDivElement>(null);
  const paneLeftRef = useRef<HTMLElement>(null);
  const logicCaptureRef = useRef(new LogicCaptureBuffer());
  const prevStepCyclesRef = useRef<number | null>(null);

  const [mcuModalOpen, setMcuModalOpen] = useState(false);
  const [boardBuilderOpen, setBoardBuilderOpen] = useState(false);
  const [pluginsModalOpen, setPluginsModalOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [lessonsModalOpen, setLessonsModalOpen] = useState(false);
  useEffect(() => {
    restorePersistedPlugins();
  }, []);
  const [completedLessons, setCompletedLessons] = useState<ReadonlySet<string>>(() =>
    loadCompletedLessons(),
  );
  const [activeLessonId, setActiveLessonId] = useState<string | null>(null);
  const [lessonChecks, setLessonChecks] = useState<LessonCheckResult[] | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteMode, setCommandPaletteMode] = useState<CommandPaletteMode>("commands");
  const openCommandPalette = useCallback((mode: CommandPaletteMode = "commands") => {
    setCommandPaletteMode(mode);
    setCommandPaletteOpen(true);
  }, []);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const notifPanelRef = useRef<HTMLElement>(null);
  const [dismissedBannerKey, setDismissedBannerKey] = useState<string | null>(null);
  const [highlightedDeviceId, setHighlightedDeviceId] = useState<string | null>(null);
  const [locateDeviceReq, setLocateDeviceReq] = useState<{ deviceId: string; seq: number } | null>(
    null,
  );
  const [stageFullscreen, setStageFullscreen] = useState(false);
  const [spacePanHeld, setSpacePanHeld] = useState(false);
  const [stagePanning, setStagePanning] = useState(false);
  const stagePanRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origLeft: number;
    origTop: number;
  } | null>(null);
  const [boardContextMenu, setBoardContextMenu] = useState<{
    x: number;
    y: number;
    info: DeviceContextInfo;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [slowTrace, setSlowTrace] = useState(false);
  const [slowTraceMs, setSlowTraceMs] = useState(450);
  const slowTraceBusyRef = useRef(false);
  const webRunnerRef = useRef<WebBlockRunner | null>(null);
  const [runnerRunning, setRunnerRunning] = useState(false);
  const [runnerActiveBlockId, setRunnerActiveBlockId] = useState<string | null>(null);
  const [runnerVars, setRunnerVars] = useState<ReadonlyArray<{ name: string; val: number }>>([]);

  const stopWebRunner = useCallback(() => {
    if (webRunnerRef.current) {
      webRunnerRef.current.stop();
      webRunnerRef.current = null;
    }
    setRunnerRunning(false);
    setRunnerActiveBlockId(null);
    setRunnerVars([]);
  }, []);
  const [BoardBuilderComp, setBoardBuilderComp] = useState<ComponentType<BoardBuilderModalProps> | null>(null);
  const [status, setStatus] = useState("初始化…");
  const [running, setRunning] = useState(false);
  const [hasFirmware, setHasFirmware] = useState(false);
  const onFirmwareLoaded = useCallback(() => setHasFirmware(true), []);
  const onBoardReloaded = useCallback(() => setHasFirmware(false), []);
  /** 每次重建板卡渲染器自增，用于触发画布缩放重算 */
  const [boardRev, setBoardRev] = useState(0);
  const [draftStore, setDraftStore] = useState<BlockDraftStore>(() => {
    const fallback = BLOCK_TEMPLATES[0].build(extractBoardBlockContext(null, null));
    try {
      return loadDraftStore(
        fallback,
        window.localStorage.getItem(STORAGE_KEYS.blockProgram),
        window.localStorage.getItem(STORAGE_KEYS.blockDrafts),
        window.localStorage.getItem(STORAGE_KEYS.activeBlockDraftId),
      );
    } catch {
      return loadDraftStore(fallback);
    }
  });
  const blockProgram = useMemo(() => getActiveDraft(draftStore).program, [draftStore]);
  const setBlockProgram = useCallback((next: BlockProgram) => {
    setDraftStore((prev) => updateActiveDraftProgram(prev, next));
  }, []);
  const [lastBlockLineMap, setLastBlockLineMap] = useState<ReadonlyMap<number, string>>(
    () => new Map(),
  );
  const [compiledVarAddrs, setCompiledVarAddrs] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );

  useEffect(() => {
    try {
      saveDraftStore(draftStore);
    } catch {
      // 忽略序列化或存储空间限制
    }
  }, [draftStore]);

  useEffect(() => {
    if (!boardBuilderOpen || BoardBuilderComp) return;
    void import("./components/boardBuilder/BoardBuilderModal").then((mod) => {
      setBoardBuilderComp(() => mod.default);
    });
  }, [boardBuilderOpen, BoardBuilderComp]);

  const desktopMode = isTauriEnv();
  const embedCfg = useMemo(
    () => resolveEmbedConfig(typeof window !== "undefined" ? window.location.search : ""),
    [],
  );
  const fullWorkbenchUrl = useMemo(() => {
    if (typeof window === "undefined") return "/";
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("embed");
      url.searchParams.delete("hideDebug");
      url.searchParams.delete("hideToolbar");
      return url.toString();
    } catch {
      return window.location.pathname;
    }
  }, []);
  const postEmbedEvent = useCallback(
    (type: "ready" | "uartTx" | "runState", payload: Record<string, unknown>) => {
      if (!embedCfg.enabled || typeof window === "undefined" || window.parent === window) return;
      try {
        window.parent.postMessage({ source: "pulse-embed", type, payload }, "*");
      } catch {
        // 忽略受限 iframe 通信错误
      }
    },
    [embedCfg.enabled],
  );
  const handleEmbedUartTxBytes = useCallback(
    (bytes: number[]) => {
      if (!embedCfg.enabled || bytes.length === 0) return;
      const text = bytes.map((b) => String.fromCharCode(b)).join("");
      postEmbedEvent("uartTx", { bytes, text });
    },
    [embedCfg.enabled, postEmbedEvent],
  );
  const {
    toasts,
    notifications,
    unreadCount,
    pushToast,
    dismissToast,
    pauseToast,
    resumeToast,
    markNotificationRead,
    markAllNotificationsRead,
    clearNotifications,
  } = useToast();

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.embed = embedCfg.enabled ? "true" : "false";
    return () => {
      delete document.documentElement.dataset.embed;
    };
  }, [embedCfg.enabled]);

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

  const rt = useSimRuntime({
    desktopMode,
    canvasRef,
    simRef,
    boardRef,
    logicCaptureRef,
    prevStepCyclesRef,
    bottomCollapsedRef: layout.bottomCollapsedRef,
    bottomTabRef: layout.bottomTabRef,
    status,
    setStatus,
    running,
    setRunning,
    setBoardRev,
    mcuModalOpen,
    boardBuilderOpen,
    commandPaletteOpen,
    setMcuModalOpen,
    cdbLoaded: dbg.cdbLoaded,
    onBreakpointHitRef: dbg.onBreakpointHitRef,
    clearAllBpsOnReload: dbg.clearAllBpsOnReload,
    resetSourceDebugState: dbg.resetSourceDebugState,
    setJumpAddrBoth: dbg.setJumpAddrBoth,
    refreshDesktopDebugInfo: dbg.refreshDesktopDebugInfo,
    onUartTxBytes: embedCfg.enabled ? handleEmbedUartTxBytes : undefined,
    onBoardReloaded,
    pushToast,
  });

  const {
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
  } = rt;

  const importProjectTextRef = useRef<(text: string) => Promise<void>>(async () => {});
  const handleImportBlocksProgram = useCallback(
    (prog: BlockProgram) => {
      setBlockProgram(prog);
      layout.selectRightTab("blocks");
      pushToast("success", `已导入积木程序 "${prog.name}"`);
    },
    [layout.selectRightTab, pushToast],
  );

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
    onCompiledVarAddrs: setCompiledVarAddrs,
    onImportProjectText: (text) => importProjectTextRef.current(text),
    onImportBlocksProgram: handleImportBlocksProgram,
    onFirmwareLoaded,
  });

  /** 编译输出标签：桌面端常驻，Web 端仅在有日志时出现 */
  const showBuildTab = desktopMode || dbg.compileLog !== null;
  const activeBottomTab: BottomTab =
    layout.bottomTab === "build" && !showBuildTab ? "disasm" : layout.bottomTab;

  useEffect(() => {
    if (!notificationsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (notifPanelRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-notif-trigger]")) return;
      setNotificationsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [notificationsOpen]);

  const emptyStageExamples = useMemo(
    () => pickRecommendedExamples(EXAMPLE_FIRMWARE, { presetId, arch: mcuProfile?.arch }, 3),
    [presetId, mcuProfile?.arch],
  );

  const activePcVal = dbg.jumpAddr ?? lastSnapshot?.pc ?? 0;
  const activePcHex = activePcVal
    .toString(16)
    .toUpperCase()
    .padStart((mcuProfile?.arch ?? "mcs51") !== "mcs51" ? 8 : 4, "0");

  const hasWifiTab = Boolean(mcuProfile?.supportsWifi || mcuProfile?.runtimeEngine === "qemu");
  const hasStm32IoTab = mcuProfile?.arch === "arm-cm";
  const rightTabItems = useMemo(
    () =>
      buildRightTabItems({
        uiMode: layout.uiMode,
        supportsWifi: hasWifiTab,
        supportsStm32Io: hasStm32IoTab,
      }),
    [layout.uiMode, hasWifiTab, hasStm32IoTab],
  );

  useEffect(() => {
    if (layout.rightTab === "wifi" && !hasWifiTab) {
      layout.selectRightTab("regs");
    } else if (layout.rightTab === "stm32-io" && !hasStm32IoTab) {
      layout.selectRightTab("regs");
    }
  }, [layout.rightTab, layout.selectRightTab, hasWifiTab, hasStm32IoTab]);

  useEffect(() => {
    if (layout.rightTab !== "pinout" && layout.rightTab !== "blocks") {
      setHighlightedDeviceId(null);
    }
  }, [layout.rightTab]);

  useEffect(() => {
    setHighlightedDeviceId(null);
    setSlowTrace(false);
    stopWebRunner();
  }, [activeBoardConfig, stopWebRunner]);

  useEffect(() => () => stopWebRunner(), [stopWebRunner]);

  useEffect(() => {
    if (running || layout.rightTab !== "blocks" || lastSnapshot?.status === 1) {
      if (slowTrace && !runnerRunning) setSlowTrace(false);
    }
  }, [running, layout.rightTab, lastSnapshot?.status, slowTrace, runnerRunning]);

  useEffect(() => {
    if (!slowTrace || running || !dbg.cdbLoaded || !backend) return;
    const timer = window.setInterval(() => {
      if (slowTraceBusyRef.current) return;
      slowTraceBusyRef.current = true;
      void Promise.resolve(backend.stepSource(1)).finally(() => {
        slowTraceBusyRef.current = false;
      });
    }, Math.max(120, slowTraceMs));
    return () => {
      window.clearInterval(timer);
      slowTraceBusyRef.current = false;
    };
  }, [slowTrace, slowTraceMs, running, dbg.cdbLoaded, backend]);

  useEffect(() => {
    const hash = window.location.hash;
    if (!hash || !hash.startsWith("#share=")) return;
    let cancelled = false;
    void decodeSharePayload(hash).then((payload) => {
      if (cancelled) return;
      if (!payload) {
        pushToast("warning", "分享链接无效或已损坏");
        return;
      }
      const cleanUrl = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, "", cleanUrl);
      if (payload.mode === "kids") {
        layout.changeUiMode("kids");
      } else if (payload.mode === "pro") {
        layout.changeUiMode("pro");
      }
      if (payload.boardId in BOARD_PRESETS) {
        void loadBoard(payload.boardId);
      }
      setDraftStore((prev) =>
        createDraft(prev, payload.program.name || "分享作品", payload.program, payload.boardId),
      );
      layout.selectRightTab("blocks");
      pushToast("success", `已打开分享作品 "${payload.program.name}"`);
    });
    return () => {
      cancelled = true;
    };
    // 仅在首次挂载时解析分享链接
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const modalBlockingRef = useRef(false);
  modalBlockingRef.current =
    mcuModalOpen ||
    boardBuilderOpen ||
    pluginsModalOpen ||
    shareModalOpen ||
    lessonsModalOpen ||
    commandPaletteOpen;
  const commandPaletteOpenRef = useRef(commandPaletteOpen);
  commandPaletteOpenRef.current = commandPaletteOpen;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const modalBlocking = modalBlockingRef.current;
      if (e.key === "Escape" && notificationsOpen && !modalBlocking) {
        e.preventDefault();
        setNotificationsOpen(false);
        return;
      }
      if (mod && e.key.toLowerCase() === "k") {
        if (modalBlocking) return;
        e.preventDefault();
        if (commandPaletteOpen) {
          setCommandPaletteOpen(false);
        } else {
          openCommandPalette("commands");
        }
        return;
      }
      if (modalBlocking) return;
      if (commandPaletteOpenRef.current) return;
      if (mod && e.key.toLowerCase() === "j") {
        e.preventDefault();
        layout.toggleBottomCollapsed();
        return;
      }
      if (mod && e.key === "\\") {
        e.preventDefault();
        layout.toggleFocusMode();
        return;
      }
      if (e.altKey && !mod && !e.shiftKey) {
        const target = resolveAltTabTarget(rightTabItems, e.key);
        if (target) {
          e.preventDefault();
          layout.selectRightTab(target.id);
        }
        return;
      }
      if (e.key === "?" && !mod && !e.altKey) {
        const target = e.target;
        const typing =
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          (target instanceof HTMLElement && target.isContentEditable);
        if (!typing) {
          e.preventDefault();
          openCommandPalette("shortcuts");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    mcuModalOpen,
    boardBuilderOpen,
    commandPaletteOpen,
    rightTabItems,
    layout.toggleBottomCollapsed,
    layout.toggleFocusMode,
    layout.selectRightTab,
    notificationsOpen,
  ]);

  const projectInputRef = useRef<HTMLInputElement>(null);

  const cdbActiveBlockId = useMemo(() => {
    if (running || !dbg.cdbLoaded || !lastSnapshot) return null;
    const pc = lastSnapshot.pc;
    let loc = dbg.addrToLoc.get(pc);
    if (!loc) {
      let bestAddr = -1;
      for (const [addr, candidate] of dbg.addrToLoc.entries()) {
        if (
          candidate.file === "blocks_main.c" &&
          addr <= pc &&
          pc - addr <= 24 &&
          addr > bestAddr
        ) {
          bestAddr = addr;
          loc = candidate;
        }
      }
    }
    if (!loc) return null;
    return lastBlockLineMap.get(loc.line) ?? null;
  }, [running, dbg.cdbLoaded, dbg.addrToLoc, lastSnapshot, lastBlockLineMap]);

  const activeBlockId = runnerActiveBlockId ?? cdbActiveBlockId;

  const traceDeviceId = useMemo(
    () =>
      layout.rightTab === "blocks" ? resolveTraceDeviceId(blockProgram, activeBlockId) : null,
    [layout.rightTab, blockProgram, activeBlockId],
  );

  useEffect(() => {
    const renderer = boardRef.current?.renderer;
    if (!renderer) return;
    const targetId = highlightedDeviceId ?? traceDeviceId;
    if (!targetId || !activeBoardConfig) {
      renderer.setHighlightRect(null);
      return;
    }
    const dev = activeBoardConfig.devices.find((d) => d.id === targetId);
    if (!dev) {
      renderer.setHighlightRect(null);
      return;
    }
    const size = getDeviceSize(dev);
    const desc = getDeviceDescriptor(dev.type);
    const fromTrace = !highlightedDeviceId && traceDeviceId === targetId;
    renderer.setHighlightRect({
      x: dev.x,
      y: dev.y,
      w: size.w,
      h: size.h,
      label: fromTrace ? `▶ 正在执行 · ${desc.label}` : `${desc.label} (${dev.id})`,
      color: fromTrace ? "#f59e0b" : desc.color,
    });
    if (fromTrace) return;
    const stage = stageRef.current;
    if (stage && (stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight)) {
      const centerX = (dev.x + size.w / 2) * layout.boardScale;
      const centerY = (dev.y + size.h / 2) * layout.boardScale;
      const prefersReduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      stage.scrollTo({
        left: Math.max(0, centerX - stage.clientWidth / 2),
        top: Math.max(0, centerY - stage.clientHeight / 2),
        behavior: prefersReduced ? "auto" : "smooth",
      });
    }
  }, [highlightedDeviceId, traceDeviceId, activeBoardConfig, boardRev, layout.boardScale]);

  useEffect(() => {
    const onFsChange = () => {
      const el = boardStageWrapRef.current;
      if (document.fullscreenElement) {
        setStageFullscreen(document.fullscreenElement === el);
      } else {
        setStageFullscreen(false);
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    if (!stageFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.fullscreenElement) {
          void document.exitFullscreen?.().finally(() => setStageFullscreen(false));
        } else {
          setStageFullscreen(false);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [stageFullscreen]);

  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      if (layout.viewMode !== "2d" || isEditable(e.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const stage = stageRef.current;
      if (stage && (stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight)) {
        e.preventDefault();
      }
      setSpacePanHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpacePanHeld(false);
    };
    const onBlur = () => {
      setSpacePanHeld(false);
      setStagePanning(false);
      stagePanRef.current = null;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [layout.viewMode]);

  const toggleStageFullscreen = useCallback(() => {
    const el = boardStageWrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => setStageFullscreen(false));
      return;
    }
    if (stageFullscreen) {
      setStageFullscreen(false);
      return;
    }
    if (typeof el.requestFullscreen === "function") {
      void el
        .requestFullscreen()
        .then(() => setStageFullscreen(true))
        .catch(() => setStageFullscreen(true));
    } else {
      setStageFullscreen(true);
    }
  }, [stageFullscreen]);

  useEffect(() => {
    if (!boardContextMenu) return;
    const close = () => setBoardContextMenu(null);
    const onDown = (e: PointerEvent) => {
      if (contextMenuRef.current && contextMenuRef.current.contains(e.target as Node)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
    };
  }, [boardContextMenu]);

  const handleCanvasContextMenu = (e: MouseEvent) => {
    const canvas = canvasRef.current;
    const board = boardRef.current;
    if (!canvas || !board || !activeBoardConfig) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const { width, height } = board.renderer.logicalSize;
    const lx = ((e.clientX - rect.left) / rect.width) * width;
    const ly = ((e.clientY - rect.top) / rect.height) * height;
    const dev = hitTestBoardDevice(activeBoardConfig, lx, ly);
    if (!dev) {
      setBoardContextMenu(null);
      return;
    }
    e.preventDefault();
    const info = resolveDeviceContextInfo(activeBoardConfig, mcuProfile, dev);
    const pos = clampContextMenuPos(
      e.clientX,
      e.clientY,
      248,
      260,
      window.innerWidth || 1024,
      window.innerHeight || 768,
    );
    setHighlightedDeviceId(dev.id);
    setBoardContextMenu({ x: pos.x, y: pos.y, info });
  };

  const handleInjectPinLevel = (target: BoardPinTarget, level: 0 | 1) => {
    if (!backend || running) return;
    const portSfr = [0x80, 0x90, 0xa0, 0xb0] as const;
    if (target.kind === "mcs51") {
      const curLatch = lastSnapshot?.latches[target.port] ?? 0xff;
      const mask = 1 << target.bit;
      const nextVal = level ? curLatch | mask : curLatch & ~mask;
      backend.writeRegisterOrMem(1, portSfr[target.port], nextVal);
      backend.setPinInput(target.port * 8 + target.bit, level, 0);
    } else {
      backend.setPinInput(target.pinId, level, 0);
    }
    void backend
      .fetchSnapshot()
      .then((snap) => {
        handleManualSnapshotRefresh(snap);
        boardRef.current?.renderer.renderOnly();
        pushToast("info", `已注入 ${target.pinName} = ${level}`);
      })
      .catch(() => {});
    setBoardContextMenu(null);
  };

  const startWebRunner32 = (
    prog: BlockProgram,
    generated: GeneratedCResult,
    slowMs = 0,
  ) => {
    const board = boardRef.current;
    if (!board || !activeBoardConfig) {
      pushToast("error", "当前板卡尚未就绪，无法启动浏览器直跑");
      return false;
    }
    stopWebRunner();
    handlePause();
    dbg.setCFile(generated.fileName);
    dbg.setCSource(generated.code);
    dbg.setSourceFiles([{ name: generated.fileName, text: generated.code }]);
    const host = createBoardRunnerHost(board, activeBoardConfig, (text) => {
      pushToast("info", `串口输出: ${text.trim()}`);
    });
    const runner = new WebBlockRunner(prog, host, (st) => {
      setRunnerRunning(st.running);
      setRunnerActiveBlockId(st.activeBlockId);
      setRunnerVars(st.vars);
    });
    webRunnerRef.current = runner;
    runner.start(slowMs > 0 ? { slowMs } : undefined);
    if (programUsesBuzzer(prog) && board.hasMutedBuzzer()) {
      pushToast("warning", "程序包含声音，但蜂鸣器当前静音哦", {
        label: "开启声音",
        onClick: () => {
          boardRef.current?.unmuteAllBuzzers();
          pushToast("success", "已开启蜂鸣器声音");
        },
      });
    }
    return true;
  };

  const handleRunBlocksProgram = async (
    prog: BlockProgram,
    generated: GeneratedCResult,
    ctx: BoardBlockContext,
  ) => {
    setSlowTrace(false);
    setLastBlockLineMap(generated.lineToBlockId);
    if (!desktopMode && ctx.arch !== "mcs51") {
      if (runnerRunning) {
        stopWebRunner();
        setStatus("已停止 32 位积木直跑");
        pushToast("info", "已停止 32 位积木直跑");
        return;
      }
      if (startWebRunner32(prog, generated, 0)) {
        const msg = `已在浏览器直接运行 ${ctx.arch === "arm-cm" ? "STM32" : "ESP32-C3"} 积木（同步生成 C 代码至“源码”页）`;
        setStatus(msg);
        pushToast("success", msg);
      }
      return;
    }
    stopWebRunner();
    await fw.handleRunBlocksProgram(prog, generated, ctx);
  };

  const handleToggleSlowTrace = async (
    prog: BlockProgram,
    generated: GeneratedCResult,
    ctx: BoardBlockContext,
  ) => {
    if (slowTrace) {
      setSlowTrace(false);
      stopWebRunner();
      pushToast("info", "已停止慢动作追踪");
      return;
    }
    setLastBlockLineMap(generated.lineToBlockId);
    if (!desktopMode && ctx.arch !== "mcs51") {
      if (startWebRunner32(prog, generated, slowTraceMs)) {
        setSlowTrace(true);
        pushToast("info", "已开启 32 位慢动作追踪：积木、变量与外设同步高亮");
      }
      return;
    }
    stopWebRunner();
    handlePause();
    const ok = await fw.handleRunBlocksProgram(prog, generated, ctx, { startPaused: true });
    if (ok) {
      setSlowTrace(true);
      pushToast("info", "已开启慢动作追踪：积木与硬件将同步高亮");
    }
  };

  const handleOpenBlocksAsCSource = (generated: GeneratedCResult) => {
    dbg.setCFile(generated.fileName);
    dbg.setCSource(generated.code);
    dbg.setSourceFiles([{ name: generated.fileName, text: generated.code }]);
    layout.selectRightTab("source");
    pushToast("info", `已将积木生成的 ${generated.fileName} 载入“源码”编辑器`);
  };

  const handleExportProject = () => {
    if (!activeBoardConfig || !mcuProfile) return;
    const raw = serializeProjectBundle({
      name: activeBoardConfig.name || mcuProfile.name,
      mcuId: mcuProfile.id,
      boardConfig: activeBoardConfig,
      sourceFile: dbg.cFile || "main.c",
      sourceCode: dbg.cSource || "",
      breakpoints: Array.from(dbg.breakpoints),
      programmingMode: layout.rightTab === "blocks" ? "blocks" : "c",
      blockProgram,
    });
    const blob = new Blob([raw], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(activeBoardConfig.name || mcuProfile.id).replace(/[^a-zA-Z0-9_-]+/g, "_")}.pulseproj`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    pushToast("success", "已导出 .pulseproj 工程文件");
  };

  const importProjectText = useCallback(
    async (text: string) => {
      try {
        const parsed = parseProjectBundle(text);
        if (!parsed.ok) {
          pushToast("error", parsed.error);
          return;
        }
        const { bundle } = parsed;
        if (bundle.mcuId && bundle.mcuId !== mcuProfile?.id) {
          await handleSelectMcu(bundle.mcuId);
        }
        await applyBoardConfig(bundle.boardConfig, null);
        if (bundle.sourceCode) {
          dbg.setCFile(bundle.sourceFile);
          dbg.setCSource(bundle.sourceCode);
          dbg.setSourceFiles([{ name: bundle.sourceFile, text: bundle.sourceCode }]);
        }
        if (bundle.blockProgram) {
          setBlockProgram(bundle.blockProgram);
        }
        if (bundle.programmingMode === "blocks") {
          layout.selectRightTab("blocks");
        }
        dbg.clearBreakpoints();
        for (const addr of bundle.breakpoints) {
          dbg.toggleBreakpoint(addr);
        }
        pushToast("success", `已导入工程 "${bundle.name}" (${bundle.mcuId})`);
      } catch (err) {
        pushToast("error", `导入工程失败: ${String(err)}`);
      }
    },
    [
      mcuProfile?.id,
      handleSelectMcu,
      applyBoardConfig,
      dbg.setCFile,
      dbg.setCSource,
      dbg.setSourceFiles,
      dbg.clearBreakpoints,
      dbg.toggleBreakpoint,
      layout.selectRightTab,
      pushToast,
    ],
  );
  importProjectTextRef.current = importProjectText;

  const handleImportProjectFile = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      await importProjectText(await file.text());
    } catch (err) {
      pushToast("error", `导入工程失败: ${String(err)}`);
    }
  };

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const ready = backend !== null;
    const cmds: PaletteCommand[] = [
      {
        id: "sim-toggle",
        group: "仿真控制",
        label: running ? "暂停仿真" : "运行仿真",
        shortcut: "F5",
        keywords: "play pause run stop",
        disabled: !ready,
        disabledReason: !ready ? "后端初始化中" : undefined,
        run: running ? handlePause : handlePlay,
      },
      {
        id: "sim-step",
        group: "仿真控制",
        label: dbg.cdbLoaded ? "源码步过" : "单条指令步进",
        shortcut: "F10",
        keywords: "step next",
        disabled: !ready || running,
        disabledReason: !ready ? "后端初始化中" : running ? "运行中不可单步" : undefined,
        run: () => handleStep(dbg.cdbLoaded),
      },
      {
        id: "sim-reset",
        group: "仿真控制",
        label: "复位 MCU 与外设",
        shortcut: "Shift+F5",
        keywords: "reset reboot",
        disabled: !ready,
        disabledReason: !ready ? "后端初始化中" : undefined,
        run: handleReset,
      },
      {
        id: "view-2d",
        group: "视图与布局",
        label: "切换到 2D 平面开发板",
        keywords: "canvas 2d board",
        run: () => layout.changeViewMode("2d"),
      },
      {
        id: "view-3d",
        group: "视图与布局",
        label: "切换到 3D 交互开发板",
        keywords: "three webgl 3d board",
        run: () => layout.changeViewMode("3d"),
      },
      {
        id: "zoom-in",
        group: "视图与布局",
        label: "放大 2D 板卡",
        shortcut: "Ctrl+滚轮",
        keywords: "zoom in",
        disabled: layout.viewMode !== "2d",
        disabledReason: layout.viewMode !== "2d" ? "请先切换到 2D 视图" : undefined,
        run: layout.zoomIn,
      },
      {
        id: "zoom-out",
        group: "视图与布局",
        label: "缩小 2D 板卡",
        keywords: "zoom out",
        disabled: layout.viewMode !== "2d",
        disabledReason: layout.viewMode !== "2d" ? "请先切换到 2D 视图" : undefined,
        run: layout.zoomOut,
      },
      {
        id: "zoom-fit",
        group: "视图与布局",
        label: "板卡缩放适应舞台",
        keywords: "fit zoom",
        disabled: layout.viewMode !== "2d",
        disabledReason: layout.viewMode !== "2d" ? "请先切换到 2D 视图" : undefined,
        run: () => layout.changeZoomMode("fit"),
      },
      {
        id: "drawer-toggle",
        group: "视图与布局",
        label: layout.bottomCollapsed ? "展开底部抽屉" : "收起底部抽屉",
        shortcut: "Ctrl+J",
        keywords: "drawer bottom collapse",
        run: layout.toggleBottomCollapsed,
      },
      {
        id: "focus-toggle",
        group: "视图与布局",
        label: layout.focusMode
          ? "退出专注模式（恢复侧栏与底部抽屉）"
          : "进入专注模式（隐藏右侧面板与底部抽屉）",
        shortcut: "Ctrl+\\",
        keywords: "focus zen distraction hide panes 专注 全屏",
        disabled: layout.uiMode === "kids",
        disabledReason: layout.uiMode === "kids" ? "教学模式不可用" : undefined,
        run: layout.toggleFocusMode,
      },
      {
        id: "notifications-toggle",
        group: "视图与布局",
        label: notificationsOpen
          ? "关闭通知中心"
          : `打开通知中心${unreadCount > 0 ? `（${unreadCount} 条未读）` : ""}`,
        keywords: "notifications history toast 通知 消息 历史",
        run: () => setNotificationsOpen((open) => !open),
      },
      {
        id: "layout-reset",
        group: "视图与布局",
        label: "重置工作台布局",
        keywords: "reset layout default",
        run: layout.resetLayout,
      },
      {
        id: "ui-mode-toggle",
        group: "视图与布局",
        label: layout.uiMode === "kids" ? "切回专家模式" : "切换到教学模式（精简少儿工作台）",
        keywords: "kids classroom pro mode teaching 教学 专家",
        run: layout.toggleUiMode,
      },
      {
        id: "peripheral-plugins",
        group: "教学与积木",
        label: "管理外设插件（运行时加载）",
        keywords: "plugin peripheral extension 动态 插件 外设",
        run: () => setPluginsModalOpen(true),
      },
      {
        id: "ui-theme-toggle",
        group: "视图与布局",
        label: layout.theme === "light" ? "切换到暗色主题" : "切换到明亮护眼教学主题",
        keywords: "theme light dark bright 明亮 暗色 主题",
        run: layout.toggleTheme,
      },
      {
        id: "ui-font-toggle",
        group: "视图与布局",
        label: layout.largeFont ? "关闭投影大字号" : "开启投影大字号模式",
        keywords: "font large big projector 大字号 投影",
        run: layout.toggleLargeFont,
      },
      ...rightTabItems.map((tab) => ({
        id: `tab-${tab.id}`,
        group: "右侧面板",
        label: tab.paletteLabel,
        shortcut: tab.shortcut,
        keywords: tab.keywords,
        run: () => layout.selectRightTab(tab.id),
      })),
      {
        id: "bot-disasm",
        group: "底部抽屉",
        label: "打开反汇编面板",
        keywords: "disasm assembly pc",
        run: () => layout.openBottomTab("disasm"),
      },
      {
        id: "bot-logic",
        group: "底部抽屉",
        label: "打开逻辑分析仪",
        keywords: "logic analyzer waveform",
        run: () => layout.openBottomTab("logic"),
      },
      ...(showBuildTab
        ? [
            {
              id: "bot-build",
              group: "底部抽屉",
              label: "打开编译输出",
              keywords: "build compile log",
              run: () => layout.openBottomTab("build"),
            },
          ]
        : []),
      {
        id: "classroom-lessons",
        group: "教学与积木",
        label: "打开互动闯关课（8 关）",
        keywords: "lesson classroom kids course 闯关 课程 教学",
        run: () => setLessonsModalOpen(true),
      },
      {
        id: "classroom-share",
        group: "教学与积木",
        label: "分享积木作品（链接 / 二维码）",
        keywords: "share qr link classroom 分享 二维码 作业",
        run: () => setShareModalOpen(true),
      },
      {
        id: "hw-mcu",
        group: "硬件与工程",
        label: "打开 MCU 型号选择",
        keywords: "mcu chip model",
        disabled: !ready,
        disabledReason: !ready ? "后端初始化中" : undefined,
        run: () => setMcuModalOpen(true),
      },
      {
        id: "hw-builder",
        group: "硬件与工程",
        label: "打开板卡编辑器",
        keywords: "board builder edit",
        disabled: !ready,
        disabledReason: !ready ? "后端初始化中" : undefined,
        run: () => setBoardBuilderOpen(true),
      },
      {
        id: "proj-export",
        group: "硬件与工程",
        label: "导出工程 (.pulseproj)",
        keywords: "export save project",
        disabled: !ready || !activeBoardConfig || !mcuProfile,
        disabledReason: !ready ? "后端初始化中" : "当前板卡未就绪",
        run: handleExportProject,
      },
      {
        id: "proj-import",
        group: "硬件与工程",
        label: "导入工程 (.pulseproj)",
        keywords: "import open project",
        disabled: !ready,
        disabledReason: !ready ? "后端初始化中" : undefined,
        run: () => projectInputRef.current?.click(),
      },
      {
        id: "fw-open",
        group: "硬件与工程",
        label: "加载本地固件",
        keywords: "open firmware hex ihx elf bin",
        disabled: !ready,
        disabledReason: !ready ? "后端初始化中" : undefined,
        run: () => void fw.handleOpenFirmwareClick(),
      },
    ];

    for (const [id, preset] of Object.entries(BOARD_PRESETS)) {
      const qemuOnly = id === "esp32-devkitc" || id === "esp32-s3-iot";
      cmds.push({
        id: `board-${id}`,
        group: "板卡预设",
        label: preset.name,
        subtitle: qemuOnly && !desktopMode ? "仅桌面端 QEMU" : preset.mcu.model,
        keywords: `board preset ${id} ${preset.mcu.model}`,
        disabled: !ready || (qemuOnly && !desktopMode),
        disabledReason: !ready ? "后端初始化中" : qemuOnly && !desktopMode ? "仅桌面端 QEMU 可用" : undefined,
        run: () => void loadBoard(id),
      });
    }

    for (const ex of EXAMPLE_FIRMWARE) {
      cmds.push({
        id: `ex-${ex.id}`,
        group: `示例 · ${ex.category}`,
        label: ex.name,
        subtitle: ex.description,
        keywords: `example ${ex.id} ${ex.category} ${ex.sourceFile}`,
        disabled: !ready,
        disabledReason: !ready ? "后端初始化中" : undefined,
        run: () => void fw.loadExample(ex.id),
      });
    }

    return cmds;
  }, [
    backend,
    running,
    dbg.cdbLoaded,
    layout,
    hasWifiTab,
    showBuildTab,
    activeBoardConfig,
    mcuProfile,
    desktopMode,
    handlePlay,
    handlePause,
    handleStep,
    handleReset,
    loadBoard,
    fw,
    notificationsOpen,
    unreadCount,
  ]);

  const activeLesson = useMemo<LessonDef | null>(
    () => (activeLessonId ? LESSONS_CATALOG.find((l) => l.id === activeLessonId) ?? null : null),
    [activeLessonId],
  );
  const activeLessonIdx = activeLesson
    ? LESSONS_CATALOG.findIndex((l) => l.id === activeLesson.id)
    : -1;
  const activeLessonPassed = Boolean(
    activeLesson &&
      ((lessonChecks && lessonChecks.length > 0 && lessonChecks.every((c) => c.passed)) ||
        completedLessons.has(activeLesson.id)),
  );

  const handleStartLesson = useCallback(
    (lesson: LessonDef) => {
      stopWebRunner();
      setLessonsModalOpen(false);
      setActiveLessonId(lesson.id);
      setLessonChecks(null);
      if (lesson.boardId in BOARD_PRESETS) {
        void loadBoard(lesson.boardId);
      }
      const starter = cloneBlockProgram(lesson.starterProgram);
      setDraftStore((prev) =>
        createDraft(prev, starter.name, starter, lesson.boardId),
      );
      layout.selectRightTab("blocks");
      pushToast("info", `已进入第 ${lesson.order} 关：${lesson.title}`);
    },
    [stopWebRunner, loadBoard, layout.selectRightTab, pushToast],
  );

  const handleCheckLesson = useCallback(() => {
    if (!activeLesson) return;
    const checks = activeLesson.grade(blockProgram);
    setLessonChecks(checks);
    const allPass = checks.length > 0 && checks.every((c) => c.passed);
    if (allPass) {
      const updated = markLessonCompleted(activeLesson.id);
      setCompletedLessons(updated);
      pushToast("success", `恭喜！第 ${activeLesson.order} 关「${activeLesson.title}」已通关 🎉`);
    } else {
      const failCount = checks.filter((c) => !c.passed).length;
      pushToast("warning", `还有 ${failCount} 项未满足，看看任务清单和提示再试一次！`);
    }
  }, [activeLesson, blockProgram, pushToast]);

  const embedBootedRef = useRef(false);
  useEffect(() => {
    if (!embedCfg.enabled || !backend || !activeBoardConfig || embedBootedRef.current) return;
    embedBootedRef.current = true;
    void (async () => {
      if (embedCfg.example) {
        await fw.loadExample(embedCfg.example);
      }
      if (embedCfg.autorun) {
        handlePlay();
      }
      postEmbedEvent("ready", {
        boardId: presetId,
        mcu: mcuProfile?.id ?? null,
      });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedCfg.enabled, embedCfg.example, embedCfg.autorun, backend, activeBoardConfig]);

  useEffect(() => {
    if (!embedCfg.enabled || !backend) return;
    postEmbedEvent("runState", {
      running,
      pc: lastSnapshot?.pc ?? 0,
      cycles: Number(lastSnapshot?.totalCycles ?? 0),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedCfg.enabled, backend, running, postEmbedEvent]);

  useEffect(() => {
    if (!embedCfg.enabled) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as
        | { source?: unknown; type?: unknown; payload?: Record<string, unknown> }
        | null
        | undefined;
      if (!data || typeof data !== "object" || data.source !== "pulse-embed-host") return;
      const payload = data.payload ?? {};
      switch (data.type) {
        case "run":
          handlePlay();
          break;
        case "pause":
          handlePause();
          break;
        case "reset":
          handleReset();
          break;
        case "sendUart": {
          const sim = simRef.current;
          if (!sim) break;
          if (typeof payload.text === "string") {
            sim.sendUartText(payload.text);
          } else if (Array.isArray(payload.bytes)) {
            const nums = payload.bytes
              .filter((v): v is number => typeof v === "number")
              .map((v) => v & 0xff);
            sim.sendUartBytes(new Uint8Array(nums));
          }
          break;
        }
        case "loadHex": {
          const sim = simRef.current;
          if (!sim || typeof payload.hex !== "string") break;
          const hexText = payload.hex;
          const autorun = payload.autorun === true;
          void sim
            .loadFirmware({ kind: "bytes", format: "ihx", data: hexText })
            .then(() => {
              boardRef.current?.renderer.reset();
              boardRef.current?.syncInputs();
              logicCaptureRef.current.reset();
              bumpLogicRev();
              bumpFirmwareRev();
              if (autorun) handlePlay();
            })
            .catch((err) => {
              pushToast("error", `嵌入加载 HEX 失败: ${String(err)}`);
            });
          break;
        }
        case "loadBoard": {
          if (typeof payload.boardId === "string" && payload.boardId in BOARD_PRESETS) {
            void loadBoard(payload.boardId);
          }
          break;
        }
        case "loadExample": {
          if (typeof payload.exampleId === "string" && payload.exampleId.trim()) {
            void fw.loadExample(payload.exampleId.trim());
          }
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [
    embedCfg.enabled,
    handlePlay,
    handlePause,
    handleReset,
    loadBoard,
    fw,
    bumpLogicRev,
    bumpFirmwareRev,
    pushToast,
  ]);

  const feedbackBanner = useMemo(
    () =>
      deriveFeedbackBanner({
        running,
        snapshot: lastSnapshot,
        compileLog: dbg.compileLog,
        status,
        cdbLoaded: dbg.cdbLoaded,
      }),
    [running, lastSnapshot, dbg.compileLog, status, dbg.cdbLoaded],
  );
  const visibleFeedbackBanner =
    feedbackBanner && feedbackBanner.key !== dismissedBannerKey ? feedbackBanner : null;

  const handleFeedbackBannerAction = (actionId: FeedbackBannerActionId) => {
    if (!visibleFeedbackBanner) return;
    setDismissedBannerKey(visibleFeedbackBanner.key);
    if (layout.focusMode && actionId !== "continue" && actionId !== "step" && actionId !== "reset") {
      layout.toggleFocusMode();
    }
    switch (actionId) {
      case "continue":
        handlePlay();
        break;
      case "step":
        handleStep(dbg.cdbLoaded);
        break;
      case "reset":
        handleReset();
        break;
      case "open-build-log":
        layout.openBottomTab("build");
        break;
      case "open-source": {
        if (visibleFeedbackBanner.key.startsWith("bp:") && lastSnapshot) {
          const loc = dbg.addrToLoc.get(lastSnapshot.pc);
          if (loc) {
            dbg.handleJumpToSource(loc.file, loc.line);
            break;
          }
        }
        layout.selectRightTab("source");
        break;
      }
      case "open-regs":
        layout.selectRightTab("regs");
        break;
      case "open-disasm":
        layout.openBottomTab("disasm");
        break;
    }
  };

  const showEmbedToolbar = embedCfg.enabled && !embedCfg.hideToolbar;
  const hideRightDebugPane =
    (embedCfg.enabled && embedCfg.hideDebug) || layout.focusMode;
  const hideBottomDrawer =
    layout.uiMode === "kids" ||
    layout.focusMode ||
    (embedCfg.enabled && embedCfg.hideDebug);
  const compactVisibility = resolveCompactPaneVisibility(
    layout.isCompactViewport,
    layout.compactPane,
    hideRightDebugPane,
  );
  const activeRightTabLabel = rightTabItems.find((t) => t.id === layout.rightTab)?.label;

  /** 空固件时自动收起底部抽屉；首次载入固件后自动展开 */
  const prevHasFirmwareRef = useRef(false);
  useEffect(() => {
    if (hideBottomDrawer || !backend) return;
    if (!hasFirmware) {
      if (!layout.bottomCollapsedRef.current) layout.setBottomCollapsed(true);
    } else if (!prevHasFirmwareRef.current) {
      layout.setBottomCollapsed(false);
    }
    prevHasFirmwareRef.current = hasFirmware;
  }, [hasFirmware, backend, hideBottomDrawer, layout.bottomCollapsedRef, layout.setBottomCollapsed]);

  return (
    <div className={`app-shell${embedCfg.enabled ? " is-embed" : ""}`}>
      {embedCfg.enabled ? (
        showEmbedToolbar && (
          <header className="embed-toolbar">
            <div className="embed-toolbar-group">
              <button
                type="button"
                className={`btn btn-sm ${running ? "btn-warning" : "btn-primary"}`}
                disabled={backend === null}
                onClick={running ? handlePause : handlePlay}
              >
                {running ? "暂停" : "运行"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={backend === null || running}
                onClick={() => handleStep(dbg.cdbLoaded)}
              >
                单步
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={backend === null}
                onClick={handleReset}
              >
                复位
              </button>
            </div>
            <div className="embed-toolbar-title" title={status}>
              {activeBoardConfig?.name ?? mcuProfile?.name ?? "Pulse Simulator"}
            </div>
            <a
              className="btn btn-sm btn-ghost embed-open-full"
              href={fullWorkbenchUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              完整工作台 ↗
            </a>
          </header>
        )
      ) : (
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
          uiMode={layout.uiMode}
          theme={layout.theme}
          largeFont={layout.largeFont}
          onToggleUiMode={layout.toggleUiMode}
          onToggleTheme={layout.toggleTheme}
          onToggleLargeFont={layout.toggleLargeFont}
          onOpenLessons={() => setLessonsModalOpen(true)}
          lessonProgress={{
            done: LESSONS_CATALOG.filter((l) => completedLessons.has(l.id)).length,
            total: LESSONS_CATALOG.length,
          }}
          onSelectExample={(v) => {
            if (v) void fw.loadExample(v);
            else fw.setExampleId("");
          }}
          onOpenFirmware={() => void fw.handleOpenFirmwareClick()}
          onCompileC={() => void fw.handleCompileCClick()}
          onSelectBoard={(id) => void loadBoard(id)}
          onOpenBoardBuilder={() => setBoardBuilderOpen(true)}
          onOpenMcuPicker={() => setMcuModalOpen(true)}
          onExportProject={handleExportProject}
          onImportProject={() => projectInputRef.current?.click()}
          onResetLayout={layout.resetLayout}
          onOpenCommandPalette={() => openCommandPalette("commands")}
          onClockHzChange={handleClockHzChange}
          onPlay={handlePlay}
          onPause={handlePause}
          onStep={() => handleStep(dbg.cdbLoaded)}
          onReset={handleReset}
          onSpeedChange={handleSpeedChange}
        />
      )}

      <input
        ref={projectInputRef}
        type="file"
        accept=".pulseproj,.json"
        style={{ display: "none" }}
        onChange={(e) => void handleImportProjectFile(e)}
      />

      <input
        ref={fw.fileInputRef}
        type="file"
        multiple
        accept=".pulseproj,.json,.hex,.ihx,.elf,.bin,.cdb,.c"
        style={{ display: "none" }}
        onChange={fw.handleFileInput}
      />

      {visibleFeedbackBanner && (
        <div
          className="feedback-banner"
          data-kind={visibleFeedbackBanner.kind}
          role={visibleFeedbackBanner.kind === "error" ? "alert" : "status"}
          aria-live={visibleFeedbackBanner.kind === "error" ? "assertive" : "polite"}
        >
          <span className="feedback-banner-badge">
            {visibleFeedbackBanner.kind === "error" ? "异常" : "提示"}
          </span>
          <div className="feedback-banner-main">
            <strong>{visibleFeedbackBanner.title}</strong>
            <span className="feedback-banner-detail" title={visibleFeedbackBanner.detail}>
              {visibleFeedbackBanner.detail}
            </span>
          </div>
          <div className="feedback-banner-actions">
            {visibleFeedbackBanner.actions.map((action) => (
              <button
                key={action.id}
                type="button"
                className={`btn btn-sm ${action.primary ? "btn-primary" : "btn-ghost"}`}
                onClick={() => handleFeedbackBannerAction(action.id)}
              >
                {action.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="feedback-banner-close"
            aria-label="关闭提示横幅"
            onClick={() => setDismissedBannerKey(visibleFeedbackBanner.key)}
          >
            <IconClose size={12} />
          </button>
        </div>
      )}

      <main
        className={`workspace-main${layout.isCompactViewport ? " is-compact" : ""}`}
        onDragEnter={fw.handleDragEnter}
        onDragOver={fw.handleDragOver}
        onDragLeave={fw.handleDragLeave}
        onDrop={fw.handleDrop}
      >
        {compactVisibility.showSwitcher && (
          <div className="compact-pane-switcher" role="tablist" aria-label="视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={layout.compactPane === "board"}
              className={`compact-pane-btn${layout.compactPane === "board" ? " active" : ""}`}
              onClick={() => layout.setCompactPane("board")}
            >
              开发板
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={layout.compactPane === "panel"}
              className={`compact-pane-btn${layout.compactPane === "panel" ? " active" : ""}`}
              onClick={() => layout.setCompactPane("panel")}
            >
              {getCompactPanelLabel(layout.uiMode, activeRightTabLabel)}
            </button>
          </div>
        )}
        {fw.dragActive && (
          <div className="workspace-drop-overlay">
            松手以导入 .pulseproj / .pulseblocks.json / board.json / .ioc / .hex / .ihx / .elf / .bin / .cdb / .c
          </div>
        )}

        {/* 左侧主区：自适应缩放的虚拟开发板舞台 + 底部可缩放抽屉 */}
        <section
          className="pane-left"
          ref={paneLeftRef}
          style={{ display: compactVisibility.showLeft ? undefined : "none" }}
        >
          <div
            ref={boardStageWrapRef}
            className={`board-stage-wrap${stageFullscreen ? " is-stage-fullscreen" : ""}`}
          >
            <div
              className={`board-stage${spacePanHeld && layout.viewMode === "2d" ? " is-pan-ready" : ""}${stagePanning ? " is-panning" : ""}`}
              ref={stageRef}
              style={{ display: layout.viewMode === "2d" ? undefined : "none" }}
              onWheel={(e) => {
                if ((e.ctrlKey || e.metaKey) && layout.viewMode === "2d") {
                  e.preventDefault();
                  layout.zoomByWheel(e.deltaY);
                }
              }}
              onPointerDown={(e) => {
                const isMiddle = e.button === 1;
                const isSpaceLeft = spacePanHeld && e.button === 0;
                if (!isMiddle && !isSpaceLeft) return;
                const stage = stageRef.current;
                if (!stage) return;
                e.preventDefault();
                stage.setPointerCapture?.(e.pointerId);
                stagePanRef.current = {
                  pointerId: e.pointerId,
                  startX: e.clientX,
                  startY: e.clientY,
                  origLeft: stage.scrollLeft,
                  origTop: stage.scrollTop,
                };
                setStagePanning(true);
              }}
              onPointerMove={(e) => {
                const pan = stagePanRef.current;
                const stage = stageRef.current;
                if (!pan || !stage || pan.pointerId !== e.pointerId) return;
                stage.scrollLeft = pan.origLeft - (e.clientX - pan.startX);
                stage.scrollTop = pan.origTop - (e.clientY - pan.startY);
              }}
              onPointerUp={(e) => {
                const pan = stagePanRef.current;
                if (!pan || pan.pointerId !== e.pointerId) return;
                stageRef.current?.releasePointerCapture?.(e.pointerId);
                stagePanRef.current = null;
                setStagePanning(false);
              }}
              onPointerCancel={(e) => {
                const pan = stagePanRef.current;
                if (!pan || pan.pointerId !== e.pointerId) return;
                stagePanRef.current = null;
                setStagePanning(false);
              }}
            >
              <div className="board-canvas-frame">
                <canvas
                  ref={canvasRef}
                  className="board-canvas"
                  onContextMenu={handleCanvasContextMenu}
                />
              </div>
            </div>
            {stageFullscreen && (
              <div className="fullscreen-sim-controls" role="toolbar" aria-label="全屏仿真控制">
                <span className="fullscreen-sim-state">
                  <span
                    className={`fullscreen-sim-dot${running ? " is-running" : ""}`}
                    aria-hidden="true"
                  />
                  {running ? "运行中" : "已暂停"}
                </span>
                <button
                  type="button"
                  className={`btn btn-sm ${running ? "btn-danger" : "btn-success"}`}
                  disabled={!backend}
                  onClick={running ? handlePause : handlePlay}
                >
                  {running ? "暂停" : "运行"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={!backend || running}
                  onClick={() => handleStep(dbg.cdbLoaded)}
                >
                  单步
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={!backend}
                  onClick={handleReset}
                >
                  复位
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={!backend}
                  onClick={() => {
                    const idx = SPEED_STEPS.indexOf(speed as (typeof SPEED_STEPS)[number]);
                    const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
                    handleSpeedChange(next);
                  }}
                  title="点击切换仿真倍速"
                >
                  {speed}x
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={toggleStageFullscreen}
                >
                  退出全屏
                </button>
              </div>
            )}
            {layout.viewMode === "3d" && (
              <Board3DCanvas
                board={boardRef.current}
                config={activeBoardConfig}
                mcuLabel={mcuProfile?.name ?? activeBoardConfig?.mcu.model ?? "STC89C52RC"}
                clockLabel={formatClockMHz(clockHz)}
                boardRev={boardRev}
                running={running}
                snapshotSeq={lastSnapshot ? Number(lastSnapshot.totalCycles) : 0}
                cameraReq={layout.cameraReq}
              />
            )}
            {backend && !hasFirmware && (
              <div className="empty-stage-card" role="region" aria-label="快速开始">
                <div className="empty-stage-card-head">
                  <strong>开始仿真</strong>
                  <span>载入示例或固件，然后点击右上角「运行」</span>
                </div>
                <div className="empty-stage-card-actions">
                  {emptyStageExamples.map((ex) => (
                    <button
                      key={ex.id}
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => void fw.loadExample(ex.id)}
                      title={ex.description}
                    >
                      {ex.name}
                    </button>
                  ))}
                </div>
                <div className="empty-stage-card-foot">
                  <button
                    type="button"
                    className="btn btn-purple"
                    onClick={() => void fw.handleOpenFirmwareClick()}
                  >
                    加载固件
                  </button>
                  <span>也可直接拖拽固件到窗口（.hex / .ihx / .elf / .bin）</span>
                </div>
              </div>
            )}
            {activeBoardConfig && (
              <div className="zoom-control" title="视图与板卡缩放">
                {layout.uiMode !== "kids" && (
                  <>
                    <button
                      type="button"
                      className={`zoom-btn${layout.focusMode ? " active" : ""}`}
                      aria-pressed={layout.focusMode}
                      onClick={layout.toggleFocusMode}
                      title="专注模式：隐藏右侧面板与底部抽屉 (Ctrl+\\)"
                    >
                      专注
                    </button>
                    <span className="zoom-divider" />
                  </>
                )}
                <button
                  type="button"
                  className={`zoom-btn${stageFullscreen ? " active" : ""}`}
                  aria-pressed={stageFullscreen}
                  onClick={toggleStageFullscreen}
                  title={stageFullscreen ? "退出全屏演示 (Esc)" : "全屏演示开发板"}
                >
                  {stageFullscreen ? "退出全屏" : "全屏"}
                </button>
                <span className="zoom-divider" />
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
                    <button
                      type="button"
                      className="zoom-btn"
                      onClick={layout.zoomOut}
                      title="缩小 2D 板卡 (Ctrl+滚轮)"
                    >
                      −
                    </button>
                    <span
                      className="zoom-value"
                      style={{ cursor: "pointer" }}
                      title="双击复位为适应舞台"
                      onDblClick={() => layout.changeZoomMode("fit")}
                    >
                      {Math.round(layout.boardScale * 100)}%
                    </span>
                    <button
                      type="button"
                      className="zoom-btn"
                      onClick={layout.zoomIn}
                      title="放大 2D 板卡 (Ctrl+滚轮)"
                    >
                      +
                    </button>
                    <span className="zoom-divider" />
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

          {!hideBottomDrawer && !layout.bottomCollapsed && (
            <div
              className={`split-handle-h${layout.draggingSplit === "h" ? " dragging" : ""}`}
              role="separator"
              aria-orientation="horizontal"
              aria-label="调整底部抽屉高度"
              aria-valuemin={Math.round(BOTTOM_RATIO.min * 100)}
              aria-valuemax={Math.round(BOTTOM_RATIO.max * 100)}
              aria-valuenow={Math.round(layout.bottomRatio * 100)}
              tabIndex={0}
              onPointerDown={() => layout.setDraggingSplit("h")}
              onDblClick={layout.resetBottomRatio}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  layout.nudgeBottomRatio(0.03);
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  layout.nudgeBottomRatio(-0.03);
                } else if (e.key === "Home" || e.key === "Enter") {
                  e.preventDefault();
                  layout.resetBottomRatio();
                }
              }}
              title="上下拖拽或方向键调整底部面板高度，双击或 Home 复位默认"
            />
          )}

          {!hideBottomDrawer && (
            <WorkbenchBottomDrawer
              backend={backend}
              lastSnapshot={lastSnapshot}
              running={running}
              firmwareRev={firmwareRev}
              logicRev={logicRev}
              clockHz={clockHz}
              cyclesPerMachine={cyclesPerMachine}
              mcuProfile={mcuProfile}
              activeBoardConfig={activeBoardConfig}
              logicCapture={logicCaptureRef.current}
              activeBottomTab={activeBottomTab}
              showBuildTab={showBuildTab}
              bottomCollapsed={layout.bottomCollapsed}
              bottomRatio={layout.bottomRatio}
              activePcHex={activePcHex}
              jumpAddr={dbg.jumpAddr}
              breakpoints={dbg.breakpoints}
              addrToLoc={dbg.addrToLoc}
              compileLog={dbg.compileLog}
              onSetBottomTab={layout.setBottomTab}
              onToggleBottomCollapsed={layout.toggleBottomCollapsed}
              onClearCompileLog={() => dbg.setCompileLog(null)}
              onToggleBreakpoint={dbg.toggleBreakpoint}
              onClearBreakpoints={dbg.clearBreakpoints}
              onJumpTo={dbg.handleJumpTo}
              onBackToPc={() => dbg.setJumpAddrBoth(null)}
              onStepInstruction={() => handleStep(false)}
              onJumpToSource={dbg.handleJumpToSource}
              onTriggerPause={handlePause}
            />
          )}
        </section>

        {/* 左右分栏拖拽条 */}
        {!hideRightDebugPane && !layout.isCompactViewport && (
          <div
            className={`split-handle-v${layout.draggingSplit === "v" ? " dragging" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整右侧检查面板宽度"
            aria-valuemin={Math.round(RIGHT_RATIO.min * 100)}
            aria-valuemax={Math.round(RIGHT_RATIO.max * 100)}
            aria-valuenow={Math.round(layout.rightRatio * 100)}
            tabIndex={0}
            onPointerDown={() => layout.setDraggingSplit("v")}
            onDblClick={layout.resetRightRatio}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") {
                e.preventDefault();
                layout.nudgeRightRatio(0.03);
              } else if (e.key === "ArrowRight") {
                e.preventDefault();
                layout.nudgeRightRatio(-0.03);
              } else if (e.key === "Home" || e.key === "Enter") {
                e.preventDefault();
                layout.resetRightRatio();
              }
            }}
            title="左右拖拽或方向键调整检查面板宽度，双击或 Home 复位默认"
          />
        )}

        {/* 右侧检查工作区 */}
        {!hideRightDebugPane && (
          <WorkbenchRightPane
          backend={backend}
          lastSnapshot={lastSnapshot}
          running={running}
          desktopMode={desktopMode}
          uiMode={layout.uiMode}
          rightTab={layout.rightTab}
          rightRatio={layout.rightRatio}
          fullWidth={layout.isCompactViewport}
          hidden={!compactVisibility.showRight}
          unreadUart={layout.unreadUart}
          firmwareRev={firmwareRev}
          clockHz={clockHz}
          mcuProfile={mcuProfile}
          activeBoardConfig={activeBoardConfig}
          wifiEvents={wifiEvents}
          cSource={dbg.cSource}
          cFile={dbg.cFile}
          sourceFiles={dbg.sourceFiles}
          cdbLoaded={dbg.cdbLoaded}
          validLines={dbg.validSourceLines.get(dbg.cFile)}
          lineToAddr={dbg.lineToAddrMap.get(dbg.cFile)}
          breakpoints={dbg.breakpoints}
          focusRequest={dbg.sourceFocusReq}
          diagnostics={dbg.diagnostics}
          compiling={dbg.compiling}
          bpResetRev={dbg.bpResetRev}
          blockProgram={blockProgram}
          activeBlockId={activeBlockId}
          blockLineToAddr={dbg.lineToAddrMap.get("blocks_main.c")}
          compiledVarAddrs={compiledVarAddrs}
          externalVars={runnerVars}
          runnerRunning={runnerRunning}
          blocksWideMode={layout.blocksWideMode}
          onToggleBlocksWideMode={layout.toggleBlocksWideMode}
          onBlockProgramChange={setBlockProgram}
          onRunBlocksProgram={handleRunBlocksProgram}
          slowTrace={slowTrace}
          slowTraceMs={slowTraceMs}
          onToggleSlowTrace={handleToggleSlowTrace}
          onSlowTraceMsChange={setSlowTraceMs}
          onOpenBlocksAsCSource={handleOpenBlocksAsCSource}
          onHighlightDevice={setHighlightedDeviceId}
          locateDeviceReq={locateDeviceReq}
          draftStore={draftStore}
          onSelectDraft={(id) => {
            stopWebRunner();
            setDraftStore((prev) => selectDraft(prev, id));
          }}
          onCreateDraft={(name) => {
            stopWebRunner();
            const ctx = extractBoardBlockContext(activeBoardConfig, mcuProfile);
            setDraftStore((prev) =>
              createDraft(prev, name, BLOCK_TEMPLATES[0].build(ctx), presetId),
            );
            pushToast("success", `已新建作品 "${name.trim() || "我的作品"}"`);
          }}
          onDuplicateDraft={(id) => {
            setDraftStore((prev) => duplicateDraft(prev, id));
            pushToast("success", "已复制当前作品");
          }}
          onRenameDraft={(id, nextName) => {
            setDraftStore((prev) => renameDraft(prev, id, nextName));
          }}
          onDeleteDraft={(id) => {
            stopWebRunner();
            const ctx = extractBoardBlockContext(activeBoardConfig, mcuProfile);
            setDraftStore((prev) => deleteDraft(prev, id, BLOCK_TEMPLATES[0].build(ctx)));
            pushToast("info", "已删除作品");
          }}
          onOpenShare={() => setShareModalOpen(true)}
          onOpenBoardBuilder={() => setBoardBuilderOpen(true)}
          onNotify={pushToast}
          activeLesson={activeLesson}
          lessonChecks={lessonChecks}
          lessonPassed={activeLessonPassed}
          hasNextLesson={activeLessonIdx >= 0 && activeLessonIdx < LESSONS_CATALOG.length - 1}
          onCheckLesson={handleCheckLesson}
          onResetLesson={() => {
            if (!activeLesson) return;
            setBlockProgram(cloneBlockProgram(activeLesson.starterProgram));
            setLessonChecks(null);
            pushToast("info", "已重置为本关初始骨架");
          }}
          onNextLesson={() => {
            if (activeLessonIdx >= 0 && activeLessonIdx < LESSONS_CATALOG.length - 1) {
              handleStartLesson(LESSONS_CATALOG[activeLessonIdx + 1]);
            }
          }}
          onExitLesson={() => {
            setActiveLessonId(null);
            setLessonChecks(null);
          }}
          onSelectRightTab={layout.selectRightTab}
          onManualSnapshotRefresh={handleManualSnapshotRefresh}
          onOpenMcuPicker={() => setMcuModalOpen(true)}
          onSelectSourceFile={dbg.handleSelectSourceFile}
          onSyncBreakpoint={dbg.syncBreakpointSet}
          onJumpToDisasm={dbg.handleJumpTo}
          onStepSource={handleStepSource}
          onSaveAndCompile={fw.handleSaveAndCompileC}
          onSourceChange={dbg.handleSourceChange}
          onUartTxBytes={layout.handleUartTxBytes}
        />
        )}
      </main>

      {!embedCfg.enabled && (
        <StatusBar
          desktopMode={desktopMode}
          uiMode={layout.uiMode}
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
          onToggleUiMode={layout.toggleUiMode}
          onOpenMcuPicker={() => setMcuModalOpen(true)}
          onToggleRunPause={running ? handlePause : handlePlay}
          onJumpToPc={() => {
            dbg.setJumpAddrBoth(null);
            layout.openBottomTab("disasm");
          }}
          onOpenCommandPalette={() => openCommandPalette("commands")}
          unreadCount={unreadCount}
          notificationsOpen={notificationsOpen}
          onToggleNotifications={() => setNotificationsOpen((open) => !open)}
        />
      )}

      {notificationsOpen && (
        <section
          ref={notifPanelRef}
          className="notification-panel"
          role="region"
          aria-label="通知中心"
        >
          <header className="notification-panel-head">
            <strong>通知中心</strong>
            <span className="notification-count">
              {unreadCount > 0 ? `${unreadCount} 条未读` : "全部已读"}
            </span>
            <button
              type="button"
              className="notification-head-btn"
              onClick={markAllNotificationsRead}
              disabled={unreadCount === 0}
            >
              全部已读
            </button>
            <button
              type="button"
              className="notification-head-btn"
              onClick={clearNotifications}
              disabled={notifications.length === 0}
            >
              清空
            </button>
            <button
              type="button"
              className="notification-close-btn"
              aria-label="关闭通知中心"
              onClick={() => setNotificationsOpen(false)}
            >
              <IconClose size={12} />
            </button>
          </header>
          {notifications.length === 0 ? (
            <div className="notification-empty">暂无通知</div>
          ) : (
            <ul className="notification-list">
              {notifications.map((item) => (
                <li key={item.id} className="notification-row">
                  <button
                    type="button"
                    className={`notification-entry${item.read ? "" : " is-unread"}`}
                    data-kind={item.kind}
                    onClick={() => markNotificationRead(item.id)}
                    title={item.read ? "已读" : "点击标为已读"}
                  >
                    <span className="notification-dot" />
                    <span className="notification-text">{item.text}</span>
                    <span className="notification-time">
                      {formatNotificationTime(item.timestamp)}
                    </span>
                  </button>
                  {item.action && (
                    <div className="notification-action-row">
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary notification-action-btn"
                        onClick={() => {
                          markNotificationRead(item.id);
                          setNotificationsOpen(false);
                          item.action?.onClick();
                        }}
                      >
                        {item.action.label}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <CommandPaletteModal
        open={commandPaletteOpen}
        commands={paletteCommands}
        rightTabCount={rightTabItems.length}
        initialMode={commandPaletteMode}
        onClose={() => setCommandPaletteOpen(false)}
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

      <ShareModal
        open={shareModalOpen}
        program={blockProgram}
        boardId={presetId ?? "kids-starter-board"}
        onClose={() => setShareModalOpen(false)}
        onNotify={pushToast}
      />

      <LessonsModal
        open={lessonsModalOpen}
        lessons={LESSONS_CATALOG}
        completedIds={completedLessons}
        activeLessonId={activeLessonId}
        onSelectLesson={handleStartLesson}
        onClose={() => setLessonsModalOpen(false)}
      />

      <PeripheralPluginsModal
        open={pluginsModalOpen}
        onClose={() => setPluginsModalOpen(false)}
        backend={backend}
        onNotify={pushToast}
      />

      {boardBuilderOpen && BoardBuilderComp && (
        <BoardBuilderComp
          open={boardBuilderOpen}
          initialConfig={activeBoardConfig}
          onClose={() => setBoardBuilderOpen(false)}
          onOpenPlugins={() => setPluginsModalOpen(true)}
          onApply={(cfg) => {
            setBoardBuilderOpen(false);
            void applyBoardConfig(cfg, null);
            pushToast("success", `已应用自定义板卡: ${cfg.name}`);
          }}
        />
      )}

      {boardContextMenu && (
        <div
          ref={contextMenuRef}
          className="board-context-menu"
          role="menu"
          aria-label="器件上下文菜单"
          style={{ left: boardContextMenu.x, top: boardContextMenu.y }}
        >
          <div className="board-context-head">
            <span
              className="board-context-dot"
              style={{ background: boardContextMenu.info.color }}
            />
            <strong>{boardContextMenu.info.label}</strong>
            <span className="board-context-id">({boardContextMenu.info.deviceId})</span>
          </div>
          <button
            type="button"
            role="menuitem"
            className="board-context-item"
            onClick={() => {
              const id = boardContextMenu.info.deviceId;
              setBoardContextMenu(null);
              if (layout.focusMode) layout.toggleFocusMode();
              layout.selectRightTab("pinout");
              setLocateDeviceReq((r) => ({ deviceId: id, seq: (r?.seq ?? 0) + 1 }));
            }}
          >
            在引脚图中定位
          </button>
          <button
            type="button"
            role="menuitem"
            className="board-context-item"
            onClick={() => {
              const tab = boardContextMenu.info.inspectTab;
              setBoardContextMenu(null);
              if (layout.focusMode) layout.toggleFocusMode();
              layout.selectRightTab(tab);
            }}
          >
            {boardContextMenu.info.inspectTab === "stm32-io"
              ? "查看关联外设后端"
              : "查看关联寄存器"}
          </button>
          {programReferencesDevice(blockProgram, boardContextMenu.info.deviceId) && (
            <button
              type="button"
              role="menuitem"
              className="board-context-item"
              onClick={() => {
                setBoardContextMenu(null);
                if (layout.focusMode) layout.toggleFocusMode();
                layout.selectRightTab("blocks");
              }}
            >
              定位相关积木
            </button>
          )}
          {boardContextMenu.info.pinTargets.length > 0 && (
            <div className="board-context-pins">
              <div className="board-context-pin-title">
                引脚电平注入{running ? "（暂停后可用）" : ""}
              </div>
              {boardContextMenu.info.pinTargets.map((pt) => (
                <div key={pt.pinName} className="board-context-pin-row">
                  <span className="board-context-pin-name">{pt.pinName}</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={running}
                    onClick={() => handleInjectPinLevel(pt, 1)}
                  >
                    注入高 (1)
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={running}
                    onClick={() => handleInjectPinLevel(pt, 0)}
                  >
                    注入低 (0)
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {toasts.length > 0 && (
        <div className="toast-stack" aria-live="polite">
          {toasts.map((t) => {
            const style = getToastStyle(t.kind);
            return (
              <div
                key={t.id}
                className="toast-item"
                data-kind={t.kind}
                style={{
                  background: style.bg,
                  border: `1px solid ${style.border}`,
                  color: style.color,
                }}
                onMouseEnter={() => pauseToast(t.id)}
                onMouseLeave={() => resumeToast(t.id)}
              >
                <span style={{ flex: 1 }}>{t.text}</span>
                {t.action && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      const act = t.action;
                      dismissToast(t.id);
                      act?.onClick();
                    }}
                  >
                    {t.action.label}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => dismissToast(t.id)}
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
            );
          })}
        </div>
      )}
    </div>
  );
}
