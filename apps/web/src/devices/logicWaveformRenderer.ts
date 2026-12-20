import type { BoardPinMap } from "../board/pinMap";
import type { LogicCaptureBuffer } from "./logicCapture";

export interface WaveformChannelSpec {
  id: string;
  pinId: number;
  byteIdx: number;
  bit: number;
  color: string;
}

export const WAVEFORM_GUTTER_W = 128;
export const WAVEFORM_RULER_H = 22;

export function fmtDuration(cycles: number, clockHz: number, cyclesPerMachine: number): string {
  if (clockHz <= 0) return `${cycles} cyc`;
  const us = (cycles * cyclesPerMachine * 1_000_000) / clockHz;
  if (Math.abs(us) >= 1000) return `${(us / 1000).toFixed(2)} ms`;
  return `${us.toFixed(1)} μs`;
}

export function fmtFreq(deltaCycles: number, clockHz: number, cyclesPerMachine: number): string {
  if (deltaCycles <= 0 || clockHz <= 0) return "—";
  const sec = (deltaCycles * cyclesPerMachine) / clockHz;
  const hz = 1 / sec;
  if (hz >= 1000) return `${(hz / 1000).toFixed(2)} kHz`;
  return `${hz.toFixed(1)} Hz`;
}

export interface RenderLogicWaveformParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  capture: LogicCaptureBuffer;
  channels: readonly WaveformChannelSpec[];
  startCycle: number;
  endCycle: number;
  clockHz: number;
  cyclesPerMachine: number;
  pinMap: BoardPinMap;
  trigPinId: string;
  cursorA: number | null;
  cursorB: number | null;
  hoverX: number | null;
}

/** 渲染多通道数字波形、时间标尺、触发标注、A/B 双游标与悬停参考线 */
export function renderLogicWaveform({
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
}: RenderLogicWaveformParams): void {
  const GUTTER_W = WAVEFORM_GUTTER_W;
  const RULER_H = WAVEFORM_RULER_H;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "#090c11";
  ctx.fillRect(0, 0, w, h);

  const waveW = Math.max(40, w - GUTTER_W);
  const waveH = Math.max(40, h - RULER_H);

  ctx.fillStyle = "#11161f";
  ctx.fillRect(0, 0, GUTTER_W, h);
  ctx.strokeStyle = "#243041";
  ctx.beginPath();
  ctx.moveTo(GUTTER_W + 0.5, 0);
  ctx.lineTo(GUTTER_W + 0.5, h);
  ctx.moveTo(GUTTER_W, RULER_H + 0.5);
  ctx.lineTo(w, RULER_H + 0.5);
  ctx.stroke();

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

    ctx.strokeStyle = "#1c2330";
    ctx.beginPath();
    ctx.moveTo(0, top + rowH + 0.5);
    ctx.lineTo(w, top + rowH + 0.5);
    ctx.stroke();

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

    const curBit = capture.samplePinAt(ch.pinId, endCycle);
    ctx.fillStyle = curBit ? "#4ade80" : "#64748b";
    ctx.font = "bold 10px ui-monospace, monospace";
    ctx.fillText(String(curBit), channels.length > 1 ? GUTTER_W - 28 : GUTTER_W - 16, midY);
    if (channels.length > 1) {
      ctx.fillStyle = "#475569";
      ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText("×", GUTTER_W - 14, midY);
    }

    const samples = capture.getPortSamples(ch.byteIdx);
    const mask = 1 << ch.bit;
    const level = capture.samplePinAt(ch.pinId, startCycle);

    ctx.strokeStyle = ch.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let curY = level ? hiY : loY;
    ctx.moveTo(GUTTER_W, curY);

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
}
