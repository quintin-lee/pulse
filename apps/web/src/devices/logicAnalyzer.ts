import { ArchId, EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import { applyPinChangeToBitmap } from "./pinTimeline";
import type { VirtualDevice } from "./types";

interface EdgeSample {
  cycle: number; // 绝对机器周期
  value: number; // 8 位端口电平
}

export interface LogicAnalyzerConfig {
  id?: string;
  port: number; // 监测端口 0..3 (8051) 或 0..8 (STM32 PA..PI)
  portLabel?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  windowCycles?: number; // 视口宽度对应的机器周期数（默认 10,000 ≈ 10.8ms @11.0592MHz）
  clockHz?: number;
  cyclesPerMachine?: number;
}

const CHANNEL_COLORS = [
  "#60a5fa", "#34d399", "#fbbf24", "#f87171",
  "#a78bfa", "#2dd4bf", "#fb923c", "#f472b6",
];

interface CtrlBtnRect {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

const CTRL_BAR_H = 28; // 控制条高度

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
  private cfg: Required<Omit<LogicAnalyzerConfig, "portLabel">> & { portLabel?: string };
  private history: EdgeSample[] = [];
  private latestCycle = 0;
  private archId: number = ArchId.Mcs51;
  private groupCount = 4;

  public frozen = false;
  public windowCycles: number;
  public triggerChannel: number | null = null; // 0..7
  public triggerEdge: "rising" | "falling" = "falling";

  // 悬停十字光标状态（canvas 像素坐标）
  private hoverX = -1;
  private hoverY = -1;

  constructor(config: LogicAnalyzerConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? `la-p${config.port}`,
      width: config.width ?? 520,
      height: config.height ?? 192,
      windowCycles: config.windowCycles ?? 10_000,
      clockHz: config.clockHz ?? 11_059_200,
      cyclesPerMachine: config.cyclesPerMachine ?? 12,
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

  /** 动态更新晶振主频与机器周期分频 */
  public setClockConfig(clockHz: number, cyclesPerMachine: number) {
    this.cfg.clockHz = clockHz;
    this.cfg.cyclesPerMachine = cyclesPerMachine;
  }

  private currentByteIndex(): number {
    return this.archId === ArchId.ArmCm ? this.cfg.port * 2 : this.cfg.port;
  }

  private currentPortLabel(): string {
    if (this.archId === ArchId.ArmCm) {
      return `P${String.fromCharCode(65 + Math.min(8, this.cfg.port))}`;
    }
    if (this.archId === ArchId.Riscv32 || this.archId === ArchId.Xtensa) {
      const start = this.cfg.port * 8;
      return `G${start}-${start + 7}`;
    }
    return this.cfg.portLabel && /^P[A-I]$/.test(this.cfg.portLabel)
      ? this.cfg.portLabel
      : `P${this.cfg.port}`;
  }

  private formatChannelLabel(ch: number): string {
    if (this.archId === ArchId.ArmCm) {
      return `${this.currentPortLabel()}${ch}`;
    }
    if (this.archId === ArchId.Riscv32 || this.archId === ArchId.Xtensa) {
      return `IO${this.cfg.port * 8 + ch}`;
    }
    return `${this.currentPortLabel()}.${ch}`;
  }

  /** 动态切换采集端口 */
  public setPort(port: number) {
    this.cfg.port = ((port % this.groupCount) + this.groupCount) % this.groupCount;
    this.cfg.portLabel = this.currentPortLabel();
    this.history = [];
    this.latestCycle = 0;
    this.triggerChannel = null;
    this.frozen = false;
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

  /** 控制条统一步调布局（绘制与点击命中共用，保证像素对齐） */
  private computeControlLayout(ctx: CanvasRenderingContext2D, x: number, ctrlY: number) {
    ctx.font = "11px ui-monospace, monospace";
    const bgY = ctrlY + 2;
    const cy = bgY + (CTRL_BAR_H - 4) / 2;
    const gap = 6;
    let bx = x + 10;

    const pushBox = (label: string, padX: number): CtrlBtnRect => {
      const w = ctx.measureText(label).width + padX;
      const rect: CtrlBtnRect = { x: bx, y: cy - 9, w, h: 18, label };
      bx += w + gap;
      return rect;
    };

    const pLabel = this.currentPortLabel();
    const portBtn = pushBox(pLabel, 10);

    const trigLabel = this.triggerChannel !== null
      ? `TRIG ${this.formatChannelLabel(this.triggerChannel)}`
      : this.frozen ? "FROZEN" : "ARMED";
    const trigPos = { x: bx, y: cy, label: trigLabel };
    bx += ctx.measureText(trigLabel).width + gap;

    const edgeLabel = this.triggerEdge === "rising" ? "↑Rising" : "↓Falling";
    const edgeBtn = pushBox(edgeLabel, 4);

    const armBtn = pushBox("Arm", 10);
    const freezeBtn = pushBox("Freeze", 10);
    const resumeBtn = pushBox("Resume", 10);

    bx += 4;
    const zoomOutBtn = pushBox("−", 8);
    const zoomInBtn = pushBox("+", 8);

    return {
      bgY,
      cy,
      portBtn,
      trigPos,
      edgeBtn,
      armBtn,
      freezeBtn,
      resumeBtn,
      zoomOutBtn,
      zoomInBtn,
      infoX: bx,
    };
  }

  /** 控制条按钮点击检测（canvas 逻辑像素坐标）。返回 true 表示命中按钮。 */
  public handlePointerDown(cx: number, cy: number): boolean {
    const { x, y, width } = this.cfg;
    const ctrlY = y + 8;
    const barY = ctrlY + 2;
    const barH = CTRL_BAR_H - 4;
    if (cy < barY || cy > barY + barH) return false;
    if (cx < x + 4 || cx > x + width - 4) return false;

    const layout = this.computeControlLayout(getBtnCtx(), x, ctrlY);
    const hit = (r: CtrlBtnRect) => cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;

    if (hit(layout.portBtn)) {
      this.setPort((this.cfg.port + 1) % this.groupCount);
      return true;
    }
    if (hit(layout.armBtn)) {
      if (this.triggerChannel === null) this.armTrigger(0, this.triggerEdge);
      else this.armTrigger((this.triggerChannel + 1) % 8, this.triggerEdge);
      return true;
    }
    if (hit(layout.freezeBtn)) {
      this.freeze();
      return true;
    }
    if (hit(layout.resumeBtn)) {
      this.resume();
      return true;
    }
    if (hit(layout.zoomOutBtn)) {
      this.zoomStep(-1);
      return true;
    }
    if (hit(layout.zoomInBtn)) {
      this.zoomStep(1);
      return true;
    }
    if (hit(layout.edgeBtn)) {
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
    if (snapshot.archId !== undefined) {
      this.archId = snapshot.archId;
      if (snapshot.archId === ArchId.ArmCm && snapshot.gpio) {
        this.groupCount = Math.max(1, Math.floor(snapshot.gpio.levels.length / 2));
      } else if ((snapshot.archId === ArchId.Riscv32 || snapshot.archId === ArchId.Xtensa) && snapshot.gpio) {
        this.groupCount = Math.max(1, snapshot.gpio.levels.length);
      } else {
        this.groupCount = 4;
      }
      if (this.cfg.port >= this.groupCount) {
        this.cfg.port = 0;
      }
    }
    if (this.frozen || frameCycles <= 0) return;

    const frameEnd = Number(snapshot.totalCycles);
    const frameStart = frameEnd - frameCycles;
    const byteIdx = this.currentByteIndex();
    const workPins = new Uint8Array(Math.max(byteIdx + 1, prevPins.length));
    workPins.set(prevPins.subarray(0, workPins.length));
    let prevVal = workPins[byteIdx] ?? 0;

    if (this.history.length === 0) {
      this.history.push({ cycle: frameStart, value: prevVal });
    }

    for (const ev of events) {
      if (ev.kind !== EventKind.PinChange) continue;
      const diff = applyPinChangeToBitmap(workPins, ev, this.archId);
      if (!diff || diff.byteIdx !== byteIdx) continue;
      const nextVal = diff.newVal;
      const absCycle = frameStart + ev.cycleOffset;
      this.history.push({ cycle: absCycle, value: nextVal });

      // 边沿触发检测：命中后自动冻结方便观察 UART 帧或 PWM 脉宽
      if (this.triggerChannel !== null) {
        const mask = 1 << this.triggerChannel;
        const wasHigh = (prevVal & mask) !== 0;
        const isHigh = (nextVal & mask) !== 0;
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
      prevVal = nextVal;
    }

    this.latestCycle = frameEnd;

    // 保留最多 4 倍视口的历史边沿，防止数组无限增长
    const minKeep = frameEnd - this.windowCycles * 4;
    while (this.history.length > 2 && this.history[1].cycle < minKeep) {
      this.history.shift();
    }
  }

  public getBounds(): { x: number; y: number; width: number; height: number } {
    return { x: this.cfg.x, y: this.cfg.y, width: this.cfg.width, height: this.cfg.height };
  }

  public renderToOffscreen(ctx: CanvasRenderingContext2D) {
    ctx.save();
    ctx.translate(-this.cfg.x, -this.cfg.y);
    this.render(ctx);
    ctx.restore();
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y, width, height } = this.cfg;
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
      ctx.fillText(this.formatChannelLabel(ch), plotX - 8, waveY + 10 + ch * rowH + rowH / 2 - 1);
    }
    ctx.restore();
  }

  /** 轻量控制条：端口切换 + 触发通道/边沿选择 + Arm/Freeze/Resume + 缩放按钮 + 状态标签 */
  private renderControlBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number) {
    const layout = this.computeControlLayout(ctx, x, y);

    ctx.fillStyle = "#1e2430";
    ctx.beginPath();
    ctx.roundRect(x + 4, layout.bgY, w - 8, CTRL_BAR_H - 4, 6);
    ctx.fill();

    ctx.font = "11px ui-monospace, monospace";
    ctx.textBaseline = "middle";

    // 端口切换按钮
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.roundRect(layout.portBtn.x, layout.portBtn.y, layout.portBtn.w, layout.portBtn.h, 4);
    ctx.fill();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1;
    ctx.strokeRect(layout.portBtn.x, layout.portBtn.y, layout.portBtn.w, layout.portBtn.h);
    ctx.fillStyle = "#38bdf8";
    ctx.textAlign = "center";
    ctx.fillText(layout.portBtn.label, layout.portBtn.x + layout.portBtn.w / 2, layout.cy);

    // 状态标签
    ctx.textAlign = "left";
    ctx.fillStyle = this.triggerChannel !== null ? "#fbbf24" : this.frozen ? "#ef4444" : "#34d399";
    ctx.fillText(layout.trigPos.label, layout.trigPos.x, layout.trigPos.y);

    // 边沿选择
    ctx.fillStyle = "#94a3b8";
    ctx.textAlign = "center";
    ctx.fillText(layout.edgeBtn.label, layout.edgeBtn.x + layout.edgeBtn.w / 2, layout.cy);

    const drawBtn = (rect: CtrlBtnRect, active: boolean, color: string) => {
      ctx.fillStyle = active ? color : "#0f172a";
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 4);
      ctx.fill();
      ctx.fillStyle = active ? "#fff" : "#94a3b8";
      ctx.textAlign = "center";
      ctx.fillText(rect.label, rect.x + rect.w / 2, layout.cy);
    };
    drawBtn(layout.armBtn, !this.frozen && this.triggerChannel !== null, "#3b82f6");
    drawBtn(layout.freezeBtn, this.frozen, "#ef4444");
    drawBtn(layout.resumeBtn, this.frozen, "#22c55e");

    const drawZoom = (rect: CtrlBtnRect, color: string) => {
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 4);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.fillText(rect.label, rect.x + rect.w / 2, layout.cy);
    };
    drawZoom(layout.zoomOutBtn, "#38bdf8");
    drawZoom(layout.zoomInBtn, "#38bdf8");

    // 窗口周期标签
    ctx.textAlign = "left";
    ctx.fillStyle = "#64748b";
    ctx.font = "10px ui-monospace, monospace";
    const wLabel = `${this.windowCycles.toLocaleString()} cys`;
    ctx.fillText(wLabel, layout.infoX, layout.cy);
  }

  /** 鼠标悬停十字光标：显示 cycles + 等效 ms，并在靠近边缘时自动翻转防裁切 */
  private renderCrosshair(
    ctx: CanvasRenderingContext2D,
    plotX: number, plotW: number,
    waveY: number, waveH: number,
    _toX: (cycle: number) => number,
    viewStart: number, _viewEnd: number,
  ) {
    if (this.hoverX < 0 || this.hoverY < 0) return;
    const relX = this.hoverX;
    const relY = this.hoverY;

    if (relX < plotX || relX > plotX + plotW) return;
    if (relY < waveY || relY > waveY + waveH) return;

    const cycleAtHover = viewStart + ((relX - plotX) / plotW) * this.windowCycles;
    const { clockHz, cyclesPerMachine } = this.cfg;
    const ms = clockHz > 0 ? (cycleAtHover * cyclesPerMachine * 1000) / clockHz : 0;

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

    // 周期 + 等效毫秒标签（边界自动翻转）
    ctx.font = "10px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    const label = `t=${Math.round(cycleAtHover)} cys (${ms.toFixed(2)} ms)`;
    const lw = ctx.measureText(label).width;
    const boxW = lw + 8;
    const boxH = 14;
    let boxX = relX + 4;
    if (boxX + boxW > plotX + plotW) {
      boxX = Math.max(plotX + 2, relX - boxW - 4);
    }
    let boxY = relY - boxH - 2;
    if (boxY < waveY + 6) {
      boxY = Math.min(waveY + waveH - boxH - 2, relY + 4);
    }
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1;
    ctx.strokeRect(boxX, boxY, boxW, boxH);
    ctx.fillStyle = "#38bdf8";
    ctx.fillText(label, boxX + 4, boxY + boxH - 2);
  }
}
