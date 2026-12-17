import type { CpuSnapshot, SimEvent } from "./protocol";

export interface FramePayload {
  snapshot: CpuSnapshot;
  events: SimEvent[];
  frameCycles: number;
}

export interface HexLoadedInfo {
  /** 固件来源描述（文件名或绝对路径） */
  source: string;
  bytes: number;
  /** 桌面端热重载触发时为 true */
  reloaded?: boolean;
}

/** WASM（浏览器 Worker）与 Tauri（桌面原生）后端的统一接口 */
export interface SimulatorBackend {
  readonly kind: "wasm" | "tauri";
  clockHz: number;
  speedMultiplier: number;

  onReady?: () => void;
  onFrame?: (payload: FramePayload) => void;
  onUartTx?: (text: string, rawBytes: Uint8Array) => void;
  onBreakpoint?: (pc: number) => void;
  onError?: (msg: string) => void;
  onHexLoaded?: (info: HexLoadedInfo) => void;
  onRunStateChange?: (running: boolean) => void;

  isRunning(): boolean;
  /** 加载 Intel HEX 文本，返回写入的字节数 */
  loadHexText(hex: string, source: string): Promise<number>;
  play(): void;
  pause(): void;
  step(): void;
  reset(): void;
  setBreakpoint(addr: number, enabled: boolean): void;
  setPortIn(port: number, value: number): void;
  setPortKeypadMask(port: number, mask: number): void;
  sendUartText(text: string): void;
  disassemble(startPc: number, count: number): Promise<string>;
  dispose(): void;
}
