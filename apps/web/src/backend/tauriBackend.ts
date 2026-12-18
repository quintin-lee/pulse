import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { EventKind, decodeEvents, decodeSnapshot } from "./protocol";
import type { FramePayload, HexLoadedInfo, SimulatorBackend } from "./types";

const SNAPSHOT_BYTES = 404;

export interface CompileResult {
  ihx_path: string;
  cdb_loaded: boolean;
  current_loc: SourceLoc | null;
  /** sdcc stdout + stderr（含警告） */
  log: string;
}

export interface SourceLoc {
  file: string;
  line: number;
}

export interface SourceFile {
  /** .cdb 中记录的文件名 */
  name: string;
  path: string | null;
  /** 源码全文（未找到文件时为 null） */
  text: string | null;
  /** 可设断点行及其首个 ROM 地址 [line, addr] */
  lines: Array<[number, number]>;
}

export interface DebugInfo {
  source: string | null;
  files: SourceFile[];
}

export type SourceStepMode = "into" | "over" | "out";

export class TauriSimulatorBackend implements SimulatorBackend {
  public readonly kind = "tauri" as const;
  private running = false;
  private inFlight = false;
  private rafId = 0;
  private lastTs = 0;
  private disposed = false;
  private unlistenReload?: UnlistenFn;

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
    listen<{ path: string; bytes: number }>("pulse51://hex-reloaded", (ev) => {
      this.onHexLoaded?.({ source: ev.payload.path, bytes: ev.payload.bytes, reloaded: true });
      // 热重载后若处于暂停状态，立即拉取一帧最新复位快照刷新 UI
      if (!this.running) void this.pullFrame("sim_run_frame", { budget: 0 }, 0);
    })
      .then((fn) => {
        if (this.disposed) fn();
        else this.unlistenReload = fn;
      })
      .catch((e) => this.onError?.(`监听热重载事件失败: ${e}`));

    // Tauri 后端无需异步初始化：下一个宏任务即就绪（保证调用方已挂好回调）
    setTimeout(() => {
      if (this.disposed) return;
      this.onReady?.();
      void this.pullFrame("sim_run_frame", { budget: 0 }, 0);
    }, 0);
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
    try {
      const buf = await invoke<ArrayBuffer>(cmd, args);
      this.handleBinaryFrame(buf, frameCycles);
    } catch (e) {
      this.onError?.(String(e));
      throw e;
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

  public async loadHexText(hex: string, source: string): Promise<number> {
    this.pause();
    const buf = await invoke<ArrayBuffer>("sim_load_hex_text", { hex });
    const bytes = await invoke<number>("sim_rom_bytes");
    this.onHexLoaded?.({ source, bytes });
    this.handleBinaryFrame(buf, 0);
    return bytes;
  }

  /** 桌面端专属：按路径加载本地 .hex，可选监听编译器重新生成并热重载 */
  public async loadHexFile(path: string, autoReload = true): Promise<void> {
    this.pause();
    const buf = await invoke<ArrayBuffer>("sim_load_hex_file", { path, autoReload });
    const bytes = await invoke<number>("sim_rom_bytes");
    this.onHexLoaded?.({ source: path, bytes });
    this.handleBinaryFrame(buf, 0);
  }

  /** 桌面端专属：调用本地 sdcc 编译 C 文件并加载 .ihx + .cdb */
  public async compileAndLoadC(cPath: string): Promise<CompileResult> {
    this.pause();
    const res = await invoke<CompileResult>("sim_compile_and_load_c", { cPath });
    const bytes = await invoke<number>("sim_rom_bytes");
    this.onHexLoaded?.({ source: res.ihx_path, bytes });
    await this.pullFrame("sim_run_frame", { budget: 0 }, 0);
    return res;
  }

  /** 桌面端专属：读取拖入的 board.json 文本 */
  public readBoardJson(path: string): Promise<string> {
    return invoke<string>("sim_read_board_json", { path });
  }

  /** 桌面端专属：当前 C 源码调试信息（源文件全文 + 可设断点行） */
  public getDebugInfo(): Promise<DebugInfo> {
    return invoke<DebugInfo>("sim_debug_info");
  }

  /** 桌面端专属：PC 反查 C 源码位置 */
  public lookupPc(pc: number): Promise<SourceLoc | null> {
    return invoke<SourceLoc | null>("sim_lookup_pc", { pc });
  }

  /** 桌面端专属：C 源码级单步（步入 / 步过 / 跳出） */
  public async stepSource(mode: SourceStepMode): Promise<void> {
    this.pause();
    await this.pullFrame("sim_step_source", { mode }, 0);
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
    void this.pullFrame("sim_step", {}, 1).catch(() => {});
  }

  public reset() {
    this.pause();
    void this.pullFrame("sim_reset", {}, 0).catch(() => {});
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

  public disassemble(startPc: number, count: number): Promise<string> {
    return invoke<string>("sim_disassemble", { startPc, count });
  }

  private loop = (now: number) => {
    if (!this.running) return;
    const dtMs = Math.min(now - this.lastTs, 50);
    this.lastTs = now;

    if (!this.inFlight && dtMs > 0) {
      const budget = Math.max(1, Math.floor(((dtMs * (this.clockHz / 12)) / 1000) * this.speedMultiplier));
      this.inFlight = true;
      invoke<ArrayBuffer>("sim_run_frame", { budget })
        .then((buf) => this.handleBinaryFrame(buf, budget))
        .catch((e) => {
          this.pause();
          this.onError?.(String(e));
        })
        .finally(() => {
          this.inFlight = false;
        });
    }
    this.rafId = requestAnimationFrame(this.loop);
  };

  public dispose() {
    this.disposed = true;
    this.pause();
    this.unlistenReload?.();
  }
}
