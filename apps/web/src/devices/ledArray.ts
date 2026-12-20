import { ArchId, EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import type { VirtualDevice } from "./types";

export interface LedArrayConfig {
  id?: string;
  port: number;       // 0..3 对应 P0..P3；STM32 对应 PA..PI（0..8）
  portLabel?: string; // 可选端口丝印名（如 "PA" / "PF" / "P1"）
  activeLow?: boolean;// 51 开发板多为共阳接法，低电平点亮
  x: number;
  y: number;
  color?: string;     // 默认红色 "#ff3b30"
}

export class LedArrayDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<Omit<LedArrayConfig, "portLabel">> & { portLabel?: string };
  private brightness = new Float32Array(8); // 0.0 .. 1.0

  constructor(config: LedArrayConfig) {
    // 注意：先展开 config 再补默认值，避免显式传入的 undefined 覆盖默认值
    this.cfg = {
      ...config,
      id: config.id ?? `led-p${config.port}`,
      activeLow: config.activeLow ?? true,
      color: config.color ?? "#ff3b30",
    };
    this.id = this.cfg.id;
  }

  public reset() {
    this.brightness.fill(0);
  }

  public getSnapshot(): { brightness: Float32Array; color: string; port: number } {
    return { brightness: this.brightness, color: this.cfg.color, port: this.cfg.port };
  }

  private readPortByteFrom(src: Uint8Array, archId?: number): number {
    const idx = archId === ArchId.ArmCm ? this.cfg.port * 2 : this.cfg.port;
    return src[idx] ?? 0;
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    if (frameCycles <= 0) {
      const curSrc = snapshot.gpio?.levels ?? snapshot.pins;
      const cur = this.readPortByteFrom(curSrc, snapshot.archId);
      for (let i = 0; i < 8; i++) {
        const isOn = (((cur >> i) & 1) === 0) === this.cfg.activeLow;
        this.brightness[i] = isOn ? 1 : 0;
      }
      return;
    }

    const onCycles = new Float64Array(8);
    let curVal = this.readPortByteFrom(prevPins, snapshot.archId);
    let lastCycle = 0;

    const accumulate = (dt: number, val: number) => {
      if (dt <= 0) return;
      for (let i = 0; i < 8; i++) {
        const bit = (val >> i) & 1;
        if ((bit === 0) === this.cfg.activeLow) {
          onCycles[i] += dt;
        }
      }
    };

    for (const ev of events) {
      if (ev.kind === EventKind.PinChange && ev.port === this.cfg.port) {
        accumulate(ev.cycleOffset - lastCycle, curVal);
        if (snapshot.wireVersion === 2 && ev.pinOrSub !== undefined) {
          const bit = snapshot.archId === 2 ? ev.pinOrSub % 16 : ev.pinOrSub % 8;
          if (bit < 8) {
            curVal = ev.value ? (curVal | (1 << bit)) : (curVal & ~(1 << bit));
          }
        } else {
          curVal = ev.value;
        }
        lastCycle = ev.cycleOffset;
      }
    }
    // 结算帧尾剩余周期
    accumulate(frameCycles - lastCycle, curVal);

    // 伽马校正 + 轻微视觉余晖平滑
    for (let i = 0; i < 8; i++) {
      const duty = Math.min(1, onCycles[i] / frameCycles);
      const perceived = Math.pow(duty, 0.55);
      this.brightness[i] = this.brightness[i] * 0.2 + perceived * 0.8;
    }
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y, color, port } = this.cfg;
    ctx.save();
    ctx.fillStyle = "#181a1f";
    ctx.beginPath();
    ctx.roundRect(x, y, 272, 56, 10);
    ctx.fill();

    ctx.font = "11px ui-monospace, monospace";
    ctx.textAlign = "center";

    // 从高位 D7 到低位 D0 排列（与 51 开发板常见丝印一致）
    for (let i = 0; i < 8; i++) {
      const bit = 7 - i;
      const cx = x + 24 + i * 32;
      const cy = y + 24;
      const b = this.brightness[bit];

      // 发光光晕
      if (b > 0.02) {
        ctx.save();
        ctx.globalAlpha = b * 0.65;
        ctx.shadowColor = color;
        ctx.shadowBlur = 14 * b;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // LED 本体
      ctx.fillStyle = b > 0.02 ? color : "#3a3d45";
      ctx.globalAlpha = b > 0.02 ? 0.35 + 0.65 * b : 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 7, 0, Math.PI * 2);
      ctx.fill();

      // 引脚标签
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#9aa0a6";
      const lbl =
        this.cfg.portLabel && /^P[A-I]$/.test(this.cfg.portLabel)
          ? `${this.cfg.portLabel}${bit}`
          : `P${port}.${bit}`;
      ctx.fillText(lbl, cx, y + 47);
    }
    ctx.restore();
  }
}
