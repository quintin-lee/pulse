import type { McuProfileInfo } from "./mcu";
import type {
  DebugInfo,
  FirmwareLoadRequest,
  QemuRuntimeStatus,
  SimulatorBackend,
  WifiControlRequest,
  WifiControlResponse,
} from "./index";
import {
  EventKind,
  decodeFrame,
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
  | { kind: "getBusDeviceState"; resolve: (v: string) => void; reject?: (err: Error) => void };

export class WasmSimulatorBackend implements SimulatorBackend {
  private worker: Worker;
  private running = false;
  private inFlight = false;
  private rafId = 0;
  private lastTs = 0;
  private reqCounter = 0;
  private pendingReqs = new Map<number, PendingReq>();
  /** 上一帧 totalCycles（用于计算真实 deltaCycles，复位时重置为 0） */
  private prevTotalCycles = 0n;

  // 默认 11.0592MHz 12T（921,600 机器周期/秒），支持前端滑块与板卡配置动态变速
  private _clockHz = 11_059_200;
  public cyclesPerMachine = 12;
  public speedMultiplier = 1.0;

  public get clockHz(): number {
    return this._clockHz;
  }

  public set clockHz(hz: number) {
    if (Number.isFinite(hz) && hz > 0) {
      this._clockHz = hz;
      this.send({ type: "setClockHz", hz: Math.round(hz) });
    }
  }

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

  private withReq<Raw, T = Raw>(
    kind: PendingReq["kind"],
    build: (reqId: number) => WorkerCommand,
    mapFn: (payload: Raw) => T,
    timeoutMs = 5000,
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
      this.send(build(reqId));
    });
  }

  private handleMessage(msg: WorkerMessage) {
    switch (msg.type) {
      case "ready":
        this.onReady?.();
        break;
      case "loaded": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "loadFirmware") {
          req.resolve();
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "loadError": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "loadFirmware") {
          req.reject?.(new Error(msg.message));
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "error":
        this.running = false;
        this.inFlight = false;
        this.onError?.(msg.message);
        break;
      case "frame": {
        this.inFlight = false;
        const { snapshot, events } = decodeFrame(msg.frame);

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
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "disasm") {
          req.resolve(msg.tsv);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "readMemory": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "readMemory") {
          req.resolve(msg.data);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "lookupPc": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "lookupPc") {
          req.resolve(msg.tsv);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "toggleSourceBreakpoint": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "toggleSourceBreakpoint") {
          req.resolve(msg.addr);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "stepSource": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "stepSource") {
          req.resolve();
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "getGlobals": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "getGlobals") {
          req.resolve(msg.tsv);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "debugInfo": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "getDebugInfo") {
          req.resolve(msg.json);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "getCallStack": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "getCallStack") {
          req.resolve(msg.tsv);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "getFrameLocals": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "getFrameLocals") {
          req.resolve(msg.tsv);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "fetchFrame": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "fetchFrame") {
          req.resolve(msg.snapshot);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "mcuProfiles": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "listMcuProfiles") {
          req.resolve(msg.json);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "mcuProfile": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "getMcuProfile") {
          req.resolve(msg.json);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "mcuModelSet": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "setMcuModel") {
          req.resolve(msg.json);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "mcuModelError": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "setMcuModel") {
          req.reject(new Error(msg.message));
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
      case "busDeviceState": {
        const req = this.pendingReqs.get(msg.reqId);
        if (req && req.kind === "getBusDeviceState") {
          req.resolve(msg.state);
          this.pendingReqs.delete(msg.reqId);
        }
        break;
      }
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
    return new Promise<void>((resolve, reject) => {
      const reqId = ++this.reqCounter;
      const timer = setTimeout(() => {
        if (this.pendingReqs.has(reqId)) {
          this.pendingReqs.delete(reqId);
          reject(new Error(`request ${reqId} timeout`));
        }
      }, 5000);
      this.pendingReqs.set(reqId, {
        kind: "loadFirmware",
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.send({ type: "loadFirmware", format: req.format, data: raw, baseAddr, reqId }, [
        raw.buffer,
      ]);
    });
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

  /** 注入原始字节流到 8051 串口 RX FIFO（HEX 发送模式） */
  public sendUartBytes(bytes: Uint8Array) {
    this.send({ type: "uartRx", bytes }, [bytes.buffer]);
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

  /** C 源码行设/取消断点，返回绑定 ROM 地址（0xFFFF 表示无映射） */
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

  /** 按需拉取最新 404B 快照（零周期推进），供寄存器面板双击改值后局部刷新 */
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

  public wifiControl(_req: WifiControlRequest): Promise<WifiControlResponse> {
    return Promise.reject(
      new Error("[4001:UNSUPPORTED_IN_WEB] 虚拟 Wi-Fi 与 QEMU 仅支持桌面端运行时"),
    );
  }

  public getQemuStatus(): Promise<QemuRuntimeStatus> {
    return Promise.resolve({
      installed: false,
      xtensaPath: null,
      riscvPath: null,
      searchDirs: [],
    });
  }

  public setQemuPath(_path: string): Promise<QemuRuntimeStatus> {
    return Promise.reject(
      new Error("[4001:UNSUPPORTED_IN_WEB] 浏览器 WASM 模式不支持本地 QEMU 可执行文件"),
    );
  }

  private loop = (now: number) => {
    if (!this.running) return;
    // 限制单帧最大 dt 为 50ms，避免切后台回来后瞬间积压过多周期
    const dtMs = Math.min(now - this.lastTs, 50);
    this.lastTs = now;

    if (!this.inFlight && dtMs > 0) {
      const cyclesPerMs = (this.clockHz / this.cyclesPerMachine) / 1000;
      const budget = Math.max(1, Math.floor(dtMs * cyclesPerMs * this.speedMultiplier));
      this.inFlight = true;
      this.send({ type: "runFrame", budget });
    }
    this.rafId = requestAnimationFrame(this.loop);
  };

  public dispose() {
    this.pause();
    this.pendingReqs.clear();
    this.worker.terminate();
  }
}
