import { useEffect, useRef, useState } from "preact/hooks";
import {
  createSimulatorBackend,
  TauriSimulatorBackend,
  type DebugInfo,
  type SimulatorBackend,
  type SourceLoc,
  type SourceStepMode,
} from "./backend/index";
import type { CpuSnapshot } from "./backend/protocol";
import { loadBoardFromConfig, type LoadedBoard } from "./board/loader";
import { BOARD_PRESETS } from "./board/presets";
import { validateBoardConfig, type BoardConfig } from "./board/schema";
import { CpuPanel } from "./components/CpuPanel";
import { Disassembly, parseDisasmTsv, type DisasmLine } from "./components/Disassembly";
import { SourceView } from "./components/SourceView";
import { UartTerminal } from "./components/UartTerminal";

const PRESET_IDS = Object.keys(BOARD_PRESETS);
const SPEEDS = [0.01, 0.1, 0.25, 0.5, 1, 2, 5, 10];
const UART_MAX_CHARS = 64 * 1024;
const DISASM_LINES = 32;

type StatusKind = "info" | "ok" | "err";
interface Status {
  text: string;
  kind: StatusKind;
}

const extOf = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const bpKey = (file: string, line: number) => `${file}\u0000${line}`;

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const backendRef = useRef<SimulatorBackend | null>(null);
  const boardRef = useRef<LoadedBoard | null>(null);
  const boardConfigRef = useRef<BoardConfig | null>(null);
  const externalInRef = useRef<number[]>([0xff, 0xff, 0xff, 0xff]);
  const breakpointsRef = useRef<Set<number>>(new Set());
  const lastDisasmAt = useRef(0);
  const disasmRomVersion = useRef(-1);
  /** 源码断点（file + line），重新编译后按行号重新映射到新地址 */
  const sourceBpsRef = useRef<Set<string>>(new Set());
  const lookupSeq = useRef(0);
  const lastLookupAt = useRef(0);
  const debugInfoRef = useRef<DebugInfo | null>(null);
  const lastCPathRef = useRef<string | null>(null);

  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [snapshot, setSnapshot] = useState<CpuSnapshot | null>(null);
  const [status, setStatus] = useState<Status>({ text: "初始化仿真内核…", kind: "info" });
  const [presetId, setPresetId] = useState<string | null>(null);
  const [firmware, setFirmware] = useState<string | null>(null);
  const [romVersion, setRomVersion] = useState(0);
  const [breakpoints, setBreakpoints] = useState<ReadonlySet<number>>(new Set());
  const [disasm, setDisasm] = useState<DisasmLine[]>([]);
  const [uartOut, setUartOut] = useState("");
  const [externalIn, setExternalIn] = useState<number[]>([0xff, 0xff, 0xff, 0xff]);
  const [speed, setSpeed] = useState(1);
  const [dragActive, setDragActive] = useState(false);
  const [cPath, setCPath] = useState("");
  const [debugInfo, setDebugInfo] = useState<DebugInfo | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [currentLoc, setCurrentLoc] = useState<SourceLoc | null>(null);
  const [compileLog, setCompileLog] = useState<{ text: string; err: boolean } | null>(null);
  const [lastCPath, setLastCPath] = useState<string | null>(null);
  const [compiling, setCompiling] = useState(false);
  debugInfoRef.current = debugInfo;
  lastCPathRef.current = lastCPath;

  const isDesktop = backendRef.current?.kind === "tauri";
  const info = (text: string) => setStatus({ text, kind: "info" });
  const ok = (text: string) => setStatus({ text, kind: "ok" });
  const fail = (text: string) => setStatus({ text, kind: "err" });

  // ── 板卡 ────────────────────────────────────────────────────────────
  function applyBoardConfig(config: BoardConfig, id: string | null) {
    const sim = backendRef.current;
    const canvas = canvasRef.current;
    if (!sim || !canvas) return;
    let warnings: string[];
    try {
      warnings = validateBoardConfig(config).warnings;
    } catch (e) {
      fail(`板卡配置无效: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    boardRef.current?.dispose();
    // loader 内部会同步 sim.clockHz = config.mcu.clockHz
    boardRef.current = loadBoardFromConfig(canvas, config, sim);
    boardConfigRef.current = config;
    if (snapshot) boardRef.current.renderer.onFrame({ snapshot, events: [], frameCycles: 0 });
    setPresetId(id);
    info(
      `板卡: ${config.name}（${config.mcu.clockHz / 1e6}MHz ${config.mcu.clockMode}）` +
        (warnings.length ? `  提示: ${warnings.join("；")}` : ""),
    );
  }

  // ── 固件加载 ─────────────────────────────────────────────────────────
  async function loadFirmwareText(text: string, source: string) {
    const sim = backendRef.current;
    if (!sim) return;
    try {
      await sim.loadHexText(text, source);
    } catch (e) {
      fail(`加载 ${source} 失败: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function handleBrowserFile(file: File) {
    const ext = extOf(file.name);
    if (ext === "hex" || ext === "ihx") {
      setLastCPath(null);
      setCompileLog(null);
      await loadFirmwareText(await file.text(), file.name);
    } else if (ext === "json") {
      try {
        applyBoardConfig(JSON.parse(await file.text()) as BoardConfig, null);
      } catch (e) {
        fail(`导入板卡失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      fail(`不支持的文件类型: ${file.name}（支持 .hex / .ihx / .json）`);
    }
  }

  // ── C 源码编译与调试信息（桌面端） ──────────────────────────────────
  function applyDebugInfo(di: DebugInfo) {
    const sim = backendRef.current;
    setDebugInfo(di);
    setActiveFile((prev) => (di.files.some((f) => f.name === prev) ? prev : (di.files[0]?.name ?? null)));
    // 按行号把源码断点重新映射到新固件地址；已不可执行的行自动丢弃
    const set = new Set<number>();
    const kept = new Set<string>();
    for (const f of di.files) {
      for (const [line, addr] of f.lines) {
        if (sourceBpsRef.current.has(bpKey(f.name, line))) {
          kept.add(bpKey(f.name, line));
          set.add(addr);
          sim?.setBreakpoint(addr, true);
        }
      }
    }
    sourceBpsRef.current = kept;
    breakpointsRef.current = set;
    setBreakpoints(set);
  }

  async function compileC(path: string) {
    const sim = backendRef.current;
    if (!(sim instanceof TauriSimulatorBackend)) return;
    setCompiling(true);
    info(`正在用 sdcc 编译 ${baseName(path)}…`);
    try {
      const res = await sim.compileAndLoadC(path);
      setLastCPath(path);
      setCompileLog(res.log.trim() ? { text: res.log.trim(), err: false } : null);
      applyDebugInfo(await sim.getDebugInfo());
      ok(
        `编译成功: ${baseName(res.ihx_path)}` +
          (res.cdb_loaded ? "（已加载源码调试信息，F11 步入 / F10 步过）" : "（未生成 .cdb）"),
      );
    } catch (e) {
      setLastCPath(path);
      setCompileLog({ text: String(e), err: true });
      fail(`编译 ${baseName(path)} 失败，详见编译日志`);
    } finally {
      setCompiling(false);
    }
  }

  function stepSource(mode: SourceStepMode) {
    const sim = backendRef.current;
    if (!(sim instanceof TauriSimulatorBackend)) return;
    void sim.stepSource(mode).catch(() => {});
  }

  function toggleLineBreakpoint(file: string, line: number, addr: number) {
    const key = bpKey(file, line);
    const enable = !breakpointsRef.current.has(addr);
    if (enable) sourceBpsRef.current.add(key);
    else sourceBpsRef.current.delete(key);
    toggleBreakpoint(addr);
  }

  async function handleDesktopPath(path: string) {
    const sim = backendRef.current;
    if (!(sim instanceof TauriSimulatorBackend)) return;
    const ext = extOf(path);
    try {
      if (ext === "hex" || ext === "ihx") {
        setLastCPath(null);
        setCompileLog(null);
        await sim.loadHexFile(path, true);
      } else if (ext === "c") {
        await compileC(path);
      } else if (ext === "json") {
        applyBoardConfig(JSON.parse(await sim.readBoardJson(path)) as BoardConfig, null);
      } else {
        fail(`不支持的文件类型: ${baseName(path)}（支持 .hex / .ihx / .c / .json）`);
      }
    } catch (e) {
      fail(String(e));
    }
  }

  // ── 后端生命周期（只创建一次） ─────────────────────────────────────────
  useEffect(() => {
    const sim = createSimulatorBackend();
    backendRef.current = sim;
    sim.speedMultiplier = speed;
    let unlistenDrop: (() => void) | undefined;
    let disposed = false;

    sim.onReady = () => {
      setReady(true);
      applyBoardConfig(BOARD_PRESETS[PRESET_IDS[0]], PRESET_IDS[0]);
      for (let p = 0; p < 4; p++) sim.setPortIn(p, externalInRef.current[p]);
    };
    sim.onFrame = (payload) => {
      boardRef.current?.renderer.onFrame(payload);
      setSnapshot(payload.snapshot);
    };
    sim.onUartTx = (text) => setUartOut((o) => (o + text).slice(-UART_MAX_CHARS));
    sim.onBreakpoint = (pc) => info(`断点命中 PC=0x${pc.toString(16).toUpperCase().padStart(4, "0")}`);
    sim.onError = (msg) => fail(`错误: ${msg}`);
    sim.onRunStateChange = setRunning;
    sim.onHexLoaded = ({ source, bytes, reloaded }) => {
      setFirmware(source);
      setRomVersion((v) => v + 1);
      boardRef.current?.renderer.reset();
      // 新固件地址布局可能变化：清除按地址设置的断点与旧调试信息（源码断点在编译后重新映射）
      for (const addr of breakpointsRef.current) sim.setBreakpoint(addr, false);
      breakpointsRef.current = new Set();
      setBreakpoints(new Set());
      setDebugInfo(null);
      setCurrentLoc(null);
      ok(`${reloaded ? "已热重载" : "已加载"} ${baseName(source)}（${bytes} 字节）`);
    };

    if (sim instanceof TauriSimulatorBackend) {
      // Tauri 拦截了 HTML5 拖拽，改用原生拖拽事件以获得文件绝对路径
      import("@tauri-apps/api/webview")
        .then(({ getCurrentWebview }) =>
          getCurrentWebview().onDragDropEvent((ev) => {
            const p = ev.payload;
            if (p.type === "enter" || p.type === "over") setDragActive(true);
            else if (p.type === "leave") setDragActive(false);
            else if (p.type === "drop") {
              setDragActive(false);
              if (p.paths[0]) void handleDesktopPath(p.paths[0]);
            }
          }),
        )
        .then((fn) => {
          if (disposed) fn();
          else unlistenDrop = fn;
        })
        .catch((e) => fail(`注册拖拽事件失败: ${e}`));
    }

    return () => {
      disposed = true;
      unlistenDrop?.();
      boardRef.current?.dispose();
      boardRef.current = null;
      sim.dispose();
      backendRef.current = null;
    };
  }, []);

  // ── 反汇编窗口：PC 离开当前窗口或 ROM 变化时刷新；运行中节流 ─────────
  useEffect(() => {
    const sim = backendRef.current;
    if (!sim || !snapshot || !firmware) return;
    const pc = snapshot.pc;
    const idx = disasm.findIndex((l) => l.addr === pc);
    const inView = idx >= 0 && idx < disasm.length - 4;
    if (inView && disasmRomVersion.current === romVersion) return;
    const now = performance.now();
    if (running && now - lastDisasmAt.current < 250) return;
    lastDisasmAt.current = now;
    disasmRomVersion.current = romVersion;
    sim
      .disassemble(pc, DISASM_LINES)
      .then((tsv) => setDisasm(parseDisasmTsv(tsv)))
      .catch(() => {});
  }, [snapshot?.pc, running, romVersion, firmware]);

  // ── PC → C 源码行：暂停时立即查询，运行中节流 ─────────────────────────
  useEffect(() => {
    const sim = backendRef.current;
    if (!debugInfo || !snapshot || !(sim instanceof TauriSimulatorBackend)) {
      setCurrentLoc(null);
      return;
    }
    const now = performance.now();
    if (running && now - lastLookupAt.current < 200) return;
    lastLookupAt.current = now;
    const seq = ++lookupSeq.current;
    sim
      .lookupPc(snapshot.pc)
      .then((loc) => {
        if (seq !== lookupSeq.current) return;
        setCurrentLoc(loc);
        if (loc && !running) setActiveFile(loc.file);
      })
      .catch(() => {});
  }, [snapshot?.pc, running, debugInfo]);

  // ── 快捷键：F5 运行/暂停，F10 单步，F6 复位 ─────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const sim = backendRef.current;
      if (!sim) return;
      if (e.key === "F5") {
        e.preventDefault();
        sim.isRunning() ? sim.pause() : sim.play();
      } else if (e.key === "F10") {
        e.preventDefault();
        if (debugInfoRef.current) stepSource("over");
        else sim.step();
      } else if (e.key === "F11") {
        e.preventDefault();
        if (debugInfoRef.current) stepSource(e.shiftKey ? "out" : "into");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        if (lastCPathRef.current) void compileC(lastCPathRef.current);
      } else if (e.key === "F6") {
        e.preventDefault();
        doReset();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function doReset() {
    backendRef.current?.reset();
    boardRef.current?.renderer.reset();
  }

  function toggleBreakpoint(addr: number) {
    const set = new Set(breakpointsRef.current);
    const enable = !set.has(addr);
    enable ? set.add(addr) : set.delete(addr);
    breakpointsRef.current = set;
    backendRef.current?.setBreakpoint(addr, enable);
    setBreakpoints(set);
  }

  function clearBreakpoints() {
    for (const addr of breakpointsRef.current) backendRef.current?.setBreakpoint(addr, false);
    breakpointsRef.current = new Set();
    sourceBpsRef.current = new Set();
    setBreakpoints(new Set());
  }

  function toggleInput(port: number, bit: number) {
    const next = externalInRef.current.slice();
    next[port] ^= 1 << bit;
    externalInRef.current = next;
    backendRef.current?.setPortIn(port, next[port]);
    setExternalIn(next);
  }

  function changeSpeed(v: number) {
    setSpeed(v);
    if (backendRef.current) backendRef.current.speedMultiplier = v;
  }

  // ── 浏览器拖拽（Tauri 下由原生事件处理） ─────────────────────────────
  const onDragOver = (e: DragEvent) => {
    if (isDesktop) return;
    e.preventDefault();
    setDragActive(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (isDesktop || e.relatedTarget) return;
    setDragActive(false);
  };
  const onDrop = (e: DragEvent) => {
    if (isDesktop) return;
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer?.files[0];
    if (file) void handleBrowserFile(file);
  };

  const clockHz = boardConfigRef.current?.mcu.clockHz ?? 11_059_200;
  const cycles = snapshot ? Number(snapshot.totalCycles) : 0;
  const simMs = (cycles * 12 * 1000) / clockHz;

  return (
    <div class="app" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {dragActive && (
        <div class="drop-overlay">
          松手加载：.hex / .ihx 固件{isDesktop ? "、.c 源码（sdcc 编译）" : ""}、.json 板卡配置
        </div>
      )}

      <div class="main">
        <div class="toolbar">
          <input
            ref={fileInputRef}
            type="file"
            accept=".hex,.ihx,.json"
            style={{ display: "none" }}
            onChange={(e) => {
              const input = e.target as HTMLInputElement;
              const f = input.files?.[0];
              if (f) void handleBrowserFile(f);
              input.value = "";
            }}
          />
          <button class="btn primary" disabled={!ready} onClick={() => fileInputRef.current?.click()}>
            📂 打开固件
          </button>
          {running ? (
            <button class="btn stop" disabled={!ready} onClick={() => backendRef.current?.pause()} title="F5">
              ■ 暂停
            </button>
          ) : (
            <button class="btn go" disabled={!ready} onClick={() => backendRef.current?.play()} title="F5">
              ▶ 运行
            </button>
          )}
          <button
            class="btn"
            disabled={!ready || running}
            onClick={() => backendRef.current?.step()}
            title={debugInfo ? "单条指令" : "F10"}
          >
            ‣ 单步
          </button>
          {debugInfo && (
            <>
              <button class="btn" disabled={!ready || running} onClick={() => stepSource("into")} title="C 步入 (F11)">
                ↓ 步入
              </button>
              <button class="btn" disabled={!ready || running} onClick={() => stepSource("over")} title="C 步过 (F10)">
                → 步过
              </button>
              <button class="btn" disabled={!ready || running} onClick={() => stepSource("out")} title="C 跳出 (Shift+F11)">
                ↑ 跳出
              </button>
            </>
          )}
          <button class="btn" disabled={!ready} onClick={doReset} title="F6">
            ↺ 复位
          </button>
          <select
            value={String(speed)}
            onChange={(e) => changeSpeed(Number((e.target as HTMLSelectElement).value))}
            title="仿真速度（相对晶振实时）"
          >
            {SPEEDS.map((s) => (
              <option key={s} value={String(s)}>
                {s}×
              </option>
            ))}
          </select>
          <span class="spacer" />
          <select
            value={presetId ?? ""}
            disabled={!ready}
            onChange={(e) => {
              const id = (e.target as HTMLSelectElement).value;
              if (BOARD_PRESETS[id]) applyBoardConfig(BOARD_PRESETS[id], id);
            }}
          >
            {presetId === null && <option value="">自定义板卡</option>}
            {PRESET_IDS.map((id) => (
              <option key={id} value={id}>
                {BOARD_PRESETS[id].name}
              </option>
            ))}
          </select>
        </div>

        {isDesktop && (
          <div class="toolbar">
            <input
              type="text"
              style={{ flex: 1, minWidth: 240 }}
              placeholder="C 源码或 .hex 绝对路径（.c 调用 sdcc 编译；.hex 自动热重载）"
              value={cPath}
              onInput={(e) => setCPath((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && cPath.trim()) void handleDesktopPath(cPath.trim());
              }}
            />
            <button
              class="btn"
              disabled={!ready || compiling || !cPath.trim()}
              onClick={() => void handleDesktopPath(cPath.trim())}
            >
              加载
            </button>
            {lastCPath && (
              <button class="btn" disabled={!ready || compiling} onClick={() => void compileC(lastCPath)} title="Ctrl+B">
                {compiling ? "编译中…" : `⟳ 重新编译 ${baseName(lastCPath)}`}
              </button>
            )}
          </div>
        )}

        <div class="statusbar">
          <span class={status.kind === "err" ? "err" : status.kind === "ok" ? "ok" : ""}>{status.text}</span>
        </div>
        <div class="statusbar">
          <span>固件: {firmware ? baseName(firmware) : "（未加载）"}</span>
          <span>{running ? "● 运行中" : "○ 已暂停"}</span>
          <span>周期: {cycles.toLocaleString()}</span>
          <span>仿真时间: {simMs.toFixed(3)} ms</span>
        </div>

        {!firmware && ready && (
          <div class="empty-hint">
            点击 <b>打开固件</b> 或把 <code>.hex</code>/<code>.ihx</code> 拖进窗口
            {isDesktop ? <>（桌面端还可直接拖入 <code>.c</code> 由 sdcc 编译）</> : null}。
            <br />
            用 SDCC 编译：<code>sdcc -mmcs51 main.c</code> → 生成 <code>main.ihx</code>。固件末尾建议保留{" "}
            <code>while(1);</code>。
          </div>
        )}

        <div class="content">
          <div class="board-col">
            <canvas ref={canvasRef} class="board-canvas" />
          </div>
          {(debugInfo || compileLog) && (
            <div class="source-panel">
              <div class="section-title">
                <span>C 源码</span>
                <span class="path grow" title={debugInfo?.source ?? lastCPath ?? ""}>
                  {debugInfo?.source ?? lastCPath ?? ""}
                </span>
                {currentLoc && (
                  <span style={{ color: "var(--amber)", textTransform: "none" }}>
                    {baseName(currentLoc.file)}:{currentLoc.line}
                  </span>
                )}
              </div>
              {debugInfo ? (
                <SourceView
                  files={debugInfo.files}
                  activeFile={activeFile}
                  onSelectFile={setActiveFile}
                  currentLoc={currentLoc}
                  breakpoints={breakpoints}
                  onToggleLineBreakpoint={toggleLineBreakpoint}
                />
              ) : (
                <div class="hint" style={{ padding: 10, flex: 1 }}>
                  修复编译错误后按 Ctrl+B 重新编译。
                </div>
              )}
              {compileLog && <pre class={`compile-log${compileLog.err ? " err" : ""}`}>{compileLog.text}</pre>}
            </div>
          )}
        </div>
      </div>

      <div class="side">
        <div class="section" style={{ flexShrink: 0 }}>
          <div class="section-title">CPU</div>
          <div class="section-body">
            <CpuPanel snapshot={snapshot} externalIn={externalIn} onToggleInput={toggleInput} />
          </div>
        </div>
        <div class="section" style={{ flex: 1 }}>
          <div class="section-title">
            <span class="grow">反汇编</span>
            <span style={{ color: "var(--dim)", textTransform: "none" }}>断点 {breakpoints.size}</span>
            <button class="btn" disabled={breakpoints.size === 0} onClick={clearBreakpoints}>
              清除
            </button>
          </div>
          <div class="section-body" style={{ flex: 1 }}>
            <Disassembly
              lines={disasm}
              pc={snapshot?.pc ?? -1}
              breakpoints={breakpoints}
              onToggleBreakpoint={toggleBreakpoint}
            />
          </div>
        </div>
        <div class="section" style={{ height: 230, flexShrink: 0, borderBottom: "none" }}>
          <div class="section-title">串口终端（UART）</div>
          <div class="section-body" style={{ flex: 1, display: "flex", flexDirection: "column" }}>
            <UartTerminal
              output={uartOut}
              onSend={(t) => backendRef.current?.sendUartText(t)}
              onClear={() => setUartOut("")}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
