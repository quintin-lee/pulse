import { BaseSimulatorBackend, type FramePayload } from "./baseBackend";
import type { McuProfileInfo } from "./mcu";
import {
  decodeDcmiPreviewFrame,
  decodeTftDirtyFrame,
  type DcmiPreviewFrame,
  type DebugInfo,
  type FirmwareLoadRequest,
  type SimulatorBackend,
  type TftAttachParams,
  type TftDirtyFrame,
} from "./index";
import {
  decodeSnapshot,
  type CpuSnapshot,
  type WorkerCommand,
  type WorkerMessage,
} from "./protocol";

export type { FramePayload };

type PendingReq =
  | { kind: "loadFirmware"; resolve: () => void; reject: (err: Error) => void }
  | { kind: "disasm"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "readMemory"; resolve: (v: Uint8Array) => void; reject?: (err: Error) => void }
  | { kind: "lookupPc"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "toggleSourceBreakpoint"; resolve: (v: number) => void; reject?: (err: Error) => void }
  | { kind: "stepSource"; resolve: () => void; reject?: (err: Error) => void }
  | { kind: "getGlobals"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "getDebugInfo"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "getCallStack"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "getFrameLocals"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "fetchFrame"; resolve: (v: Uint8Array) => void; reject?: (err: Error) => void }
  | { kind: "listMcuProfiles"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "getMcuProfile"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "setMcuModel"; resolve: (v: string) => void; reject: (err: Error) => void }
  | { kind: "getBusDeviceState"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "loadDeclarativePlugin"; resolve: (v: string) => void; reject: (err: Error) => void }
  | { kind: "listLoadedPlugins"; resolve: (v: string) => void; reject?: (err: Error) => void }
  | { kind: "takeTftDirtyFrame"; resolve: (v: TftDirtyFrame | null) => void; reject?: (err: Error) => void }
  | { kind: "getCycleAccurateTiming"; resolve: (v: boolean) => void; reject?: (err: Error) => void }
  | { kind: "configureBackend"; resolve: (v: string) => void; reject: (err: Error) => void }
  | { kind: "exportSdImage"; resolve: (v: Uint8Array) => void; reject?: (err: Error) => void }
  | { kind: "usbHostTakeRx"; resolve: (v: Uint8Array) => void; reject?: (err: Error) => void }
  | { kind: "dcmiTriggerCapture"; resolve: (v: boolean) => void; reject?: (err: Error) => void }
  | { kind: "dcmiPreviewFrame"; resolve: (v: DcmiPreviewFrame | null) => void; reject?: (err: Error) => void };

export class WasmSimulatorBackend extends BaseSimulatorBackend implements SimulatorBackend {
  private worker: Worker;
  private reqCounter = 0;
  private pendingReqs = new Map<number, PendingReq>();

  constructor() {
    super();
    this.worker = new Worker(new URL("./sim.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onmessage = (e: MessageEvent<WorkerMessage>) => this.handleMessage(e.data);
    this.worker.onerror = (e: ErrorEvent) => {
      this.pause();
      this.inFlight = false;
      this.onError?.(`WASM Worker 错误: ${e.message || "未知错误"}`);
    };
    this.worker.onmessageerror = () => {
      this.pause();
      this.inFlight = false;
      this.onError?.("WASM Worker 消息反序列化失败");
    };
  }

  protected onClockHzChanged(hz: number): void {
    this.send({ type: "setClockHz", hz });
  }

  protected dispatchRunFrame(budget: number): void {
    this.send({ type: "runFrame", budget });
  }

  private send(cmd: WorkerCommand, transfer: Transferable[] = []) {
    this.worker.postMessage(cmd, transfer);
  }

  private withReq<Raw, T = Raw>(
    kind: PendingReq["kind"],
    build: (reqId: number) => WorkerCommand,
    mapFn: (payload: Raw) => T,
    timeoutMs = 5000,
    transfer: Transferable[] = [],
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const reqId = ++this.reqCounter;
      const timer = setTimeout(() => {
        if (this.pendingReqs.has(reqId)) {
          this.pendingReqs.delete(reqId);
          reject(new Error(`request ${reqId} timeout`));
        }
      }, timeoutMs);
      this.pendingReqs.set(reqId, {
        kind,
        resolve: (v: unknown) => {
          clearTimeout(timer);
          resolve(mapFn(v as Raw));
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      } as PendingReq);
      this.send(build(reqId), transfer);
    });
  }

  private settleReq<K extends PendingReq["kind"]>(reqId: number, kind: K, value?: unknown) {
    const req = this.pendingReqs.get(reqId);
    if (req && req.kind === kind) {
      this.pendingReqs.delete(reqId);
      (req.resolve as (v: unknown) => void)(value);
    }
  }

  private rejectReq<K extends PendingReq["kind"]>(reqId: number, kind: K, message: string) {
    const req = this.pendingReqs.get(reqId);
    if (req && req.kind === kind) {
      this.pendingReqs.delete(reqId);
      req.reject?.(new Error(message));
    }
  }

  private handleMessage(msg: WorkerMessage) {
    switch (msg.type) {
      case "ready":
        this.onReady?.();
        break;
      case "loaded":
        this.settleReq(msg.reqId, "loadFirmware");
        break;
      case "loadError":
        this.rejectReq(msg.reqId, "loadFirmware", msg.message);
        break;
      case "error":
        this.pause();
        this.inFlight = false;
        this.onError?.(msg.message);
        break;
      case "frame":
        this.inFlight = false;
        this.processWireFrame(msg.frame);
        break;
      case "disasm":
        this.settleReq(msg.reqId, "disasm", msg.tsv);
        break;
      case "readMemory":
        this.settleReq(msg.reqId, "readMemory", msg.data);
        break;
      case "lookupPc":
        this.settleReq(msg.reqId, "lookupPc", msg.tsv);
        break;
      case "toggleSourceBreakpoint":
        this.settleReq(msg.reqId, "toggleSourceBreakpoint", msg.addr);
        break;
      case "stepSource":
        this.settleReq(msg.reqId, "stepSource");
        break;
      case "getGlobals":
        this.settleReq(msg.reqId, "getGlobals", msg.tsv);
        break;
      case "debugInfo":
        this.settleReq(msg.reqId, "getDebugInfo", msg.json);
        break;
      case "getCallStack":
        this.settleReq(msg.reqId, "getCallStack", msg.tsv);
        break;
      case "getFrameLocals":
        this.settleReq(msg.reqId, "getFrameLocals", msg.tsv);
        break;
      case "fetchFrame":
        this.settleReq(msg.reqId, "fetchFrame", msg.snapshot);
        break;
      case "mcuProfiles":
        this.settleReq(msg.reqId, "listMcuProfiles", msg.json);
        break;
      case "mcuProfile":
        this.settleReq(msg.reqId, "getMcuProfile", msg.json);
        break;
      case "mcuModelSet":
        this.settleReq(msg.reqId, "setMcuModel", msg.json);
        break;
      case "mcuModelError":
        this.rejectReq(msg.reqId, "setMcuModel", msg.message);
        break;
      case "busDeviceState":
        this.settleReq(msg.reqId, "getBusDeviceState", msg.state);
        break;
      case "pluginLoaded":
        this.settleReq(msg.reqId, "loadDeclarativePlugin", msg.summary);
        break;
      case "pluginError":
        this.rejectReq(msg.reqId, "loadDeclarativePlugin", msg.message);
        break;
      case "pluginsListed":
        this.settleReq(msg.reqId, "listLoadedPlugins", msg.json);
        break;
      case "tftDirtyFrame":
        this.settleReq(msg.reqId, "takeTftDirtyFrame", decodeTftDirtyFrame(msg.bytes));
        break;
      case "cycleAccurateTiming":
        this.settleReq(msg.reqId, "getCycleAccurateTiming", msg.enabled);
        break;
      case "backendConfigured":
        this.settleReq(msg.reqId, "configureBackend", msg.summary);
        break;
      case "backendError":
        this.rejectReq(msg.reqId, "configureBackend", msg.message);
        break;
      case "sdImageExported":
        this.settleReq(msg.reqId, "exportSdImage", msg.bytes);
        break;
      case "usbHostRx":
        this.settleReq(msg.reqId, "usbHostTakeRx", msg.bytes);
        break;
      case "dcmiCaptureTriggered":
        this.settleReq(msg.reqId, "dcmiTriggerCapture", msg.captured);
        break;
      case "dcmiPreviewFrame":
        this.settleReq(msg.reqId, "dcmiPreviewFrame", decodeDcmiPreviewFrame(msg.bytes));
        break;
    }
  }

  public loadFirmware(req: FirmwareLoadRequest): Promise<void> {
    if (req.kind === "file") {
      return Promise.reject(new Error("Web/WASM 后端不支持直接按本地路径加载固件"));
    }
    this.pause();
    this.prevTotalCycles = 0n;
    const raw =
      typeof req.data === "string"
        ? new TextEncoder().encode(req.data)
        : new Uint8Array(req.data);
    const baseAddr = req.baseAddr ?? 0;
    return this.withReq(
      "loadFirmware",
      (reqId) => ({ type: "loadFirmware", format: req.format, data: raw, baseAddr, reqId }),
      () => undefined,
      5000,
      [raw.buffer],
    );
  }

  public step() {
    this.pause();
    this.send({ type: "step" });
  }

  public reset() {
    this.pause();
    this.resetCycleCounter();
    this.send({ type: "reset" });
  }

  public setBreakpoint(addr: number, enabled: boolean) {
    this.send({ type: "setBreakpoint", addr, enabled });
  }

  public setPortIn(port: number, value: number) {
    this.send({ type: "setPortIn", port, value });
  }

  /** 设置指定端口的 4×4 矩阵键盘按键掩码（bit (r*4+c) == 1 表示第 r 行第 c 列被按下） */
  public setPortKeypadMask(port: number, mask: number) {
    this.send({ type: "setKeypadMask", port, mask });
  }

  /** 通用单引脚电平/模拟输入（level: 0=Low, 1=High, 2=Floating, 3=Analog） */
  public setPinInput(pinId: number, level: number, analogMv = 0) {
    this.send({ type: "setPinInput", pinId, level, analogMv });
  }

  /** 终端用户输入字符串 -> 转字节流注入 8051 串口 RX FIFO */
  public sendUartText(text: string) {
    const bytes = this.textEncoder.encode(text);
    this.send({ type: "uartRx", bytes }, [bytes.buffer]);
  }

  /** 注入原始字节流到串口 RX FIFO（HEX 发送模式） */
  public sendUartBytes(bytes: Uint8Array) {
    const copy = new Uint8Array(bytes);
    this.send({ type: "uartRx", bytes: copy }, [copy.buffer]);
  }

  /** 反汇编从 start_pc 开始的 count 条指令，返回 TSV 文本（reqId 并发安全） */
  public disassemble(startPc: number, count: number): Promise<string> {
    return this.withReq(
      "disasm",
      (reqId) => ({ type: "disassemble", start_pc: startPc, count, reqId }),
      (tsv: string) => tsv,
    );
  }

  /** 读取 ROM/Flash(0) / XRAM/SRAM(1) / 物理总线及MMIO(2) 指定区域 */
  public readMemory(space: 0 | 1 | 2, addr: number, len: number): Promise<Uint8Array> {
    return this.withReq(
      "readMemory",
      (reqId) => ({ type: "readMemory", space, addr, len, reqId }),
      (data: Uint8Array) => data,
    );
  }

  /** 暂停态调试改值：写 IRAM(0) / SFR(1) / XRAM(2) / PC(3) */
  public writeRegisterOrMem(space: 0 | 1 | 2 | 3, addr: number, value: number) {
    this.send({ type: "writeRegisterOrMem", space, addr, value });
  }

  /** 加载 .cdb 调试信息 */
  public loadCdb(cdb: string) {
    this.send({ type: "loadCdb", cdb });
  }

  /** 查询 PC 对应的 C 源码位置 "file\tline"（无映射则空串） */
  public lookupPc(pc: number): Promise<string> {
    return this.withReq(
      "lookupPc",
      (reqId) => ({ type: "lookupPc", pc, reqId }),
      (tsv: string) => tsv,
    );
  }

  /** C 源码行设/取消断点，返回绑定 ROM/Flash 地址（INVALID_BREAKPOINT_ADDR = 0xFFFFFFFF 表示无映射） */
  public toggleSourceBreakpoint(
    file: string,
    line: number,
    enabled: boolean,
  ): Promise<number> {
    return this.withReq(
      "toggleSourceBreakpoint",
      (reqId) => ({ type: "toggleSourceBreakpoint", file, line, enabled, reqId }),
      (addr: number) => addr,
    );
  }

  /** C 源码级单步：0 into / 1 over / 2 out */
  public stepSource(mode: 0 | 1 | 2): Promise<void> {
    return this.withReq(
      "stepSource",
      (reqId) => ({ type: "stepSource", mode, reqId }),
      () => undefined,
      15000,
    );
  }

  /** 获取 .cdb 全局变量表 TSV："name\tspace\taddr" */
  public getGlobals(): Promise<string> {
    return this.withReq(
      "getGlobals",
      (reqId) => ({ type: "getGlobals", reqId }),
      (tsv: string) => tsv,
    );
  }

  public getCallStack(): Promise<string> {
    return this.withReq(
      "getCallStack",
      (reqId) => ({ type: "getCallStack", reqId }),
      (tsv: string) => tsv,
    );
  }

  public getFrameLocals(frameIdx: number): Promise<string> {
    return this.withReq(
      "getFrameLocals",
      (reqId) => ({ type: "getFrameLocals", frameIdx, reqId }),
      (tsv: string) => tsv,
    );
  }

  /** 按需拉取最新 Wire v2 快照（零周期推进），供寄存器面板双击改值后局部刷新 */
  public fetchSnapshot(): Promise<CpuSnapshot> {
    return this.withReq(
      "fetchFrame",
      (reqId) => ({ type: "fetchFrame", reqId }),
      (buf: Uint8Array) => decodeSnapshot(buf),
    );
  }

  public listMcuProfiles(): Promise<McuProfileInfo[]> {
    return this.withReq(
      "listMcuProfiles",
      (reqId) => ({ type: "listMcuProfiles", reqId }),
      (json: string) => JSON.parse(json) as McuProfileInfo[],
    );
  }

  public getMcuProfile(): Promise<McuProfileInfo> {
    return this.withReq(
      "getMcuProfile",
      (reqId) => ({ type: "getMcuProfile", reqId }),
      (json: string) => JSON.parse(json) as McuProfileInfo,
    );
  }

  public setMcuModel(modelId: string): Promise<McuProfileInfo> {
    this.pause();
    this.prevTotalCycles = 0n;
    return this.withReq(
      "setMcuModel",
      (reqId) => ({ type: "setMcuModel", modelId, reqId }),
      (json: string) => {
        const profile = JSON.parse(json) as McuProfileInfo;
        this.cyclesPerMachine = profile.cyclesPerMachine;
        return profile;
      },
    );
  }

  public setBusDevices(spec: string) {
    this.send({ type: "setBusDevices", spec });
  }

  public setBusDeviceParam(index: number, key: string, value: number) {
    this.send({ type: "setBusDeviceParam", index, key, value });
  }

  public getDebugInfo(): Promise<DebugInfo> {
    return this.withReq(
      "getDebugInfo",
      (reqId) => ({ type: "getDebugInfo", reqId }),
      (json: string) => JSON.parse(json) as DebugInfo,
    );
  }

  public getBusDeviceState(index: number): Promise<string> {
    return this.withReq(
      "getBusDeviceState",
      (reqId) => ({ type: "getBusDeviceState", index, reqId }),
      (state: string) => state,
    );
  }

  public loadDeclarativePlugin(manifestJson: string): Promise<string> {
    return this.withReq(
      "loadDeclarativePlugin",
      (reqId) => ({ type: "loadDeclarativePlugin", manifestJson, reqId }),
      (summary: string) => summary,
    );
  }

  public listLoadedPlugins(): Promise<string> {
    return this.withReq(
      "listLoadedPlugins",
      (reqId) => ({ type: "listLoadedPlugins", reqId }),
      (json: string) => json,
    );
  }

  public clearPlugins(): void {
    this.send({ type: "clearPlugins" });
  }

  public attachTft(params: TftAttachParams): void {
    this.send({ type: "attachTft", ...params });
  }

  public detachTft(): void {
    this.send({ type: "detachTft" });
  }

  public takeTftDirtyFrame(): Promise<TftDirtyFrame | null> {
    return this.withReq(
      "takeTftDirtyFrame",
      (reqId) => ({ type: "takeTftDirtyFrame", reqId }),
      (frame: TftDirtyFrame | null) => frame,
    );
  }

  public setCycleAccurateTiming(enabled: boolean): void {
    this.send({ type: "setCycleAccurateTiming", enabled });
  }

  public getCycleAccurateTiming(): Promise<boolean> {
    return this.withReq(
      "getCycleAccurateTiming",
      (reqId) => ({ type: "getCycleAccurateTiming", reqId }),
      (enabled: boolean) => enabled,
    );
  }

  public configureEthLan(enabled: boolean): Promise<string> {
    return this.withReq(
      "configureBackend",
      (reqId) => ({ type: "configureEthLan", enabled, reqId }),
      (summary: string) => summary,
    );
  }

  public configureSdImage(data: Uint8Array): Promise<string> {
    const copy = new Uint8Array(data);
    return this.withReq(
      "configureBackend",
      (reqId) => ({ type: "configureSdImage", data: copy, reqId }),
      (summary: string) => summary,
      10000,
      [copy.buffer],
    );
  }

  public detachSdImage(): void {
    this.send({ type: "detachSdImage" });
  }

  public exportSdImage(): Promise<Uint8Array> {
    return this.withReq(
      "exportSdImage",
      (reqId) => ({ type: "exportSdImage", reqId }),
      (bytes: Uint8Array) => bytes,
      10000,
    );
  }

  public configureUsbHost(mode: "off" | "cdc" | "hid" | "msc"): Promise<string> {
    return this.withReq(
      "configureBackend",
      (reqId) => ({ type: "configureUsbHost", mode, reqId }),
      (summary: string) => summary,
    );
  }

  public usbHostWrite(data: Uint8Array): void {
    const copy = new Uint8Array(data);
    this.send({ type: "usbHostWrite", data: copy }, [copy.buffer]);
  }

  public usbHostTakeRx(): Promise<Uint8Array> {
    return this.withReq(
      "usbHostTakeRx",
      (reqId) => ({ type: "usbHostTakeRx", reqId }),
      (bytes: Uint8Array) => bytes,
    );
  }

  public configureCameraBars(
    width: number,
    height: number,
    sensor: "none" | "ov2640" | "ov7670",
  ): Promise<string> {
    return this.withReq(
      "configureBackend",
      (reqId) => ({ type: "configureCameraBars", width, height, sensor, reqId }),
      (summary: string) => summary,
    );
  }

  public configureCameraPpm(
    ppmBytes: Uint8Array,
    sensor: "none" | "ov2640" | "ov7670",
  ): Promise<string> {
    const copy = new Uint8Array(ppmBytes);
    return this.withReq(
      "configureBackend",
      (reqId) => ({ type: "configureCameraPpm", ppmBytes: copy, sensor, reqId }),
      (summary: string) => summary,
      10000,
      [copy.buffer],
    );
  }

  public detachCamera(): void {
    this.send({ type: "detachCamera" });
  }

  public dcmiTriggerCapture(): Promise<boolean> {
    return this.withReq(
      "dcmiTriggerCapture",
      (reqId) => ({ type: "dcmiTriggerCapture", reqId }),
      (captured: boolean) => captured,
    );
  }

  public dcmiPreviewFrame(): Promise<DcmiPreviewFrame | null> {
    return this.withReq(
      "dcmiPreviewFrame",
      (reqId) => ({ type: "dcmiPreviewFrame", reqId }),
      (frame: DcmiPreviewFrame | null) => frame,
    );
  }

  public dispose() {
    this.pause();
    for (const req of this.pendingReqs.values()) {
      req.reject?.(new Error("backend disposed"));
    }
    this.pendingReqs.clear();
    this.worker.terminate();
  }
}
