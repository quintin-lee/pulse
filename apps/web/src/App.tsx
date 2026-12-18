import { useEffect, useRef, useState, useCallback } from "preact/hooks";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { createSimulatorBackend, isTauriEnv, type SimulatorBackend, type CpuSnapshot, type FramePayload } from "./backend/index";
import { loadBoardFromConfig, type LoadedBoard } from "./board/loader";
import { BOARD_PRESETS } from "./board/presets";
import { validateBoardConfig, type BoardConfig } from "./board/schema";
import { EXAMPLE_FIRMWARE, type ExampleFirmware } from "./examples/firmware";
import RegisterPanel from "./components/RegisterPanel";
import DisasmPanel from "./components/DisasmPanel";
import MemoryPanel from "./components/MemoryPanel";
import UartPanel from "./components/UartPanel";
import SourceDebugPanel from "./components/SourceDebugPanel";

const PRESET_IDS = Object.keys(BOARD_PRESETS);

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 后端生命周期独立于板卡：仅首次挂载创建一次，切换板卡不销毁 Worker
  const simRef = useRef<SimulatorBackend | null>(null);
  const boardRef = useRef<LoadedBoard | null>(null);
  const boardInitRef = useRef(false);
  const [backend, setBackend] = useState<SimulatorBackend | null>(null);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [exampleId, setExampleId] = useState<string>("");
  const [dragActive, setDragActive] = useState(false);
  const [status, setStatus] = useState("初始化…");
  const [pc, setPc] = useState(0);
  const [running, setRunning] = useState(false);
  const [lastSnapshot, setLastSnapshot] = useState<CpuSnapshot | null>(null);
  const [speed, setSpeed] = useState(1);
  const [firmwareRev, setFirmwareRev] = useState(0);
  /** 启用中的断点地址集合 */
  const [breakpoints, setBreakpoints] = useState<ReadonlySet<number>>(new Set());
  /** 手动跳转目标地址（非 null 时 DisasmPanel 围绕该地址渲染而非 PC） */
  const [jumpAddr, setJumpAddr] = useState<number | null>(null);
  const jumpAddrRef = useRef<number | null>(null);
  const setJumpAddrBoth = useCallback((v: number | null) => {
    jumpAddrRef.current = v;
    setJumpAddr(v);
  }, []);

  /** 固件/板卡重载时清除全部断点与跳转 */
  const clearAllBpsOnReload = useCallback(() => {
    const sim = simRef.current;
    setBreakpoints((prev) => {
      for (const addr of prev) sim?.setBreakpoint(addr, false);
      return new Set();
    });
    setJumpAddrBoth(null);
  }, [setJumpAddrBoth]);

  /** C 源码调试状态：导入的 .c 全文、文件名、多文件列表、是否已加载 .cdb 映射 */
  const [cSource, setCSource] = useState("");
  const [cFile, setCFile] = useState("");
  const [sourceFiles, setSourceFiles] = useState<Array<{ name: string; text: string }>>([]);
  const [cdbLoaded, setCdbLoaded] = useState(false);
  const desktopMode = isTauriEnv();

  /** 加载板卡到画布；保留后端实例，仅重建虚拟外设 */
  const applyBoardConfig = useCallback(
    (config: BoardConfig, id: string | null) => {
      const canvas = canvasRef.current!;
      const sim = simRef.current!;
      if (boardRef.current) boardRef.current.dispose();

      sim.clockHz = config.mcu.clockHz;
      sim.cyclesPerMachine =
        config.mcu.clockMode === "1T" ? 1 : config.mcu.clockMode === "6T" ? 6 : 12;

      const loaded = loadBoardFromConfig(canvas, config, {
        clockHz: sim.clockHz,
        cyclesPerMachine: sim.cyclesPerMachine,
        setPortKeypadMask: (port, mask) => sim.setPortKeypadMask(port, mask),
        setPortIn: (port, value) => sim.setPortIn(port, value),
      });
      boardRef.current = loaded;

      setPresetId(id);
      setStatus(
        `已加载板卡: ${config.name} (${config.mcu.clockHz / 1e6}MHz ${config.mcu.clockMode})`,
      );
    },
    [],
  );

  const loadBoard = useCallback(
    (id: string) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      const config = BOARD_PRESETS[id];
      if (!config) {
        setStatus(`未知板卡预设: ${id}`);
        setPresetId(null);
        return;
      }
      applyBoardConfig(config, id);
    },
    [applyBoardConfig],
  );

  /** 拖拽导入自定义 board.json */
  const importBoardFromFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      if (!file.name.toLowerCase().endsWith(".json")) {
        setStatus("仅支持 .json 板卡配置文件");
        return;
      }
      try {
        const text = await file.text();
        const config = JSON.parse(text) as BoardConfig;
        const { warnings } = validateBoardConfig(config);
        applyBoardConfig(config, null);
        if (warnings.length > 0) {
          setStatus(
            `已导入板卡: ${config.name}（共享引脚提示：${warnings.join("；")}）`,
          );
        }
      } catch (err) {
        setStatus(`导入失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [applyBoardConfig],
  );

  /** 桌面端：同步后端 .cdb 解析出的多文件源码列表 */
  const refreshDesktopDebugInfo = useCallback(async (sim: SimulatorBackend): Promise<boolean> => {
    if (!sim.getDebugInfo) return false;
    try {
      const info = await sim.getDebugInfo();
      const loadedFiles = info.files
        .filter((f): f is { name: string; path: string | null; text: string; lines: [number, number][] } => Boolean(f.text))
        .map((f) => ({ name: f.name, text: f.text }));
      setSourceFiles(loadedFiles);
      if (loadedFiles.length > 0) {
        setCFile(loadedFiles[0].name);
        setCSource(loadedFiles[0].text);
      }
      const hasLines = info.files.some((f) => f.lines.length > 0);
      setCdbLoaded(hasLines);
      return hasLines;
    } catch {
      return false;
    }
  }, []);

  /** 桌面端：通过本地路径加载固件（开启编译器变更热重载 + 自动加载伴随 .cdb/.c） */
  const loadDesktopHexPath = useCallback(
    async (path: string) => {
      const sim = simRef.current;
      if (!sim?.loadHexFile) return;
      try {
        setRunning(false);
        await sim.loadHexFile(path, true);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        setSourceFiles([]);
        setCSource("");
        setCFile("");
        const hasCdb = await refreshDesktopDebugInfo(sim);
        setFirmwareRev((r) => r + 1);
        const fileName = path.split(/[\\/]/).pop() ?? path;
        setStatus(`已加载固件 (热重载已开启): ${fileName}${hasCdb ? " + .cdb" : ""}`);
      } catch (err) {
        setStatus(`固件加载失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [clearAllBpsOnReload, refreshDesktopDebugInfo],
  );

  /** 桌面端：调用本地 SDCC 编译 .c 并自动加载 .ihx / .cdb / 源码 */
  const compileDesktopCPath = useCallback(
    async (cPath: string) => {
      const sim = simRef.current;
      if (!sim?.compileAndLoadC) return;
      const fileName = cPath.split(/[\\/]/).pop() ?? cPath;
      setStatus(`正在使用 sdcc 编译 ${fileName}…`);
      try {
        setRunning(false);
        const res = await sim.compileAndLoadC(cPath);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        await refreshDesktopDebugInfo(sim);
        setCdbLoaded(res.cdb_loaded);
        setFirmwareRev((r) => r + 1);
        setStatus(
          `编译并加载成功: ${fileName}${res.cdb_loaded ? " (已加载 .cdb 源码调试)" : ""}`,
        );
      } catch (err) {
        setStatus(`SDCC 编译失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [clearAllBpsOnReload, refreshDesktopDebugInfo],
  );

  const handleOpenFirmwareClick = useCallback(async () => {
    const sim = simRef.current;
    if (desktopMode && sim?.pickFile) {
      const path = await sim.pickFile("选择 8051 固件 (.hex / .ihx)", "Intel HEX", ["hex", "ihx"]);
      if (path) await loadDesktopHexPath(path);
      return;
    }
    fileInputRef.current?.click();
  }, [desktopMode, loadDesktopHexPath]);

  const handleCompileCClick = useCallback(async () => {
    const sim = simRef.current;
    if (!sim?.pickFile) return;
    const path = await sim.pickFile("选择 8051 C 源文件 (.c)", "C 源文件", ["c"]);
    if (path) await compileDesktopCPath(path);
  }, [compileDesktopCPath]);

  /** 切换当前查看的多文件源码页签 */
  const handleSelectSourceFile = useCallback(
    (name: string) => {
      const found = sourceFiles.find((f) => f.name === name);
      if (found) {
        setCFile(found.name);
        setCSource(found.text);
      }
    },
    [sourceFiles],
  );

  /** 统一导入浏览器文件（拖拽与按钮选择共用），支持 .json / .hex / .ihx / .cdb / .c */
  const importBrowserFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      const name = file.name.toLowerCase();
      if (name.endsWith(".json")) {
        await importBoardFromFile(file);
        return;
      }
      if (name.endsWith(".hex") || name.endsWith(".ihx")) {
        if (!sim) return;
        try {
          const hexText = await file.text();
          setRunning(false);
          await sim.loadHex(hexText);
          boardRef.current?.renderer.reset();
          boardRef.current?.syncInputs();
          clearAllBpsOnReload();
          setSourceFiles([]);
          setCdbLoaded(false);
          setFirmwareRev((r) => r + 1);
          setStatus(`已加载固件: ${file.name}`);
        } catch (err) {
          setStatus(`固件加载失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }
      if (name.endsWith(".cdb")) {
        if (!sim || !sim.loadCdb) return;
        try {
          const cdbText = await file.text();
          sim.loadCdb(cdbText);
          setCdbLoaded(true);
          setStatus(`已加载调试信息: ${file.name}`);
        } catch (err) {
          setStatus(`调试信息加载失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }
      if (name.endsWith(".c")) {
        try {
          const cText = await file.text();
          setCSource(cText);
          setCFile(file.name);
          setSourceFiles([{ name: file.name, text: cText }]);
          setStatus(`已导入 C 源码: ${file.name}`);
        } catch (err) {
          setStatus(`C 源码导入失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }
      setStatus("不支持的文件类型：仅支持 .json / .hex / .ihx / .cdb / .c");
    },
    [importBoardFromFile, clearAllBpsOnReload],
  );

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      e.preventDefault();
      setDragActive(false);
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      for (let i = 0; i < files.length; i++) {
        await importBrowserFile(files[i]);
      }
    },
    [importBrowserFile],
  );

  /** 加载示例固件 */
  const loadExample = useCallback(
    async (id: string) => {
      const sim = simRef.current;
      if (!sim || !id) return;
      setExampleId(id);
      const ex = EXAMPLE_FIRMWARE.find((e) => e.id === id);
      if (!ex) return;
      if (ex.recommendedBoard && ex.recommendedBoard !== presetId) {
        loadBoard(ex.recommendedBoard);
      }
      try {
        setRunning(false);
        await sim.loadHex(ex.hexText);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        setCdbLoaded(false);
        setFirmwareRev((r) => r + 1);
        setStatus(`已加载示例: ${ex.name}`);
      } catch (err) {
        setStatus(`示例加载失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [loadBoard, presetId, clearAllBpsOnReload],
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleFileInput = useCallback(
    (e: Event) => {
      const input = e.currentTarget as HTMLInputElement;
      const files = input.files;
      if (files) {
        void (async () => {
          for (let i = 0; i < files.length; i++) {
            await importBrowserFile(files[i]);
          }
        })();
      }
      input.value = "";
    },
    [importBrowserFile],
  );

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    setDragActive(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragActive(false);
  }, []);

  /** 切换某地址断点（前端状态 + 后端同步） */
  const toggleBreakpoint = useCallback((addr: number) => {
    const sim = simRef.current;
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (next.has(addr)) {
        next.delete(addr);
        sim?.setBreakpoint(addr, false);
      } else {
        next.add(addr);
        sim?.setBreakpoint(addr, true);
      }
      return next;
    });
    // 断点变化后清除手动跳转，让面板回到当前 PC
    setJumpAddrBoth(null);
  }, []);

  /** 一键清除全部断点 */
  const clearBreakpoints = useCallback(() => {
    const sim = simRef.current;
    setBreakpoints((prev) => {
      for (const addr of prev) sim?.setBreakpoint(addr, false);
      return new Set();
    });
    setJumpAddrBoth(null);
  }, [setJumpAddrBoth]);

  /** 与源码断点同步断点集合（不清除 jumpAddr） */
  const syncBreakpointSet = useCallback((addr: number, enabled: boolean) => {
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (enabled) next.add(addr);
      else next.delete(addr);
      return next;
    });
  }, []);

  /** 跳转到指定地址重新渲染反汇编窗口 */
  const handleJumpTo = useCallback((addr: number) => {
    setJumpAddrBoth(addr);
  }, [setJumpAddrBoth]);

  /** F5 运行/暂停、Shift+F5 复位（保留断点）、F10 单步/步过、F11 步入、Shift+F11 跳出 */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const sim = simRef.current;
      if (!sim) return;
      if (e.key === "F5" && !e.shiftKey) {
        e.preventDefault();
        if (running) { sim.pause(); setRunning(false); }
        else { setJumpAddrBoth(null); sim.play(); setRunning(true); }
      } else if (e.key === "F5" && e.shiftKey) {
        e.preventDefault();
        sim.reset();
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        setRunning(false);
        setJumpAddrBoth(null);
        setFirmwareRev((r) => r + 1);
      } else if (e.key === "F10") {
        e.preventDefault();
        setJumpAddrBoth(null);
        setRunning(false);
        if (cdbLoaded) void sim.stepSource(1);
        else sim.step();
      } else if (e.key === "F11" && cdbLoaded) {
        e.preventDefault();
        setJumpAddrBoth(null);
        setRunning(false);
        void sim.stepSource(e.shiftKey ? 2 : 0);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [running, cdbLoaded, setJumpAddrBoth]);

  /** 断点命中后自动定位反汇编面板到命中 PC */
  const onBreakpointHit = useCallback((bpPc: number) => {
    setStatus(`断点命中 PC=0x${bpPc.toString(16).padStart(4, "0")}`);
    setRunning(false);
    setJumpAddrBoth(bpPc);
  }, [setJumpAddrBoth]);

  // 后端仅在首次挂载时创建一次；cleanup 只销毁后端，板卡清理在卸载时单独处理
  useEffect(() => {
    const sim = createSimulatorBackend();
    simRef.current = sim;

    sim.onReady = () => {
      setStatus("就绪");
      sim.reset();
      if (!boardInitRef.current && canvasRef.current) {
        boardInitRef.current = true;
        const config = BOARD_PRESETS[PRESET_IDS[0]];
        if (config) {
          loadBoard(PRESET_IDS[0]);
        }
      }
    };

    sim.onFrame = (payload: FramePayload) => {
      setPc(payload.snapshot.pc);
      setLastSnapshot(payload.snapshot);
      if (boardRef.current) {
        boardRef.current.renderer.onFrame(payload);
      }
    };

    sim.onBreakpoint = onBreakpointHit;

    sim.onError = (msg: string) => {
      setStatus(`错误: ${msg}`);
      sim.pause();
      setRunning(false);
    };

    sim.onHexReloaded = ({ path, bytes }) => {
      const fileName = path.split(/[\\/]/).pop() ?? path;
      boardRef.current?.renderer.reset();
      boardRef.current?.syncInputs();
      void refreshDesktopDebugInfo(sim);
      setFirmwareRev((r) => r + 1);
      setStatus(`已热重载固件: ${fileName} (${bytes} B)`);
    };

    setBackend(sim);

    return () => {
      sim.dispose();
      simRef.current = null;
      boardRef.current?.dispose();
      boardRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onBreakpointHit]);

  /** 桌面端原生文件拖拽支持（Tauri v2 window drag-drop） */
  useEffect(() => {
    if (!desktopMode) return;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setDragActive(true);
        } else if (event.payload.type === "leave") {
          setDragActive(false);
        } else if (event.payload.type === "drop") {
          setDragActive(false);
          const sim = simRef.current;
          for (const path of event.payload.paths) {
            const lower = path.toLowerCase();
            if (lower.endsWith(".c")) {
              await compileDesktopCPath(path);
            } else if (lower.endsWith(".hex") || lower.endsWith(".ihx")) {
              await loadDesktopHexPath(path);
            } else if (lower.endsWith(".json") && sim?.readBoardJson) {
              try {
                const jsonText = await sim.readBoardJson(path);
                const config = JSON.parse(jsonText) as BoardConfig;
                const { warnings } = validateBoardConfig(config);
                applyBoardConfig(config, null);
                if (warnings.length > 0) {
                  setStatus(`已导入板卡: ${config.name}（共享引脚提示：${warnings.join("；")}）`);
                }
              } catch (err) {
                setStatus(`板卡导入失败: ${err instanceof Error ? err.message : String(err)}`);
              }
            }
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [desktopMode, compileDesktopCPath, loadDesktopHexPath, applyBoardConfig]);

  return (
    <div style={{ display: "flex", height: "100vh", background: "#0f1216", color: "#cbd5e1", fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
      {/* 左侧：画布与控制 */}
      <div
        style={{
          flex: 1,
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 12,
          overflow: "auto",
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {dragActive && (
          <div
            style={{
              padding: 8,
              border: "2px dashed #3b82f6",
              borderRadius: 6,
              background: "rgba(59,130,246,0.1)",
              color: "#3b82f6",
              fontSize: 12,
              textAlign: "center",
              marginBottom: 8,
            }}
          >
            松手以导入 board.json / .hex / .ihx / .cdb / .c
          </div>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {/* 示例固件下拉 */}
          <select
            value={exampleId}
            onChange={(e) => loadExample(e.currentTarget.value)}
            disabled={!backend}
            style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #334155", background: "#161b22", color: "#cbd5e1", width: 180 }}
            title="内置经典示例固件"
          >
            <option value="">📦 示例固件…</option>
            {EXAMPLE_FIRMWARE.map((ex) => (
              <option key={ex.id} value={ex.id}>{ex.name}</option>
            ))}
          </select>

          {/* 本地固件文件选择 */}
          <button
            onClick={() => void handleOpenFirmwareClick()}
            disabled={!backend}
            style={{ padding: "6px 12px", background: "#8b5cf6", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer", fontSize: 13 }}
            title={desktopMode ? "选择本地 .hex/.ihx 固件（开启变更热重载）" : "选择本地 .hex/.ihx/.cdb/.c/.json 文件"}
          >
            📂 加载固件
          </button>
          {desktopMode && (
            <button
              onClick={() => void handleCompileCClick()}
              disabled={!backend}
              style={{ padding: "6px 12px", background: "#0ea5e9", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer", fontSize: 13 }}
              title="调用本地 sdcc --debug 编译 .c 并自动加载 .ihx / .cdb"
            >
              ⚙ 编译 .c
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".json,.hex,.ihx,.cdb,.c"
            style={{ display: "none" }}
            onChange={handleFileInput}
          />

          <span style={{ color: "#334155", fontSize: 20 }}>│</span>

          {/* 板卡下拉 */}
          <select
            value={presetId ?? ""}
            onChange={(e) => loadBoard(e.currentTarget.value)}
            disabled={!backend}
            style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #334155", background: "#161b22", color: "#cbd5e1" }}
          >
            {PRESET_IDS.map((id) => (
              <option key={id} value={id}>{BOARD_PRESETS[id].name}</option>
            ))}
          </select>
          <button
            onClick={() => { setJumpAddrBoth(null); backend?.play(); setRunning(true); }}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#22c55e", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ▶ 运行
          </button>
          <button
            onClick={() => { backend?.pause(); setRunning(false); }}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#ef4444", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ■ 暂停
          </button>
          <button
            onClick={() => { setJumpAddrBoth(null); backend?.step(); setRunning(false); }}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#3b82f6", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ‣ 单步
          </button>
          <button
            onClick={() => {
              backend?.reset();
              boardRef.current?.renderer.reset();
              boardRef.current?.syncInputs();
              setRunning(false);
              setJumpAddrBoth(null);
              setFirmwareRev((r) => r + 1);
            }}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#64748b", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ↺ 复位
          </button>
          <span style={{ marginLeft: 12, fontSize: 12, color: "#94a3b8" }}>{status}</span>
        </div>

        <div style={{ marginTop: 8, fontSize: 12, color: "#94a3b8" }}>
          PC: 0x{pc.toString(16).toUpperCase().padStart(4, "0")}
        </div>

        <canvas
          ref={canvasRef}
          style={{ border: "1px solid #334155", borderRadius: 8, background: "#0b0d11", display: "block", flex: "0 1 auto" }}
        />

        {/* 反汇编面板：画布下方 */}
        {backend && (
          <div style={{ marginTop: 8 }}>
            <DisasmPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              revision={firmwareRev}
              breakpoints={breakpoints}
              onToggleBreakpoint={toggleBreakpoint}
              onClearBreakpoints={clearBreakpoints}
              onJumpTo={handleJumpTo}
              jumpAddr={jumpAddr}
            />
          </div>
        )}
      </div>

      {/* 右侧：寄存器面板 + 内存查看器 + 说明 */}
      <div style={{ width: 340, padding: 16, borderLeft: "1px solid #334155", background: "#161b22", overflow: "auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <h2 style={{ fontSize: 16, margin: 0, color: "#38bdf8" }}>寄存器监视器</h2>
        {backend && (
          <RegisterPanel
            backend={backend}
            snapshot={lastSnapshot}
            running={running}
            onSpeedChange={setSpeed}
            onSnapshotRefresh={setLastSnapshot}
          />
        )}
        <div style={{ borderTop: "1px solid #334155", paddingTop: 12 }}>
          <h2 style={{ fontSize: 14, margin: "0 0 8px", color: "#38bdf8" }}>内存查看器</h2>
          {backend && (
            <MemoryPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              revision={firmwareRev}
              onSnapshotRefresh={setLastSnapshot}
            />
          )}
        </div>
        <div style={{ borderTop: "1px solid #334155", paddingTop: 12 }}>
          <h2 style={{ fontSize: 14, margin: "0 0 8px", color: "#38bdf8" }}>串口终端</h2>
          {backend && (
            <UartPanel
              backend={backend}
              snapshot={lastSnapshot}
              clockHz={backend.clockHz}
            />
          )}
        </div>
        <div style={{ borderTop: "1px solid #334155", paddingTop: 12 }}>
          <h2 style={{ fontSize: 14, margin: "0 0 8px", color: "#38bdf8" }}>源码调试 + Watch</h2>
          {backend && (
            <SourceDebugPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              cSource={cSource}
              cFile={cFile}
              sourceFiles={sourceFiles}
              onSelectFile={handleSelectSourceFile}
              cdbLoaded={cdbLoaded}
              onSyncBreakpoint={syncBreakpointSet}
            />
          )}
        </div>
        <div style={{ borderTop: "1px solid #334155", paddingTop: 12 }}>
          <h2 style={{ fontSize: 14, margin: "0 0 8px", color: "#38bdf8" }}>说明</h2>
          <ul style={{ fontSize: 12, color: "#cbd5e1", lineHeight: "1.6", margin: 0, paddingLeft: 16 }}>
            <li><strong>外设类型：</strong> led-array、seven-seg-4、lcd1602、matrix-keypad、logic-analyzer</li>
            <li><strong>示例固件：</strong> P1 流水灯、4 位数码管计数器、LCD1602 文字、UART 回显 + 键盘扫描</li>
            <li><strong>本地固件：</strong> 拖拽 .hex/.ihx 文件到画布，或点击"加载固件"按钮</li>
            <li><strong>源码调试：</strong> 拖入 .ihx + .cdb + .c 三个文件，右侧"源码调试 + Watch"面板支持行断点、源码单步、全局变量实时监视</li>
            <li><strong>双击改值：</strong> 暂停态下双击 SFR 可编辑，修改立即写入并刷新</li>
            <li><strong>串口终端：</strong> 右侧 UartPanel 实时回显 MCU TX，底部输入栏发送（支持 HEX 与发送历史），自动推断波特率</li>
            <li><strong>快捷键：</strong> F5 运行/暂停 · F10 单步 · Shift+F5 复位</li>
            <li><strong>断点：</strong> 点击反汇编面板行首红点设/取消断点，命中时自动暂停并定位</li>
          </ul>
          <p style={{ fontSize: 11, color: "#64748b", marginTop: 8 }}>
            后端自动选择 Tauri（桌面）或 WASM（浏览器 Worker）。
          </p>
        </div>
      </div>
    </div>
  );
}
