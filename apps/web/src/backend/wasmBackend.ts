import {
  EventKind,
  decodeEvents,
  decodeSnapshot,
  type WorkerCommand,
  type WorkerMessage,
} from "./protocol";
import type { FramePayload, HexLoadedInfo, SimulatorBackend } from "./types";

export type { FramePayload };

export class WasmSimulatorBackend implements SimulatorBackend {
  public readonly kind = "wasm" as const;
  private worker: Worker;
  private running = false;
  private inFlight = false;
  private rafId = 0;
  private lastTs = 0;
  private disasmQueue: Array<{ resolve: (v: string) => void; reject: (e: Error) => void }> = [];
  private pendingLoad?: { resolve: (n: number) => void; reject: (e: Error) => void; source: string };

  // 默认 11.0592MHz 12T（921,600 机器周期/秒）
  public clockHz = 11_059_200;
  public speedMultiplier = 1.0;

  private textEncoder = new TextEncoder();
  private textDecoder = new TextDecoder("utf-8", { fatal: false });

  public onReady?: () => void;
  public onFrame?: (payload: FramePayload) => void;
  public onUartTx?: (text: string, rawBytes: Uint8Array) => void;
  public onBreakpoint?: (pc: number) => void;
  public onError?: (msg: string) => void;
  public onHexLoaded?: (info: HexLoadedInfo) => void;
  public onRunStateChange?: (running: boolean) => void;

  constructor() {
    this.worker = new Worker(new URL("./sim.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onmessage = (e: MessageEvent<WorkerMessage>) => this.handleMessage(e.data);
    this.worker.onerror = (e) => this.onError?.(`Worker 启动失败: ${e.message}`);
  }

  private send(cmd: WorkerCommand, transfer: Transferable[] = []) {
    this.worker.postMessage(cmd, transfer);
  }

  private handleMessage(msg: WorkerMessage) {
    switch (msg.type) {
      case "ready":
        this.onReady?.();
        break;
      case "loaded": {
        const p = this.pendingLoad;
        this.pendingLoad = undefined;
        if (p) {
          p.resolve(msg.bytes);
          this.onHexLoaded?.({ source: p.source, bytes: msg.bytes });
        }
        break;
      }
      case "error": {
        this.setRunning(false);
        this.inFlight = false;
        const p = this.pendingLoad;
        this.pendingLoad = undefined;
        if (p) p.reject(new Error(msg.message));
        else this.onError?.(msg.message);
        break;
      }
      case "frame": {
        this.inFlight = false;
        const snapshot = decodeSnapshot(msg.snapshot);
        const events = decodeEvents(msg.events);

        const txBytes: number[] = [];
        for (const ev of events) {
          if (ev.kind === EventKind.UartTx) txBytes.push(ev.value);
        }
        if (txBytes.length > 0 && this.onUartTx) {
          const raw = new Uint8Array(txBytes);
          this.onUartTx(this.textDecoder.decode(raw, { stream: true }), raw);
        }

        if (snapshot.status === 1) {
          this.pause();
          this.onBreakpoint?.(snapshot.pc);
        }
        this.onFrame?.({ snapshot, events, frameCycles: msg.frameCycles });
        break;
      }
      case "disasm":
        this.disasmQueue.shift()?.resolve(msg.tsv);
        break;
    }
  }

  private setRunning(v: boolean) {
    if (this.running === v) return;
    this.running = v;
    this.onRunStateChange?.(v);
  }

  public isRunning() {
    return this.running;
  }

  public loadHexText(hex: string, source: string): Promise<number> {
    this.pause();
    this.pendingLoad?.reject(new Error("被新的加载请求取代"));
    return new Promise((resolve, reject) => {
      this.pendingLoad = { resolve, reject, source };
      this.send({ type: "loadHex", hex });
    });
  }

  public play() {
    if (this.running) return;
    this.setRunning(true);
    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  public pause() {
    this.setRunning(false);
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  public step() {
    this.pause();
    this.send({ type: "step" });
  }

  public reset() {
    this.pause();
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

  /** 反汇编从 start_pc 开始的 count 条指令，返回 TSV 文本（Worker 按序应答） */
  public disassemble(startPc: number, count: number): Promise<string> {
    return new Promise((resolve, reject) => {
      this.disasmQueue.push({ resolve, reject });
      this.send({ type: "disassemble", start_pc: startPc, count });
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
      const cyclesPerMs = this.clockHz / 12 / 1000;
      const budget = Math.max(1, Math.floor(dtMs * cyclesPerMs * this.speedMultiplier));
      this.inFlight = true;
      this.send({ type: "runFrame", budget });
    }
    this.rafId = requestAnimationFrame(this.loop);
  };

  public dispose() {
    this.pause();
    this.worker.terminate();
    for (const d of this.disasmQueue) d.reject(new Error("backend disposed"));
    this.disasmQueue = [];
  }
}
