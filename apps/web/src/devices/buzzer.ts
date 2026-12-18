import { EventKind, type SimEvent, type CpuSnapshot } from "../backend/protocol";
import type { VirtualDevice } from "./types";

export interface BuzzerConfig {
  id?: string;
  /** 蜂鸣器驱动引脚，例如 "P1.5" */
  pin: string;
  x: number;
  y: number;
  /** 有源/无源蜂鸣器（无源：PWM 控制频率与占空比；有源：高电平常响）。默认无源。 */
  type?: "passive" | "active";
  /** 默认静音，避免打扰 */
  muted?: boolean;
  /** 最大可听频率（Hz） */
  maxFreq?: number;
  /** 晶振主频（Hz），用于将机器周期换算为真实时间 */
  clockHz?: number;
}

/**
 * 蜂鸣器：基于绑定引脚的 PinChange 频率/占空比通过 Web Audio API 发声。
 * - 无源蜂鸣器：根据 PWM 边沿计算频率与占空比，驱动 OscillatorNode 频率。
 * - 有源蜂鸣器：高电平常响（固定 2kHz 正弦），低电平静音。
 * - 默认静音，用户点击按钮可切换发声。
 */
export class BuzzerDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<BuzzerConfig>;
  private muted: boolean;

  // Web Audio
  private audioCtx: AudioContext | null = null;
  private oscillator: OscillatorNode | null = null;
  private gainNode: GainNode | null = null;

  // PWM 采样
  private risingCycle = 0;
  private fallingCycle = 0;
  private periodCycles = 0;
  private highCycles = 0;

  constructor(config: BuzzerConfig) {
    this.cfg = {
      id: config.id ?? "buzzer",
      type: config.type ?? "passive",
      muted: config.muted ?? true,
      maxFreq: config.maxFreq ?? 5000,
      clockHz: config.clockHz ?? 11_059_200,
      ...config,
    } as Required<BuzzerConfig>;
    this.id = this.cfg.id;
    this.muted = this.cfg.muted;
  }

  public reset() {
    this.risingCycle = 0;
    this.fallingCycle = 0;
    this.periodCycles = 0;
    this.highCycles = 0;
    this.muted = this.cfg.muted;
    this.stopTone();
  }

  private parsePin(): { port: number; bit: number } {
    const m = /^P([0-3])\.([0-7])$/.exec(this.cfg.pin);
    if (!m) return { port: 0, bit: 0 };
    return { port: Number(m[1]), bit: Number(m[2]) };
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    _snapshot: CpuSnapshot,
    _frameCycles: number,
  ) {
    if (this.muted) return;
    const { port, bit } = this.parsePin();

    // 追踪该引脚的上升/下降沿以计算频率与占空比
    let curVal = prevPins[port];

    for (const ev of events) {
      if (ev.kind !== EventKind.PinChange || ev.port !== port) continue;
      const prevBit = (curVal >> bit) & 1;
      const newBit = (ev.value >> bit) & 1;

      if (newBit !== prevBit) {
        if (newBit === 1) {
          // 上升沿：如果下降沿在上升沿之前（跨帧周期），修正为当前周期
          if (this.fallingCycle > 0 && this.fallingCycle < ev.cycleOffset) {
            this.risingCycle = ev.cycleOffset;
            this.fallingCycle = 0;
            this.periodCycles = 0;
            this.highCycles = 0;
          } else {
            this.risingCycle = ev.cycleOffset;
          }
        } else {
          this.fallingCycle = ev.cycleOffset;
          this.highCycles = ev.cycleOffset - this.risingCycle;
          this.periodCycles = this.fallingCycle - this.risingCycle;
          if (this.periodCycles <= 0) this.periodCycles = 0; // 无效周期丢弃
        }
      }
      curVal = ev.value;
    }

    // 有源蜂鸣器：当前引脚电平决定响/不响
    if (this.cfg.type === "active") {
      const high = (curVal >> bit) !== 0;
      if (high && !this.muted) this.startTone(2000, 0.5);
      else this.stopTone();
      return;
    }

    // 无源蜂鸣器：根据 PWM 频率与占空比
    if (this.periodCycles > 0) {
      // 机器周期 → 真实频率：freq = clockHz / (periodCycles * cyclesPerMachine)
      // 12T 模式每个机器周期 = 12 个振荡周期，但 51 定时器/PWM 以机器周期计
      const freq = this.cfg.clockHz / this.periodCycles;
      const duty = Math.min(1, this.highCycles / this.periodCycles);
      const clampedFreq = Math.min(this.cfg.maxFreq, Math.max(50, freq));
      if (duty > 0.05) {
        this.startTone(clampedFreq, duty * 0.4);
      } else {
        this.stopTone();
      }
    }
  }

  public toggleMute() {
    this.muted = !this.muted;
    if (this.muted) this.stopTone();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private ensureAudio() {
    if (this.audioCtx) return;
    try {
      this.audioCtx = new AudioContext();
      this.oscillator = this.audioCtx.createOscillator();
      this.gainNode = this.audioCtx.createGain();
      this.oscillator.type = "square";
      this.oscillator.connect(this.gainNode);
      this.gainNode.connect(this.audioCtx.destination);
      this.gainNode.gain.value = 0;
      this.oscillator.start();
    } catch {
      // Web Audio 不可用（如非用户手势环境），静默降级
    }
  }

  private startTone(freq: number, volume: number) {
    if (this.muted) return;
    this.ensureAudio();
    if (!this.oscillator || !this.gainNode || !this.audioCtx) return;
    // 浏览器 AudioContext 可能在页面加载后处于 suspended 状态，尝试恢复
    if (this.audioCtx.state === "suspended") void this.audioCtx.resume();
    this.oscillator.frequency.setValueAtTime(freq, this.audioCtx.currentTime);
    this.gainNode.gain.setValueAtTime(volume, this.audioCtx.currentTime);
  }

  private stopTone() {
    if (!this.oscillator || !this.gainNode || !this.audioCtx) return;
    this.gainNode.gain.setValueAtTime(0, this.audioCtx.currentTime);
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this.cfg;
    ctx.save();

    // 蜂鸣器外壳
    ctx.fillStyle = "#181a1f";
    ctx.beginPath();
    ctx.roundRect(x, y, 64, 48, 8);
    ctx.fill();

    // 发声孔（同心圆）
    const cx = x + 32;
    const cy = y + 24;
    ctx.fillStyle = "#0f1115";
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.fill();
    for (let r = 6; r <= 18; r += 4) {
      ctx.strokeStyle = "#2a2e37";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 发声时高亮
    if (!this.muted && this.gainNode && this.gainNode.gain.value > 0) {
      ctx.fillStyle = "rgba(251,191,36,0.25)";
      ctx.beginPath();
      ctx.arc(cx, cy, 20, 0, Math.PI * 2);
      ctx.fill();
    }

    // 静音按钮指示
    ctx.fillStyle = this.muted ? "#ef4444" : "#34d399";
    ctx.font = "9px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(this.muted ? "🔇 MUTE" : "🔊 ON", cx, y + 46);

    // 引脚标注
    ctx.fillStyle = "#64748b";
    ctx.fillText(this.cfg.pin, cx, y + 42);
    ctx.restore();
  }

  /** 画布坐标命中检测：点击静音按钮切换 */
  public handlePointerDown(px: number, py: number): boolean {
    const { x, y } = this.cfg;
    // 静音按钮位于底部区域
    if (px >= x && px <= x + 64 && py >= y + 38 && py <= y + 48) {
      this.toggleMute();
      return true;
    }
    return false;
  }
}
