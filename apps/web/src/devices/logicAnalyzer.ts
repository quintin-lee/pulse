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

const CTRL_BAR_H = 28; // 控制条高度
const BTN_W = 30;

// 用于 handlePointerDown 中测量文本宽度的离屏 2D 上下文
let _btnCtx: CanvasRenderingContext2D | null = null;
function getBtnCtx(): CanvasRenderingContext2D {
  if (!_btnCtx) {
    _btnCtx = document.createElement("canvas").getContext("2d")!;
  }
  return _btnCtx;
}

export class LogicAnalyzerDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<LogicAnalyzerConfig>;
  private history: EdgeSample[] = [];
  private latestCycle = 0;

  public frozen = false;
  public windowCycles: number;
  public triggerChannel: number | null = null; // 0..7
  public triggerEdge: "rising" | "falling" = "falling";

  // 悬停十字光标状态（canvas 像素坐标）
  private hoverX = -1;
  private hoverY = -1;
  private canvasWidth = 0;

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
    this.triggerChannel = null;
    this.hoverX = -1;
    this.hoverY = -1;
  }

  /** 支持滚轮缩放时间轴（500 周期 .. 200,000 周期） */
  public zoom(factor: number) {
    this.windowCycles = Math.max(500, Math.min(200_000, Math.round(this.windowCycles * factor)));
  }

  /** 缩放按钮：step=1 放大，step=-1 缩小（固定比例 1.5×） */
  public zoomStep(step: 1 | -1) {
    this.zoom(step === 1 ? 1 / 1.5 : 1.5);
  }

  /** 设置触发通道与边沿，并 Arm（等待下一次命中后自动冻结） */
  public armTrigger(channel: number, edge: "rising" | "falling") {
    this.triggerChannel = channel;
    this.triggerEdge = edge;
    this.frozen = false;
  }

  /** 冻结当前波形（停止记录） */
  public freeze() {
    this.frozen = true;
    this.triggerChannel = null;
  }

  /** 恢复记录（清除历史，从最新周期继续） */
  public resume() {
    this.frozen = false;
    this.history = [];
    this.latestCycle = 0;
  }

  /** 鼠标悬停（canvas 内部像素坐标），-1 表示离开 */
  public setHover(cx: number, cy: number) {
    this.hoverX = cx;
    this.hoverY = cy;
  }

  /** 控制条按钮点击检测（canvas 逻辑像素坐标）。返回 true 表示命中按钮。 */
  public handlePointerDown(cx: number, cy: number): boolean {
    const { x, y, width } = this.cfg;
    const barY = y + 8 + 2;
    const barH = CTRL_BAR_H - 4;
    if (cy < barY || cy > barY + barH) return false;
    if (cx < x + 4 || cx > x + width - 4) return false;

    const ctx2 = getBtnCtx();
    ctx2.font = "11px ui-monospace, monospace";
    let bx = x + 10;
    const gap = 6;

    const trigLabel = this.triggerChannel !== null
      ? `TRIG P${this.cfg.port}.${this.triggerChannel}`
      : this.frozen ? "FROZEN" : "ARMED";
    bx += ctx2.measureText(trigLabel).width + gap;

    const edgeLabel = this.triggerEdge === "rising" ? "↑Rising" : "↓Falling";
    const edgeStart = bx;
    bx += ctx2.measureText(edgeLabel).width + gap;

    // 按钮组
    const hitBtn = (label: string): boolean => {
      const tw = ctx2.measureText(label).width;
      if (cx >= bx && cx <= bx + tw + 10) {
        bx += tw + 10 + gap;
        return true;
      }
      bx += tw + 10 + gap;
      return false;
    };

    if (hitBtn("Arm")) {
      if (this.triggerChannel === null) this.armTrigger(0, this.triggerEdge);
      else this.armTrigger((this.triggerChannel + 1) % 8, this.triggerEdge);
      return true;
    }
    if (hitBtn("Freeze")) {
      this.freeze();
      return true;
    }
    if (hitBtn("Resume")) {
      this.resume();
      return true;
    }

    // 缩放按钮
    bx += 4;
    const hitZoom = (label: string): boolean => {
      const tw = ctx2.measureText(label).width;
      if (cx >= bx && cx <= bx + tw + 8) {
        bx += tw + 8 + gap;
        return true;
      }
      bx += tw + 8 + gap;
      return false;
    };
    if (hitZoom("−")) {
      this.zoomStep(-1);
      return true;
    }
    if (hitZoom("+")) {
      this.zoomStep(1);
      return true;
    }

    // 点击边沿标签切换边沿
    if (cx >= edgeStart && cx <= edgeStart + ctx2.measureText(edgeLabel).width) {
      this.triggerEdge = this.triggerEdge === "rising" ? "falling" : "rising";
      return true;
    }

    return false;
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
    const ctrlY = y + 8;
    const waveY = ctrlY + CTRL_BAR_H + 4;
    const waveH = height - CTRL_BAR_H - 16;
    const rowH = waveH / 8;

    const viewEnd = this.latestCycle;
    const viewStart = viewEnd - this.windowCycles;
    const toX = (cycle: number) =>
      plotX + ((cycle - viewStart) / this.windowCycles) * plotW;

    ctx.save();
    // 背景
    ctx.fillStyle = "#111318";
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 10);
    ctx.fill();

    // ── 控制条 ──────────────────────────────────────────────
    this.renderControlBar(ctx, x, ctrlY, width);

    // ── 时间网格 ────────────────────────────────────────────
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    for (let g = 0; g <= 5; g++) {
      const gx = plotX + (plotW * g) / 5;
      ctx.beginPath();
      ctx.moveTo(gx, waveY + 8);
      ctx.lineTo(gx, waveY + waveH - 8);
      ctx.stroke();
    }

    // 时间刻度标签（每格）
    ctx.font = "9px ui-monospace, monospace";
    ctx.fillStyle = "#64748b";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let g = 0; g <= 5; g++) {
      const gx = plotX + (plotW * g) / 5;
      const cycle = viewStart + (this.windowCycles * g) / 5;
      ctx.fillText(`${Math.round(cycle)}`, gx, waveY + waveH - 6);
    }

    // ── 波形 ────────────────────────────────────────────────
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX, waveY + 6, plotW, waveH - 12);
    ctx.clip();

    for (let ch = 0; ch < 8; ch++) {
      const topY = waveY + 10 + ch * rowH;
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

    // ── 十字光标 ────────────────────────────────────────────
    this.renderCrosshair(ctx, plotX, plotW, waveY, waveH, toX, viewStart, viewEnd);

    ctx.restore(); // un-clip

    // 左侧通道标签
    ctx.font = "11px ui-monospace, monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let ch = 0; ch < 8; ch++) {
      ctx.fillStyle = CHANNEL_COLORS[ch];
      ctx.fillText(`P${port}.${ch}`, plotX - 8, waveY + 10 + ch * rowH + rowH / 2 - 1);
    }
    ctx.restore();
  }

  /** 轻量控制条：触发通道/边沿选择 + Arm/Freeze/Resume + 缩放按钮 + 状态标签 */
  private renderControlBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number) {
    const bgY = y + 2;
    ctx.fillStyle = "#1e2430";
    ctx.beginPath();
    ctx.roundRect(x + 4, bgY, w - 8, CTRL_BAR_H - 4, 6);
    ctx.fill();

    const cy = bgY + (CTRL_BAR_H - 4) / 2;
    let bx = x + 10;
    const gap = 6;

    // 触发通道选择（0..7，点击循环切换）
    ctx.font = "11px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const trigLabel = this.triggerChannel !== null
      ? `TRIG P${this.cfg.port}.${this.triggerChannel}`
      : this.frozen ? "FROZEN" : "ARMED";
    ctx.fillStyle = this.triggerChannel !== null ? "#fbbf24" : this.frozen ? "#ef4444" : "#34d399";
    ctx.fillText(trigLabel, bx, cy);
    bx += ctx.measureText(trigLabel).width + gap;

    // 边沿选择
    const edgeLabel = this.triggerEdge === "rising" ? "↑Rising" : "↓Falling";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(edgeLabel, bx, cy);
    bx += ctx.measureText(edgeLabel).width + gap;

    // 按钮组
    const drawBtn = (label: string, active: boolean, color: string) => {
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = active ? color : "#0f172a";
      ctx.beginPath();
      ctx.roundRect(bx, cy - 9, tw + 10, 18, 4);
      ctx.fill();
      ctx.fillStyle = active ? "#fff" : "#94a3b8";
      ctx.fillText(label, bx + 5, cy);
      bx += tw + 10 + gap;
    };
    drawBtn("Arm", !this.frozen && this.triggerChannel !== null, "#3b82f6");
    drawBtn("Freeze", this.frozen, "#ef4444");
    drawBtn("Resume", this.frozen, "#22c55e");

    // 缩放按钮
    bx += 4;
    const drawZoom = (label: string, color: string) => {
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.roundRect(bx, cy - 9, tw + 8, 18, 4);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, cy - 9, tw + 8, 18);
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.fillText(label, bx + (tw + 8) / 2, cy);
      ctx.textAlign = "left";
      bx += tw + 8 + gap;
    };
    drawZoom("−", "#38bdf8");
    drawZoom("+", "#38bdf8");

    // 窗口周期标签
    ctx.fillStyle = "#64748b";
    ctx.font = "10px ui-monospace, monospace";
    const wLabel = `${(this.windowCycles).toLocaleString()} cys`;
    ctx.fillText(wLabel, bx, cy);
  }

  /** 鼠标悬停十字光标：显示 Δcycles / Δms */
  private renderCrosshair(
    ctx: CanvasRenderingContext2D,
    plotX: number, plotW: number,
    waveY: number, waveH: number,
    toX: (cycle: number) => number,
    viewStart: number, viewEnd: number,
  ) {
    if (this.hoverX < 0 || this.hoverY < 0) return;
    // 将 canvas 坐标转换为控件内部坐标
    const relX = this.hoverX; // 已经是 canvas 内部坐标
    const relY = this.hoverY;

    // 仅当悬停在波形区内
    if (relX < plotX || relX > plotX + plotW) return;
    if (relY < waveY || relY > waveY + waveH) return;

    const cycleAtHover = viewStart + ((relX - plotX) / plotW) * this.windowCycles;

    // 垂直线
    ctx.strokeStyle = "rgba(56,189,248,0.7)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(relX, waveY + 4);
    ctx.lineTo(relX, waveY + waveH - 4);
    ctx.stroke();
    ctx.setLineDash([]);

    // 水平线
    ctx.beginPath();
    ctx.moveTo(plotX, relY);
    ctx.lineTo(plotX + plotW, relY);
    ctx.stroke();

    // 周期标签
    ctx.font = "10px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    const label = `t=${Math.round(cycleAtHover)} cys`;
    const lw = ctx.measureText(label).width;
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(relX + 4, relY - 14, lw + 8, 14);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1;
    ctx.strokeRect(relX + 4, relY - 14, lw + 8, 14);
    ctx.fillStyle = "#38bdf8";
    ctx.fillText(label, relX + 8, relY - 2);
  }
}
