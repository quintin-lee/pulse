import { TauriSimulatorBackend } from "./tauriBackend";
import { WasmSimulatorBackend, type FramePayload } from "./wasmBackend";
import type { CpuSnapshot } from "./protocol";
import type { McuProfileInfo } from "./mcu";

export interface SourceLocInfo {
  file: string;
  line: number;
}

export interface CompileResult {
  ihx_path: string;
  cdb_loaded: boolean;
  current_loc: SourceLocInfo | null;
  log: string;
  toolchain?: string;
}

export interface ToolchainInfo {
  arch: string;
  compiler: string;
  available: boolean;
  version: string | null;
  installHint: string;
}

export interface DebugFileInfo {
  name: string;
  path: string | null;
  text: string | null;
  lines: [number, number][];
}

export interface DebugInfo {
  source: string | null;
  files: DebugFileInfo[];
}

export interface HostForwardRule {
  protocol: "tcp" | "udp";
  hostPort: number;
  guestPort: number;
}

export interface WifiControlRequest {
  action: "configure_ap" | "toggle_link" | "add_hostfwd" | "remove_hostfwd";
  ssid?: string;
  password?: string;
  linkUp?: boolean;
  latencyMs?: number;
  hostfwd?: HostForwardRule;
}

export interface WifiControlResponse {
  connected: boolean;
  guestIp: string;
  activeForwards: string[];
}

export interface GdbServerStatus {
  running: boolean;
  port: number;
  address: string;
  arch: string;
  clientConnected: boolean;
}

export interface QemuRuntimeStatus {
  installed: boolean;
  xtensaPath: string | null;
  riscvPath: string | null;
  searchDirs: string[];
  managedBinDir?: string | null;
}

export interface QemuDownloadManifest {
  tag: string;
  url: string;
  sha256: string;
  filename: string;
  targetOs: string;
  targetArch: string;
  supported: boolean;
  releasePage: string;
}

export interface QemuDownloadProgress {
  stage: "preparing" | "downloading" | "verifying" | "extracting" | "done" | string;
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  message: string;
}

export type FirmwareFormat = "ihx" | "hex" | "elf" | "bin" | "esp-flash";

export type FirmwareLoadRequest =
  | {
      kind: "bytes";
      format: FirmwareFormat;
      data: Uint8Array | string;
      baseAddr?: number;
    }
  | {
      kind: "file";
      path: string;
      format: FirmwareFormat;
      modelId?: string;
      baseAddr?: number;
      autoReload?: boolean;
    };

/** 统一前后端调试接口（WASM Worker 与 Tauri invoke 双实现，方法签名完全一致） */
export interface SimulatorBackend {
  clockHz: number;
  cyclesPerMachine: number;
  speedMultiplier: number;

  onReady?: () => void;
  onFrame?: (payload: FramePayload) => void;
  onUartTx?: (text: string, rawBytes: Uint8Array) => void;
  onBreakpoint?: (pc: number) => void;
  onHexReloaded?: (info: { path: string; bytes: number }) => void;
  onError?: (msg: string) => void;

  play(): void;
  pause(): void;
  step(): void;
  reset(): void;
  setBreakpoint(addr: number, enabled: boolean): void;
  setPortIn(port: number, value: number): void;
  setPortKeypadMask(port: number, mask: number): void;
  setPinInput?(pinId: number, level: number, analogMv?: number): void;
  sendUartText(text: string): void;
  /** 注入原始字节流到 8051 串口 RX FIFO（HEX 发送模式） */
  sendUartBytes(bytes: Uint8Array): void;
  loadFirmware(req: FirmwareLoadRequest): Promise<void>;
  /** 桌面端原生能力（仅 Tauri 后端实现） */
  pickFile?(title: string, filterName: string, extensions: string[]): Promise<string | null>;
  compileAndLoadC?(cPath: string): Promise<CompileResult>;
  saveAndCompileC?(fileName: string, content: string, filePath?: string | null): Promise<CompileResult>;
  detectToolchains?(): Promise<ToolchainInfo[]>;
  startGdbServer?(port?: number): Promise<GdbServerStatus>;
  stopGdbServer?(): Promise<GdbServerStatus>;
  getGdbServerStatus?(): Promise<GdbServerStatus>;
  getDebugInfo?(): Promise<DebugInfo>;
  readBoardJson?(path: string): Promise<string>;
  /** 反汇编 start_pc 开始的 count 条指令，返回 TSV 文本（reqId 并发安全） */
  disassemble(startPc: number, count: number): Promise<string>;
  /** 读取 ROM/Flash(0) / XRAM/SRAM(1) / 物理总线及MMIO(2) 指定区域 */
  readMemory(space: 0 | 1 | 2, addr: number, len: number): Promise<Uint8Array>;
  /** 暂停态调试改值：写 IRAM(0) / SFR(1) / XRAM(2) / PC(3) */
  writeRegisterOrMem(space: 0 | 1 | 2 | 3, addr: number, value: number): void;
  /** 加载 .cdb 调试信息（Web 端拖入，Tauri 端由 sim_compile_and_load_c 完成） */
  loadCdb?(cdb: string): void;
  /** 查询 PC 对应的 C 源码位置 "file\tline"（无映射则空串） */
  lookupPc(pc: number): Promise<string>;
  /** C 源码行设/取消断点，返回绑定 ROM/Flash 地址（INVALID_BREAKPOINT_ADDR 表示无映射） */
  toggleSourceBreakpoint(file: string, line: number, enabled: boolean): Promise<number>;
  /** C 源码级单步：0 into / 1 over / 2 out */
  stepSource(mode: 0 | 1 | 2): Promise<void>;
  /** 获取 .cdb 全局变量表 TSV："name\tspace\taddr" */
  getGlobals(): Promise<string>;
  /** 获取当前调用栈 TSV："pc_hex\tsp_hex\tfunc\toffset\tfile\tline" */
  getCallStack(): Promise<string>;
  /** 获取指定帧局部变量 TSV："name\tlocation\tsize\tvalue_hex\tis_param" */
  getFrameLocals(frameIdx: number): Promise<string>;
  /** 按需拉取最新 404B 快照（零周期推进），供寄存器面板双击改值后局部刷新 */
  fetchSnapshot(): Promise<CpuSnapshot>;
  /** 获取内置 MCU 型号列表 */
  listMcuProfiles(): Promise<McuProfileInfo[]>;
  /** 获取当前激活 MCU 型号配置档案 */
  getMcuProfile(): Promise<McuProfileInfo>;
  /** 切换当前仿真内核 MCU 型号 */
  setMcuModel(modelId: string): Promise<McuProfileInfo>;
  /** 挂载/替换核心总线器件（换行分隔，空串卸载） */
  setBusDevices(spec: string): void;
  /** 设置总线器件参数（如 temp_mc / epoch / clear） */
  setBusDeviceParam(index: number, key: string, value: number): void;
  /** 查询总线器件当前状态串 */
  getBusDeviceState(index: number): Promise<string>;
  /** 桌面 QEMU 虚拟 Wi-Fi 与端口转发控制 */
  wifiControl?(req: WifiControlRequest): Promise<WifiControlResponse>;
  /** 查询桌面端 QEMU 运行时状态 */
  getQemuStatus?(): Promise<QemuRuntimeStatus>;
  /** 手动指定本地 QEMU 可执行文件路径 */
  setQemuPath?(path: string): Promise<QemuRuntimeStatus>;
  /** 查询当前平台推荐的官方 QEMU 下载清单 */
  getQemuManifest?(arch?: string): Promise<QemuDownloadManifest>;
  /** 应用内下载并安装 QEMU 运行时（可通过回调接收进度事件） */
  downloadQemuRuntime?(
    onProgress?: (p: QemuDownloadProgress) => void,
    arch?: string,
  ): Promise<QemuRuntimeStatus>;
  /** 取消正在进行的 QEMU 下载任务 */
  cancelQemuDownload?(): Promise<void>;

  dispose(): void;
}
export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function createSimulatorBackend(): SimulatorBackend {
  return isTauriEnv() ? new TauriSimulatorBackend() : new WasmSimulatorBackend();
}

export { ArchId } from "./protocol";
export type { CpuSnapshot, FramePayload };
export type { McuProfileInfo, McuSfrDef, McuFeatures } from "./mcu";
