import {
  EventKind,
  decodeEvents,
  decodeSnapshot,
  type CpuSnapshot,
  type SimEvent,
  type WorkerCommand,
  type WorkerMessage,
} from "./protocol";

export interface FramePayload {
  snapshot: CpuSnapshot;
  events: SimEvent[];
  /** 本帧实际消耗的机器周期数（由 snapshot.totalCycles 差值计算，非预算值） */
  frameCycles: number;
}

export class WasmSimulatorBackend {
  private worker: Worker;
  private running = false;
  private inFlight = false;
  private rafId = 0;
  private lastTs = 0;
  private pendingDisasm?: (value: string) => void;
  /** 上一帧 totalCycles（用于计算真实 deltaCycles，复位时重置为 0） */
  private prevTotalCycles = 0n;

  // 默认 11.0592MHz 12T（921,600 机器周期/秒），支持前端滑块动态变速
  public clockHz = 11_059_200;
  public speedMultiplier = 1.0;

  private textEncoder = new TextEncoder();
  private textDecoder = new TextDecoder("utf-8", { fatal: false });

  public onReady?: () => void;
  public onFrame?: (payload: FramePayload) => void;
  public onUartTx?: (text: string, rawBytes: Uint8Array) => void;
  public onBreakpoint?: (pc: number) => void;
  public onError?: (msg: string) => void;

  constructor() {
    this.worker = new Worker(new URL("./sim.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onmessage = (e: MessageEvent<WorkerMessage>) => this.handleMessage(e.data);
  }

  private send(cmd: WorkerCommand, transfer: Transferable[] = []) {
    this.worker.postMessage(cmd, transfer);
  }

  private handleMessage(msg: WorkerMessage) {
    switch (msg.type) {
      case "ready":
        this.onReady?.();
        break;
      case "error":
        this.running = false;
        this.inFlight = false;
        this.onError?.(msg.message);
        break;
      case "frame": {
        this.inFlight = false;
        const snapshot = decodeSnapshot(msg.snapshot);
        const events = decodeEvents(msg.events);

        // 用真实周期差驱动外设（断点暂停 / 单步时精确），而非预算值
        const deltaCycles = Number(snapshot.totalCycles - this.prevTotalCycles);
        this.prevTotalCycles = snapshot.totalCycles;

        // 提取串口发送字节并桥接到终端
        const txBytes: number[] = [];
        for (const ev of events) {
          if (ev.kind === EventKind.UartTx) txBytes.push(ev.value);
        }
        if (txBytes.length > 0 && this.onUartTx) {
          const raw = new Uint8Array(txBytes);
          const text = this.textDecoder.decode(raw, { stream: true });
          this.onUartTx(text, raw);
        }

        // 命中断点自动暂停
        if (snapshot.status === 1) {
          this.pause();
          this.onBreakpoint?.(snapshot.pc);
        }

        this.onFrame?.({ snapshot, events, frameCycles: deltaCycles });
        break;
      }
      case "disasm": {
        this.pendingDisasm?.(msg.tsv);
        this.pendingDisasm = undefined;
        break;
      }
    }
  }

  public loadHex(hex: string) {
    this.pause();
    this.send({ type: "loadHex", hex });
  }

  public play() {
    if (this.running) return;
    this.running = true;
    this.lastTs = performance.now();
    this.loop(this.lastTs);
  }

  public pause() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
  }

  public step() {
    this.pause();
    this.send({ type: "step" });
  }

  public reset() {
    this.pause();
    this.prevTotalCycles = 0n;
    this.send({ type: "reset" });
  }

  public setBreakpoint(addr: number, enabled: boolean) {
    this.send({ type: "setBreakpoint", addr, enabled });
  }

  public setPortIn(port: number, value: number) {
    this.send({ type: "setPortIn", port, value });
  }

  /** 设置指定端口的 4×4 矩阵键盘按键掩码（bit (r*4+c) == 1: 第 r 行第 c 列按下） */
  public setPortKeypadMask(port: number, mask: number) {
    this.send({ type: "setKeypadMask", port, mask });
  }

  /** 反汇编从 start_pc 开始的 count 条指令，返回 TSV 文本 */
  public disassemble(startPc: number, count: number): Promise<string> {
    return new Promise((resolve, reject) => {
      this.pendingDisasm = resolve;
      this.send({ type: "disassemble", start_pc: startPc, count });
      // 超时保护
      setTimeout(() => {
        if (this.pendingDisasm) {
          this.pendingDisasm = undefined;
          reject(new Error("disassemble timeout"));
        }
      }, 5000);
    });
  }

  /** 终端用户输入字符串 -> 转字节流注入 8051 串口 RX FIFO */
  public sendUartText(text: string) {
    const bytes = this.textEncoder.encode(text);
    this.send({ type: "uartRx", bytes }, [bytes.buffer]);
  }

  private loop = (now: number) => {
    if (!this.running) return;
    // 限制单帧最大 dt 为 50ms，避免切后台回来后瞬间积压过多周期
    const dtMs = Math.min(now - this.lastTs, 50);
    this.lastTs = now;

    if (!this.inFlight && dtMs > 0) {
      const cyclesPerMs = (this.clockHz / 12) / 1000;
      const budget = Math.max(1, Math.floor(dtMs * cyclesPerMs * this.speedMultiplier));
      this.inFlight = true;
      this.send({ type: "runFrame", budget });
    }
    this.rafId = requestAnimationFrame(this.loop);
  };

  public dispose() {
    this.pause();
    this.worker.terminate();
  }
}
