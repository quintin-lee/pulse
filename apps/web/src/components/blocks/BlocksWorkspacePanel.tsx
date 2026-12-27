import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo } from "../../backend/index";
import { extractBoardBlockContext, type BoardBlockContext } from "../../blocks/boardContext";
import { generateBlockC } from "../../blocks/codegen";
import {
  formatFriendlyBlockWarning,
  programHasNonAsciiText,
} from "../../blocks/friendlyMessages";
import { BLOCK_TEMPLATES } from "../../blocks/templates";
import { isSearching, searchBlocks } from "../../blocks/search";
import type { BlockDraftStore } from "../../blocks/draftStore";
import type { LessonCheckResult, LessonDef } from "../../lessons/catalog";
import { SLOW_TRACE_SPEEDS, diffWatchVars } from "../../blocks/traceUtils";
import {
  canToggleCollapse,
  collapseButtonFor,
  focusWorkspaceShell,
  moveBlockInSlot,
  neighborInOrder,
  orderedRenderedBlockIds,
  removeBlockWithSelection,
  resolveQuickAddTarget,
  selectAndReveal,
} from "../../blocks/selection";
import {
  addFunctionDef,
  cloneBlockNode,
  collectVarNames,
  createBlockId,
  createEmptyProgram,
  duplicateBlockWithNewId,
  findBlockById,
  insertBlockAt,
  moveBlockTo,
  removeFunctionDef,
  renameFunctionDef,
  updateBlockById,
  validateBlockProgram,
  type BlockSlotPath,
} from "../../blocks/treeOps";
import {
  BLOCK_CATALOG,
  BLOCK_CATEGORY_META,
  BLOCK_META_MAP,
  getBlockAvailability,
  type BlockCategory,
  type BlockNode,
  type BlockProgram,
  type GeneratedCResult,
} from "../../blocks/types";
import type { BoardConfig } from "../../board/schema";
import type { UiMode } from "../../hooks/storage";
import type { ToastAction, ToastKind } from "../../hooks/useToast";
import { extractBlockDeviceId } from "../../hooks/interactionUtils";
import { matchCheckLabelToBlockIds } from "../../hooks/lessonBlockMatch";
import { TOKEN_COLORS, tokenizeCSource } from "../cSyntax";
import BlockList, {
  BLOCK_DRAG_MIME,
  type CollapseSignal,
  type DragPayload,
} from "./BlockNodeView";

export interface BlocksWorkspacePanelProps {
  program: BlockProgram;
  onChange: (next: BlockProgram) => void;
  boardConfig: BoardConfig | null;
  mcuProfile: McuProfileInfo | null;
  desktopMode: boolean;
  uiMode?: UiMode;
  compiling: boolean;
  running: boolean;
  lastSnapshot: CpuSnapshot | null;
  activeBlockId: string | null;
  breakpoints: ReadonlySet<number>;
  lineToAddr?: ReadonlyMap<number, number>;
  compiledVarAddrs: ReadonlyMap<string, number>;
  externalVars?: ReadonlyArray<{ name: string; val: number }>;
  runnerRunning?: boolean;
  wideMode: boolean;
  onToggleWideMode: () => void;
  onSyncBreakpoint?: (addr: number, enabled: boolean) => void;
  onRunProgram: (
    program: BlockProgram,
    generated: GeneratedCResult,
    ctx: BoardBlockContext,
  ) => Promise<void>;
  slowTrace?: boolean;
  slowTraceMs?: number;
  onToggleSlowTrace?: (
    program: BlockProgram,
    generated: GeneratedCResult,
    ctx: BoardBlockContext,
  ) => Promise<void>;
  onSlowTraceMsChange?: (ms: number) => void;
  onOpenAsCSource: (generated: GeneratedCResult) => void;
  onHighlightDevice?: (deviceId: string | null) => void;
  draftStore?: BlockDraftStore;
  onSelectDraft?: (id: string) => void;
  onCreateDraft?: (name: string) => void;
  onDuplicateDraft?: (id: string) => void;
  onRenameDraft?: (id: string, name: string) => void;
  onDeleteDraft?: (id: string) => void;
  onOpenShare?: () => void;
  onOpenBoardBuilder?: () => void;
  onNotify?: (kind: ToastKind, text: string, action?: ToastAction) => void;
  activeLesson?: LessonDef | null;
  lessonChecks?: LessonCheckResult[] | null;
  lessonPassed?: boolean;
  hasNextLesson?: boolean;
  onCheckLesson?: () => void;
  onResetLesson?: () => void;
  onNextLesson?: () => void;
  onExitLesson?: () => void;
}

const MAX_HISTORY = 50;

export default function BlocksWorkspacePanel({
  program,
  onChange,
  boardConfig,
  mcuProfile,
  desktopMode,
  uiMode = "pro",
  compiling,
  running,
  lastSnapshot,
  activeBlockId,
  breakpoints,
  lineToAddr,
  compiledVarAddrs,
  externalVars,
  runnerRunning = false,
  wideMode,
  onToggleWideMode,
  onSyncBreakpoint,
  onRunProgram,
  slowTrace = false,
  slowTraceMs = 450,
  onToggleSlowTrace,
  onSlowTraceMsChange,
  onOpenAsCSource,
  onHighlightDevice,
  draftStore,
  onSelectDraft,
  onCreateDraft,
  onDuplicateDraft,
  onRenameDraft,
  onDeleteDraft,
  onOpenShare,
  onOpenBoardBuilder,
  onNotify,
  activeLesson,
  lessonChecks,
  lessonPassed = false,
  hasNextLesson = false,
  onCheckLesson,
  onResetLesson,
  onNextLesson,
  onExitLesson,
}: BlocksWorkspacePanelProps) {
  const [activeCategory, setActiveCategory] = useState<BlockCategory>("control");
  const [searchQuery, setSearchQuery] = useState("");
  const [boardOnlyFilter, setBoardOnlyFilter] = useState(false);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [clipboardBlock, setClipboardBlock] = useState<BlockNode | null>(null);
  const [insertTarget, setInsertTarget] = useState<BlockSlotPath>({ root: "loop" });
  const [showPreview, setShowPreview] = useState(false);
  const [paletteCollapsed, setPaletteCollapsed] = useState(false);
  const [showHints, setShowHints] = useState(false);
  const [highlightedBlockIds, setHighlightedBlockIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [recentlyAddedId, setRecentlyAddedId] = useState<string | null>(null);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markRecentlyAdded = useCallback((id: string) => {
    setRecentlyAddedId(id);
    if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
    revealTimerRef.current = setTimeout(() => setRecentlyAddedId(null), 900);
    // 等新节点完成一次渲染后再滚动定位
    setTimeout(() => {
      const el = shellRef.current?.querySelector(`[data-block-id="${id}"]`);
      if (el instanceof HTMLElement) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 0);
  }, []);

  useEffect(
    () => () => {
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
    },
    [],
  );
  const [tplId, setTplId] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [newDraftName, setNewDraftName] = useState("");
  const [renamingDraftId, setRenamingDraftId] = useState<string | null>(null);
  const [renamingDraftValue, setRenamingDraftValue] = useState("");
  const [touchDrag, setTouchDrag] = useState<{
    payload: DragPayload;
    label: string;
    startX: number;
    startY: number;
    x: number;
    y: number;
    active: boolean;
  } | null>(null);
  const hoverDropRef = useRef<Element | null>(null);
  const touchDragMovedRef = useRef(false);
  const draftsWrapRef = useRef<HTMLDivElement>(null);
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [collapseSignal, setCollapseSignal] = useState<CollapseSignal>({
    version: 0,
    collapsed: false,
  });
  const undoStackRef = useRef<BlockProgram[]>([]);
  const redoStackRef = useRef<BlockProgram[]>([]);
  const previewRef = useRef<HTMLPreElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [, setHistRev] = useState(0);

  const ctx = useMemo(
    () => extractBoardBlockContext(boardConfig, mcuProfile),
    [boardConfig, mcuProfile],
  );

  const generated = useMemo(() => generateBlockC(program, ctx), [program, ctx]);
  const varNames = useMemo(() => collectVarNames(program), [program]);
  const funcList = useMemo(() => program.functions ?? [], [program.functions]);
  const funcNames = useMemo(() => funcList.map((f) => f.name), [funcList]);
  const effectiveInsertTarget: BlockSlotPath = useMemo(() => {
    if (insertTarget.root === "func" && !funcList.some((f) => f.id === insertTarget.funcId)) {
      return { root: "loop" };
    }
    return insertTarget;
  }, [insertTarget, funcList]);
  const activeFuncName =
    effectiveInsertTarget.root === "func"
      ? funcList.find((f) => f.id === effectiveInsertTarget.funcId)?.name ?? null
      : null;
  // 选中积木时快添/粘贴插入到它后面（容器则插入到其内部末尾），否则回退到分栏选择的目标
  const quickAddTarget = useMemo(
    () => resolveQuickAddTarget(program, selectedBlockId, effectiveInsertTarget),
    [program, selectedBlockId, effectiveInsertTarget],
  );
  const highlightedDeviceId = useMemo(() => {
    const focusId = hoveredBlockId ?? selectedBlockId;
    if (!focusId) return null;
    return extractBlockDeviceId(findBlockById(program, focusId));
  }, [program, hoveredBlockId, selectedBlockId]);

  useEffect(() => {
    onHighlightDevice?.(highlightedDeviceId);
    return () => {
      onHighlightDevice?.(null);
    };
  }, [highlightedDeviceId, onHighlightDevice]);
  const tokenizedPreview = useMemo(
    () => (showPreview ? tokenizeCSource(generated.code) : []),
    [showPreview, generated.code],
  );

  const hasNonAsciiText = useMemo(() => programHasNonAsciiText(program), [program]);
  const displayWarnings = useMemo(() => {
    const list = generated.warnings.map((w) => formatFriendlyBlockWarning(w).message);
    if (ctx.arch === "mcs51" && hasNonAsciiText) {
      list.push("提示：LCD/串口屏幕暂仅支持英文和数字，中文会显示为 ?");
    }
    return list;
  }, [generated.warnings, ctx.arch, hasNonAsciiText]);

  const detectedDevicesSummary = useMemo(() => {
    const tags: string[] = [];
    if (ctx.ledArrays.length > 0) tags.push(`LED(${ctx.ledArrays[0].port})`);
    if (ctx.sevenSegs.length > 0) tags.push("数码管");
    if (ctx.lcd1602s.length > 0) tags.push("LCD1602");
    if (ctx.rgbLeds.length > 0) tags.push("RGB");
    if (ctx.buzzers.length > 0) tags.push("蜂鸣器");
    if (ctx.pushButtons.length > 0) tags.push(`按键×${ctx.pushButtons[0].buttons.length}`);
    if (ctx.dipSwitches.length > 0) tags.push(`拨码×${ctx.dipSwitches[0].switches.length}`);
    if (ctx.shift595s.length > 0) tags.push("74HC595");
    if (ctx.steppers.length > 0) tags.push("步进电机");
    if (ctx.dcMotors.length > 0) tags.push("直流电机");
    if (ctx.ledMatrices.length > 0) tags.push("8×8点阵");
    if (ctx.matrixKeypads.length > 0) tags.push("矩阵键盘");
    if (ctx.ds18b20s.length > 0) tags.push("DS18B20");
    if (ctx.at24c02s.length > 0) tags.push("AT24C02");
    if (ctx.ds1302s.length > 0) tags.push("DS1302");
    if (ctx.rotaryEncoders.length > 0) tags.push("编码器");
    if (ctx.adcPots.length > 0) tags.push("ADC");
    if (ctx.oleds.length > 0) tags.push("OLED");
    if (ctx.ws2812Strips.length > 0) tags.push("WS2812");
    if (ctx.tfts.length > 0) tags.push(`TFT(${ctx.tfts[0].controller.toUpperCase()})`);
    if (ctx.trafficLights.length > 0) tags.push("红绿灯");
    if (ctx.servos.length > 0) tags.push("舵机");
    if (ctx.envSensors.length > 0) tags.push("环境传感器");
    return tags;
  }, [ctx]);

  const blockIdToAddr = useMemo(() => {
    const map = new Map<string, number>();
    if (!lineToAddr) return map;
    for (const [blockId, line] of generated.blockIdToLine.entries()) {
      const addr = lineToAddr.get(line);
      if (addr !== undefined) map.set(blockId, addr);
    }
    return map;
  }, [generated.blockIdToLine, lineToAddr]);

  const liveVars = useMemo(() => {
    if (externalVars && externalVars.length > 0) {
      return externalVars.map((v) => ({
        name: v.name,
        addr: -1,
        val: v.val,
        u16: v.val & 0xffff,
      }));
    }
    if (compiledVarAddrs.size === 0 || !lastSnapshot || lastSnapshot.iram.length < 0x62) {
      return [];
    }
    const items: Array<{ name: string; addr: number; val: number; u16: number }> = [];
    for (const [name, addr] of compiledVarAddrs.entries()) {
      if (addr >= 0 && addr + 1 < lastSnapshot.iram.length) {
        const lo = lastSnapshot.iram[addr];
        const hi = lastSnapshot.iram[addr + 1];
        const u16 = lo | (hi << 8);
        const val = u16 >= 0x8000 ? u16 - 0x10000 : u16;
        items.push({ name, addr, val, u16 });
      }
    }
    return items.sort((a, b) => a.addr - b.addr);
  }, [externalVars, compiledVarAddrs, lastSnapshot]);

  const prevVarsRef = useRef<Map<string, number>>(new Map());
  const changedVars = useMemo(
    () => diffWatchVars(prevVarsRef.current, liveVars),
    [liveVars],
  );
  useEffect(() => {
    const next = new Map<string, number>();
    for (const item of liveVars) next.set(item.name, item.val);
    prevVarsRef.current = next;
  }, [liveVars]);

  const commit = useCallback(
    (next: BlockProgram) => {
      if (next === program) return;
      setImportError(null);
      undoStackRef.current.push(program);
      if (undoStackRef.current.length > MAX_HISTORY) {
        undoStackRef.current.shift();
      }
      redoStackRef.current = [];
      setHistRev((v) => v + 1);
      onChange(next);
    },
    [program, onChange],
  );

  const handleUndo = () => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push(program);
    setHistRev((v) => v + 1);
    onChange(prev);
  };
  const handleUndoRef = useRef(handleUndo);
  handleUndoRef.current = handleUndo;

  useEffect(() => {
    setHighlightedBlockIds(new Set());
  }, [activeLesson?.id]);

  const handleCheckClick = (label: string) => {
    const ids = matchCheckLabelToBlockIds(program, label);
    setHighlightedBlockIds(new Set(ids));
    if (ids.length === 0) {
      onNotify?.("info", `当前未找到与「${label}」对应的积木，请先从左侧添加`);
      return;
    }
    setSelectedBlockId(ids[0]);
    requestAnimationFrame(() => {
      const targetEl = shellRef.current?.querySelector(`[data-block-id="${ids[0]}"]`);
      if (targetEl instanceof HTMLElement) {
        targetEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
  };

  const handleClearProgram = () => {
    const totalBlocks =
      program.setup.length +
      program.loop.length +
      (program.functions ?? []).reduce((sum, fn) => sum + fn.body.length, 0);
    if (totalBlocks === 0) return;
    commit(createEmptyProgram(program.name));
    onNotify?.("info", "已清空全部积木", {
      label: "撤销",
      onClick: () => handleUndoRef.current(),
    });
  };

  const handleRedo = () => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(program);
    setHistRev((v) => v + 1);
    onChange(next);
  };

  const handleQuickAdd = (type: BlockNode["type"]) => {
    const meta = BLOCK_META_MAP.get(type);
    if (!meta) return;
    const node = meta.defaultNode(ctx, createBlockId());
    commit(insertBlockAt(program, quickAddTarget.slotPath, quickAddTarget.index, node));
    setSelectedBlockId(node.id);
    markRecentlyAdded(node.id);
  };

  const handleExportBlocks = () => {
    const safeName =
      program.name.trim().replace(/[^A-Za-z0-9_\u4e00-\u9fa5-]+/g, "_") || "pulse_blocks";
    const blob = new Blob([JSON.stringify(program, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.pulseblocks.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportBlocksFile = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const res = validateBlockProgram(parsed);
      if (!res.ok) {
        setImportError(`导入失败: ${res.error}`);
        return;
      }
      commit(res.program);
      setImportError(null);
    } catch (err) {
      setImportError(`导入失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAddFunction = () => {
    const added = addFunctionDef(program);
    commit(added.program);
    setSelectedBlockId(null);
    setInsertTarget({ root: "func", funcId: added.funcId });
  };

  const handleDropPayload = useCallback(
    (payload: DragPayload, targetSlot: BlockSlotPath, index: number) => {
      if (payload.kind === "palette" && payload.blockType) {
        const meta = BLOCK_META_MAP.get(payload.blockType);
        if (!meta) return;
        const node = meta.defaultNode(ctx, createBlockId());
        commit(insertBlockAt(program, targetSlot, index, node));
        setSelectedBlockId(node.id);
        markRecentlyAdded(node.id);
      } else if (payload.kind === "existing" && payload.blockId) {
        commit(moveBlockTo(program, payload.blockId, targetSlot, index));
        setSelectedBlockId(payload.blockId);
      }
    },
    [ctx, program, commit, markRecentlyAdded],
  );

  const handleUpdateBlock = useCallback(
    (blockId: string, updater: (node: BlockNode) => BlockNode) => {
      commit(updateBlockById(program, blockId, updater));
    },
    [program, commit],
  );

  const handleSelectBlock = useCallback((blockId: string) => {
    setSelectedBlockId(blockId);
    // 点击积木不会让工作区获得焦点，后续 Delete/Ctrl+C/Ctrl+/ 等快捷键就会失效；
    // 选中后把焦点交回工作区（不打断正在编辑的输入框）。
    const active = document.activeElement as HTMLElement | null;
    const editing =
      active !== null &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.tagName === "SELECT" ||
        active.isContentEditable);
    if (!editing) focusWorkspaceShell(shellRef.current);
  }, []);

  const handleRemoveBlock = useCallback(
    (blockId: string) => {
      const { program: next, nextSelectedId } = removeBlockWithSelection(program, blockId);
      commit(next);
      if (selectedBlockId === blockId) {
        selectAndReveal(shellRef.current, nextSelectedId, setSelectedBlockId);
      }
    },
    [program, commit, selectedBlockId],
  );

  const handleDuplicateBlock = useCallback(
    (blockId: string) => {
      const { program: next, newId } = duplicateBlockWithNewId(program, blockId);
      commit(next);
      if (newId) {
        setSelectedBlockId(newId);
        markRecentlyAdded(newId);
      }
    },
    [program, commit, markRecentlyAdded],
  );

  const handleCopySelected = useCallback(() => {
    if (!selectedBlockId) return;
    const found = findBlockById(program, selectedBlockId);
    if (!found) return;
    setClipboardBlock(cloneBlockNode(found, false));
  }, [program, selectedBlockId]);

  const handlePasteClipboard = useCallback(() => {
    if (!clipboardBlock) return;
    const pasted = cloneBlockNode(clipboardBlock, true);
    commit(insertBlockAt(program, quickAddTarget.slotPath, quickAddTarget.index, pasted));
    setSelectedBlockId(pasted.id);
    markRecentlyAdded(pasted.id);
  }, [clipboardBlock, quickAddTarget, program, commit, markRecentlyAdded]);

  const handleToggleDisableSelected = useCallback(() => {
    if (!selectedBlockId) return;
    handleUpdateBlock(selectedBlockId, (n) => ({ ...n, disabled: !n.disabled }));
  }, [selectedBlockId, handleUpdateBlock]);

  const handleMoveStep = useCallback(
    (slotPath: BlockSlotPath, index: number, delta: -1 | 1) => {
      const list = (() => {
        let cur: BlockNode[];
        if (slotPath.root === "func") {
          const fn = program.functions?.find((f) => f.id === slotPath.funcId);
          if (!fn) return null;
          cur = fn.body;
        } else {
          cur = program[slotPath.root];
        }
        for (const step of slotPath.steps ?? []) {
          const owner = cur.find((n) => n.id === step.blockId);
          if (!owner) return null;
          if (
            step.branch === "body" &&
            (owner.type === "repeat" || owner.type === "for_range" || owner.type === "while_cond")
          ) {
            cur = owner.body;
          } else if (step.branch === "thenBody" && owner.type === "if_else") {
            cur = owner.thenBody;
          } else if (step.branch === "elseBody" && owner.type === "if_else") {
            cur = owner.elseBody;
          } else {
            return null;
          }
        }
        return cur;
      })();
      if (!list) return;
      const item = list[index];
      if (!item) return;
      const targetIndex = delta < 0 ? Math.max(0, index - 1) : Math.min(list.length, index + 2);
      commit(moveBlockTo(program, item.id, slotPath, targetIndex));
    },
    [program, commit],
  );

  useEffect(() => {
    if (!draftsOpen && !moreMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (draftsOpen && draftsWrapRef.current && !draftsWrapRef.current.contains(e.target as Node)) {
        setDraftsOpen(false);
        setRenamingDraftId(null);
      }
      if (moreMenuOpen && moreWrapRef.current && !moreWrapRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDraftsOpen(false);
        setRenamingDraftId(null);
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [draftsOpen, moreMenuOpen]);

  const handleStartTouchDrag = useCallback(
    (payload: DragPayload, label: string, clientX: number, clientY: number) => {
      touchDragMovedRef.current = false;
      setTouchDrag({
        payload,
        label,
        startX: clientX,
        startY: clientY,
        x: clientX,
        y: clientY,
        active: false,
      });
    },
    [],
  );

  useEffect(() => {
    if (!touchDrag) return;
    const clearHover = () => {
      hoverDropRef.current?.classList.remove("over");
      hoverDropRef.current = null;
    };
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - touchDrag.startX;
      const dy = e.clientY - touchDrag.startY;
      const active = touchDrag.active || Math.hypot(dx, dy) >= 6;
      if (active) {
        touchDragMovedRef.current = true;
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const zone = el?.closest(".block-dropzone") ?? null;
        if (zone !== hoverDropRef.current) {
          clearHover();
          if (zone) {
            zone.classList.add("over");
            hoverDropRef.current = zone;
          }
        }
      }
      setTouchDrag((prev) =>
        prev ? { ...prev, x: e.clientX, y: e.clientY, active } : null,
      );
    };
    const onUp = (e: PointerEvent) => {
      clearHover();
      if (touchDrag.active || Math.hypot(e.clientX - touchDrag.startX, e.clientY - touchDrag.startY) >= 6) {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const zone = el?.closest(".block-dropzone") as HTMLElement | null;
        const slotRaw = zone?.dataset.dropSlot;
        const idxRaw = zone?.dataset.dropIndex;
        if (slotRaw && idxRaw !== undefined) {
          try {
            const slot = JSON.parse(slotRaw) as BlockSlotPath;
            const idx = Number(idxRaw);
            if (Number.isFinite(idx)) {
              handleDropPayload(touchDrag.payload, slot, idx);
            }
          } catch {
            // ignore invalid drop target metadata
          }
        }
      }
      setTouchDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      clearHover();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [touchDrag, handleDropPayload]);

  const handleLoadTemplate = (id: string) => {
    setTplId(id);
    const tpl = BLOCK_TEMPLATES.find((t) => t.id === id);
    if (!tpl) return;
    commit(tpl.build(ctx));
  };

  const runBtnLabel = compiling
    ? "编译中…"
    : desktopMode
      ? "编译并运行"
      : ctx.arch === "mcs51"
        ? "直接运行 (8051)"
        : runnerRunning
          ? "停止直跑"
          : "浏览器直跑 (32位)";

  const searching = useMemo(() => isSearching(searchQuery), [searchQuery]);
  const activeCategoryItems = useMemo(() => {
    // 搜索时跨分类检索（含关键词同义词与多词 AND），非搜索时按当前分类浏览
    const base = searching
      ? searchBlocks(BLOCK_CATALOG, searchQuery)
      : BLOCK_CATALOG.filter((b) => b.category === activeCategory);
    const enriched = base.map((meta) => ({
      meta,
      avail: getBlockAvailability(meta, ctx),
    }));
    return boardOnlyFilter ? enriched.filter((x) => x.avail.available) : enriched;
  }, [activeCategory, searching, searchQuery, boardOnlyFilter, ctx]);

  const { recommendedTemplates, otherTemplates } = useMemo(() => {
    const rec: typeof BLOCK_TEMPLATES[number][] = [];
    const oth: typeof BLOCK_TEMPLATES[number][] = [];
    for (const t of BLOCK_TEMPLATES) {
      if (t.recommended ? t.recommended(ctx) : true) rec.push(t);
      else oth.push(t);
    }
    return { recommendedTemplates: rec, otherTemplates: oth };
  }, [ctx]);

  const activeLineNo = useMemo(() => {
    if (!activeBlockId) return null;
    return generated.blockIdToLine.get(activeBlockId) ?? null;
  }, [activeBlockId, generated.blockIdToLine]);

  const selectedLineNo = useMemo(() => {
    if (!selectedBlockId) return null;
    return generated.blockIdToLine.get(selectedBlockId) ?? null;
  }, [selectedBlockId, generated.blockIdToLine]);

  useEffect(() => {
    if (!showPreview || !selectedLineNo || !previewRef.current) return;
    const el = previewRef.current.querySelector(`[data-preview-line="${selectedLineNo}"]`);
    if (el) (el as HTMLElement).scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [showPreview, selectedLineNo]);

  const handleKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const isEditable =
      target !== null &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable);
    if (e.key === "Escape" && selectedBlockId) {
      setSelectedBlockId(null);
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) {
      if (isEditable) return;
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && selectedBlockId) {
        // Alt+↑/↓ 在所属槽位内上移/下移选中积木
        const delta: -1 | 1 = e.key === "ArrowUp" ? -1 : 1;
        const next = moveBlockInSlot(program, selectedBlockId, delta);
        if (next === program) return;
        e.preventDefault();
        commit(next);
        const el = shellRef.current?.querySelector(`[data-block-id="${selectedBlockId}"]`);
        if (el instanceof HTMLElement) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const ordered = orderedRenderedBlockIds(shellRef.current);
        const next = neighborInOrder(ordered, selectedBlockId, e.key === "ArrowDown" ? 1 : -1);
        if (next) {
          e.preventDefault();
          handleSelectBlock(next);
          const el = shellRef.current?.querySelector(`[data-block-id="${next}"]`);
          if (el instanceof HTMLElement) {
            el.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
        }
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (!selectedBlockId || !canToggleCollapse(program, selectedBlockId)) return;
        e.preventDefault();
        const btn = collapseButtonFor(shellRef.current, selectedBlockId);
        btn?.click();
        return;
      }
      if (
        selectedBlockId &&
        (e.key === "Delete" || e.key === "Backspace")
      ) {
        e.preventDefault();
        handleRemoveBlock(selectedBlockId);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (!compiling) void onRunProgram(program, generated, ctx);
      return;
    }
    if (isEditable) {
      return;
    }
    if (e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
    } else if (e.key.toLowerCase() === "y") {
      e.preventDefault();
      handleRedo();
    } else if (e.key.toLowerCase() === "d" && selectedBlockId) {
      e.preventDefault();
      handleDuplicateBlock(selectedBlockId);
    } else if (e.key.toLowerCase() === "c" && selectedBlockId) {
      if (window.getSelection()?.toString()) return;
      e.preventDefault();
      handleCopySelected();
    } else if (e.key.toLowerCase() === "v" && clipboardBlock) {
      e.preventDefault();
      handlePasteClipboard();
    } else if (e.key === "/" && selectedBlockId) {
      e.preventDefault();
      handleToggleDisableSelected();
    }
  };

  const showBottomActionBar = uiMode === "kids" || Boolean(activeLesson);
  const lessonPassCount = lessonChecks ? lessonChecks.filter((c) => c.passed).length : 0;

  return (
    <div ref={shellRef} className="blocks-shell" tabIndex={-1} onKeyDown={handleKeyDown}>
      <datalist id="pulse-block-vars">
        {varNames.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>

      {activeLesson && (
        <div className={`lesson-step-bar${lessonPassed ? " is-passed" : ""}`}>
          <div className="lesson-step-head">
            <span className="lesson-order">第 {activeLesson.order} 关</span>
            <strong className="lesson-step-title">{activeLesson.title}</strong>
            {lessonChecks && lessonChecks.length > 0 && (
              <span className="lesson-step-progress">
                {lessonPassCount}/{lessonChecks.length}
              </span>
            )}
            {lessonPassed && <span className="lesson-done-badge">已通关 ✓</span>}
            <span className="blocks-toolbar-spacer" />
            <button
              type="button"
              className="blocks-mini-btn"
              onClick={() => setShowHints((v) => !v)}
            >
              {showHints ? "收起提示" : "目标/提示"}
            </button>
            {onExitLesson && (
              <button type="button" className="blocks-mini-btn" onClick={onExitLesson}>
                退出
              </button>
            )}
          </div>
          {showHints && (
            <div className="lesson-step-details">
              <div className="lesson-banner-goal">{activeLesson.goal}</div>
              <ul className="lesson-hints-list">
                {activeLesson.hints.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </div>
          )}
          {lessonChecks && lessonChecks.length > 0 && (
            <div className="lesson-checks-list">
              {lessonChecks.map((c, i) => (
                <button
                  key={i}
                  type="button"
                  className={`lesson-check-item${c.passed ? " pass" : " fail"}`}
                  onClick={() => handleCheckClick(c.label)}
                  title="点击高亮定位对应积木"
                >
                  {c.passed ? "✓" : "○"} {c.label}
                  {c.detail ? `（${c.detail}）` : ""}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="blocks-toolbar">
        {!showBottomActionBar && (
          <>
            <button
              type="button"
              className={`btn ${runnerRunning ? "btn-danger" : "btn-primary"}`}
              style={{ padding: "4px 10px", fontSize: 12 }}
              disabled={compiling}
              onClick={() => void onRunProgram(program, generated, ctx)}
              title={
                desktopMode
                  ? "生成 C 代码并调用本地编译器运行（缺失 sdcc 时自动回退内置 8051 编译器）"
                  : ctx.arch === "mcs51"
                    ? "使用内置零依赖 8051 编译器直译为 Intel HEX 并在 WASM 中直接运行"
                    : "在浏览器中直接运行 32 位积木驱动 TFT/OLED/WS2812/ADC（同步生成 C 代码）"
              }
            >
              {runBtnLabel}
            </button>

            {onToggleSlowTrace && (
              <>
                <button
                  type="button"
                  className={`btn btn-slow-trace${slowTrace ? " active" : " btn-ghost"}`}
                  style={{ padding: "4px 8px", fontSize: 12 }}
                  disabled={compiling}
                  onClick={() => void onToggleSlowTrace(program, generated, ctx)}
                  title="按积木逐块慢速执行，同步高亮当前积木、变量变化和板载外设"
                >
                  {slowTrace ? "停止追踪" : "慢动作"}
                </button>
                {onSlowTraceMsChange && (
                  <select
                    className="blocks-select"
                    style={{ maxWidth: 96 }}
                    value={String(slowTraceMs)}
                    title="慢动作演示每步间隔"
                    onChange={(e) =>
                      onSlowTraceMsChange(Number((e.currentTarget as HTMLSelectElement).value) || 450)
                    }
                  >
                    {SLOW_TRACE_SPEEDS.map((sp) => (
                      <option key={sp.ms} value={String(sp.ms)}>
                        {sp.label}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
          </>
        )}

        <select
          className="blocks-select"
          value={tplId}
          onChange={(e) => {
            const val = (e.currentTarget as HTMLSelectElement).value;
            if (val) handleLoadTemplate(val);
          }}
        >
          <option value="">示例积木…</option>
          {recommendedTemplates.length > 0 && otherTemplates.length > 0 ? (
            <>
              <optgroup label="适配当前板卡">
                {recommendedTemplates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="其他示例">
                {otherTemplates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </optgroup>
            </>
          ) : (
            BLOCK_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))
          )}
        </select>

        {draftStore && onSelectDraft && onCreateDraft && (
          <div ref={draftsWrapRef} className="blocks-drafts-wrap">
            <button
              type="button"
              className={`blocks-mini-btn${draftsOpen ? " active" : ""}`}
              onClick={() => setDraftsOpen((v) => !v)}
              title="管理本地多个积木作品草稿"
            >
              作品 ({draftStore.drafts.length})
            </button>
            {draftsOpen && (
              <div className="blocks-drafts-popover">
                <div className="blocks-drafts-new-row">
                  <input
                    type="text"
                    className="blocks-search-input"
                    placeholder="新作品名称…"
                    value={newDraftName}
                    onInput={(e) => setNewDraftName((e.currentTarget as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        onCreateDraft(newDraftName);
                        setNewDraftName("");
                        setDraftsOpen(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="blocks-mini-btn active"
                    onClick={() => {
                      onCreateDraft(newDraftName);
                      setNewDraftName("");
                      setDraftsOpen(false);
                    }}
                  >
                    新建
                  </button>
                </div>
                <div className="blocks-drafts-list">
                  {draftStore.drafts.map((d) => {
                    const isCur = d.id === draftStore.activeId;
                    const count = d.program.setup.length + d.program.loop.length;
                    const isRenaming = renamingDraftId === d.id;
                    const commitRename = () => {
                      const next = renamingDraftValue.trim();
                      if (next && next !== d.name && onRenameDraft) {
                        onRenameDraft(d.id, next);
                      }
                      setRenamingDraftId(null);
                    };
                    return (
                      <div key={d.id} className={`blocks-draft-item${isCur ? " active" : ""}`}>
                        {isRenaming ? (
                          <input
                            type="text"
                            autoFocus
                            className="blocks-search-input blocks-draft-rename-input"
                            aria-label="作品名称"
                            value={renamingDraftValue}
                            onInput={(e) =>
                              setRenamingDraftValue((e.currentTarget as HTMLInputElement).value)
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commitRename();
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                setRenamingDraftId(null);
                              }
                            }}
                            onBlur={commitRename}
                          />
                        ) : (
                          <>
                            <button
                              type="button"
                              className="blocks-draft-select"
                              onClick={() => {
                                onSelectDraft(d.id);
                                setDraftsOpen(false);
                              }}
                            >
                              <span className="name">{d.name}</span>
                              <span className="meta">{count} 块</span>
                            </button>
                            {onRenameDraft && (
                              <button
                                type="button"
                                className="block-act-btn"
                                title="重命名作品"
                                aria-label="重命名作品"
                                onClick={() => {
                                  setRenamingDraftId(d.id);
                                  setRenamingDraftValue(d.name);
                                }}
                              >
                                ✎
                              </button>
                            )}
                            {onDuplicateDraft && (
                              <button
                                type="button"
                                className="block-act-btn"
                                title="复制作品"
                                onClick={() => onDuplicateDraft(d.id)}
                              >
                                ⎘
                              </button>
                            )}
                            {onDeleteDraft && (
                              <button
                                type="button"
                                className="block-act-btn danger"
                                title="删除作品"
                                onClick={() => onDeleteDraft(d.id)}
                              >
                                ×
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="blocks-toolbar-spacer" />

        <button
          type="button"
          className={`blocks-mini-btn${paletteCollapsed ? " active" : ""}`}
          aria-pressed={paletteCollapsed}
          onClick={() => setPaletteCollapsed((v) => !v)}
          title={paletteCollapsed ? "展开左侧积木库" : "收起左侧积木库以扩大编排空间"}
        >
          {paletteCollapsed ? "展开积木库" : "收起积木库"}
        </button>

        <button
          type="button"
          className="blocks-mini-btn"
          disabled={undoStackRef.current.length === 0}
          onClick={handleUndo}
          title="撤销"
        >
          撤销
        </button>
        <button
          type="button"
          className="blocks-mini-btn"
          disabled={redoStackRef.current.length === 0}
          onClick={handleRedo}
          title="重做"
        >
          重做
        </button>
        {clipboardBlock && (
          <button
            type="button"
            className="blocks-mini-btn active"
            onClick={handlePasteClipboard}
            title={`粘贴积木 (${BLOCK_META_MAP.get(clipboardBlock.type)?.label ?? clipboardBlock.type}) 到当前槽位 (Ctrl+V)`}
          >
            粘贴
          </button>
        )}
        {onOpenShare && (
          <button
            type="button"
            className="blocks-mini-btn active"
            onClick={onOpenShare}
            title="生成离线分享链接与二维码（支持锁定填空题骨架）"
          >
            分享
          </button>
        )}
        <button
          type="button"
          className={`blocks-mini-btn${showPreview ? " active" : ""}`}
          onClick={() => setShowPreview((v) => !v)}
          title="显示/隐藏实时生成的 C 源码预览"
        >
          C 预览
        </button>
        <input
          ref={importInputRef}
          type="file"
          accept=".json,.pulseblocks.json"
          style={{ display: "none" }}
          onChange={(e) => void handleImportBlocksFile(e)}
        />
        <div ref={moreWrapRef} className="blocks-more-wrap">
          <button
            type="button"
            className={`blocks-mini-btn${moreMenuOpen ? " active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            onClick={() => setMoreMenuOpen((v) => !v)}
            title="更多积木工具：导入导出、折叠、宽屏与清空"
          >
            更多 ▾
          </button>
          {moreMenuOpen && (
            <div className="blocks-more-popover" role="menu">
              <button
                type="button"
                role="menuitem"
                className="blocks-more-item"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleExportBlocks();
                }}
              >
                导出积木 (.pulseblocks.json)
              </button>
              <button
                type="button"
                role="menuitem"
                className="blocks-more-item"
                onClick={() => {
                  setMoreMenuOpen(false);
                  importInputRef.current?.click();
                }}
              >
                导入积木 (.pulseblocks.json)
              </button>
              <button
                type="button"
                role="menuitem"
                className="blocks-more-item"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setCollapseSignal((prev) => ({
                    version: prev.version + 1,
                    collapsed: !prev.collapsed,
                  }));
                }}
              >
                {collapseSignal.collapsed ? "展开全部容器" : "折叠全部容器"}
              </button>
              <button
                type="button"
                role="menuitem"
                className="blocks-more-item"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onToggleWideMode();
                }}
              >
                {wideMode ? "还原宽度" : "宽屏编辑"}
              </button>
              <div className="toolbar-menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="blocks-more-item danger"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleClearProgram();
                }}
              >
                清空积木
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="blocks-meta-bar">
        <span className="blocks-chip">
          {ctx.arch === "mcs51"
            ? `8051 · ${desktopMode ? "SDCC/内置直译" : "内置离线直译"}`
            : ctx.arch === "arm-cm"
              ? `STM32${ctx.stm32Family} · ARM GCC`
              : "ESP32-C3 · RV32 GCC"}
        </span>
        {detectedDevicesSummary.length > 0 && (
          <span className="blocks-chip subtle" title="当前板卡自动识别的可用外设">
            板载: {detectedDevicesSummary.join(" · ")}
          </span>
        )}
        {running && <span className="blocks-chip running">运行中</span>}
        {!running && activeBlockId && (
          <span className="blocks-chip stepping">单步高亮: #{activeBlockId.slice(0, 8)}</span>
        )}
      </div>

      {importError && (
        <div className="blocks-error-bar">
          <span>{importError}</span>
          <button
            type="button"
            className="blocks-mini-btn"
            onClick={() => setImportError(null)}
          >
            关闭
          </button>
        </div>
      )}

      {displayWarnings.length > 0 && (
        <div className="blocks-warning-bar">
          {displayWarnings.slice(0, 2).join("；")}
        </div>
      )}

      {liveVars.length > 0 && (
        <div className="blocks-watch-bar" title="来自内置 8051 编译器 IRAM 映射的实时变量值">
          <span className="blocks-watch-title">监视:</span>
          {liveVars.map((v) => (
            <span
              key={v.name}
              className={`blocks-watch-item${changedVars.has(v.name) ? " is-changed" : ""}`}
            >
              <span className="name">{v.name}</span>=<span>{v.val}</span>
              <span className="hex"> (0x{v.u16.toString(16).toUpperCase().padStart(4, "0")})</span>
            </span>
          ))}
        </div>
      )}

      <div
        className={`blocks-body${showPreview ? " with-preview" : ""}${paletteCollapsed ? " palette-collapsed" : ""}`}
      >
        {/* 左侧积木分类工具箱 */}
        <aside className="blocks-palette">
          <div className="blocks-palette-search-row">
            <input
              type="search"
              className="blocks-search-input"
              value={searchQuery}
              placeholder="搜索积木（支持关键词）"
              aria-label="搜索积木"
              onInput={(e) => setSearchQuery((e.currentTarget as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && searchQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearchQuery("");
                  return;
                }
                if (e.key === "Enter" && searching) {
                  const first = activeCategoryItems[0];
                  if (!first) return;
                  e.preventDefault();
                  // 添加后清空搜索，焦点留在工作区便于继续编辑
                  setSearchQuery("");
                  handleQuickAdd(first.meta.type);
                  focusWorkspaceShell(shellRef.current);
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="blocks-mini-btn blocks-search-clear"
                title="清空搜索 (Esc)"
                aria-label="清空搜索"
                onClick={() => setSearchQuery("")}
              >
                ×
              </button>
            )}
          </div>
          {searching && (
            <div className="blocks-search-summary">
              搜索「{searchQuery.trim()}」：{activeCategoryItems.length} 项
              {activeCategoryItems.length > 0 && (
                <span className="blocks-search-enter-hint">· 回车添加首个</span>
              )}
            </div>
          )}
          <div className="blocks-palette-filter-row">
            <button
              type="button"
              className={`blocks-mini-btn${boardOnlyFilter ? " active" : ""}`}
              style={{ width: "100%", fontSize: 12, padding: "2px 6px" }}
              title="隐藏当前架构不支持或当前板卡未挂载外设的积木"
              onClick={() => setBoardOnlyFilter((v) => !v)}
            >
              {boardOnlyFilter ? "✓ 仅当前板卡" : "仅当前板卡"}
            </button>
          </div>
          <div className="blocks-cat-tabs">
            {BLOCK_CATEGORY_META.filter((cat) => uiMode !== "kids" || cat.id !== "gpio").map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`blocks-cat-btn${activeCategory === cat.id && !searching ? " active" : ""}`}
                onClick={() => {
                  setActiveCategory(cat.id);
                  if (searching) setSearchQuery("");
                }}
              >
                <span className="blocks-cat-dot" style={{ background: cat.color }} />
                <span>{cat.label}</span>
              </button>
            ))}
          </div>

          <div className="blocks-palette-list">
            <div className="blocks-target-switch">
              <span>快添到:</span>
              <button
                type="button"
                className={quickAddTarget.slotPath.root === "setup" ? "active" : ""}
                onClick={() => {
                  setSelectedBlockId(null);
                  setInsertTarget({ root: "setup" });
                }}
              >
                初始化
              </button>
              <button
                type="button"
                className={quickAddTarget.slotPath.root === "loop" ? "active" : ""}
                onClick={() => {
                  setSelectedBlockId(null);
                  setInsertTarget({ root: "loop" });
                }}
              >
                主循环
              </button>
            </div>
            {quickAddTarget.anchored && (
              <div
                className="blocks-target-func-pill"
                title="快添/粘贴将插入到选中积木之后的槽位；点击空白处或按 Esc 取消选中可回到分栏末尾"
              >
                插入到: {quickAddTarget.label}
                <button
                  type="button"
                  className="blocks-mini-btn blocks-target-clear"
                  title="取消选中，回到分栏末尾"
                  aria-label="取消选中"
                  onClick={() => setSelectedBlockId(null)}
                >
                  ×
                </button>
              </div>
            )}
            {!quickAddTarget.anchored && activeFuncName && (
              <div className="blocks-target-func-pill" title="点击左侧积木将添加到当前选中的子程序">
                当前: fn {activeFuncName}
              </div>
            )}
            {activeCategoryItems.map(({ meta, avail }) => (
              <div
                key={meta.type}
                className={`blocks-palette-item${avail.available ? "" : " unavailable"}`}
                style={{ borderLeftColor: meta.color }}
                draggable
                onDragStart={(e) => {
                  const payload: DragPayload = { kind: "palette", blockType: meta.type };
                  e.dataTransfer?.setData(BLOCK_DRAG_MIME, JSON.stringify(payload));
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
                }}
                onPointerDown={(e) => {
                  if (e.pointerType === "touch" || e.pointerType === "pen") {
                    handleStartTouchDrag(
                      { kind: "palette", blockType: meta.type },
                      meta.label,
                      e.clientX,
                      e.clientY,
                    );
                  }
                }}
                onClick={() => {
                  if (touchDragMovedRef.current) {
                    touchDragMovedRef.current = false;
                    return;
                  }
                  handleQuickAdd(meta.type);
                }}
                title={
                  avail.reason === "arch"
                    ? "当前 8051 目标不支持此积木，仅适合 STM32/ESP32 32位板卡"
                    : avail.reason === "device"
                      ? "当前板卡未挂载该外设，仍可添加用于跨板编辑"
                      : "点击快捷添加到当前槽位，或拖拽到画布指定位置"
                }
              >
                <span>{meta.label}</span>
                {avail.badge ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    <span className={`blocks-avail-hint ${avail.reason}`}>{avail.badge}</span>
                    {avail.reason === "device" && onOpenBoardBuilder && (
                      <button
                        type="button"
                        className="blocks-mini-btn"
                        style={{ padding: "0 4px", fontSize: 11, lineHeight: 1.3 }}
                        title="打开板卡编辑器添加对应外设"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenBoardBuilder();
                        }}
                      >
                        加外设
                      </button>
                    )}
                  </span>
                ) : (
                  meta.isContainer && <span className="blocks-container-hint">容器</span>
                )}
              </div>
            ))}
            {activeCategoryItems.length === 0 && (
              <div className="blocks-palette-empty">
                <span>当前筛选无匹配积木</span>
                <button
                  type="button"
                  className="blocks-mini-btn"
                  onClick={() => {
                    setSearchQuery("");
                    setBoardOnlyFilter(false);
                  }}
                >
                  重置筛选
                </button>
              </div>
            )}
          </div>
        </aside>

        {/* 中间结构化积木画布 */}
        <section className="blocks-canvas">
          <div
            className={`block-hat${quickAddTarget.slotPath.root === "setup" ? " selected" : ""}`}
            onClick={() => {
              setSelectedBlockId(null);
              setInsertTarget({ root: "setup" });
            }}
          >
            <div className="block-hat-header setup">
              <span>当程序启动时 (setup)</span>
              <span className="block-hat-count">{program.setup.length}</span>
            </div>
            <BlockList
              nodes={program.setup}
              slotPath={{ root: "setup" }}
              ctx={ctx}
              varNames={varNames}
              funcNames={funcNames}
              uiMode={uiMode}
              collapseSignal={collapseSignal}
              activeBlockId={activeBlockId}
              selectedBlockId={selectedBlockId}
              highlightedBlockIds={highlightedBlockIds}
              blockIdToAddr={blockIdToAddr}
              breakpoints={breakpoints}
              onSelectBlock={handleSelectBlock}
              onHoverBlock={setHoveredBlockId}
              onToggleBlockBreakpoint={onSyncBreakpoint}
              onUpdate={handleUpdateBlock}
              onRemove={handleRemoveBlock}
              onDuplicate={handleDuplicateBlock}
              onMoveStep={handleMoveStep}
              onDropPayload={handleDropPayload}
              onStartTouchDrag={handleStartTouchDrag}
              recentlyAddedId={recentlyAddedId}
              emptyHint="拖入初始化积木（如串口初始化、变量初值）"
            />
          </div>

          <div
            className={`block-hat${quickAddTarget.slotPath.root === "loop" ? " selected" : ""}`}
            onClick={() => {
              setSelectedBlockId(null);
              setInsertTarget({ root: "loop" });
            }}
          >
            <div className="block-hat-header loop">
              <span>重复执行 (loop)</span>
              <span className="block-hat-count">{program.loop.length}</span>
            </div>
            <BlockList
              nodes={program.loop}
              slotPath={{ root: "loop" }}
              ctx={ctx}
              varNames={varNames}
              funcNames={funcNames}
              uiMode={uiMode}
              collapseSignal={collapseSignal}
              activeBlockId={activeBlockId}
              selectedBlockId={selectedBlockId}
              highlightedBlockIds={highlightedBlockIds}
              blockIdToAddr={blockIdToAddr}
              breakpoints={breakpoints}
              onSelectBlock={handleSelectBlock}
              onHoverBlock={setHoveredBlockId}
              onToggleBlockBreakpoint={onSyncBreakpoint}
              onUpdate={handleUpdateBlock}
              onRemove={handleRemoveBlock}
              onDuplicate={handleDuplicateBlock}
              onMoveStep={handleMoveStep}
              onDropPayload={handleDropPayload}
              onStartTouchDrag={handleStartTouchDrag}
              recentlyAddedId={recentlyAddedId}
              emptyHint="拖入主循环积木（如点亮 LED、延时、串口打印）"
            />
          </div>

          <div className="blocks-func-section-bar">
            <span>子程序 (functions)</span>
            <button
              type="button"
              className="blocks-mini-btn"
              onClick={handleAddFunction}
              title="新建可复用的自定义子程序"
            >
              + 新建子程序
            </button>
          </div>

          {funcList.map((fn) => {
            const isSelectedHat =
              quickAddTarget.slotPath.root === "func" &&
              quickAddTarget.slotPath.funcId === fn.id;
            return (
              <div
                key={fn.id}
                className={`block-hat${isSelectedHat ? " selected" : ""}`}
                onClick={() => {
                  setSelectedBlockId(null);
                  setInsertTarget({ root: "func", funcId: fn.id });
                }}
              >
                <div className="block-hat-header func">
                  <div className="block-func-title">
                    <span>定义子程序</span>
                    <input
                      type="text"
                      className="block-func-name-input"
                      value={fn.name}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        commit(
                          renameFunctionDef(
                            program,
                            fn.id,
                            (e.currentTarget as HTMLInputElement).value,
                          ),
                        )
                      }
                    />
                  </div>
                  <div className="block-func-meta">
                    <span className="block-hat-count">{fn.body.length}</span>
                    <button
                      type="button"
                      className="block-act-btn danger"
                      title="删除子程序"
                      onClick={(e) => {
                        e.stopPropagation();
                        commit(removeFunctionDef(program, fn.id));
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
                <BlockList
                  nodes={fn.body}
                  slotPath={{ root: "func", funcId: fn.id }}
                  ctx={ctx}
                  varNames={varNames}
                  funcNames={funcNames}
                  uiMode={uiMode}
                  collapseSignal={collapseSignal}
                  activeBlockId={activeBlockId}
                  selectedBlockId={selectedBlockId}
              highlightedBlockIds={highlightedBlockIds}
                  blockIdToAddr={blockIdToAddr}
                  breakpoints={breakpoints}
                  onSelectBlock={handleSelectBlock}
                  onHoverBlock={setHoveredBlockId}
                  onToggleBlockBreakpoint={onSyncBreakpoint}
                  onUpdate={handleUpdateBlock}
                  onRemove={handleRemoveBlock}
                  onDuplicate={handleDuplicateBlock}
                  onMoveStep={handleMoveStep}
                  onDropPayload={handleDropPayload}
                  onStartTouchDrag={handleStartTouchDrag}
                  recentlyAddedId={recentlyAddedId}
                  emptyHint="拖入此子程序执行的积木，可在主循环用“调用子程序”调用"
                />
              </div>
            );
          })}
        </section>

        {/* 右侧只读 C 代码实时预览 */}
        {showPreview && (
          <div className="blocks-preview-pane">
            <div className="blocks-preview-header">
              <span>{generated.fileName}</span>
              <button
                type="button"
                className="blocks-mini-btn"
                onClick={() => onOpenAsCSource(generated)}
                title="将生成的代码复制到“源码”编辑器继续手工修改"
              >
                转为 C 编辑
              </button>
            </div>
            <pre ref={previewRef} className="blocks-preview-code">
              {tokenizedPreview.map((tokens, idx) => {
                const ln = idx + 1;
                const isCur = activeLineNo === ln;
                const isSel = selectedLineNo === ln;
                const lineBlockId = generated.lineToBlockId.get(ln);
                return (
                  <div
                    key={ln}
                    data-preview-line={ln}
                    className={`blocks-preview-line${isCur ? " active" : ""}${isSel ? " selected" : ""}`}
                    onClick={() => {
                      if (lineBlockId) handleSelectBlock(lineBlockId);
                    }}
                  >
                    <span className="blocks-preview-ln">{ln}</span>
                    <span>
                      {tokens.map((tok, ti) => (
                        <span key={ti} style={{ color: TOKEN_COLORS[tok.kind] }}>
                          {tok.text}
                        </span>
                      ))}
                    </span>
                  </div>
                );
              })}
            </pre>
          </div>
        )}
      </div>
      {showBottomActionBar && (
        <div className="blocks-bottom-action-bar" role="region" aria-label="课堂操作栏">
          <button
            type="button"
            className={`btn ${runnerRunning ? "btn-danger" : "btn-primary"}`}
            style={{ padding: "5px 12px", fontSize: 12 }}
            disabled={compiling}
            onClick={() => void onRunProgram(program, generated, ctx)}
          >
            {runBtnLabel}
          </button>
          {onToggleSlowTrace && (
            <button
              type="button"
              className={`btn btn-slow-trace${slowTrace ? " active" : " btn-ghost"}`}
              style={{ padding: "5px 10px", fontSize: 12 }}
              disabled={compiling}
              onClick={() => void onToggleSlowTrace(program, generated, ctx)}
            >
              {slowTrace ? "停止追踪" : "慢动作"}
            </button>
          )}
          <span className="blocks-toolbar-spacer" />
          {activeLesson && onResetLesson && (
            <button type="button" className="blocks-mini-btn" onClick={onResetLesson}>
              重置
            </button>
          )}
          {activeLesson && onCheckLesson && (
            <button
              type="button"
              className="blocks-mini-btn active"
              onClick={onCheckLesson}
            >
              提交检查 ✓
            </button>
          )}
          {activeLesson && lessonPassed && hasNextLesson && onNextLesson && (
            <button
              type="button"
              className="blocks-mini-btn lesson-next-btn"
              onClick={onNextLesson}
            >
              进入下一关 →
            </button>
          )}
        </div>
      )}
      {touchDrag?.active && (
        <div
          className="block-touch-ghost"
          style={{ left: `${touchDrag.x + 12}px`, top: `${touchDrag.y - 16}px` }}
        >
          {touchDrag.label}
        </div>
      )}
    </div>
  );
}
