import { EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import type { VirtualDevice } from "./types";

interface EdgeSample {
  cycle: number; // 绝对机器周期
  value: number; // 8 位端口电平
}

export interface LogicAnalyzerConfig {
  id?: string;
  port: number; // 监测端口 0..3（如 P1 或 P3）
  x: number;
  y: number;
  width?: number;
  height?: number;
  windowCycles?: number; // 视口宽度对应的机器周期数（默认 10,000 ≈ 10.8ms @11.0592MHz）
}

const CHANNEL_COLORS = [
  "#60a5fa", "#34d399", "#fbbf24", "#f87171",
  "#a78bfa", "#2dd4bf", "#fb923c", "#f472b6",
];

export class LogicAnalyzerDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<LogicAnalyzerConfig>;
  private history: EdgeSample[] = [];
  private latestCycle = 0;

  public frozen = false;
  public windowCycles: number;
  public triggerChannel: number | null = null; // 0..7
  public triggerEdge: "rising" | "falling" = "falling";

  constructor(config: LogicAnalyzerConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? `la-p${config.port}`,
      width: config.width ?? 520,
      height: config.height ?? 192,
      windowCycles: config.windowCycles ?? 10_000,
    };
    this.id = this.cfg.id;
    this.windowCycles = this.cfg.windowCycles;
  }

  public reset() {
    this.history = [];
    this.latestCycle = 0;
    this.frozen = false;
  }

  /** 支持滚轮缩放时间轴（500 周期 .. 200,000 周期） */
  public zoom(factor: number) {
    this.windowCycles = Math.max(500, Math.min(200_000, Math.round(this.windowCycles * factor)));
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    if (this.frozen || frameCycles <= 0) return;

    const frameEnd = Number(snapshot.totalCycles);
    const frameStart = frameEnd - frameCycles;
    let prevVal = prevPins[this.cfg.port];

    if (this.history.length === 0) {
      this.history.push({ cycle: frameStart, value: prevVal });
    }

    for (const ev of events) {
      if (ev.kind !== EventKind.PinChange || ev.port !== this.cfg.port) continue;
      const absCycle = frameStart + ev.cycleOffset;
      this.history.push({ cycle: absCycle, value: ev.value });

      // 边沿触发检测：命中后自动冻结方便观察 UART 帧或 PWM 脉宽
      if (this.triggerChannel !== null) {
        const mask = 1 << this.triggerChannel;
        const wasHigh = (prevVal & mask) !== 0;
        const isHigh = (ev.value & mask) !== 0;
        const hit =
          (this.triggerEdge === "rising" && !wasHigh && isHigh) ||
          (this.triggerEdge === "falling" && wasHigh && !isHigh);
        if (hit) {
          this.latestCycle = absCycle + Math.floor(this.windowCycles * 0.8);
          this.frozen = true;
          this.triggerChannel = null;
          return;
        }
      }
      prevVal = ev.value;
    }

    this.latestCycle = frameEnd;

    // 保留最多 4 倍视口的历史边沿，防止数组无限增长
    const minKeep = frameEnd - this.windowCycles * 4;
    while (this.history.length > 2 && this.history[1].cycle < minKeep) {
      this.history.shift();
    }
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y, width, height, port } = this.cfg;
    const labelW = 46;
    const plotX = x + labelW;
    const plotW = width - labelW - 10;
    const rowH = (height - 16) / 8;

    const viewEnd = this.latestCycle;
    const viewStart = viewEnd - this.windowCycles;
    const toX = (cycle: number) =>
      plotX + ((cycle - viewStart) / this.windowCycles) * plotW;

    ctx.save();
    // 背景与时间网格
    ctx.fillStyle = "#111318";
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 10);
    ctx.fill();

    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    for (let g = 0; g <= 5; g++) {
      const gx = plotX + (plotW * g) / 5;
      ctx.beginPath();
      ctx.moveTo(gx, y + 8);
      ctx.lineTo(gx, y + height - 8);
      ctx.stroke();
    }

    // 裁剪波形绘制区
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX, y + 6, plotW, height - 12);
    ctx.clip();

    for (let ch = 0; ch < 8; ch++) {
      const topY = y + 10 + ch * rowH;
      const hiY = topY + 3;
      const loY = topY + rowH - 5;
      const mask = 1 << ch;

      ctx.strokeStyle = CHANNEL_COLORS[ch];
      ctx.lineWidth = 1.5;
      ctx.beginPath();

      if (this.history.length > 0) {
        let curBit = (this.history[0].value & mask) !== 0;
        let curY = curBit ? hiY : loY;
        ctx.moveTo(plotX, curY);

        for (let i = 1; i < this.history.length; i++) {
          const s = this.history[i];
          const nextBit = (s.value & mask) !== 0;
          if (s.cycle < viewStart) {
            curBit = nextBit;
            curY = curBit ? hiY : loY;
            ctx.moveTo(plotX, curY);
            continue;
          }
          if (s.cycle > viewEnd) break;
          if (nextBit !== curBit) {
            const sx = toX(s.cycle);
            ctx.lineTo(sx, curY);
            curBit = nextBit;
            curY = curBit ? hiY : loY;
            ctx.lineTo(sx, curY);
          }
        }
        ctx.lineTo(plotX + plotW, curY);
      }
      ctx.stroke();
    }
    ctx.restore();

    // 左侧通道标签
    ctx.font = "11px ui-monospace, monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let ch = 0; ch < 8; ch++) {
      ctx.fillStyle = CHANNEL_COLORS[ch];
      ctx.fillText(`P${port}.${ch}`, plotX - 8, y + 10 + ch * rowH + rowH / 2 - 1);
    }
    ctx.restore();
  }
}
