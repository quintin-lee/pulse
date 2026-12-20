import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  EventKind,
  INVALID_BREAKPOINT_ADDR,
  decodeFrame,
  decodeSnapshot,
  type CpuSnapshot,
} from "./protocol";
import type { FramePayload } from "./wasmBackend";
import type {
  CompileResult,
  DebugInfo,
  GdbServerStatus,
  QemuDownloadManifest,
  QemuDownloadProgress,
  QemuRuntimeStatus,
  SimulatorBackend,
  ToolchainInfo,
  WifiControlRequest,
  WifiControlResponse,
} from "./index";
import type { McuProfileInfo } from "./mcu";

export class TauriSimulatorBackend implements SimulatorBackend {
  private running = false;
  private inFlight = false;
  private rafId = 0;
  private lastTs = 0;
  private unlistenReload?: UnlistenFn;
  /** 上一帧 totalCycles（用于计算真实 deltaCycles，复位时重置为 0） */
  private prevTotalCycles = 0n;

  private _clockHz = 11_059_200;
  public cyclesPerMachine = 12;
  public speedMultiplier = 1.0;

  public get clockHz(): number {
    return this._clockHz;
  }

  public set clockHz(hz: number) {
    if (Number.isFinite(hz) && hz > 0) {
      this._clockHz = hz;
      void invoke("sim_set_clock_hz", { hz: Math.round(hz) });
    }
  }

  private textEncoder = new TextEncoder();
  private textDecoder = new TextDecoder("utf-8", { fatal: false });

  public onReady?: () => void;
  public onFrame?: (payload: FramePayload) => void;
  public onUartTx?: (text: string, rawBytes: Uint8Array) => void;
  public onBreakpoint?: (pc: number) => void;
  public onHexReloaded?: (info: { path: string; bytes: number }) => void;
  public onError?: (msg: string) => void;

  constructor() {
    listen<{ path: string; bytes: number }>("pulse51://hex-reloaded", (ev) => {
      this.prevTotalCycles = 0n;
      this.onHexReloaded?.(ev.payload);
      // 热重载后拉取最新复位快照刷新 UI（无论此前是否运行）
      if (!this.running) {
        void this.pullFrame("sim_fetch_snapshot", {});
      }
    }).then((fn) => {
      this.unlistenReload = fn;
    });
    // 拉取初始复位快照并触发 onReady，与 WasmSimulatorBackend 对齐
    void this.pullFrame("sim_reset", {}).then(
      () => this.onReady?.(),
      (err: unknown) => {
        this.onError?.(`Tauri 初始化失败: ${String(err)}`);
      },
    );
  }

  private handleBinaryFrame(buf: ArrayBuffer) {
    const raw = new Uint8Array(buf);
    const { snapshot, events } = decodeFrame(raw);

    // 用真实周期差驱动外设（断点暂停 / 单步时精确），而非预算值
    const deltaCycles = Number(snapshot.totalCycles - this.prevTotalCycles);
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
    }
    this.onFrame?.({ snapshot, events, frameCycles: deltaCycles });
  }

  private async pullFrame(cmd: string, args: Record<string, unknown>) {
    const buf = await invoke<ArrayBuffer>(cmd, args);
    this.handleBinaryFrame(buf);
  }

  /** 桌面端专属：弹出系统原生文件选择框 */
  public async pickFile(
    title: string,
    filterName: string,
    extensions: string[],
  ): Promise<string | null> {
    return invoke<string | null>("sim_pick_file", { title, filterName, extensions });
  }

  /** 桌面端专属：加载本地 .hex 并自动监听编译器重新生成 */
  public async loadHexFile(path: string, autoReload = true) {
    this.pause();
    this.prevTotalCycles = 0n;
    await this.pullFrame("sim_load_hex_file", { path, autoReload });
  }

  /** 桌面端专属：调用本地 sdcc --debug 编译 .c 并自动加载 .ihx / .cdb */
  public async compileAndLoadC(cPath: string): Promise<CompileResult> {
    this.pause();
    this.prevTotalCycles = 0n;
    const res = await invoke<CompileResult>("sim_compile_and_load_c", { cPath });
    await this.pullFrame("sim_fetch_snapshot", {});
    return res;
  }

  /** 桌面端专属：保存内置编辑器修改并调用本地 sdcc 编译加载 */
  public async saveAndCompileC(
    fileName: string,
    content: string,
    filePath?: string | null,
  ): Promise<CompileResult> {
    this.pause();
    this.prevTotalCycles = 0n;
    const res = await invoke<CompileResult>("sim_save_and_compile_c", {
      fileName,
      content,
      filePath: filePath ?? null,
    });
    await this.pullFrame("sim_fetch_snapshot", {});
    return res;
  }

  /** 桌面端专属：探测宿主机已安装的多架构 C 编译器 */
  public async detectToolchains(): Promise<ToolchainInfo[]> {
    return invoke<ToolchainInfo[]>("sim_detect_toolchains", {});
  }

  /** 桌面端专属：读取当前 .cdb 中的所有源文件文本与可设断点行 */
  public async getDebugInfo(): Promise<DebugInfo> {
    return invoke<DebugInfo>("sim_debug_info", {});
  }

  /** 桌面端专属：读取拖入窗口的 .json 板卡配置文本 */
  public async readBoardJson(path: string): Promise<string> {
    return invoke<string>("sim_read_board_json", { path });
  }

  public play() {
    if (this.running) return;
    this.running = true;
    this.lastTs = performance.now();
    this.loop(this.lastTs);
  }

  public pause() {
    const wasRunning = this.running;
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (wasRunning) {
      void invoke<ArrayBuffer>("sim_pause")
        .then((buf) => this.handleBinaryFrame(buf))
        .catch(() => {});
    }
  }

  public step() {
    this.pause();
    void this.pullFrame("sim_step", {});
  }

  public reset() {
    this.pause();
    this.prevTotalCycles = 0n;
    void this.pullFrame("sim_reset", {});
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

  /** 通用单引脚电平/模拟输入（level: 0=Low, 1=High, 2=Floating, 3=Analog） */
  public setPinInput(pinId: number, level: number, analogMv = 0) {
    void invoke("sim_set_pin_input", { pinId, level, analogMv });
  }

  public sendUartText(text: string) {
    const bytes = Array.from(this.textEncoder.encode(text));
    void invoke("sim_uart_rx", { bytes });
  }

  /** 注入原始字节流到 8051 串口 RX FIFO（HEX 发送模式） */
  public sendUartBytes(bytes: Uint8Array) {
    void invoke("sim_uart_rx", { bytes: Array.from(bytes) });
  }

  /** 加载 hex 文本（Web 端 loadHex 对齐；Tauri 桌面端通常走 loadHexFile） */
  public async loadHex(hex: string) {
    this.pause();
    this.prevTotalCycles = 0n;
    // 将 hex 字符串通过 Tauri 写入临时文件再走 loadHexFile 路径
    const buf = await invoke<ArrayBuffer>("sim_load_hex_text", { hex });
    this.handleBinaryFrame(buf);
  }

  public async loadFirmwareBytes(
    format: "ihx" | "elf" | "bin" | "esp-flash",
    data: Uint8Array,
    baseAddr = 0,
  ) {
    this.pause();
    this.prevTotalCycles = 0n;
    const buf = await invoke<ArrayBuffer>("sim_load_firmware_bytes", {
      format,
      data: Array.from(data),
      baseAddr,
    });
    this.handleBinaryFrame(buf);
  }

  /** 桌面端专属：加载本地 .elf / .bin / .hex 固件路径 */
  public async loadFirmwareFile(
    path: string,
    format: string,
    modelId?: string,
    baseAddr?: number,
  ) {
    this.pause();
    this.prevTotalCycles = 0n;
    const buf = await invoke<ArrayBuffer>("sim_load_firmware", {
      modelId: modelId ?? null,
      format,
      path,
      baseAddr: baseAddr ?? null,
    });
    this.handleBinaryFrame(buf);
  }

  /** 桌面端专属：反汇编从 start_pc 开始的 count 条指令 */
  public async disassemble(startPc: number, count: number): Promise<string> {
    return invoke<string>("sim_disassemble", { startPc, count });
  }

  /** 桌面端专属：启动/停止/查询本地 GDB RSP Server */
  public async startGdbServer(port = 3333): Promise<GdbServerStatus> {
    return invoke<GdbServerStatus>("sim_gdb_server_start", { port });
  }

  public async stopGdbServer(): Promise<GdbServerStatus> {
    return invoke<GdbServerStatus>("sim_gdb_server_stop", {});
  }

  public async getGdbServerStatus(): Promise<GdbServerStatus> {
    return invoke<GdbServerStatus>("sim_gdb_server_status", {});
  }

  /** 读取 ROM/Flash(0) / XRAM/SRAM(1) / 物理总线及MMIO(2) 指定区域 */
  public async readMemory(space: 0 | 1 | 2, addr: number, len: number): Promise<Uint8Array> {
    const buf = await invoke<ArrayBuffer>("sim_read_memory", { space, addr, len });
    return new Uint8Array(buf);
  }

  /** 暂停态调试改值：写 IRAM(0) / SFR(1) / XRAM(2) / PC(3) */
  public writeRegisterOrMem(space: 0 | 1 | 2 | 3, addr: number, value: number) {
    void invoke("sim_write_register_or_mem", { space, addr, value });
  }

  /** 加载 .cdb 调试信息 */
  public loadCdb(cdb: string) {
    void invoke("sim_load_cdb", { cdb });
  }

  /** 查询 PC 对应的 C 源码位置（无映射则空串） */
  public async lookupPc(pc: number): Promise<string> {
    const loc = await invoke<{ file: string; line: number } | null>("sim_lookup_pc", { pc });
    return loc ? `${loc.file}\t${loc.line}` : "";
  }

  /** C 源码行设/取消断点，返回绑定地址（INVALID_BREAKPOINT_ADDR 表示无映射） */
  public async toggleSourceBreakpoint(
    file: string,
    line: number,
    enabled: boolean,
  ): Promise<number> {
    const addr = await invoke<number | null>("sim_toggle_source_breakpoint", { file, line, enabled });
    return addr ?? INVALID_BREAKPOINT_ADDR;
  }

  /** C 源码级单步：0 into / 1 over / 2 out */
  public async stepSource(mode: 0 | 1 | 2): Promise<void> {
    const modeStr = mode === 1 ? "over" : mode === 2 ? "out" : "into";
    const buf = await invoke<ArrayBuffer>("sim_step_source", { mode: modeStr });
    this.handleBinaryFrame(buf);
  }

  /** 获取 .cdb 全局变量表 TSV："name\tspace\taddr" */
  public async getGlobals(): Promise<string> {
    return invoke<string>("sim_get_globals");
  }

  /** 获取当前调用栈 TSV："pc_hex\tsp_hex\tfunc\toffset\tfile\tline" */
  public async getCallStack(): Promise<string> {
    return invoke<string>("sim_get_call_stack");
  }

  /** 获取指定调用帧局部变量 TSV："name\tlocation\tsize\tvalue_hex\tis_param" */
  public async getFrameLocals(frameIdx: number): Promise<string> {
    return invoke<string>("sim_get_frame_locals", { frameIdx });
  }

  /** 按需拉取最新帧快照（零周期推进，不清除事件） */
  public async fetchSnapshot(): Promise<CpuSnapshot> {
    const buf = await invoke<ArrayBuffer>("sim_fetch_snapshot", {});
    return decodeSnapshot(new Uint8Array(buf));
  }

  public async listMcuProfiles(): Promise<McuProfileInfo[]> {
    const json = await invoke<string>("sim_list_mcu_profiles", {});
    return JSON.parse(json) as McuProfileInfo[];
  }

  public async getMcuProfile(): Promise<McuProfileInfo> {
    const json = await invoke<string>("sim_get_mcu_profile", {});
    return JSON.parse(json) as McuProfileInfo;
  }

  public async setMcuModel(modelId: string): Promise<McuProfileInfo> {
    this.pause();
    this.prevTotalCycles = 0n;
    const json = await invoke<string>("sim_set_mcu_model", { modelId });
    const profile = JSON.parse(json) as McuProfileInfo;
    this.cyclesPerMachine = profile.cyclesPerMachine;
    await this.pullFrame("sim_fetch_snapshot", {});
    return profile;
  }

  public setBusDevices(spec: string) {
    void invoke("sim_set_bus_devices", { spec });
  }

  public setBusDeviceParam(index: number, key: string, value: number) {
    void invoke("sim_set_bus_device_param", { index, key, value });
  }

  public getBusDeviceState(index: number): Promise<string> {
    return invoke<string>("sim_get_bus_device_state", { index });
  }

  public wifiControl(req: WifiControlRequest): Promise<WifiControlResponse> {
    return invoke<WifiControlResponse>("sim_wifi_control", { req });
  }

  public getQemuStatus(): Promise<QemuRuntimeStatus> {
    return invoke<QemuRuntimeStatus>("sim_qemu_status");
  }

  public setQemuPath(path: string): Promise<QemuRuntimeStatus> {
    return invoke<QemuRuntimeStatus>("sim_set_qemu_path", { path });
  }

  public getQemuManifest(arch?: string): Promise<QemuDownloadManifest> {
    return invoke<QemuDownloadManifest>("sim_qemu_manifest", arch ? { arch } : {});
  }

  public async downloadQemuRuntime(
    onProgress?: (p: QemuDownloadProgress) => void,
    arch?: string,
  ): Promise<QemuRuntimeStatus> {
    const unlisten = onProgress
      ? await listen<QemuDownloadProgress>("pulse51://qemu-download-progress", (ev) => {
          onProgress(ev.payload);
        })
      : undefined;
    try {
      return await invoke<QemuRuntimeStatus>("sim_qemu_download", arch ? { arch } : {});
    } finally {
      unlisten?.();
    }
  }

  public async cancelQemuDownload(): Promise<void> {
    await invoke("sim_qemu_download_cancel");
  }

  private loop = (now: number) => {
    if (!this.running) return;
    const dtMs = Math.min(now - this.lastTs, 50);
    this.lastTs = now;

    if (!this.inFlight && dtMs > 0) {
      const budget = Math.max(
        1,
        Math.floor((dtMs * (this.clockHz / this.cyclesPerMachine) / 1000) * this.speedMultiplier),
      );
      this.inFlight = true;
      invoke<ArrayBuffer>("sim_run_frame", { budget })
        .then((buf) => this.handleBinaryFrame(buf))
        .catch((err: unknown) => {
          this.pause();
          this.onError?.(`仿真执行失败: ${String(err)}`);
        })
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
}
