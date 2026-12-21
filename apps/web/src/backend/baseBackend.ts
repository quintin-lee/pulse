import { EventKind, decodeFrame, type CpuSnapshot, type SimEvent } from "./protocol";

export interface FramePayload {
  snapshot: CpuSnapshot;
  events: SimEvent[];
  /** 本帧实际消耗的机器周期数（由 snapshot.totalCycles 差值计算，非预算值） */
  frameCycles: number;
}

/**
 * WASM 与 Tauri 仿真后端的公共调度基类：
 * 收口 rAF 帧循环、真实周期差计算、Wire v2 帧解码、UART 流式解码与断点自动暂停。
 */
export abstract class BaseSimulatorBackend {
  protected running = false;
  protected inFlight = false;
  private rafId = 0;
  private lastTs = 0;
  /** 上一帧 totalCycles（用于计算真实 deltaCycles，复位时重置为 0） */
  protected prevTotalCycles = 0n;

  // 默认 11.0592MHz 12T（921,600 机器周期/秒），支持前端滑块与板卡配置动态变速
  private _clockHz = 11_059_200;
  public cyclesPerMachine = 12;
  public speedMultiplier = 1.0;

  protected readonly textEncoder = new TextEncoder();
  private readonly textDecoder = new TextDecoder("utf-8", { fatal: false });

  public onReady?: () => void;
  public onFrame?: (payload: FramePayload) => void;
  public onUartTx?: (text: string, rawBytes: Uint8Array) => void;
  public onBreakpoint?: (pc: number) => void;
  public onError?: (msg: string) => void;

  public get clockHz(): number {
    return this._clockHz;
  }

  public set clockHz(hz: number) {
    if (Number.isFinite(hz) && hz > 0) {
      this._clockHz = hz;
      this.onClockHzChanged(Math.round(hz));
    }
  }

  protected abstract onClockHzChanged(hz: number): void;
  protected abstract dispatchRunFrame(budget: number): void;

  protected resetCycleCounter(): void {
    this.prevTotalCycles = 0n;
  }

  /** 解码 Wire v2 二进制帧，计算真实 deltaCycles、桥接 UART TX 并处理断点暂停 */
  protected processWireFrame(raw: Uint8Array): CpuSnapshot {
    const { snapshot, events } = decodeFrame(raw);

    const rawDelta = snapshot.totalCycles - this.prevTotalCycles;
    const deltaCycles = rawDelta > 0n ? Number(rawDelta) : 0;
    this.prevTotalCycles = snapshot.totalCycles;

    const txBytes: number[] = [];
    for (const ev of events) {
      if (ev.kind === EventKind.UartTx) txBytes.push(ev.value);
    }
    if (txBytes.length > 0 && this.onUartTx) {
      const bytes = new Uint8Array(txBytes);
      this.onUartTx(this.textDecoder.decode(bytes, { stream: true }), bytes);
    }

    if (snapshot.status === 1) {
      this.pause();
      this.onBreakpoint?.(snapshot.pc);
    } else if (snapshot.status === 2) {
      this.pause();
      this.onError?.(`CPU 异常停机 (Fault @ 0x${snapshot.pc.toString(16).toUpperCase()})`);
    } else if (snapshot.status === 4) {
      this.pause();
      this.onError?.("QEMU 仿真进程已断开连接");
    }

    this.onFrame?.({ snapshot, events, frameCycles: deltaCycles });
    return snapshot;
  }

  protected computeFrameBudget(dtMs: number): number {
    const cyclesPerMs = this._clockHz / this.cyclesPerMachine / 1000;
    return Math.max(1, Math.floor(dtMs * cyclesPerMs * this.speedMultiplier));
  }

  public play(): void {
    if (this.running) return;
    this.running = true;
    this.lastTs = performance.now();
    this.loop(this.lastTs);
  }

  public pause(): void {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private loop = (now: number): void => {
    if (!this.running) return;
    // 限制单帧最大 dt 为 50ms，避免切后台回来后瞬间积压过多周期
    const dtMs = Math.min(now - this.lastTs, 50);
    this.lastTs = now;

    if (!this.inFlight && dtMs > 0) {
      const budget = this.computeFrameBudget(dtMs);
      this.inFlight = true;
      this.dispatchRunFrame(budget);
    }
    this.rafId = requestAnimationFrame(this.loop);
  };
}
