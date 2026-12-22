import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { LoadedBoard } from "../board/loader";
import { adjustSplitRatio } from "./focusTrapUtils";
import { clampZoom, stepZoom } from "./interactionUtils";
import { COMPACT_VIEWPORT_QUERY, type CompactPane } from "./responsiveView";
import {
  BOTTOM_RATIO,
  FIT_SCALE,
  FRAME_EXTRA,
  RIGHT_RATIO,
  STORAGE_KEYS,
  readStoredBool,
  readStoredEnum,
  readStoredNumber,
  resolveInitialUiMode,
  writeStored,
  type UiMode,
  type UiTheme,
} from "./storage";

export type { UiMode, UiTheme };

const KIDS_RIGHT_TABS: readonly RightTab[] = ["blocks", "source", "uart", "help"];
const UI_THEMES: readonly UiTheme[] = ["dark", "light"];

export type RightTab =
  | "regs"
  | "memory"
  | "pinout"
  | "blocks"
  | "source"
  | "uart"
  | "wifi"
  | "stm32-io"
  | "help";
export type BottomTab = "disasm" | "logic" | "build";
/** 板卡画布缩放模式：fit 自适应舞台，actual 固定 1:1，custom 用户自定义缩放比例 */
export type ZoomMode = "fit" | "actual" | "custom";
/** 板卡舞台视图模式：2D 画布 / 3D 立体开发板 */
export type BoardViewMode = "2d" | "3d";

const RIGHT_TABS: readonly RightTab[] = [
  "regs",
  "memory",
  "pinout",
  "blocks",
  "source",
  "uart",
  "wifi",
  "stm32-io",
  "help",
];
const BOTTOM_TABS: readonly BottomTab[] = ["disasm", "logic", "build"];
const ZOOM_MODES: readonly ZoomMode[] = ["fit", "actual", "custom"];

interface UseWorkbenchLayoutParams {
  stageRef: RefObject<HTMLDivElement>;
  paneLeftRef: RefObject<HTMLElement>;
  boardRef: RefObject<LoadedBoard | null>;
  boardRev: number;
}

/** 管理工作台左右/上下分栏、标签页切换、2D/3D 舞台与自适应缩放 */
export function useWorkbenchLayout({
  stageRef,
  paneLeftRef,
  boardRef,
  boardRev,
}: UseWorkbenchLayoutParams) {
  const [uiMode, setUiModeState] = useState<UiMode>(() => {
    try {
      return resolveInitialUiMode(
        window.location.search,
        window.localStorage.getItem(STORAGE_KEYS.uiMode),
      );
    } catch {
      return "pro";
    }
  });
  const [theme, setThemeState] = useState<UiTheme>(() =>
    readStoredEnum(STORAGE_KEYS.theme, UI_THEMES, "dark"),
  );
  const [largeFont, setLargeFontState] = useState<boolean>(() =>
    readStoredBool(STORAGE_KEYS.largeFont, false),
  );
  const prevProRightRatioRef = useRef<number | null>(null);

  const [rightTab, setRightTabState] = useState<RightTab>(() => {
    const storedTab = readStoredEnum(STORAGE_KEYS.rightTab, RIGHT_TABS, "regs");
    try {
      const initialMode = resolveInitialUiMode(
        window.location.search,
        window.localStorage.getItem(STORAGE_KEYS.uiMode),
      );
      if (initialMode === "kids" && !KIDS_RIGHT_TABS.includes(storedTab)) {
        return "blocks";
      }
    } catch {
      // ignore
    }
    return storedTab;
  });
  const [unreadUart, setUnreadUart] = useState(0);
  const prevRightRatioRef = useRef<number | null>(null);
  const [blocksWideMode, setBlocksWideMode] = useState(false);

  const [rightRatio, setRightRatio] = useState(() => {
    const base = readStoredNumber(
      STORAGE_KEYS.rightRatio,
      RIGHT_RATIO.def,
      RIGHT_RATIO.min,
      RIGHT_RATIO.max,
    );
    try {
      const initialMode = resolveInitialUiMode(
        window.location.search,
        window.localStorage.getItem(STORAGE_KEYS.uiMode),
      );
      if (initialMode === "kids" && base < 0.44) {
        return 0.48;
      }
    } catch {
      // ignore
    }
    return base;
  });
  const [bottomRatio, setBottomRatio] = useState(() =>
    readStoredNumber(STORAGE_KEYS.bottomRatio, BOTTOM_RATIO.def, BOTTOM_RATIO.min, BOTTOM_RATIO.max),
  );
  const [bottomCollapsed, setBottomCollapsedState] = useState(() =>
    readStoredBool(STORAGE_KEYS.bottomCollapsed, false),
  );
  const [bottomTab, setBottomTabState] = useState<BottomTab>(() =>
    readStoredEnum(STORAGE_KEYS.bottomTab, BOTTOM_TABS, "disasm"),
  );
  const [draggingSplit, setDraggingSplit] = useState<"v" | "h" | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia(COMPACT_VIEWPORT_QUERY).matches;
  });
  const [compactPane, setCompactPane] = useState<CompactPane>("board");

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(COMPACT_VIEWPORT_QUERY);
    const onChange = () => setIsCompactViewport(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const [zoomMode, setZoomMode] = useState<ZoomMode>(() =>
    readStoredEnum(STORAGE_KEYS.boardZoom, ZOOM_MODES, "fit"),
  );
  const [customScale, setCustomScale] = useState<number>(() =>
    readStoredNumber(STORAGE_KEYS.boardScale, 1, 0.5, 4),
  );
  const [viewMode, setViewMode] = useState<BoardViewMode>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEYS.viewMode) === "3d" ? "3d" : "2d";
    } catch {
      return "2d";
    }
  });
  const [cameraReq, setCameraReq] = useState<{ preset: "iso" | "top"; seq: number } | null>(null);
  const [boardScale, setBoardScale] = useState(1);

  const bottomTabRef = useRef<BottomTab>(bottomTab);
  const bottomCollapsedRef = useRef<boolean>(bottomCollapsed);
  bottomTabRef.current = bottomTab;
  bottomCollapsedRef.current = bottomCollapsed || uiMode === "kids";

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.uiMode = uiMode;
    root.dataset.fontScale = largeFont ? "large" : "normal";
  }, [theme, uiMode, largeFont]);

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
  }, [draggingSplit, paneLeftRef]);

  /** 板卡画布缩放：fit 模式随舞台尺寸自动适配，actual 固定 1:1，custom 使用自定义倍率 */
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
      } else if (zoomMode === "custom") {
        scale = customScale;
      }
      renderer.setDisplayScale(scale);
      setBoardScale(scale);
    };
    apply();
    const ro = new ResizeObserver(() => apply());
    ro.observe(stage);
    return () => ro.disconnect();
  }, [zoomMode, customScale, boardRev, viewMode, stageRef, boardRef]);

  /** 2D/3D 模式切换：3D 下跳过 2D 主画布绘制以节省性能，切回 2D 时立即补绘一帧 */
  useEffect(() => {
    const renderer = boardRef.current?.renderer;
    if (!renderer) return;
    renderer.skip2dPaint = viewMode === "3d";
    if (viewMode === "2d") {
      renderer.renderOnly();
    }
  }, [viewMode, boardRev, boardRef]);

  const changeZoomMode = useCallback((mode: ZoomMode) => {
    setZoomMode(mode);
    writeStored(STORAGE_KEYS.boardZoom, mode);
  }, []);

  const applyCustomScale = useCallback((nextScale: number) => {
    const clamped = clampZoom(nextScale);
    setCustomScale(clamped);
    setZoomMode("custom");
    writeStored(STORAGE_KEYS.boardScale, clamped.toFixed(2));
    writeStored(STORAGE_KEYS.boardZoom, "custom");
  }, []);

  const zoomIn = useCallback(() => {
    applyCustomScale(stepZoom(boardScale, 1));
  }, [applyCustomScale, boardScale]);

  const zoomOut = useCallback(() => {
    applyCustomScale(stepZoom(boardScale, -1));
  }, [applyCustomScale, boardScale]);

  const zoomByWheel = useCallback(
    (deltaY: number) => {
      if (deltaY === 0) return;
      applyCustomScale(boardScale + (deltaY < 0 ? 0.1 : -0.1));
    },
    [applyCustomScale, boardScale],
  );

  const changeViewMode = useCallback((mode: BoardViewMode) => {
    setViewMode(mode);
    writeStored(STORAGE_KEYS.viewMode, mode);
  }, []);

  const setRightTab = useCallback((tab: RightTab) => {
    setRightTabState(tab);
    writeStored(STORAGE_KEYS.rightTab, tab);
  }, []);

  const selectRightTab = useCallback(
    (tab: RightTab) => {
      setRightTab(tab);
      if (tab === "uart") setUnreadUart(0);
      if (isCompactViewport) setCompactPane("panel");
    },
    [setRightTab, isCompactViewport],
  );

  const handleUartTxBytes = useCallback(
    (count: number) => {
      if (rightTab !== "uart") {
        setUnreadUart((n) => n + count);
      }
    },
    [rightTab],
  );

  const setBottomTab = useCallback((tab: BottomTab) => {
    setBottomTabState(tab);
    writeStored(STORAGE_KEYS.bottomTab, tab);
  }, []);

  const openBottomTab = useCallback(
    (tab: BottomTab) => {
      setBottomTab(tab);
      setBottomCollapsedState((cur) => {
        if (cur) writeStored(STORAGE_KEYS.bottomCollapsed, "false");
        return false;
      });
    },
    [setBottomTab],
  );

  const setBottomCollapsed = useCallback((collapsed: boolean) => {
    setBottomCollapsedState(collapsed);
    writeStored(STORAGE_KEYS.bottomCollapsed, String(collapsed));
  }, []);

  const toggleBottomCollapsed = useCallback(() => {
    setBottomCollapsedState((cur) => {
      const next = !cur;
      writeStored(STORAGE_KEYS.bottomCollapsed, String(next));
      return next;
    });
  }, []);

  const toggleBlocksWideMode = useCallback(() => {
    setBlocksWideMode((cur) => {
      const next = !cur;
      if (next) {
        prevRightRatioRef.current = rightRatio;
        const wide = Math.min(RIGHT_RATIO.max, Math.max(0.58, rightRatio));
        setRightRatio(wide);
        writeStored(STORAGE_KEYS.rightRatio, wide.toFixed(4));
      } else {
        const restore = prevRightRatioRef.current ?? RIGHT_RATIO.def;
        const clamped = Math.min(RIGHT_RATIO.max, Math.max(RIGHT_RATIO.min, restore));
        setRightRatio(clamped);
        writeStored(STORAGE_KEYS.rightRatio, clamped.toFixed(4));
        prevRightRatioRef.current = null;
      }
      return next;
    });
  }, [rightRatio]);

  const resetRightRatio = useCallback(() => {
    setBlocksWideMode(false);
    prevRightRatioRef.current = null;
    setRightRatio(RIGHT_RATIO.def);
    writeStored(STORAGE_KEYS.rightRatio, RIGHT_RATIO.def.toFixed(4));
  }, []);

  const nudgeRightRatio = useCallback((delta: number) => {
    setRightRatio((cur) => {
      const next = adjustSplitRatio(cur, RIGHT_RATIO.min, RIGHT_RATIO.max, delta);
      writeStored(STORAGE_KEYS.rightRatio, next.toFixed(4));
      return next;
    });
  }, []);

  const resetBottomRatio = useCallback(() => {
    setBottomRatio(BOTTOM_RATIO.def);
    writeStored(STORAGE_KEYS.bottomRatio, BOTTOM_RATIO.def.toFixed(4));
  }, []);

  const nudgeBottomRatio = useCallback((delta: number) => {
    setBottomRatio((cur) => {
      const next = adjustSplitRatio(cur, BOTTOM_RATIO.min, BOTTOM_RATIO.max, delta);
      writeStored(STORAGE_KEYS.bottomRatio, next.toFixed(4));
      return next;
    });
  }, []);

  const toggleFocusMode = useCallback(() => {
    if (uiMode === "kids") return;
    setFocusMode((cur) => !cur);
  }, [uiMode]);

  const resetLayout = useCallback(() => {
    setFocusMode(false);
    resetRightRatio();
    resetBottomRatio();
    setBottomCollapsedState(false);
    writeStored(STORAGE_KEYS.bottomCollapsed, "false");
    setZoomMode("fit");
    writeStored(STORAGE_KEYS.boardZoom, "fit");
  }, [resetRightRatio, resetBottomRatio]);

  const changeUiMode = useCallback(
    (mode: UiMode) => {
      writeStored(STORAGE_KEYS.uiMode, mode);
      setUiModeState(mode);
      if (mode === "kids") {
        setFocusMode(false);
        setRightTabState((cur) => {
          const next = KIDS_RIGHT_TABS.includes(cur) ? cur : "blocks";
          writeStored(STORAGE_KEYS.rightTab, next);
          return next;
        });
        setRightRatio((cur) => {
          if (cur < 0.44) {
            prevProRightRatioRef.current = cur;
            writeStored(STORAGE_KEYS.rightRatio, "0.4800");
            return 0.48;
          }
          return cur;
        });
      } else if (prevProRightRatioRef.current !== null) {
        const restore = Math.min(
          RIGHT_RATIO.max,
          Math.max(RIGHT_RATIO.min, prevProRightRatioRef.current),
        );
        prevProRightRatioRef.current = null;
        setRightRatio(restore);
        writeStored(STORAGE_KEYS.rightRatio, restore.toFixed(4));
      }
    },
    [],
  );

  const toggleUiMode = useCallback(() => {
    changeUiMode(uiMode === "kids" ? "pro" : "kids");
  }, [uiMode, changeUiMode]);

  const toggleTheme = useCallback(() => {
    setThemeState((cur) => {
      const next: UiTheme = cur === "dark" ? "light" : "dark";
      writeStored(STORAGE_KEYS.theme, next);
      return next;
    });
  }, []);

  const toggleLargeFont = useCallback(() => {
    setLargeFontState((cur) => {
      const next = !cur;
      writeStored(STORAGE_KEYS.largeFont, String(next));
      return next;
    });
  }, []);

  return {
    uiMode,
    changeUiMode,
    toggleUiMode,
    theme,
    toggleTheme,
    largeFont,
    toggleLargeFont,
    rightTab,
    setRightTab,
    selectRightTab,
    unreadUart,
    handleUartTxBytes,
    rightRatio,
    resetRightRatio,
    nudgeRightRatio,
    blocksWideMode,
    toggleBlocksWideMode,
    bottomRatio,
    resetBottomRatio,
    nudgeBottomRatio,
    bottomCollapsed,
    bottomTab,
    setBottomTab,
    bottomTabRef,
    bottomCollapsedRef,
    openBottomTab,
    setBottomCollapsed,
    toggleBottomCollapsed,
    draggingSplit,
    setDraggingSplit,
    focusMode,
    toggleFocusMode,
    isCompactViewport,
    compactPane,
    setCompactPane,
    zoomMode,
    changeZoomMode,
    zoomIn,
    zoomOut,
    zoomByWheel,
    viewMode,
    changeViewMode,
    cameraReq,
    setCameraReq,
    boardScale,
    resetLayout,
  };
}
