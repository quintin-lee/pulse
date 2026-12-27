import { useEffect, useRef, useState } from "preact/hooks";
import type { BoardBlockContext } from "../../blocks/boardContext";
import type { BlockSlotPath } from "../../blocks/treeOps";
import type { UiMode } from "../../hooks/storage";
import {
  BLOCK_META_MAP,
  BUZZER_BEAT_PRESETS,
  BUZZER_NOTES,
  BUZZER_NOTE_FREQ,
  MATRIX_ICON_PRESETS,
  RGB_COLOR_PRESETS,
  TFT_COLOR_PRESETS,
  WS2812_COLOR_PRESETS,
  type BlockNode,
  type BuzzerNoteId,
} from "../../blocks/types";
import ExprEditor from "./ExprEditor";

let previewAudioCtx: AudioContext | null = null;
function previewPianoNote(freqHz: number): void {
  if (freqHz <= 0) return;
  try {
    if (!previewAudioCtx) {
      previewAudioCtx = new AudioContext();
    }
    if (previewAudioCtx.state === "suspended") {
      void previewAudioCtx.resume();
    }
    const osc = previewAudioCtx.createOscillator();
    const gain = previewAudioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freqHz, previewAudioCtx.currentTime);
    gain.gain.setValueAtTime(0.14, previewAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, previewAudioCtx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(previewAudioCtx.destination);
    osc.start();
    osc.stop(previewAudioCtx.currentTime + 0.18);
  } catch {
    // 浏览器不支持或未允许自动播放时静默忽略
  }
}

function TftColorSelect({
  value,
  title,
  onChange,
}: {
  value: number;
  title: string;
  onChange: (next: number) => void;
}) {
  const norm = Math.trunc(value) & 0xffff;
  const known = TFT_COLOR_PRESETS.some((p) => p.value === norm);
  return (
    <select
      className="block-pill-select"
      title={title}
      value={String(norm)}
      onChange={(e) => onChange(Number((e.currentTarget as HTMLSelectElement).value) & 0xffff)}
    >
      {TFT_COLOR_PRESETS.map((p) => (
        <option key={p.value} value={String(p.value)}>
          {p.label}
        </option>
      ))}
      {!known && (
        <option value={String(norm)}>
          0x{norm.toString(16).toUpperCase().padStart(4, "0")}
        </option>
      )}
    </select>
  );
}

export interface DragPayload {
  kind: "palette" | "existing";
  blockType?: BlockNode["type"];
  blockId?: string;
}

export const BLOCK_DRAG_MIME = "application/x-pulse-block";

export interface CollapseSignal {
  version: number;
  collapsed: boolean;
}

interface BlockListProps {
  nodes: BlockNode[];
  slotPath: BlockSlotPath;
  ctx: BoardBlockContext;
  varNames: string[];
  funcNames: string[];
  uiMode?: UiMode;
  collapseSignal?: CollapseSignal;
  activeBlockId: string | null;
  selectedBlockId: string | null;
  highlightedBlockIds?: ReadonlySet<string>;
  blockIdToAddr: ReadonlyMap<string, number>;
  breakpoints: ReadonlySet<number>;
  onSelectBlock: (blockId: string) => void;
  onHoverBlock?: (blockId: string | null) => void;
  onToggleBlockBreakpoint?: (addr: number, enabled: boolean) => void;
  onUpdate: (blockId: string, updater: (node: BlockNode) => BlockNode) => void;
  onRemove: (blockId: string) => void;
  onDuplicate: (blockId: string) => void;
  onMoveStep: (slotPath: BlockSlotPath, index: number, delta: -1 | 1) => void;
  onDropPayload: (payload: DragPayload, targetSlot: BlockSlotPath, index: number) => void;
  onStartTouchDrag?: (payload: DragPayload, label: string, clientX: number, clientY: number) => void;
  recentlyAddedId?: string | null;
  emptyHint?: string;
}

function DropZone({
  slotPath,
  index,
  onDropPayload,
  large = false,
  label,
}: {
  slotPath: BlockSlotPath;
  index: number;
  onDropPayload: (payload: DragPayload, targetSlot: BlockSlotPath, index: number) => void;
  large?: boolean;
  label?: string;
}) {
  const [over, setOver] = useState(false);

  return (
    <div
      className={`block-dropzone${large ? " large" : ""}${over ? " over" : ""}`}
      data-drop-slot={JSON.stringify(slotPath)}
      data-drop-index={String(index)}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const raw = e.dataTransfer?.getData(BLOCK_DRAG_MIME);
        if (!raw) return;
        try {
          const payload = JSON.parse(raw) as DragPayload;
          onDropPayload(payload, slotPath, index);
        } catch {
          // 忽略非积木拖拽数据
        }
      }}
    >
      {large && label ? <span>{label}</span> : null}
    </div>
  );
}

function BlockCard({
  node,
  index,
  total,
  slotPath,
  ctx,
  varNames,
  funcNames,
  uiMode = "pro",
  collapseSignal,
  activeBlockId,
  selectedBlockId,
  highlightedBlockIds,
  blockIdToAddr,
  breakpoints,
  onSelectBlock,
  onHoverBlock,
  onToggleBlockBreakpoint,
  onUpdate,
  onRemove,
  onDuplicate,
  onMoveStep,
  onDropPayload,
  onStartTouchDrag,
  recentlyAddedId,
}: {
  node: BlockNode;
  index: number;
  total: number;
  slotPath: BlockSlotPath;
  ctx: BoardBlockContext;
  varNames: string[];
  funcNames: string[];
  uiMode?: UiMode;
  collapseSignal?: CollapseSignal;
  activeBlockId: string | null;
  selectedBlockId: string | null;
  highlightedBlockIds?: ReadonlySet<string>;
  blockIdToAddr: ReadonlyMap<string, number>;
  breakpoints: ReadonlySet<number>;
  onSelectBlock: (blockId: string) => void;
  onHoverBlock?: (blockId: string | null) => void;
  onToggleBlockBreakpoint?: (addr: number, enabled: boolean) => void;
  onUpdate: (blockId: string, updater: (node: BlockNode) => BlockNode) => void;
  onRemove: (blockId: string) => void;
  onDuplicate: (blockId: string) => void;
  onMoveStep: (slotPath: BlockSlotPath, index: number, delta: -1 | 1) => void;
  onDropPayload: (payload: DragPayload, targetSlot: BlockSlotPath, index: number) => void;
  onStartTouchDrag?: (payload: DragPayload, label: string, clientX: number, clientY: number) => void;
  recentlyAddedId?: string | null;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const isJustAdded = recentlyAddedId === node.id;
  const isContainer =
    node.type === "repeat" ||
    node.type === "for_range" ||
    node.type === "while_cond" ||
    node.type === "if_else";
  const childCount =
    node.type === "repeat" || node.type === "for_range" || node.type === "while_cond"
      ? node.body.length
      : node.type === "if_else"
        ? node.thenBody.length + node.elseBody.length
        : 0;
  useEffect(() => {
    if (isContainer && collapseSignal && collapseSignal.version > 0) {
      setCollapsed(collapseSignal.collapsed);
    }
  }, [isContainer, collapseSignal?.version, collapseSignal?.collapsed]);
  const meta = BLOCK_META_MAP.get(node.type);
  const color = meta?.color ?? "#64748b";
  const isActive = activeBlockId === node.id;
  const isSelected = selectedBlockId === node.id;
  const isCheckHighlighted = Boolean(highlightedBlockIds?.has(node.id));
  const bpAddr = blockIdToAddr.get(node.id);
  const hasBp = bpAddr !== undefined && breakpoints.has(bpAddr);

  useEffect(() => {
    if (isActive && cardRef.current) {
      cardRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [isActive]);

  const set = (updater: (n: BlockNode) => BlockNode) => onUpdate(node.id, updater);

  const childSteps = (branch: "body" | "thenBody" | "elseBody"): BlockSlotPath => ({
    root: slotPath.root,
    ...(slotPath.funcId ? { funcId: slotPath.funcId } : {}),
    steps: [...(slotPath.steps ?? []), { blockId: node.id, branch }],
  });

  return (
    <div
      ref={cardRef}
      data-block-id={node.id}
      className={`block-card${isActive ? " is-active" : ""}${isSelected ? " is-selected" : ""}${isCheckHighlighted ? " is-check-highlight" : ""}${isJustAdded ? " is-just-added" : ""}${node.disabled ? " is-disabled" : ""}${node.locked ? " is-locked" : ""}`}
      style={{ borderLeftColor: color }}
      onClick={(e) => {
        e.stopPropagation();
        onSelectBlock(node.id);
      }}
      onMouseEnter={(e) => {
        e.stopPropagation();
        onHoverBlock?.(node.id);
      }}
      onMouseLeave={(e) => {
        e.stopPropagation();
        onHoverBlock?.(null);
      }}
    >
      <div className="block-row">
        {!node.locked && (
          <span
            className="block-touch-handle"
            role="button"
            tabIndex={-1}
            title="拖拽移动积木（触屏/鼠标均支持）"
            aria-label="拖拽移动积木"
            draggable
            onDragStart={(e) => {
              e.stopPropagation();
              const payload: DragPayload = { kind: "existing", blockId: node.id };
              e.dataTransfer?.setData(BLOCK_DRAG_MIME, JSON.stringify(payload));
              if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
            }}
            onPointerDown={(e) => {
              // 鼠标走 HTML5 draggable，触屏/手写笔走指针拖拽，二路不重叠
              if (!onStartTouchDrag) return;
              if (e.pointerType === "mouse") return;
              e.stopPropagation();
              onStartTouchDrag(
                { kind: "existing", blockId: node.id },
                meta?.label ?? node.type,
                e.clientX,
                e.clientY,
              );
            }}
          >
            ⋮⋮
          </span>
        )}
        {bpAddr !== undefined && onToggleBlockBreakpoint && (
          <button
            type="button"
            className={`block-bp-dot${hasBp ? " active" : ""}`}
            title={
              hasBp
                ? `移除断点 (@ 0x${bpAddr.toString(16).toUpperCase().padStart(4, "0")})`
                : `在此积木设置断点 (@ 0x${bpAddr.toString(16).toUpperCase().padStart(4, "0")})`
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleBlockBreakpoint(bpAddr, !hasBp);
            }}
          />
        )}
        {isContainer && (
          <button
            type="button"
            className="block-collapse-btn"
            title={collapsed ? "展开子积木" : "折叠子积木"}
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed((v) => !v);
            }}
          >
            {collapsed ? "▸" : "▾"}
          </button>
        )}
        <span className="block-tag" style={{ background: color }} />
        <div className="block-fields">
          {node.type === "delay_ms" && (
            <>
              <span className="block-kw">延时</span>
              <input
                type="number"
                className="block-pill-input num"
                min={1}
                max={60000}
                value={node.ms}
                onChange={(e) =>
                  set((n) =>
                    n.type === "delay_ms"
                      ? { ...n, ms: Math.max(1, Number((e.currentTarget as HTMLInputElement).value) || 1) }
                      : n,
                  )
                }
              />
              <span className="block-kw">ms</span>
            </>
          )}

          {node.type === "repeat" && (
            <>
              <span className="block-kw">重复</span>
              <input
                type="number"
                className="block-pill-input num"
                min={1}
                max={255}
                value={node.times}
                onChange={(e) =>
                  set((n) =>
                    n.type === "repeat"
                      ? {
                          ...n,
                          times: Math.max(1, Math.min(255, Number((e.currentTarget as HTMLInputElement).value) || 1)),
                        }
                      : n,
                  )
                }
              />
              <span className="block-kw">次</span>
            </>
          )}

          {node.type === "for_range" && (
            <>
              <span className="block-kw">计数</span>
              <input
                type="text"
                className="block-pill-input var"
                list="pulse-block-vars"
                value={node.varName}
                placeholder="i"
                onChange={(e) =>
                  set((n) =>
                    n.type === "for_range"
                      ? { ...n, varName: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <span className="block-kw">从</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={255}
                value={node.from}
                onChange={(e) =>
                  set((n) =>
                    n.type === "for_range"
                      ? {
                          ...n,
                          from: Math.max(0, Math.min(255, Number((e.currentTarget as HTMLInputElement).value) || 0)),
                        }
                      : n,
                  )
                }
              />
              <span className="block-kw">到</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={255}
                value={node.to}
                onChange={(e) =>
                  set((n) =>
                    n.type === "for_range"
                      ? {
                          ...n,
                          to: Math.max(0, Math.min(255, Number((e.currentTarget as HTMLInputElement).value) || 0)),
                        }
                      : n,
                  )
                }
              />
              <span className="block-kw">步进</span>
              <input
                type="number"
                className="block-pill-input num"
                min={1}
                max={255}
                value={node.step}
                onChange={(e) =>
                  set((n) =>
                    n.type === "for_range"
                      ? {
                          ...n,
                          step: Math.max(1, Math.min(255, Number((e.currentTarget as HTMLInputElement).value) || 1)),
                        }
                      : n,
                  )
                }
              />
            </>
          )}

          {node.type === "break_loop" && <span className="block-kw">跳出当前循环 (break)</span>}
          {node.type === "continue_loop" && <span className="block-kw">继续下次循环 (continue)</span>}

          {node.type === "while_cond" && (
            <>
              <span className="block-kw">当</span>
              <ExprEditor
                value={node.cond}
                ctx={ctx}
                varNames={varNames}
                uiMode={uiMode}
                expectedType="bool"
                onChange={(cond) => set((n) => (n.type === "while_cond" ? { ...n, cond } : n))}
              />
              <span className="block-kw">成立时循环</span>
            </>
          )}

          {node.type === "wait_until" && (
            <>
              <span className="block-kw">等待直到</span>
              <ExprEditor
                value={node.cond}
                ctx={ctx}
                varNames={varNames}
                uiMode={uiMode}
                expectedType="bool"
                onChange={(cond) => set((n) => (n.type === "wait_until" ? { ...n, cond } : n))}
              />
            </>
          )}

          {node.type === "if_else" && (
            <>
              <span className="block-kw">如果</span>
              <ExprEditor
                value={node.cond}
                ctx={ctx}
                varNames={varNames}
                uiMode={uiMode}
                expectedType="bool"
                onChange={(cond) => set((n) => (n.type === "if_else" ? { ...n, cond } : n))}
              />
              <span className="block-kw">那么</span>
            </>
          )}

          {node.type === "comment" && (
            <>
              <span className="block-kw">//</span>
              <input
                type="text"
                className="block-pill-input text"
                value={node.text}
                placeholder="注释内容"
                onChange={(e) =>
                  set((n) =>
                    n.type === "comment"
                      ? { ...n, text: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
            </>
          )}

          {node.type === "call_func" && (
            <>
              <span className="block-kw">调用子程序</span>
              {funcNames.length > 0 ? (
                <select
                  className="block-pill-select"
                  value={node.funcName}
                  onChange={(e) =>
                    set((n) =>
                      n.type === "call_func"
                        ? { ...n, funcName: (e.currentTarget as HTMLSelectElement).value }
                        : n,
                    )
                  }
                >
                  {!funcNames.includes(node.funcName) && (
                    <option value={node.funcName}>{node.funcName} (未定义)</option>
                  )}
                  {funcNames.map((fn) => (
                    <option key={fn} value={fn}>
                      {fn}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  className="block-pill-input var"
                  value={node.funcName}
                  placeholder="子程序名"
                  onChange={(e) =>
                    set((n) =>
                      n.type === "call_func"
                        ? { ...n, funcName: (e.currentTarget as HTMLInputElement).value }
                        : n,
                    )
                  }
                />
              )}
            </>
          )}

          {node.type === "led_matrix_bitmap" && (
            <div className="block-matrix-editor">
              <div className="block-matrix-controls">
                <span className="block-kw">8×8 画板</span>
                <select
                  className="block-pill-select"
                  title="选择预设表情图案"
                  value=""
                  onChange={(e) => {
                    const presetId = (e.currentTarget as HTMLSelectElement).value;
                    const preset = MATRIX_ICON_PRESETS.find((p) => p.id === presetId);
                    if (preset) {
                      set((n) =>
                        n.type === "led_matrix_bitmap" ? { ...n, rows: [...preset.rows] } : n,
                      );
                    }
                  }}
                >
                  <option value="">预设图案…</option>
                  {MATRIX_ICON_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <span className="block-kw">停留</span>
                <input
                  type="number"
                  className="block-pill-input num"
                  min={20}
                  max={5000}
                  value={node.holdMs}
                  onChange={(e) =>
                    set((n) =>
                      n.type === "led_matrix_bitmap"
                        ? {
                            ...n,
                            holdMs: Math.max(
                              20,
                              Math.min(5000, Number((e.currentTarget as HTMLInputElement).value) || 200),
                            ),
                          }
                        : n,
                    )
                  }
                />
                <span className="block-kw">ms</span>
              </div>
              <div className="block-matrix-grid" role="group" aria-label="8x8 点阵画板">
                {Array.from({ length: 8 }, (_, r) => {
                  const rowVal = node.rows[r] ?? 0;
                  return Array.from({ length: 8 }, (_, c) => {
                    const bitMask = 1 << (7 - c);
                    const on = (rowVal & bitMask) !== 0;
                    return (
                      <button
                        key={`${r}-${c}`}
                        type="button"
                        className={`block-matrix-cell${on ? " on" : ""}`}
                        title={`第 ${r + 1} 行 第 ${c + 1} 列（点击切换）`}
                        onClick={(e) => {
                          e.stopPropagation();
                          set((n) => {
                            if (n.type !== "led_matrix_bitmap") return n;
                            const nextRows = Array.from({ length: 8 }, (_, idx) => (n.rows[idx] ?? 0) & 0xff);
                            nextRows[r] ^= bitMask;
                            return { ...n, rows: nextRows };
                          });
                        }}
                      />
                    );
                  });
                })}
              </div>
            </div>
          )}

          {node.type === "led_matrix_row" && (
            <>
              <span className="block-kw">8×8点阵</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "led_matrix_row"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.ledMatrices.length > 0 ? (
                  ctx.ledMatrices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">行</span>
              <ExprEditor
                value={node.row}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(row) => set((n) => (n.type === "led_matrix_row" ? { ...n, row } : n))}
              />
              <span className="block-kw">列</span>
              <ExprEditor
                value={node.pattern}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(pattern) =>
                  set((n) => (n.type === "led_matrix_row" ? { ...n, pattern } : n))
                }
              />
            </>
          )}

          {node.type === "var_set" && (
            <>
              <span className="block-kw">变量</span>
              <input
                type="text"
                className="block-pill-input var"
                list="pulse-block-vars"
                value={node.name}
                onChange={(e) =>
                  set((n) =>
                    n.type === "var_set"
                      ? { ...n, name: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <span className="block-kw">=</span>
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                onChange={(value) => set((n) => (n.type === "var_set" ? { ...n, value } : n))}
              />
            </>
          )}

          {node.type === "var_change" && (
            <>
              <span className="block-kw">变量</span>
              <input
                type="text"
                className="block-pill-input var"
                list="pulse-block-vars"
                value={node.name}
                onChange={(e) =>
                  set((n) =>
                    n.type === "var_change"
                      ? { ...n, name: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <span className="block-kw">增加</span>
              <input
                type="number"
                className="block-pill-input num"
                value={node.delta}
                onChange={(e) =>
                  set((n) =>
                    n.type === "var_change"
                      ? { ...n, delta: Number((e.currentTarget as HTMLInputElement).value) || 0 }
                      : n,
                  )
                }
              />
            </>
          )}

          {node.type === "pin_write" && (
            <>
              <span className="block-kw">引脚</span>
              <select
                className="block-pill-select"
                value={node.pin}
                onChange={(e) =>
                  set((n) =>
                    n.type === "pin_write"
                      ? { ...n, pin: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.pins.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <span className="block-kw">设为</span>
              <select
                className="block-pill-select"
                value={String(node.level)}
                onChange={(e) =>
                  set((n) =>
                    n.type === "pin_write"
                      ? { ...n, level: Number((e.currentTarget as HTMLSelectElement).value) ? 1 : 0 }
                      : n,
                  )
                }
              >
                <option value="0">低 (0)</option>
                <option value="1">高 (1)</option>
              </select>
            </>
          )}

          {node.type === "pin_toggle" && (
            <>
              <span className="block-kw">翻转引脚</span>
              <select
                className="block-pill-select"
                value={node.pin}
                onChange={(e) =>
                  set((n) =>
                    n.type === "pin_toggle"
                      ? { ...n, pin: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.pins.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </>
          )}

          {node.type === "port_write" && (
            <>
              <span className="block-kw">端口</span>
              <select
                className="block-pill-select"
                value={node.port}
                onChange={(e) =>
                  set((n) =>
                    n.type === "port_write"
                      ? { ...n, port: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.ports.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <span className="block-kw">写入</span>
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                onChange={(value) => set((n) => (n.type === "port_write" ? { ...n, value } : n))}
              />
            </>
          )}

          {node.type === "led_array_write" && (
            <>
              <span className="block-kw">LED 阵列</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "led_array_write"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.ledArrays.length > 0 ? (
                  ctx.ledArrays.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id} ({d.port})
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId} (默认)</option>
                )}
              </select>
              <span className="block-kw">掩码</span>
              <ExprEditor
                value={node.mask}
                ctx={ctx}
                varNames={varNames}
                onChange={(mask) => set((n) => (n.type === "led_array_write" ? { ...n, mask } : n))}
              />
            </>
          )}

          {node.type === "led_array_pattern" && (
            <>
              <span className="block-kw">LED 图案</span>
              <div className="block-led-dots" role="group" aria-label="8 颗 LED 勾选器">
                {Array.from({ length: 8 }, (_, i) => {
                  const bit = 7 - i;
                  const on = ((node.mask >> bit) & 1) === 1;
                  return (
                    <button
                      key={bit}
                      type="button"
                      className={`block-led-dot${on ? " on" : ""}`}
                      title={`LED ${bit} (${on ? "亮" : "灭"})，点击切换`}
                      onClick={(e) => {
                        e.stopPropagation();
                        set((n) =>
                          n.type === "led_array_pattern"
                            ? { ...n, mask: (n.mask ^ (1 << bit)) & 0xff }
                            : n,
                        );
                      }}
                    >
                      {bit}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className="blocks-mini-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  set((n) => (n.type === "led_array_pattern" ? { ...n, mask: 0xff } : n));
                }}
              >
                全亮
              </button>
              <button
                type="button"
                className="blocks-mini-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  set((n) => (n.type === "led_array_pattern" ? { ...n, mask: 0 } : n));
                }}
              >
                全灭
              </button>
              <button
                type="button"
                className="blocks-mini-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  set((n) =>
                    n.type === "led_array_pattern" ? { ...n, mask: (~n.mask) & 0xff } : n,
                  );
                }}
              >
                反选
              </button>
            </>
          )}

          {node.type === "led_array_bit" && (
            <>
              <span className="block-kw">LED 阵列</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "led_array_bit"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.ledArrays.length > 0 ? (
                  ctx.ledArrays.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id} ({d.port})
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">第</span>
              <select
                className="block-pill-select"
                value={String(node.index)}
                onChange={(e) =>
                  set((n) =>
                    n.type === "led_array_bit"
                      ? { ...n, index: Number((e.currentTarget as HTMLSelectElement).value) }
                      : n,
                  )
                }
              >
                {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                  <option key={i} value={String(i)}>
                    {i}
                  </option>
                ))}
              </select>
              <span className="block-kw">灯</span>
              <select
                className="block-pill-select"
                value={node.on ? "1" : "0"}
                onChange={(e) =>
                  set((n) =>
                    n.type === "led_array_bit"
                      ? { ...n, on: (e.currentTarget as HTMLSelectElement).value === "1" }
                      : n,
                  )
                }
              >
                <option value="1">亮</option>
                <option value="0">灭</option>
              </select>
            </>
          )}

          {node.type === "seven_seg_show" && (
            <>
              <span className="block-kw">数码管</span>
              <span className="block-badge">{node.deviceId}</span>
              <span className="block-kw">显示</span>
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                onChange={(value) => set((n) => (n.type === "seven_seg_show" ? { ...n, value } : n))}
              />
            </>
          )}

          {node.type === "lcd1602_clear" && (
            <>
              <span className="block-kw">LCD1602 清屏</span>
              <span className="block-badge">{node.deviceId}</span>
            </>
          )}

          {node.type === "lcd1602_print" && (
            <>
              <span className="block-kw">LCD</span>
              <select
                className="block-pill-select"
                value={String(node.row)}
                onChange={(e) =>
                  set((n) =>
                    n.type === "lcd1602_print"
                      ? { ...n, row: (e.currentTarget as HTMLSelectElement).value === "1" ? 1 : 0 }
                      : n,
                  )
                }
              >
                <option value="0">第1行</option>
                <option value="1">第2行</option>
              </select>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={15}
                value={node.col}
                title="列号 (0-15)"
                onChange={(e) =>
                  set((n) =>
                    n.type === "lcd1602_print"
                      ? {
                          ...n,
                          col: Math.max(0, Math.min(15, Number((e.currentTarget as HTMLInputElement).value) || 0)),
                        }
                      : n,
                  )
                }
              />
              <input
                type="text"
                className="block-pill-input text"
                value={node.text}
                placeholder="显示文本"
                onChange={(e) =>
                  set((n) =>
                    n.type === "lcd1602_print"
                      ? { ...n, text: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
            </>
          )}

          {node.type === "lcd1602_print_expr" && (
            <>
              <span className="block-kw">LCD数</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "lcd1602_print_expr"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.lcd1602s.length > 0 ? (
                  ctx.lcd1602s.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <select
                className="block-pill-select"
                value={String(node.row)}
                onChange={(e) =>
                  set((n) =>
                    n.type === "lcd1602_print_expr"
                      ? { ...n, row: (e.currentTarget as HTMLSelectElement).value === "1" ? 1 : 0 }
                      : n,
                  )
                }
              >
                <option value="0">第1行</option>
                <option value="1">第2行</option>
              </select>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={15}
                value={node.col}
                title="列号 (0-15)"
                onChange={(e) =>
                  set((n) =>
                    n.type === "lcd1602_print_expr"
                      ? {
                          ...n,
                          col: Math.max(0, Math.min(15, Number((e.currentTarget as HTMLInputElement).value) || 0)),
                        }
                      : n,
                  )
                }
              />
              <input
                type="text"
                className="block-pill-input label"
                value={node.label}
                placeholder="前缀"
                onChange={(e) =>
                  set((n) =>
                    n.type === "lcd1602_print_expr"
                      ? { ...n, label: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(value) =>
                  set((n) => (n.type === "lcd1602_print_expr" ? { ...n, value } : n))
                }
              />
            </>
          )}

          {node.type === "rgb_led_set" && (
            <>
              <span className="block-kw">RGB</span>
              {(["r", "g", "b"] as const).map((ch) => (
                <button
                  key={ch}
                  type="button"
                  className={`block-toggle-chip${node[ch] ? ` on-${ch}` : ""}`}
                  onClick={() =>
                    set((n) => (n.type === "rgb_led_set" ? { ...n, [ch]: !n[ch] } : n))
                  }
                >
                  {ch.toUpperCase()}
                </button>
              ))}
              <div className="block-color-swatches" role="group" aria-label="RGB 预设颜色">
                {RGB_COLOR_PRESETS.map((preset) => {
                  const active =
                    node.r === preset.r && node.g === preset.g && node.b === preset.b;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      className={`block-color-swatch${active ? " active" : ""}`}
                      style={{ background: preset.hex }}
                      title={preset.label}
                      onClick={(e) => {
                        e.stopPropagation();
                        set((n) =>
                          n.type === "rgb_led_set"
                            ? { ...n, r: preset.r, g: preset.g, b: preset.b }
                            : n,
                        );
                      }}
                    />
                  );
                })}
              </div>
            </>
          )}

          {node.type === "traffic_light_set" && (
            <>
              <span className="block-kw">红绿灯</span>
              {([
                { key: "red", label: "红", cls: "on-r" },
                { key: "yellow", label: "黄", cls: "on-y" },
                { key: "green", label: "绿", cls: "on-g" },
              ] as const).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`block-toggle-chip${node[item.key] ? ` ${item.cls}` : ""}`}
                  onClick={() =>
                    set((n) =>
                      n.type === "traffic_light_set" ? { ...n, [item.key]: !n[item.key] } : n,
                    )
                  }
                >
                  {item.label}
                </button>
              ))}
              {([
                { label: "红灯", red: true, yellow: false, green: false },
                { label: "黄灯", red: false, yellow: true, green: false },
                { label: "绿灯", red: false, yellow: false, green: true },
                { label: "全灭", red: false, yellow: false, green: false },
              ] as const).map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="block-act-btn"
                  onClick={() =>
                    set((n) =>
                      n.type === "traffic_light_set"
                        ? { ...n, red: p.red, yellow: p.yellow, green: p.green }
                        : n,
                    )
                  }
                >
                  {p.label}
                </button>
              ))}
            </>
          )}

          {node.type === "servo_set_angle" && (
            <>
              <span className="block-kw">舵机角度</span>
              <ExprEditor
                value={node.angle}
                ctx={ctx}
                varNames={varNames}
                uiMode={uiMode}
                onChange={(angle) =>
                  set((n) => (n.type === "servo_set_angle" ? { ...n, angle } : n))
                }
              />
              <span className="block-kw">°</span>
              {[0, 45, 90, 135, 180].map((deg) => (
                <button
                  key={deg}
                  type="button"
                  className="block-act-btn"
                  onClick={() =>
                    set((n) =>
                      n.type === "servo_set_angle"
                        ? { ...n, angle: { kind: "number", value: deg } }
                        : n,
                    )
                  }
                >
                  {deg}°
                </button>
              ))}
            </>
          )}

          {node.type === "buzzer_note" && (
            <>
              <span className="block-kw">演奏</span>
              {ctx.buzzers.length > 1 && (
                <select
                  className="block-pill-select"
                  value={node.deviceId}
                  onChange={(e) =>
                    set((n) =>
                      n.type === "buzzer_note"
                        ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                        : n,
                    )
                  }
                >
                  {ctx.buzzers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))}
                </select>
              )}
              <select
                className="block-pill-select"
                value={node.note}
                onChange={(e) => {
                  const note = (e.currentTarget as HTMLSelectElement).value as BuzzerNoteId;
                  previewPianoNote(BUZZER_NOTE_FREQ[note] ?? 0);
                  set((n) => (n.type === "buzzer_note" ? { ...n, note } : n));
                }}
              >
                {BUZZER_NOTES.map((nItem) => (
                  <option key={nItem.id} value={nItem.id}>
                    {nItem.label}
                  </option>
                ))}
              </select>
              <select
                className="block-pill-select"
                value={String(node.beatMs)}
                onChange={(e) =>
                  set((n) =>
                    n.type === "buzzer_note"
                      ? { ...n, beatMs: Number((e.currentTarget as HTMLSelectElement).value) || 250 }
                      : n,
                  )
                }
              >
                {BUZZER_BEAT_PRESETS.map((b) => (
                  <option key={b.ms} value={String(b.ms)}>
                    {b.label}
                  </option>
                ))}
                {!BUZZER_BEAT_PRESETS.some((b) => b.ms === node.beatMs) && (
                  <option value={String(node.beatMs)}>{node.beatMs} ms</option>
                )}
              </select>
              <button
                type="button"
                className="blocks-mini-btn"
                title="在浏览器试听该音符"
                onClick={(e) => {
                  e.stopPropagation();
                  previewPianoNote(BUZZER_NOTE_FREQ[node.note] ?? 0);
                }}
              >
                ♪ 试听
              </button>
            </>
          )}

          {node.type === "buzzer_beep" && (
            <>
              <span className="block-kw">蜂鸣器</span>
              <input
                type="number"
                className="block-pill-input num"
                min={100}
                max={8000}
                value={node.freqHz}
                onChange={(e) =>
                  set((n) =>
                    n.type === "buzzer_beep"
                      ? { ...n, freqHz: Number((e.currentTarget as HTMLInputElement).value) || 1000 }
                      : n,
                  )
                }
              />
              <span className="block-kw">Hz</span>
              <input
                type="number"
                className="block-pill-input num"
                min={10}
                max={5000}
                value={node.durationMs}
                onChange={(e) =>
                  set((n) =>
                    n.type === "buzzer_beep"
                      ? { ...n, durationMs: Number((e.currentTarget as HTMLInputElement).value) || 100 }
                      : n,
                  )
                }
              />
              <span className="block-kw">ms</span>
            </>
          )}

          {node.type === "shift595_write" && (
            <>
              <span className="block-kw">74HC595</span>
              <span className="block-badge">{node.deviceId}</span>
              <span className="block-kw">输出</span>
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                onChange={(value) => set((n) => (n.type === "shift595_write" ? { ...n, value } : n))}
              />
            </>
          )}

          {node.type === "stepper_step" && (
            <>
              <span className="block-kw">步进</span>
              <select
                className="block-pill-select"
                value={node.dir}
                onChange={(e) =>
                  set((n) =>
                    n.type === "stepper_step"
                      ? { ...n, dir: (e.currentTarget as HTMLSelectElement).value === "ccw" ? "ccw" : "cw" }
                      : n,
                  )
                }
              >
                <option value="cw">正转</option>
                <option value="ccw">反转</option>
              </select>
              <input
                type="number"
                className="block-pill-input num"
                min={1}
                max={255}
                value={node.steps}
                title="步数"
                onChange={(e) =>
                  set((n) =>
                    n.type === "stepper_step"
                      ? {
                          ...n,
                          steps: Math.max(1, Math.min(255, Number((e.currentTarget as HTMLInputElement).value) || 1)),
                        }
                      : n,
                  )
                }
              />
              <span className="block-kw">步</span>
              <input
                type="number"
                className="block-pill-input num"
                min={1}
                max={200}
                value={node.delayMs}
                title="每步延时 (ms)"
                onChange={(e) =>
                  set((n) =>
                    n.type === "stepper_step"
                      ? {
                          ...n,
                          delayMs: Math.max(1, Math.min(200, Number((e.currentTarget as HTMLInputElement).value) || 5)),
                        }
                      : n,
                  )
                }
              />
              <span className="block-kw">ms</span>
            </>
          )}

          {node.type === "dc_motor_set" && (
            <>
              <span className="block-kw">电机</span>
              <select
                className="block-pill-select"
                value={node.on ? "1" : "0"}
                onChange={(e) =>
                  set((n) =>
                    n.type === "dc_motor_set"
                      ? { ...n, on: (e.currentTarget as HTMLSelectElement).value === "1" }
                      : n,
                  )
                }
              >
                <option value="1">启动</option>
                <option value="0">停止</option>
              </select>
              <select
                className="block-pill-select"
                value={node.forward ? "1" : "0"}
                onChange={(e) =>
                  set((n) =>
                    n.type === "dc_motor_set"
                      ? { ...n, forward: (e.currentTarget as HTMLSelectElement).value === "1" }
                      : n,
                  )
                }
              >
                <option value="1">正转</option>
                <option value="0">反转</option>
              </select>
            </>
          )}

          {node.type === "at24c02_write" && (
            <>
              <span className="block-kw">EEPROM</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "at24c02_write"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.at24c02s.length > 0 ? (
                  ctx.at24c02s.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">地址</span>
              <ExprEditor
                value={node.addr}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(addr) =>
                  set((n) => (n.type === "at24c02_write" ? { ...n, addr } : n))
                }
              />
              <span className="block-kw">写入</span>
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(value) =>
                  set((n) => (n.type === "at24c02_write" ? { ...n, value } : n))
                }
              />
            </>
          )}

          {node.type === "ds1302_set_time" && (
            <>
              <span className="block-kw">DS1302</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "ds1302_set_time"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.ds1302s.length > 0 ? (
                  ctx.ds1302s.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">时</span>
              <ExprEditor
                value={node.hour}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(hour) =>
                  set((n) => (n.type === "ds1302_set_time" ? { ...n, hour } : n))
                }
              />
              <span className="block-kw">分</span>
              <ExprEditor
                value={node.minute}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(minute) =>
                  set((n) => (n.type === "ds1302_set_time" ? { ...n, minute } : n))
                }
              />
              <span className="block-kw">秒</span>
              <ExprEditor
                value={node.second}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(second) =>
                  set((n) => (n.type === "ds1302_set_time" ? { ...n, second } : n))
                }
              />
            </>
          )}

          {node.type === "oled_clear" && (
            <>
              <span className="block-kw">OLED 清屏</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_clear"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.oleds.length > 0 ? (
                  ctx.oleds.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
            </>
          )}

          {node.type === "oled_print" && (
            <>
              <span className="block-kw">OLED</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_print"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.oleds.length > 0 ? (
                  ctx.oleds.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">页</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={7}
                value={node.page}
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_print"
                      ? { ...n, page: Math.max(0, Math.min(7, Number((e.currentTarget as HTMLInputElement).value) || 0)) }
                      : n,
                  )
                }
              />
              <span className="block-kw">列</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={127}
                value={node.col}
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_print"
                      ? { ...n, col: Math.max(0, Math.min(127, Number((e.currentTarget as HTMLInputElement).value) || 0)) }
                      : n,
                  )
                }
              />
              <input
                type="text"
                className="block-pill-input text"
                value={node.text}
                placeholder="显示文本"
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_print"
                      ? { ...n, text: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
            </>
          )}

          {node.type === "oled_print_expr" && (
            <>
              <span className="block-kw">OLED 数值</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_print_expr"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.oleds.length > 0 ? (
                  ctx.oleds.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">页</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={7}
                value={node.page}
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_print_expr"
                      ? { ...n, page: Math.max(0, Math.min(7, Number((e.currentTarget as HTMLInputElement).value) || 0)) }
                      : n,
                  )
                }
              />
              <span className="block-kw">列</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={127}
                value={node.col}
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_print_expr"
                      ? { ...n, col: Math.max(0, Math.min(127, Number((e.currentTarget as HTMLInputElement).value) || 0)) }
                      : n,
                  )
                }
              />
              <input
                type="text"
                className="block-pill-input text"
                value={node.label}
                placeholder="前缀"
                onChange={(e) =>
                  set((n) =>
                    n.type === "oled_print_expr"
                      ? { ...n, label: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(value) =>
                  set((n) => (n.type === "oled_print_expr" ? { ...n, value } : n))
                }
              />
            </>
          )}

          {node.type === "ws2812_set_all" && (
            <>
              <span className="block-kw">WS2812</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "ws2812_set_all"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.ws2812Strips.length > 0 ? (
                  ctx.ws2812Strips.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">R</span>
              <ExprEditor
                value={node.r}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(r) =>
                  set((n) => (n.type === "ws2812_set_all" ? { ...n, r } : n))
                }
              />
              <span className="block-kw">G</span>
              <ExprEditor
                value={node.g}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(g) =>
                  set((n) => (n.type === "ws2812_set_all" ? { ...n, g } : n))
                }
              />
              <span className="block-kw">B</span>
              <ExprEditor
                value={node.b}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(b) =>
                  set((n) => (n.type === "ws2812_set_all" ? { ...n, b } : n))
                }
              />
              <div className="block-color-swatches" role="group" aria-label="WS2812 预设颜色">
                {WS2812_COLOR_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="block-color-swatch"
                    style={{ background: preset.hex }}
                    title={`${preset.label} (${preset.r}, ${preset.g}, ${preset.b})`}
                    onClick={(e) => {
                      e.stopPropagation();
                      set((n) =>
                        n.type === "ws2812_set_all"
                          ? {
                              ...n,
                              r: { kind: "number", value: preset.r },
                              g: { kind: "number", value: preset.g },
                              b: { kind: "number", value: preset.b },
                            }
                          : n,
                      );
                    }}
                  />
                ))}
              </div>
            </>
          )}

          {node.type === "ws2812_set_pixel" && (
            <>
              <span className="block-kw">WS2812</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "ws2812_set_pixel"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.ws2812Strips.length > 0 ? (
                  ctx.ws2812Strips.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">第</span>
              <ExprEditor
                value={node.index}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(index) =>
                  set((n) => (n.type === "ws2812_set_pixel" ? { ...n, index } : n))
                }
              />
              <span className="block-kw">颗 R</span>
              <ExprEditor
                value={node.r}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(r) =>
                  set((n) => (n.type === "ws2812_set_pixel" ? { ...n, r } : n))
                }
              />
              <span className="block-kw">G</span>
              <ExprEditor
                value={node.g}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(g) =>
                  set((n) => (n.type === "ws2812_set_pixel" ? { ...n, g } : n))
                }
              />
              <span className="block-kw">B</span>
              <ExprEditor
                value={node.b}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(b) =>
                  set((n) => (n.type === "ws2812_set_pixel" ? { ...n, b } : n))
                }
              />
              <div className="block-color-swatches" role="group" aria-label="灯珠预设颜色">
                {WS2812_COLOR_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="block-color-swatch"
                    style={{ background: preset.hex }}
                    title={`${preset.label} (${preset.r}, ${preset.g}, ${preset.b})`}
                    onClick={(e) => {
                      e.stopPropagation();
                      set((n) =>
                        n.type === "ws2812_set_pixel"
                          ? {
                              ...n,
                              r: { kind: "number", value: preset.r },
                              g: { kind: "number", value: preset.g },
                              b: { kind: "number", value: preset.b },
                            }
                          : n,
                      );
                    }}
                  />
                ))}
              </div>
            </>
          )}

          {node.type === "ws2812_show" && (
            <>
              <span className="block-kw">WS2812 刷新</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "ws2812_show"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.ws2812Strips.length > 0 ? (
                  ctx.ws2812Strips.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
            </>
          )}

          {node.type === "tft_clear" && (
            <>
              <span className="block-kw">TFT 清屏</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_clear"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.tfts.length > 0 ? (
                  ctx.tfts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id} ({d.controller.toUpperCase()})
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">颜色</span>
              <TftColorSelect
                value={node.color}
                title="背景色 (RGB565)"
                onChange={(color) => set((n) => (n.type === "tft_clear" ? { ...n, color } : n))}
              />
            </>
          )}

          {node.type === "tft_fill_rect" && (
            <>
              <span className="block-kw">TFT 矩形</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_fill_rect"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.tfts.length > 0 ? (
                  ctx.tfts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">X</span>
              <ExprEditor
                value={node.x}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(x) => set((n) => (n.type === "tft_fill_rect" ? { ...n, x } : n))}
              />
              <span className="block-kw">Y</span>
              <ExprEditor
                value={node.y}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(y) => set((n) => (n.type === "tft_fill_rect" ? { ...n, y } : n))}
              />
              <span className="block-kw">W</span>
              <ExprEditor
                value={node.w}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(w) => set((n) => (n.type === "tft_fill_rect" ? { ...n, w } : n))}
              />
              <span className="block-kw">H</span>
              <ExprEditor
                value={node.h}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(h) => set((n) => (n.type === "tft_fill_rect" ? { ...n, h } : n))}
              />
              <TftColorSelect
                value={node.color}
                title="填充色 (RGB565)"
                onChange={(color) =>
                  set((n) => (n.type === "tft_fill_rect" ? { ...n, color } : n))
                }
              />
            </>
          )}

          {node.type === "tft_print" && (
            <>
              <span className="block-kw">TFT 文本</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.tfts.length > 0 ? (
                  ctx.tfts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">X</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={320}
                value={node.x}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print"
                      ? {
                          ...n,
                          x: Math.max(0, Math.min(320, Number((e.currentTarget as HTMLInputElement).value) || 0)),
                        }
                      : n,
                  )
                }
              />
              <span className="block-kw">Y</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={320}
                value={node.y}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print"
                      ? {
                          ...n,
                          y: Math.max(0, Math.min(320, Number((e.currentTarget as HTMLInputElement).value) || 0)),
                        }
                      : n,
                  )
                }
              />
              <input
                type="text"
                className="block-pill-input text"
                value={node.text}
                placeholder="ASCII 文本"
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print"
                      ? { ...n, text: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <TftColorSelect
                value={node.color}
                title="前景色"
                onChange={(color) => set((n) => (n.type === "tft_print" ? { ...n, color } : n))}
              />
              <TftColorSelect
                value={node.bg}
                title="背景色"
                onChange={(bg) => set((n) => (n.type === "tft_print" ? { ...n, bg } : n))}
              />
              <select
                className="block-pill-select"
                title="字号倍率"
                value={String(node.scale)}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print"
                      ? { ...n, scale: (e.currentTarget as HTMLSelectElement).value === "2" ? 2 : 1 }
                      : n,
                  )
                }
              >
                <option value="1">1×</option>
                <option value="2">2×</option>
              </select>
            </>
          )}

          {node.type === "tft_print_expr" && (
            <>
              <span className="block-kw">TFT 数值</span>
              <select
                className="block-pill-select"
                value={node.deviceId}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print_expr"
                      ? { ...n, deviceId: (e.currentTarget as HTMLSelectElement).value }
                      : n,
                  )
                }
              >
                {ctx.tfts.length > 0 ? (
                  ctx.tfts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id}
                    </option>
                  ))
                ) : (
                  <option value={node.deviceId}>{node.deviceId}</option>
                )}
              </select>
              <span className="block-kw">X</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={320}
                value={node.x}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print_expr"
                      ? {
                          ...n,
                          x: Math.max(0, Math.min(320, Number((e.currentTarget as HTMLInputElement).value) || 0)),
                        }
                      : n,
                  )
                }
              />
              <span className="block-kw">Y</span>
              <input
                type="number"
                className="block-pill-input num"
                min={0}
                max={320}
                value={node.y}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print_expr"
                      ? {
                          ...n,
                          y: Math.max(0, Math.min(320, Number((e.currentTarget as HTMLInputElement).value) || 0)),
                        }
                      : n,
                  )
                }
              />
              <input
                type="text"
                className="block-pill-input text"
                value={node.label}
                placeholder="前缀"
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print_expr"
                      ? { ...n, label: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                compact
                onChange={(value) =>
                  set((n) => (n.type === "tft_print_expr" ? { ...n, value } : n))
                }
              />
              <TftColorSelect
                value={node.color}
                title="前景色"
                onChange={(color) =>
                  set((n) => (n.type === "tft_print_expr" ? { ...n, color } : n))
                }
              />
              <TftColorSelect
                value={node.bg}
                title="背景色"
                onChange={(bg) => set((n) => (n.type === "tft_print_expr" ? { ...n, bg } : n))}
              />
              <select
                className="block-pill-select"
                title="字号倍率"
                value={String(node.scale)}
                onChange={(e) =>
                  set((n) =>
                    n.type === "tft_print_expr"
                      ? { ...n, scale: (e.currentTarget as HTMLSelectElement).value === "2" ? 2 : 1 }
                      : n,
                  )
                }
              >
                <option value="1">1×</option>
                <option value="2">2×</option>
              </select>
            </>
          )}

          {node.type === "uart_init" && (
            <>
              <span className="block-kw">串口初始化</span>
              <select
                className="block-pill-select"
                value={String(node.baud)}
                onChange={(e) =>
                  set((n) =>
                    n.type === "uart_init"
                      ? {
                          ...n,
                          baud: (e.currentTarget as HTMLSelectElement).value === "115200" ? 115200 : 9600,
                        }
                      : n,
                  )
                }
              >
                <option value="9600">9600</option>
                <option value="115200">115200</option>
              </select>
              <span className="block-kw">bps</span>
            </>
          )}

          {node.type === "uart_print" && (
            <>
              <span className="block-kw">串口打印</span>
              <input
                type="text"
                className="block-pill-input text"
                value={node.text}
                placeholder="发送字符串"
                onChange={(e) =>
                  set((n) =>
                    n.type === "uart_print"
                      ? { ...n, text: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <label className="block-check">
                <input
                  type="checkbox"
                  checked={node.newline}
                  onChange={(e) =>
                    set((n) =>
                      n.type === "uart_print"
                        ? { ...n, newline: (e.currentTarget as HTMLInputElement).checked }
                        : n,
                    )
                  }
                />
                换行
              </label>
            </>
          )}

          {node.type === "uart_print_expr" && (
            <>
              <span className="block-kw">串口输出</span>
              <input
                type="text"
                className="block-pill-input label"
                value={node.label}
                placeholder="前缀"
                onChange={(e) =>
                  set((n) =>
                    n.type === "uart_print_expr"
                      ? { ...n, label: (e.currentTarget as HTMLInputElement).value }
                      : n,
                  )
                }
              />
              <ExprEditor
                value={node.value}
                ctx={ctx}
                varNames={varNames}
                onChange={(value) => set((n) => (n.type === "uart_print_expr" ? { ...n, value } : n))}
              />
              <label className="block-check">
                <input
                  type="checkbox"
                  checked={node.newline}
                  onChange={(e) =>
                    set((n) =>
                      n.type === "uart_print_expr"
                        ? { ...n, newline: (e.currentTarget as HTMLInputElement).checked }
                        : n,
                    )
                  }
                />
                换行
              </label>
            </>
          )}
          {isContainer && collapsed && (
            <span className="block-collapsed-badge">({childCount} 块)</span>
          )}
          {node.locked && <span className="block-locked-badge">🔒 已锁定</span>}
          {node.disabled && <span className="block-disabled-badge">已禁用</span>}
        </div>

        <div className="block-actions">
          {uiMode !== "kids" && (
            <button
              type="button"
              className={`block-act-btn${node.locked ? " active" : ""}`}
              title={node.locked ? "解锁此积木（允许学生移动或删除）" : "锁定此积木（作为填空题骨架）"}
              onClick={(e) => {
                e.stopPropagation();
                set((n) => ({ ...n, locked: !n.locked }));
              }}
            >
              {node.locked ? "🔒" : "🔓"}
            </button>
          )}
          {!node.locked && (
            <>
              <button
                type="button"
                className={`block-act-btn${node.disabled ? " active" : ""}`}
                title={node.disabled ? "启用此积木 (Ctrl+/)" : "禁用此积木，跳过执行 (Ctrl+/)"}
                onClick={(e) => {
                  e.stopPropagation();
                  set((n) => ({ ...n, disabled: !n.disabled }));
                }}
              >
                {node.disabled ? "启" : "禁"}
              </button>
              <button
                type="button"
                className="block-act-btn"
                disabled={index === 0}
                title="上移 (Alt+↑)"
                onClick={(e) => {
                  e.stopPropagation();
                  onMoveStep(slotPath, index, -1);
                }}
              >
                ↑
              </button>
              <button
                type="button"
                className="block-act-btn"
                disabled={index >= total - 1}
                title="下移 (Alt+↓)"
                onClick={(e) => {
                  e.stopPropagation();
                  onMoveStep(slotPath, index, 1);
                }}
              >
                ↓
              </button>
              <button
                type="button"
                className="block-act-btn"
                title="复制积木"
                onClick={(e) => {
                  e.stopPropagation();
                  onDuplicate(node.id);
                }}
              >
                +
              </button>
              <button
                type="button"
                className="block-act-btn danger"
                title="删除积木"
                onClick={(e) => {
                  // 阻止冒泡：否则父卡片 onClick 会把已删除的积木重新设为选中
                  e.stopPropagation();
                  onRemove(node.id);
                }}
              >
                ×
              </button>
            </>
          )}
        </div>
      </div>

      {!collapsed &&
        (node.type === "repeat" || node.type === "for_range" || node.type === "while_cond") && (
        <div className="block-children">
          <BlockList
            nodes={node.body}
            slotPath={childSteps("body")}
            ctx={ctx}
            varNames={varNames}
            funcNames={funcNames}
            uiMode={uiMode}
            collapseSignal={collapseSignal}
            activeBlockId={activeBlockId}
            selectedBlockId={selectedBlockId}
            blockIdToAddr={blockIdToAddr}
            breakpoints={breakpoints}
            onSelectBlock={onSelectBlock}
            onHoverBlock={onHoverBlock}
            onToggleBlockBreakpoint={onToggleBlockBreakpoint}
            onUpdate={onUpdate}
            onRemove={onRemove}
            onDuplicate={onDuplicate}
            onMoveStep={onMoveStep}
            onDropPayload={onDropPayload}
            onStartTouchDrag={onStartTouchDrag}
            recentlyAddedId={recentlyAddedId}
            highlightedBlockIds={highlightedBlockIds}
            emptyHint="拖入或移动循环体内的积木"
          />
        </div>
      )}

      {!collapsed && node.type === "if_else" && (
        <>
          <div className="block-children">
            <BlockList
              nodes={node.thenBody}
              slotPath={childSteps("thenBody")}
              ctx={ctx}
              varNames={varNames}
              funcNames={funcNames}
              uiMode={uiMode}
              collapseSignal={collapseSignal}
              activeBlockId={activeBlockId}
              selectedBlockId={selectedBlockId}
              blockIdToAddr={blockIdToAddr}
              breakpoints={breakpoints}
              onSelectBlock={onSelectBlock}
              onHoverBlock={onHoverBlock}
              onToggleBlockBreakpoint={onToggleBlockBreakpoint}
              onUpdate={onUpdate}
              onRemove={onRemove}
              onDuplicate={onDuplicate}
              onMoveStep={onMoveStep}
              onDropPayload={onDropPayload}
              onStartTouchDrag={onStartTouchDrag}
              recentlyAddedId={recentlyAddedId}
              highlightedBlockIds={highlightedBlockIds}
              emptyHint="条件成立时执行"
            />
          </div>
          <div className="block-branch-divider">否则</div>
          <div className="block-children">
            <BlockList
              nodes={node.elseBody}
              slotPath={childSteps("elseBody")}
              ctx={ctx}
              varNames={varNames}
              funcNames={funcNames}
              uiMode={uiMode}
              collapseSignal={collapseSignal}
              activeBlockId={activeBlockId}
              selectedBlockId={selectedBlockId}
              blockIdToAddr={blockIdToAddr}
              breakpoints={breakpoints}
              onSelectBlock={onSelectBlock}
              onHoverBlock={onHoverBlock}
              onToggleBlockBreakpoint={onToggleBlockBreakpoint}
              onUpdate={onUpdate}
              onRemove={onRemove}
              onDuplicate={onDuplicate}
              onMoveStep={onMoveStep}
              onDropPayload={onDropPayload}
              onStartTouchDrag={onStartTouchDrag}
              recentlyAddedId={recentlyAddedId}
              highlightedBlockIds={highlightedBlockIds}
              emptyHint="条件不成立时执行（可空）"
            />
          </div>
        </>
      )}
    </div>
  );
}

export default function BlockList({
  nodes,
  slotPath,
  ctx,
  varNames,
  funcNames,
  uiMode = "pro",
  collapseSignal,
  activeBlockId,
  selectedBlockId,
  highlightedBlockIds,
  blockIdToAddr,
  breakpoints,
  onSelectBlock,
  onHoverBlock,
  onToggleBlockBreakpoint,
  onUpdate,
  onRemove,
  onDuplicate,
  onMoveStep,
  onDropPayload,
  onStartTouchDrag,
  recentlyAddedId,
  emptyHint = "拖拽左侧积木到此处，或点击积木快捷添加",
}: BlockListProps) {
  return (
    <div className="block-list">
      {nodes.length === 0 ? (
        <DropZone
          slotPath={slotPath}
          index={0}
          onDropPayload={onDropPayload}
          large
          label={emptyHint}
        />
      ) : (
        <>
          <DropZone slotPath={slotPath} index={0} onDropPayload={onDropPayload} />
          {nodes.map((node, idx) => (
            <div key={node.id} className="block-item-wrap">
              <BlockCard
                node={node}
                index={idx}
                total={nodes.length}
                slotPath={slotPath}
                ctx={ctx}
                varNames={varNames}
                funcNames={funcNames}
                uiMode={uiMode}
                collapseSignal={collapseSignal}
                activeBlockId={activeBlockId}
                selectedBlockId={selectedBlockId}
                blockIdToAddr={blockIdToAddr}
                breakpoints={breakpoints}
                onSelectBlock={onSelectBlock}
                onHoverBlock={onHoverBlock}
                onToggleBlockBreakpoint={onToggleBlockBreakpoint}
                onUpdate={onUpdate}
                onRemove={onRemove}
                onDuplicate={onDuplicate}
                onMoveStep={onMoveStep}
                onDropPayload={onDropPayload}
                onStartTouchDrag={onStartTouchDrag}
                recentlyAddedId={recentlyAddedId}
                highlightedBlockIds={highlightedBlockIds}
              />
              <DropZone slotPath={slotPath} index={idx + 1} onDropPayload={onDropPayload} />
            </div>
          ))}
        </>
      )}
    </div>
  );
}
