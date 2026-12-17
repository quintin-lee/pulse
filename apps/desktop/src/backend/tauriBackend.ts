import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { EventKind, decodeEvents, decodeSnapshot } from "./protocol";
import type { FramePayload } from "./wasmBackend";

const SNAPSHOT_BYTES = 404;

export class TauriSimulatorBackend {
  private running = false;
  private inFlight = false;
  private rafId = 0;
  private lastTs = 0;
  private unlistenReload?: UnlistenFn;

  public clockHz = 11_059_200;
  public speedMultiplier = 1.0;

  private textEncoder = new TextEncoder();
  private textDecoder = new TextDecoder("utf-8", { fatal: false });

  public onFrame?: (payload: FramePayload) => void;
  public onUartTx?: (text: string, rawBytes: Uint8Array) => void;
  public onBreakpoint?: (pc: number) => void;
  public onHexReloaded?: (info: { path: string; bytes: number }) => void;

  constructor() {
    listen<{ path: string; bytes: number }>("pulse51://hex-reloaded", (ev) => {
      this.onHexReloaded?.(ev.payload);
      // 热重载后若处于暂停状态，立即拉取一帧最新复位快照刷新 UI
      if (!this.running) {
        void this.pullFrame("sim_run_frame", { budget: 0 }, 0);
      }
    }).then((fn) => {
      this.unlistenReload = fn;
    });
  }

  private handleBinaryFrame(buf: ArrayBuffer, frameCycles: number) {
    const raw = new Uint8Array(buf);
    const snapshot = decodeSnapshot(raw.subarray(0, SNAPSHOT_BYTES));
    const events = decodeEvents(raw.subarray(SNAPSHOT_BYTES));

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
    }
    this.onFrame?.({ snapshot, events, frameCycles });
  }

  private async pullFrame(cmd: string, args: Record<string, unknown>, frameCycles: number) {
    const buf = await invoke<ArrayBuffer>(cmd, args);
    this.handleBinaryFrame(buf, frameCycles);
  }

  /** 桌面端专属：加载本地 .hex 并自动监听编译器重新生成 */
  public async loadHexFile(path: string, autoReload = true) {
    this.pause();
    await this.pullFrame("sim_load_hex_file", { path, autoReload }, 0);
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
    void this.pullFrame("sim_step", {}, 1);
  }

  public reset() {
    this.pause();
    void this.pullFrame("sim_reset", {}, 0);
  }

  public setBreakpoint(addr: number, enabled: boolean) {
    void invoke("sim_set_breakpoint", { addr, enabled });
  }

  public setPortIn(port: number, value: number) {
    void invoke("sim_set_port_in", { port, value });
  }

  /** 设置指定端口的 4×4 矩阵键盘按键掩码（bit (r*4+c) == 1: 第 r 行第 c 列按下） */
  public setPortKeypadMask(port: number, mask: number) {
    void invoke("sim_set_port_keypad_mask", { port, mask });
  }

  public sendUartText(text: string) {
    const bytes = Array.from(this.textEncoder.encode(text));
    void invoke("sim_uart_rx", { bytes });
  }

  private loop = (now: number) => {
    if (!this.running) return;
    const dtMs = Math.min(now - this.lastTs, 50);
    this.lastTs = now;

    if (!this.inFlight && dtMs > 0) {
      const budget = Math.max(1, Math.floor((dtMs * (this.clockHz / 12) / 1000) * this.speedMultiplier));
      this.inFlight = true;
      invoke<ArrayBuffer>("sim_run_frame", { budget })
        .then((buf) => this.handleBinaryFrame(buf, budget))
        .finally(() => {
          this.inFlight = false;
        });
    }
    this.rafId = requestAnimationFrame(this.loop);
  };

  public dispose() {
    this.pause();
    this.unlistenReload?.();
  }

  /** 桌面端专属：反汇编从 start_pc 开始的 count 条指令 */
  public async disassemble(startPc: number, count: number): Promise<string> {
    return invoke<string>("sim_disassemble", { start_pc: startPc, count });
  }
}
