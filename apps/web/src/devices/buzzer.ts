import { EventKind, type SimEvent, type CpuSnapshot } from "../backend/protocol";
import { parsePin, type ParsedPin } from "../board/schema";
import { applyPinChangeToBitmap, MAX_GPIO_BYTES, pinLevelById } from "./pinTimeline";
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
  /** 每机器周期包含的振荡周期数（12T / 6T / 1T，默认 12） */
  cyclesPerMachine?: number;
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
  private activeTone = false;
  private beepTimer: number | null = null;

  // PWM 采样（绝对机器周期时间戳，支持跨帧周期测量）
  private hasRising = false;
  private lastRisingAbs = 0;
  private periodCycles = 0;
  private highCycles = 0;
  private silentFrames = 0;

  constructor(config: BuzzerConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? "buzzer",
      type: config.type ?? "passive",
      muted: config.muted ?? true,
      maxFreq: config.maxFreq ?? 5000,
      clockHz: config.clockHz ?? 11_059_200,
      cyclesPerMachine: config.cyclesPerMachine ?? 12,
    };
    this.id = this.cfg.id;
    this.muted = this.cfg.muted;
  }

  public setClockConfig(clockHz: number, cyclesPerMachine: number) {
    this.cfg.clockHz = clockHz;
    this.cfg.cyclesPerMachine = cyclesPerMachine;
  }

  public reset() {
    this.hasRising = false;
    this.lastRisingAbs = 0;
    this.periodCycles = 0;
    this.highCycles = 0;
    this.silentFrames = 0;
    this.stopTone();
  }

  private parsePinSafe(): ParsedPin {
    try {
      return parsePin(this.cfg.pin);
    } catch {
      return { arch: "mcs51", bank: 0, port: 0, bit: 0, pinId: 0, canonical: "P0.0" };
    }
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    if (this.muted || frameCycles <= 0) {
      this.stopTone();
      return;
    }
    const pin = this.parsePinSafe();
    const frameEnd = Number(snapshot.totalCycles);
    const frameStart = frameEnd - frameCycles;

    const curPins = new Uint8Array(Math.max(MAX_GPIO_BYTES, prevPins.length));
    curPins.set(prevPins.subarray(0, curPins.length));
    let hadEdge = false;

    for (const ev of events) {
      if (ev.kind !== EventKind.PinChange) continue;
      const prevBit = pinLevelById(curPins, pin.pinId);
      const diff = applyPinChangeToBitmap(curPins, ev, snapshot.archId);
      if (!diff) continue;
      const newBit = pinLevelById(curPins, pin.pinId);

      if (newBit !== prevBit) {
        hadEdge = true;
        const absCycle = frameStart + ev.cycleOffset;
        if (newBit === 1) {
          if (this.hasRising && absCycle > this.lastRisingAbs) {
            this.periodCycles = absCycle - this.lastRisingAbs;
          }
          this.lastRisingAbs = absCycle;
          this.hasRising = true;
        } else if (this.hasRising && absCycle > this.lastRisingAbs) {
          this.highCycles = absCycle - this.lastRisingAbs;
        }
      }
    }

    // 有源蜂鸣器：当前引脚位决定响/不响
    if (this.cfg.type === "active") {
      const snapPins = snapshot.gpio?.levels ?? snapshot.pins;
      const high = pinLevelById(snapPins, pin.pinId) !== 0;
      if (high) this.startTone(2000, 0.4);
      else this.stopTone();
      return;
    }

    // 无源蜂鸣器：连续多帧无边沿则视为停止输出 PWM
    if (!hadEdge) {
      this.silentFrames++;
      if (this.silentFrames > 2) {
        this.periodCycles = 0;
        this.hasRising = false;
        this.stopTone();
      }
      return;
    }
    this.silentFrames = 0;

    if (this.periodCycles > 0) {
      const machineHz = this.cfg.clockHz / this.cfg.cyclesPerMachine;
      const freq = machineHz / this.periodCycles;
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
    this.setMuted(!this.muted);
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.muted) {
      this.stopTone();
    } else {
      this.ensureAudio();
      if (this.audioCtx?.state === "suspended") {
        void this.audioCtx.resume();
      }
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public getSnapshot(): {
    muted: boolean;
    activeTone: boolean;
    type: "passive" | "active";
    pin: string;
  } {
    return {
      muted: this.muted,
      activeTone: this.activeTone,
      type: this.cfg.type,
      pin: this.cfg.pin,
    };
  }

  /** 仿真暂停时立即停止蜂鸣器音频输出，不销毁实例 */
  public pause() {
    this.stopTone();
  }

  /** 切换/销毁板卡时释放 AudioContext 与节点，避免音频句柄泄漏 */
  public dispose() {
    this.stopTone();
    try {
      this.oscillator?.stop();
    } catch {
      // ignore if not started
    }
    this.oscillator?.disconnect();
    this.gainNode?.disconnect();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
    }
    this.oscillator = null;
    this.gainNode = null;
    this.audioCtx = null;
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
    this.activeTone = true;
  }

  private stopTone() {
    if (this.beepTimer !== null) {
      window.clearTimeout(this.beepTimer);
      this.beepTimer = null;
    }
    this.activeTone = false;
    if (!this.oscillator || !this.gainNode || !this.audioCtx) return;
    this.gainNode.gain.setValueAtTime(0, this.audioCtx.currentTime);
  }

  /** 直接发声指定频率与时长（供浏览器直跑积木引擎使用） */
  public beepDirect(freqHz: number, durationMs: number): void {
    if (this.muted || freqHz <= 0) return;
    const clamped = Math.min(this.cfg.maxFreq, Math.max(50, freqHz));
    this.startTone(clamped, 0.25);
    if (this.beepTimer !== null) window.clearTimeout(this.beepTimer);
    this.beepTimer = window.setTimeout(() => {
      this.beepTimer = null;
      this.stopTone();
    }, Math.max(20, Math.min(5000, Math.round(durationMs))));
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
    if (!this.muted && this.activeTone) {
      ctx.fillStyle = "rgba(251,191,36,0.25)";
      ctx.beginPath();
      ctx.arc(cx, cy, 20, 0, Math.PI * 2);
      ctx.fill();
    }

    // 引脚标注（顶部）
    ctx.font = "9px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(this.cfg.pin, cx, y + 4);

    // 静音按钮指示（底部）
    ctx.fillStyle = this.muted ? "#ef4444" : "#34d399";
    ctx.textBaseline = "bottom";
    ctx.fillText(this.muted ? "MUTE" : "ON", cx, y + 46);
    ctx.restore();
  }

  /** 画布坐标命中检测：点击静音按钮切换 */
  public handlePointerDown(px: number, py: number): boolean {
    const { x, y } = this.cfg;
    // 整个蜂鸣器面板均可点击切换静音
    if (px >= x && px <= x + 64 && py >= y && py <= y + 48) {
      this.toggleMute();
      return true;
    }
    return false;
  }
}
