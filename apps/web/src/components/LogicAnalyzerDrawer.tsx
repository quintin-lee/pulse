import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { McuProfileInfo } from "../backend/index";
import { buildPinGroups, fallbackPinsForArch } from "../board/pinCatalog";
import { extractBoardPinMap } from "../board/pinMap";
import { parsePin, type BoardConfig } from "../board/schema";
import type { LogicCaptureBuffer } from "../devices/logicCapture";
import {
  decodeI2cFrames,
  decodeSpiFrames,
  decodeUartFrames,
  exportLogicVcd,
  type DecodedProtocolItem,
} from "../devices/logicProtocolDecoder";
import {
  WAVEFORM_GUTTER_W as GUTTER_W,
  WAVEFORM_RULER_H as RULER_H,
  fmtDuration,
  fmtFreq,
  renderLogicWaveform,
  type WaveformChannelSpec as ChannelSpec,
} from "../devices/logicWaveformRenderer";
import DarkSelect from "./DarkSelect";
import { IconClose } from "./Icons";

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

function parsePinSafe(id: string): { pinId: number; byteIdx: number; bit: number } | null {
  try {
    const p = parsePin(id);
    return { pinId: p.pinId, byteIdx: p.pinId >> 3, bit: p.pinId & 7 };
  } catch {
    return null;
  }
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

interface Props {
  capture: LogicCaptureBuffer;
  revision: number;
  clockHz: number;
  cyclesPerMachine: number;
  boardConfig: BoardConfig | null;
  mcuProfile: McuProfileInfo | null;
  onTriggerPause?: () => void;
}

export default function LogicAnalyzerDrawer({
  capture,
  revision,
  clockHz,
  cyclesPerMachine,
  boardConfig,
  mcuProfile,
  onTriggerPause,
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
  const [protoMode, setProtoMode] = useState<"none" | "uart" | "i2c" | "spi">("none");
  const [uartBaud, setUartBaud] = useState(115200);
  const [protoFilter, setProtoFilter] = useState("");
  const [stopOnTrigger, setStopOnTrigger] = useState(true);
  const prevTriggerCycleRef = useRef<number | null>(capture.triggerCycle);

  useEffect(() => {
    const prev = prevTriggerCycleRef.current;
    const cur = capture.triggerCycle;
    prevTriggerCycleRef.current = cur;
    if (stopOnTrigger && prev === null && cur !== null) {
      onTriggerPause?.();
    }
  }, [revision, localTick, capture.triggerCycle, stopOnTrigger, onTriggerPause]);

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
  const decodeBucket = Math.floor(revision / 6);

  const decodedItems = useMemo<DecodedProtocolItem[]>(() => {
    if (protoMode === "none" || channels.length === 0) return [];
    const dEnd = Math.max(windowCycles, capture.latestCycle - viewEndOffset);
    const dStart = Math.max(0, dEnd - windowCycles);
    if (protoMode === "uart") {
      return decodeUartFrames(
        capture,
        channels[0].pinId,
        uartBaud,
        clockHz,
        cyclesPerMachine,
        dStart,
        dEnd,
      );
    }
    if (protoMode === "i2c" && channels.length >= 2) {
      return decodeI2cFrames(capture, channels[0].pinId, channels[1].pinId, dStart, dEnd);
    }
    if (protoMode === "spi" && channels.length >= 2) {
      const csPin = channels.length >= 3 ? channels[2].pinId : null;
      return decodeSpiFrames(capture, channels[0].pinId, channels[1].pinId, csPin, dStart, dEnd);
    }
    return [];
  }, [protoMode, channels, uartBaud, clockHz, cyclesPerMachine, viewEndOffset, windowCycles, decodeBucket, localTick, capture]);

  const handleExportVcd = () => {
    const vcd = exportLogicVcd(capture, channels, clockHz, cyclesPerMachine);
    const blob = new Blob([vcd], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pulse-logic-${Date.now()}.vcd`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // 绘制多通道波形
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { w, h } = canvasSize;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderLogicWaveform({
      ctx,
      width: w,
      height: h,
      capture,
      channels,
      startCycle,
      endCycle,
      clockHz,
      cyclesPerMachine,
      pinMap,
      trigPinId,
      cursorA,
      cursorB,
      hoverX,
    });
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

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            color: "var(--text-secondary)",
            cursor: "pointer",
            userSelect: "none",
          }}
          title="单次触发命中后自动暂停仿真"
        >
          <input
            type="checkbox"
            checked={stopOnTrigger}
            onChange={(e) => setStopOnTrigger((e.target as HTMLInputElement).checked)}
          />
          <span>触发暂停</span>
        </label>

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

        <span style={{ color: "var(--border-strong)" }}>|</span>

        <DarkSelect
          value={protoMode}
          onChange={(v) => setProtoMode(v as "none" | "uart" | "i2c" | "spi")}
          width={92}
          options={[
            { value: "none", label: "解码: 关" },
            { value: "uart", label: "UART (Ch0)" },
            { value: "i2c", label: "I2C (0:SCL 1:SDA)" },
            { value: "spi", label: "SPI (0:SCK 1:MOSI)" },
          ]}
        />
        {protoMode === "uart" && (
          <DarkSelect
            value={String(uartBaud)}
            onChange={(v) => setUartBaud(Number(v))}
            width={78}
            options={[
              { value: "9600", label: "9600" },
              { value: "19200", label: "19200" },
              { value: "57600", label: "57600" },
              { value: "115200", label: "115200" },
            ]}
          />
        )}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={handleExportVcd}
          title="导出 IEEE 1364 VCD 文件（可用 GTKWave / PulseView 打开）"
        >
          导出 VCD
        </button>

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
      {protoMode !== "none" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 8px",
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-inset)",
            overflowX: "auto",
            fontSize: 11,
            fontFamily: "var(--font-mono)",
            flexShrink: 0,
          }}
        >
          <span style={{ color: "var(--text-muted)", flexShrink: 0 }}>
            {protoMode.toUpperCase()} ({decodedItems.length}):
          </span>
          <input
            type="text"
            value={protoFilter}
            onInput={(e) => setProtoFilter((e.target as HTMLInputElement).value)}
            placeholder="过滤帧 (如 0x15)"
            style={{
              width: 112,
              flexShrink: 0,
              padding: "1px 6px",
              borderRadius: 4,
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              color: "var(--text-primary)",
              fontSize: 10,
              fontFamily: "var(--font-mono)",
            }}
          />
          {(() => {
            const q = protoFilter.trim().toLowerCase();
            const filtered = q
              ? decodedItems.filter(
                  (it) =>
                    it.label.toLowerCase().includes(q) ||
                    it.detail.toLowerCase().includes(q),
                )
              : decodedItems;
            if (filtered.length === 0) {
              return (
                <span style={{ color: "var(--text-muted)" }}>
                  {decodedItems.length === 0
                    ? `当前时间窗口未检测到有效 ${protoMode.toUpperCase()} 帧`
                    : `无匹配 "${protoFilter}" 的帧`}
                </span>
              );
            }
            return filtered.map((item, idx) => (
              <button
                key={`${item.startCycle}-${idx}`}
                type="button"
                onClick={() => setCursorA(item.startCycle)}
                title={`${item.protocol} · ${item.detail} @ cycle ${item.startCycle}`}
                style={{
                  padding: "1px 6px",
                  borderRadius: 4,
                  border: `1px solid ${item.ok ? "#38bdf8" : "#f87171"}`,
                  background: item.ok ? "rgba(56,189,248,0.14)" : "rgba(248,113,113,0.16)",
                  color: item.ok ? "#e2e8f0" : "#fca5a5",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  fontSize: 10,
                }}
              >
                {item.label}
                {item.detail === "NACK" ? " NACK" : ""}
              </button>
            ));
          })()}
        </div>
      )}
    </div>
  );
}
