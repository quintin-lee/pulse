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

/** 仿真引擎核心控制接口（运行/步进/复位/固件/引脚/串口/MCU 切换/总线器件） */
export interface SimEngineBackend {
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
  setPortIn(port: number, value: number): void;
  setPortKeypadMask(port: number, mask: number): void;
  setPinInput(pinId: number, level: number, analogMv?: number): void;
  sendUartText(text: string): void;
  /** 注入原始字节流到串口 RX FIFO（HEX 发送模式） */
  sendUartBytes(bytes: Uint8Array): void;
  loadFirmware(req: FirmwareLoadRequest): Promise<void>;
  /** 按需拉取最新快照（零周期推进），供面板局部刷新 */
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
  /** 运行时加载声明式 JSON 外设插件（WASM / 桌面全端通用） */
  loadDeclarativePlugin?(manifestJson: string): Promise<string>;
  /** 运行时加载原生 C-ABI v1 动态库外设插件（仅桌面端 Tauri） */
  loadNativePlugin?(path: string, spec: string): Promise<string>;
  /** 查询当前已挂载的核心外设插件 JSON 列表 */
  listLoadedPlugins?(): Promise<string>;
  /** 清空全部核心外设插件 */
  clearPlugins?(): void;
  /** 绑定 SPI 彩色 TFT 显示屏 */
  attachTft(params: TftAttachParams): void;
  /** 解绑当前 TFT 显示屏 */
  detachTft(): void;
  /** 拉取当前 TFT 脏矩形 RGBA 帧；无变化返回 null */
  takeTftDirtyFrame(): Promise<TftDirtyFrame | null>;
  /** 启用或关闭 USART/SPI/I2C/ADC 周期级时序 */
  setCycleAccurateTiming?(enabled: boolean): void;
  getCycleAccurateTiming?(): Promise<boolean>;
  /** 启用/关闭 ETH 虚拟 LAN 应答器（ARP/ICMP/DHCP） */
  configureEthLan?(enabled: boolean): Promise<string>;
  /** 挂载 SDHC 内存镜像（空数组挂载 1MB 空白卡） */
  configureSdImage?(data: Uint8Array): Promise<string>;
  detachSdImage?(): void;
  exportSdImage?(): Promise<Uint8Array>;
  /** 配置虚拟 USB 主机模式（off | cdc | hid | msc） */
  configureUsbHost?(mode: "off" | "cdc" | "hid" | "msc"): Promise<string>;
  usbHostWrite?(data: Uint8Array): void;
  usbHostTakeRx?(): Promise<Uint8Array>;
  /** 挂载 DCMI 彩条源或 P6 PPM 静态图像及可选 SCCB 传感器 */
  configureCameraBars?(width: number, height: number, sensor: "none" | "ov2640" | "ov7670"): Promise<string>;
  configureCameraPpm?(ppmBytes: Uint8Array, sensor: "none" | "ov2640" | "ov7670"): Promise<string>;
  detachCamera?(): void;
  dcmiTriggerCapture?(): Promise<boolean>;
  dcmiPreviewFrame?(): Promise<DcmiPreviewFrame | null>;
  dispose(): void;
}

export interface TftAttachParams {
  controller: "st7789" | "ili9341" | "st7735" | "gc9a01";
  width: number;
  height: number;
  xOffset: number;
  yOffset: number;
  round: boolean;
  spiChannel: number;
  dcPin: number;
  csPin: number;
  rstPin: number;
  blPin: number;
}

export interface TftDirtyFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface DcmiPreviewFrame {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** 解码后端返回的 `[w, h] (u16 LE) + RGBA8888` DCMI 预览帧 */
export function decodeDcmiPreviewFrame(bytes: Uint8Array | ArrayBuffer): DcmiPreviewFrame | null {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < 4) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const width = dv.getUint16(0, true);
  const height = dv.getUint16(2, true);
  const expected = width * height * 4;
  if (width === 0 || height === 0 || buf.byteLength < 4 + expected) return null;
  return { width, height, rgba: buf.subarray(4, 4 + expected) };
}

/** 解码后端返回的 `[x, y, w, h] (u16 LE) + RGBA8888` 脏矩形字节流 */
export function decodeTftDirtyFrame(bytes: Uint8Array | ArrayBuffer): TftDirtyFrame | null {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < 8) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const x = dv.getUint16(0, true);
  const y = dv.getUint16(2, true);
  const width = dv.getUint16(4, true);
  const height = dv.getUint16(6, true);
  const expected = width * height * 4;
  if (width === 0 || height === 0 || buf.byteLength < 8 + expected) return null;
  return { x, y, width, height, rgba: buf.subarray(8, 8 + expected) };
}

/** 调试器能力接口（断点/反汇编/内存读写/源码调试/调用栈/GDB） */
export interface DebugBackend {
  setBreakpoint(addr: number, enabled: boolean): void;
  /** 反汇编 start_pc 开始的 count 条指令，返回 TSV 文本（reqId 并发安全） */
  disassemble(startPc: number, count: number): Promise<string>;
  /** 读取 ROM/Flash(0) / XRAM/SRAM(1) / 物理总线及MMIO(2) 指定区域 */
  readMemory(space: 0 | 1 | 2, addr: number, len: number): Promise<Uint8Array>;
  /** 暂停态调试改值：写 IRAM(0) / SFR(1) / XRAM(2) / PC(3) */
  writeRegisterOrMem(space: 0 | 1 | 2 | 3, addr: number, value: number): void | Promise<void>;
  /** 加载 .cdb 调试信息（Web 端拖入，Tauri 端由 sim_compile_and_load_c 完成） */
  loadCdb(cdb: string): void;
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
  getDebugInfo(): Promise<DebugInfo>;
  startGdbServer?(port?: number): Promise<GdbServerStatus>;
  stopGdbServer?(): Promise<GdbServerStatus>;
  getGdbServerStatus?(): Promise<GdbServerStatus>;
}

/** 桌面端原生工具链与文件对话框能力 */
export interface DesktopToolchainBackend {
  pickFile?(title: string, filterName: string, extensions: string[]): Promise<string | null>;
  compileAndLoadC?(cPath: string): Promise<CompileResult>;
  saveAndCompileC?(fileName: string, content: string, filePath?: string | null): Promise<CompileResult>;
  detectToolchains?(): Promise<ToolchainInfo[]>;
  readBoardJson?(path: string): Promise<string>;
}

/** 桌面端 QEMU 运行时管理与虚拟 Wi-Fi 控制能力 */
export interface QemuRuntimeBackend {
  wifiControl?(req: WifiControlRequest): Promise<WifiControlResponse>;
  getQemuStatus?(): Promise<QemuRuntimeStatus>;
  setQemuPath?(path: string): Promise<QemuRuntimeStatus>;
  getQemuManifest?(arch?: string): Promise<QemuDownloadManifest>;
  downloadQemuRuntime?(
    onProgress?: (p: QemuDownloadProgress) => void,
    arch?: string,
  ): Promise<QemuRuntimeStatus>;
  cancelQemuDownload?(): Promise<void>;
}

/** 统一前后端组合接口（WASM Worker 与 Tauri invoke 双实现，方法签名完全一致） */
export interface SimulatorBackend
  extends SimEngineBackend,
    DebugBackend,
    DesktopToolchainBackend,
    QemuRuntimeBackend {}
export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function createSimulatorBackend(): SimulatorBackend {
  return isTauriEnv() ? new TauriSimulatorBackend() : new WasmSimulatorBackend();
}

export { ArchId } from "./protocol";
export type { CpuSnapshot, FramePayload };
export type { McuProfileInfo, McuSfrDef, McuFeatures } from "./mcu";
