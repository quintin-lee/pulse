import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { McuProfileInfo } from "../backend/index";
import { extractBoardPinMap } from "../board/pinMap";
import { parsePin, type BoardConfig } from "../board/schema";
import type { LogicCaptureBuffer } from "../devices/logicCapture";
import DarkSelect from "./DarkSelect";
import { IconClose } from "./Icons";

interface ChannelSpec {
  id: string; // e.g. "P1.0" / "PA0" / "GPIO18"
  pinId: number;
  byteIdx: number;
  bit: number;
  color: string;
}

const CHANNEL_PALETTE = [
  "#60a5fa",
  "#34d399",
  "#fbbf24",
  "#f87171",
  "#a78bfa",
  "#2dd4bf",
  "#fb923c",
  "#f472b6",
];

const FALLBACK_PINS_MCS51 = ["P1.0", "P1.1", "P1.2", "P1.3", "P3.1", "P3.2"] as const;
const FALLBACK_PINS_ARM = ["PA0", "PA1", "PA2", "PA3", "PA9", "PA10"] as const;
const FALLBACK_PINS_ESP = ["GPIO2", "GPIO4", "GPIO5", "GPIO6", "GPIO7", "GPIO8"] as const;

const GUTTER_W = 128;
const RULER_H = 22;

function parsePinSafe(id: string): { pinId: number; byteIdx: number; bit: number } | null {
  try {
    const p = parsePin(id);
    return { pinId: p.pinId, byteIdx: p.pinId >> 3, bit: p.pinId & 7 };
  } catch {
    return null;
  }
}

function buildPinGroups(
  mcuProfile: McuProfileInfo | null,
): Array<{ label: string; pins: Array<{ id: string; shortLabel: string }> }> {
  const arch = mcuProfile?.arch ?? "mcs51";
  if (arch === "arm-cm") {
    const portCount = Math.min(9, Math.max(1, mcuProfile?.portCount ?? 3));
    return Array.from({ length: portCount }, (_, p) => {
      const prefix = `P${String.fromCharCode(65 + p)}`;
      return {
        label: prefix,
        pins: Array.from({ length: 16 }, (_, b) => ({
          id: `${prefix}${b}`,
          shortLabel: `${b}`,
        })),
      };
    });
  }
  if (arch === "riscv32" || arch === "xtensa") {
    const pinCount = Math.min(48, Math.max(8, mcuProfile?.pinCount ?? 22));
    const groups: Array<{ label: string; pins: Array<{ id: string; shortLabel: string }> }> = [];
    for (let start = 0; start < pinCount; start += 8) {
      const end = Math.min(pinCount, start + 8);
      groups.push({
        label: `G${start}`,
        pins: Array.from({ length: end - start }, (_, i) => {
          const n = start + i;
          return { id: `GPIO${n}`, shortLabel: `${n}` };
        }),
      });
    }
    return groups;
  }
  const portCount = Math.min(4, Math.max(1, mcuProfile?.portCount ?? 4));
  return Array.from({ length: portCount }, (_, p) => ({
    label: `P${p}`,
    pins: Array.from({ length: 8 }, (_, b) => ({
      id: `P${p}.${b}`,
      shortLabel: `.${b}`,
    })),
  }));
}

function fallbackPinsForArch(arch: string | undefined): readonly string[] {
  if (arch === "arm-cm") return FALLBACK_PINS_ARM;
  if (arch === "riscv32" || arch === "xtensa") return FALLBACK_PINS_ESP;
  return FALLBACK_PINS_MCS51;
}

function seedDefaultChannels(
  boardConfig: BoardConfig | null,
  mcuProfile: McuProfileInfo | null,
): ChannelSpec[] {
  const pinMap = extractBoardPinMap(boardConfig);
  const arch = mcuProfile?.arch ?? "mcs51";
  const picked: string[] = [];

  for (const dev of pinMap.devices) {
    if (dev.deviceType === "logic-analyzer") continue;
    for (const pin of dev.pins) {
      const parsed = parsePinSafe(pin);
      if (!parsed) continue;
      if (arch === "mcs51" && !/^P[0-3]\.[0-7]$/.test(pin)) continue;
      if (arch === "arm-cm" && !/^P[A-I]\d+$/.test(pin)) continue;
      if ((arch === "riscv32" || arch === "xtensa") && !/^GPIO\d+$/.test(pin)) continue;
      if (!picked.includes(pin)) picked.push(pin);
      if (picked.length >= 6) break;
    }
    if (picked.length >= 6) break;
  }

  for (const fallback of fallbackPinsForArch(arch)) {
    if (picked.length >= 6) break;
    if (!picked.includes(fallback)) picked.push(fallback);
  }

  return picked
    .map((id, idx) => {
      const parsed = parsePinSafe(id);
      if (!parsed) return null;
      return {
        id,
        pinId: parsed.pinId,
        byteIdx: parsed.byteIdx,
        bit: parsed.bit,
        color: CHANNEL_PALETTE[idx % CHANNEL_PALETTE.length],
      };
    })
    .filter((c): c is ChannelSpec => c !== null);
}

function fmtDuration(cycles: number, clockHz: number, cyclesPerMachine: number): string {
  if (clockHz <= 0) return `${cycles} cyc`;
  const us = (cycles * cyclesPerMachine * 1_000_000) / clockHz;
  if (Math.abs(us) >= 1000) return `${(us / 1000).toFixed(2)} ms`;
  return `${us.toFixed(1)} μs`;
}

function fmtFreq(deltaCycles: number, clockHz: number, cyclesPerMachine: number): string {
  if (deltaCycles <= 0 || clockHz <= 0) return "—";
  const sec = (deltaCycles * cyclesPerMachine) / clockHz;
  const hz = 1 / sec;
  if (hz >= 1000) return `${(hz / 1000).toFixed(2)} kHz`;
  return `${hz.toFixed(1)} Hz`;
}

interface Props {
  capture: LogicCaptureBuffer;
  revision: number;
  clockHz: number;
  cyclesPerMachine: number;
  boardConfig: BoardConfig | null;
  mcuProfile: McuProfileInfo | null;
}

export default function LogicAnalyzerDrawer({
  capture,
  revision,
  clockHz,
  cyclesPerMachine,
  boardConfig,
  mcuProfile,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const pinGroups = useMemo(() => buildPinGroups(mcuProfile), [mcuProfile]);
  const allCandidatePins = useMemo(
    () => pinGroups.flatMap((g) => g.pins.map((p) => p.id)),
    [pinGroups],
  );

  const [channels, setChannels] = useState<ChannelSpec[]>(() =>
    seedDefaultChannels(boardConfig, mcuProfile),
  );
  const [windowCycles, setWindowCycles] = useState(12_000);
  const [viewEndOffset, setViewEndOffset] = useState(0); // 0 = 紧跟 latestCycle；>0 表示左移回看历史
  const [pickerOpen, setPickerOpen] = useState(false);

  const [trigPinId, setTrigPinId] = useState<string>(() => fallbackPinsForArch(mcuProfile?.arch)[0] ?? "P1.0");
  const [trigEdge, setTrigEdge] = useState<"rising" | "falling">("falling");

  const [cursorMode, setCursorMode] = useState<"A" | "B">("A");
  const [cursorA, setCursorA] = useState<number | null>(null);
  const [cursorB, setCursorB] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [canvasSize, setCanvasSize] = useState({ w: 600, h: 160 });
  const [localTick, setLocalTick] = useState(0);

  const panRef = useRef<{ startX: number; startOffset: number; moved: boolean } | null>(null);

  const pinMap = useMemo(() => extractBoardPinMap(boardConfig), [boardConfig]);

  // 板卡或 MCU 变更时重置默认观测通道与触发引脚
  useEffect(() => {
    const seeded = seedDefaultChannels(boardConfig, mcuProfile);
    setChannels(seeded);
    if (seeded.length > 0) setTrigPinId(seeded[0].id);
    setViewEndOffset(0);
    setCursorA(null);
    setCursorB(null);
  }, [boardConfig, mcuProfile?.id]);

  // 容器尺寸自适应
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.max(240, Math.floor(rect.width));
      const h = Math.max(100, Math.floor(rect.height));
      setCanvasSize((cur) => (cur.w === w && cur.h === h ? cur : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const toggleChannel = (id: string) => {
    setChannels((prev) => {
      if (prev.some((c) => c.id === id)) {
        return prev.filter((c) => c.id !== id);
      }
      const parsed = parsePinSafe(id);
      if (!parsed) return prev;
      return [
        ...prev,
        {
          id,
          pinId: parsed.pinId,
          byteIdx: parsed.byteIdx,
          bit: parsed.bit,
          color: CHANNEL_PALETTE[prev.length % CHANNEL_PALETTE.length],
        },
      ];
    });
  };

  const endCycle = Math.max(windowCycles, capture.latestCycle - viewEndOffset);
  const startCycle = Math.max(0, endCycle - windowCycles);

  // 绘制多通道波形
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { w, h } = canvasSize;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 背景
    ctx.fillStyle = "#090c11";
    ctx.fillRect(0, 0, w, h);

    const waveW = Math.max(40, w - GUTTER_W);
    const waveH = Math.max(40, h - RULER_H);

    // 左侧通道区背景
    ctx.fillStyle = "#11161f";
    ctx.fillRect(0, 0, GUTTER_W, h);
    ctx.strokeStyle = "#243041";
    ctx.beginPath();
    ctx.moveTo(GUTTER_W + 0.5, 0);
    ctx.lineTo(GUTTER_W + 0.5, h);
    ctx.moveTo(GUTTER_W, RULER_H + 0.5);
    ctx.lineTo(w, RULER_H + 0.5);
    ctx.stroke();

    // 时间标尺网格（5等分）
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    const span = Math.max(1, endCycle - startCycle);
    const ticks = 5;
    for (let i = 0; i <= ticks; i++) {
      const gx = GUTTER_W + (waveW * i) / ticks;
      const cyc = startCycle + Math.round((span * i) / ticks);
      ctx.strokeStyle = "#1c2330";
      ctx.beginPath();
      ctx.moveTo(Math.round(gx) + 0.5, RULER_H);
      ctx.lineTo(Math.round(gx) + 0.5, h);
      ctx.stroke();

      ctx.fillStyle = "#64748b";
      const label = fmtDuration(cyc, clockHz, cyclesPerMachine);
      const tx = i === ticks ? Math.min(w - 50, gx - 24) : gx + 3;
      ctx.fillText(label, tx, RULER_H / 2);
    }

    if (channels.length === 0) {
      ctx.fillStyle = "#64748b";
      ctx.font = "12px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText("请点击上方“+ 通道”添加待观测引脚", GUTTER_W + 16, h / 2);
      return;
    }

    const rowH = Math.max(20, waveH / channels.length);

    channels.forEach((ch, idx) => {
      const top = RULER_H + idx * rowH;
      const midY = top + rowH / 2;
      const hiY = top + Math.max(4, rowH * 0.22);
      const loY = top + rowH - Math.max(4, rowH * 0.22);

      // 通道分割线
      ctx.strokeStyle = "#1c2330";
      ctx.beginPath();
      ctx.moveTo(0, top + rowH + 0.5);
      ctx.lineTo(w, top + rowH + 0.5);
      ctx.stroke();

      // 左侧通道标签（当前触发源显示琥珀色指示点）
      const isTrigPin = ch.id === trigPinId;
      ctx.fillStyle = ch.color;
      ctx.font = "bold 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(isTrigPin ? `${ch.id} ⚡` : ch.id, 8, midY - (rowH >= 28 ? 5 : 0));

      const atts = pinMap.byPin.get(ch.id);
      if (rowH >= 28 && atts && atts.length > 0) {
        ctx.fillStyle = "#94a3b8";
        ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
        ctx.fillText(`${atts[0].shortTag}:${atts[0].role}`, 8, midY + 7);
      }

      // 当前右侧末端电平与移除按钮 ×
      const curBit = capture.samplePinAt(ch.pinId, endCycle);
      ctx.fillStyle = curBit ? "#4ade80" : "#64748b";
      ctx.font = "bold 10px ui-monospace, monospace";
      ctx.fillText(String(curBit), channels.length > 1 ? GUTTER_W - 28 : GUTTER_W - 16, midY);
      if (channels.length > 1) {
        ctx.fillStyle = "#475569";
        ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
        ctx.fillText("×", GUTTER_W - 14, midY);
      }

      // 波形轨迹
      const samples = capture.getPortSamples(ch.byteIdx);
      const mask = 1 << ch.bit;
      let level = capture.samplePinAt(ch.pinId, startCycle);

      ctx.strokeStyle = ch.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let curY = level ? hiY : loY;
      ctx.moveTo(GUTTER_W, curY);

      // 找到窗口内第一个边沿
      let lo = 0;
      let hi = samples.length - 1;
      let startIdx = samples.length;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].cycle > startCycle) {
          startIdx = mid;
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }

      for (let i = startIdx; i < samples.length; i++) {
        const s = samples[i];
        if (s.cycle > endCycle) break;
        const x = GUTTER_W + ((s.cycle - startCycle) / span) * waveW;
        const nextBit = (s.value & mask) !== 0 ? 1 : 0;
        const nextY = nextBit ? hiY : loY;
        ctx.lineTo(x, curY);
        if (nextY !== curY) {
          ctx.lineTo(x, nextY);
          curY = nextY;
        }
      }
      ctx.lineTo(w, curY);
      ctx.stroke();
      ctx.lineWidth = 1;
    });

    // 触发位置标注
    if (
      capture.triggerCycle !== null &&
      capture.triggerCycle >= startCycle &&
      capture.triggerCycle <= endCycle
    ) {
      const tx = GUTTER_W + ((capture.triggerCycle - startCycle) / span) * waveW;
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "#f59e0b";
      ctx.beginPath();
      ctx.moveTo(tx, RULER_H);
      ctx.lineTo(tx, h);
      ctx.stroke();
      ctx.restore();
    }

    // 测量游标 A/B 及区间阴影
    const cycleToX = (cyc: number) => GUTTER_W + ((cyc - startCycle) / span) * waveW;
    if (cursorA !== null && cursorB !== null) {
      const xa = Math.max(GUTTER_W, Math.min(w, cycleToX(cursorA)));
      const xb = Math.max(GUTTER_W, Math.min(w, cycleToX(cursorB)));
      const left = Math.min(xa, xb);
      const width = Math.abs(xb - xa);
      if (width > 1) {
        ctx.fillStyle = "rgba(56, 189, 248, 0.08)";
        ctx.fillRect(left, RULER_H, width, waveH);
      }
    }

    const drawCursor = (cyc: number | null, color: string, label: string) => {
      if (cyc === null || cyc < startCycle || cyc > endCycle) return;
      const x = cycleToX(cyc);
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, h);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillRect(x - 7, 2, 14, 14);
      ctx.fillStyle = "#090c11";
      ctx.font = "bold 10px ui-monospace, monospace";
      ctx.fillText(label, x - 4, 9);
    };

    drawCursor(cursorA, "#38bdf8", "A");
    drawCursor(cursorB, "#fbbf24", "B");

    // 悬停十字参考线与时间戳读数
    if (hoverX !== null && hoverX >= GUTTER_W && hoverX <= w) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.beginPath();
      ctx.moveTo(hoverX + 0.5, RULER_H);
      ctx.lineTo(hoverX + 0.5, h);
      ctx.stroke();

      const hoverCyc = Math.round(startCycle + ((hoverX - GUTTER_W) / waveW) * span);
      const hoverLabel = fmtDuration(hoverCyc, clockHz, cyclesPerMachine);
      ctx.font = "10px ui-monospace, monospace";
      const tw = ctx.measureText(hoverLabel).width + 8;
      const bx = Math.min(w - tw - 2, Math.max(GUTTER_W + 2, hoverX + 4));
      ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
      ctx.fillRect(bx, 3, tw, 15);
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(hoverLabel, bx + 4, RULER_H / 2);
    }
  }, [
    capture,
    revision,
    localTick,
    channels,
    canvasSize,
    startCycle,
    endCycle,
    clockHz,
    cyclesPerMachine,
    pinMap,
    trigPinId,
    cursorA,
    cursorB,
    hoverX,
  ]);

  const deltaCycles =
    cursorA !== null && cursorB !== null ? Math.abs(cursorB - cursorA) : null;

  const statusTag = capture.triggerArmed
    ? { label: `待触发 ${trigPinId}`, color: "#fbbf24", bg: "rgba(245,158,11,0.16)" }
    : capture.frozen
    ? {
        label: capture.triggerCycle !== null ? "已触发冻结" : "已冻结",
        color: "#f87171",
        bg: "rgba(239,68,68,0.16)",
      }
    : { label: "采集中", color: "#4ade80", bg: "rgba(34,197,94,0.16)" };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minHeight: 0, height: "100%", position: "relative" }}>
      {/* 控制栏 */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 11 }}>
        <span
          style={{
            padding: "2px 6px",
            borderRadius: 4,
            fontWeight: 600,
            color: statusTag.color,
            background: statusTag.bg,
          }}
        >
          {statusTag.label}
        </span>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            if (capture.frozen) {
              capture.resume();
              setViewEndOffset(0);
            } else {
              capture.freeze();
            }
            setLocalTick((t) => t + 1);
          }}
        >
          {capture.frozen ? "恢复采集" : "冻结波形"}
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            capture.clear();
            setViewEndOffset(0);
            setCursorA(null);
            setCursorB(null);
            setLocalTick((t) => t + 1);
          }}
        >
          清空
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setPickerOpen((v) => !v)}
        >
          + 通道 ({channels.length})
        </button>

        <span style={{ color: "var(--border-strong)" }}>|</span>

        <DarkSelect
          compact
          width={84}
          value={allCandidatePins.includes(trigPinId) ? trigPinId : (allCandidatePins[0] ?? trigPinId)}
          onChange={setTrigPinId}
          options={allCandidatePins.map((id) => ({ value: id, label: id }))}
        />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setTrigEdge((e) => (e === "falling" ? "rising" : "falling"))}
          title="切换触发边沿"
        >
          {trigEdge === "falling" ? "↓ 下降沿" : "↑ 上升沿"}
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            const parsed = parsePinSafe(trigPinId);
            if (parsed) {
              capture.armTriggerPin(parsed.pinId, trigEdge);
              setViewEndOffset(0);
              setLocalTick((t) => t + 1);
            }
          }}
        >
          单次触发
        </button>

        <span style={{ color: "var(--border-strong)" }}>|</span>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setWindowCycles((w) => Math.max(200, Math.round(w / 1.5)))}
          title="放大时间轴"
        >
          +
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setWindowCycles((w) => Math.min(500_000, Math.round(w * 1.5)))}
          title="缩小时间轴"
        >
          −
        </button>
        <span style={{ fontFamily: "var(--font-mono)", color: "var(--text-secondary)" }}>
          窗口 {fmtDuration(windowCycles, clockHz, cyclesPerMachine)}
        </span>

        <span style={{ flex: 1 }} />

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setCursorMode("A")}
          style={{
            background: cursorMode === "A" ? "rgba(56,189,248,0.22)" : "var(--bg-elevated)",
            color: cursorMode === "A" ? "#38bdf8" : "var(--text-secondary)",
            border: `1px solid ${cursorMode === "A" ? "#38bdf8" : "var(--border-subtle)"}`,
          }}
        >
          游标 A
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setCursorMode("B")}
          style={{
            background: cursorMode === "B" ? "rgba(251,191,36,0.22)" : "var(--bg-elevated)",
            color: cursorMode === "B" ? "#fbbf24" : "var(--text-secondary)",
            border: `1px solid ${cursorMode === "B" ? "#fbbf24" : "var(--border-subtle)"}`,
          }}
        >
          游标 B
        </button>
        {deltaCycles !== null && (
          <span style={{ fontFamily: "var(--font-mono)", color: "#38bdf8" }}>
            Δt={fmtDuration(deltaCycles, clockHz, cyclesPerMachine)} · {fmtFreq(deltaCycles, clockHz, cyclesPerMachine)}
          </span>
        )}
      </div>

      {/* 通道选择器浮层 */}
      {pickerOpen && (
        <div
          style={{
            position: "absolute",
            top: 30,
            left: 0,
            zIndex: 40,
            width: 420,
            maxHeight: 220,
            overflowY: "auto",
            padding: 10,
            borderRadius: 8,
            background: "var(--bg-panel)",
            border: "1px solid var(--border-strong)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.6)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 12 }}>选择跨端口观测引脚</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPickerOpen(false)}>
              <IconClose size={11} />
            </button>
          </div>
          {pinGroups.map((group) => (
            <div key={group.label} style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
              <span style={{ width: 28, fontSize: 11, fontWeight: 600, color: "var(--cyan)" }}>{group.label}</span>
              {group.pins.map(({ id, shortLabel }) => {
                const checked = channels.some((c) => c.id === id);
                const att = pinMap.byPin.get(id)?.[0];
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggleChannel(id)}
                    title={att ? `${att.deviceId}: ${att.role}` : id}
                    style={{
                      padding: "2px 6px",
                      borderRadius: 4,
                      fontSize: 10,
                      fontFamily: "var(--font-mono)",
                      cursor: "pointer",
                      border: `1px solid ${checked ? "var(--accent)" : "var(--border-subtle)"}`,
                      background: checked ? "rgba(59,130,246,0.22)" : "var(--bg-elevated)",
                      color: checked ? "#93c5fd" : "var(--text-secondary)",
                    }}
                  >
                    {shortLabel}
                    {att ? `(${att.shortTag})` : ""}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* 高清波形画布 */}
      <div
        ref={containerRef}
        style={{
          flex: 1,
          minHeight: 80,
          borderRadius: 6,
          border: "1px solid var(--border-strong)",
          overflow: "hidden",
          cursor: "crosshair",
        }}
      >
        <canvas
          ref={canvasRef}
          onWheel={(e) => {
            e.preventDefault();
            const factor = e.deltaY > 0 ? 1.25 : 0.8;
            setWindowCycles((w) => Math.max(200, Math.min(500_000, Math.round(w * factor))));
          }}
          onPointerDown={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - rect.left;
            if (px < GUTTER_W) {
              const idx = Math.floor(
                (e.clientY - rect.top - RULER_H) /
                  Math.max(20, (canvasSize.h - RULER_H) / Math.max(1, channels.length)),
              );
              if (idx >= 0 && idx < channels.length) {
                if (channels.length > 1 && px >= GUTTER_W - 22) {
                  toggleChannel(channels[idx].id);
                } else {
                  setTrigPinId(channels[idx].id);
                }
              }
              return;
            }
            panRef.current = { startX: px, startOffset: viewEndOffset, moved: false };
          }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - rect.left;
            setHoverX(px);
            if (panRef.current) {
              const dx = px - panRef.current.startX;
              if (Math.abs(dx) > 4) {
                panRef.current.moved = true;
                const waveW = Math.max(40, canvasSize.w - GUTTER_W);
                const dCyc = Math.round((dx / waveW) * windowCycles);
                setViewEndOffset(Math.max(0, panRef.current.startOffset + dCyc));
              }
            }
          }}
          onPointerLeave={() => {
            setHoverX(null);
            panRef.current = null;
          }}
          onPointerUp={(e) => {
            const pan = panRef.current;
            panRef.current = null;
            if (!pan || pan.moved) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - rect.left;
            if (px < GUTTER_W) return;
            const waveW = Math.max(40, canvasSize.w - GUTTER_W);
            const cyc = Math.round(
              startCycle + ((px - GUTTER_W) / waveW) * Math.max(1, endCycle - startCycle),
            );
            if (e.shiftKey || cursorMode === "B") setCursorB(cyc);
            else setCursorA(cyc);
          }}
        />
      </div>
    </div>
  );
}
