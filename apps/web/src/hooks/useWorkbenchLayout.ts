import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { LoadedBoard } from "../board/loader";
import {
  BOTTOM_RATIO,
  FIT_SCALE,
  FRAME_EXTRA,
  RIGHT_RATIO,
  STORAGE_KEYS,
  readStoredBool,
  readStoredNumber,
  writeStored,
} from "./storage";

export type RightTab = "regs" | "pinout" | "blocks" | "source" | "uart" | "wifi" | "help";
export type BottomTab = "disasm" | "logic" | "build";
/** 板卡画布缩放模式：fit 自适应舞台，actual 固定 1:1 */
export type ZoomMode = "fit" | "actual";
/** 板卡舞台视图模式：2D 画布 / 3D 立体开发板 */
export type BoardViewMode = "2d" | "3d";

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
  const [rightTab, setRightTab] = useState<RightTab>("regs");
  const [unreadUart, setUnreadUart] = useState(0);
  const prevRightRatioRef = useRef<number | null>(null);
  const [blocksWideMode, setBlocksWideMode] = useState(false);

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

  const bottomTabRef = useRef<BottomTab>(bottomTab);
  const bottomCollapsedRef = useRef<boolean>(bottomCollapsed);
  bottomTabRef.current = bottomTab;
  bottomCollapsedRef.current = bottomCollapsed;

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
  }, [zoomMode, boardRev, viewMode, stageRef, boardRef]);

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

  const changeViewMode = useCallback((mode: BoardViewMode) => {
    setViewMode(mode);
    writeStored(STORAGE_KEYS.viewMode, mode);
  }, []);

  const selectRightTab = useCallback((tab: RightTab) => {
    setRightTab(tab);
    if (tab === "uart") setUnreadUart(0);
  }, []);

  const handleUartTxBytes = useCallback(
    (count: number) => {
      if (rightTab !== "uart") {
        setUnreadUart((n) => n + count);
      }
    },
    [rightTab],
  );

  const openBottomTab = useCallback((tab: BottomTab) => {
    setBottomTab(tab);
    setBottomCollapsed((cur) => {
      if (cur) writeStored(STORAGE_KEYS.bottomCollapsed, "false");
      return false;
    });
  }, []);

  const toggleBottomCollapsed = useCallback(() => {
    setBottomCollapsed((cur) => {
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

  return {
    rightTab,
    setRightTab,
    selectRightTab,
    unreadUart,
    handleUartTxBytes,
    rightRatio,
    blocksWideMode,
    toggleBlocksWideMode,
    bottomRatio,
    bottomCollapsed,
    bottomTab,
    setBottomTab,
    bottomTabRef,
    bottomCollapsedRef,
    openBottomTab,
    toggleBottomCollapsed,
    draggingSplit,
    setDraggingSplit,
    zoomMode,
    changeZoomMode,
    viewMode,
    changeViewMode,
    cameraReq,
    setCameraReq,
    boardScale,
  };
}
