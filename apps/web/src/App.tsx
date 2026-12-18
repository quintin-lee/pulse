import { useEffect, useRef, useState, useCallback } from "preact/hooks";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { createSimulatorBackend, isTauriEnv, type SimulatorBackend, type CpuSnapshot, type FramePayload, type McuProfileInfo } from "./backend/index";
import { formatMemorySize } from "./backend/mcu";
import { loadBoardFromConfig, type LoadedBoard } from "./board/loader";
import { BOARD_PRESETS } from "./board/presets";
import { validateBoardConfig, type BoardConfig } from "./board/schema";
import { EXAMPLE_FIRMWARE, type ExampleFirmware } from "./examples/firmware";
import RegisterPanel from "./components/RegisterPanel";
import DisasmPanel from "./components/DisasmPanel";
import MemoryPanel from "./components/MemoryPanel";
import UartPanel from "./components/UartPanel";
import SourceDebugPanel from "./components/SourceDebugPanel";
import DarkSelect from "./components/DarkSelect";

const PRESET_IDS = Object.keys(BOARD_PRESETS);

type RightTab = "regs" | "source" | "uart" | "help";

/** 从 SDCC .cdb 文本提取各源码文件可设断点的行号集合 */
function parseCdbValidLines(cdb: string): Map<string, ReadonlySet<number>> {
  const byFile = new Map<string, Set<number>>();
  for (const raw of cdb.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("L:C$")) continue;
    const colon = line.indexOf(":", 4);
    if (colon < 0) continue;
    const meta = line.slice(4, colon);
    const parts = meta.split("$");
    if (parts.length < 2) continue;
    const file = parts[0];
    const lineNo = parseInt(parts[1], 10);
    if (!file || !Number.isFinite(lineNo)) continue;
    let set = byFile.get(file);
    if (!set) {
      set = new Set<number>();
      byFile.set(file, set);
    }
    set.add(lineNo);
  }
  return byFile;
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 后端生命周期独立于板卡：仅首次挂载创建一次，切换板卡不销毁 Worker
  const simRef = useRef<SimulatorBackend | null>(null);
  const boardRef = useRef<LoadedBoard | null>(null);
  const boardInitRef = useRef(false);
  const [backend, setBackend] = useState<SimulatorBackend | null>(null);
  const [mcuProfiles, setMcuProfiles] = useState<McuProfileInfo[]>([]);
  const [mcuProfile, setMcuProfile] = useState<McuProfileInfo | null>(null);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [exampleId, setExampleId] = useState<string>("");
  const [dragActive, setDragActive] = useState(false);
  const [status, setStatus] = useState("初始化…");
  const [pc, setPc] = useState(0);
  const [running, setRunning] = useState(false);
  const [lastSnapshot, setLastSnapshot] = useState<CpuSnapshot | null>(null);
  const [speed, setSpeed] = useState(1);
  const [firmwareRev, setFirmwareRev] = useState(0);
  const [rightTab, setRightTab] = useState<RightTab>("regs");
  const [unreadUart, setUnreadUart] = useState(0);
  const [bpResetRev, setBpResetRev] = useState(0);
  const [compileLog, setCompileLog] = useState<{ title: string; ok: boolean; text: string } | null>(null);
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
    setBpResetRev((r) => r + 1);
    setJumpAddrBoth(null);
  }, [setJumpAddrBoth]);

  /** C 源码调试状态：导入的 .c 全文、文件名、多文件列表、是否已加载 .cdb 映射、可设断点行 */
  const [cSource, setCSource] = useState("");
  const [cFile, setCFile] = useState("");
  const [sourceFiles, setSourceFiles] = useState<Array<{ name: string; text: string }>>([]);
  const [cdbLoaded, setCdbLoaded] = useState(false);
  const [validSourceLines, setValidSourceLines] = useState<Map<string, ReadonlySet<number>>>(new Map());
  const desktopMode = isTauriEnv();

  /** 加载板卡到画布；保留后端实例，仅重建虚拟外设并切换 MCU 型号 */
  const applyBoardConfig = useCallback(
    async (config: BoardConfig, id: string | null) => {
      const canvas = canvasRef.current!;
      const sim = simRef.current!;
      if (boardRef.current) boardRef.current.dispose();

      let activeProfile: McuProfileInfo | null = null;
      let modelWarning = "";
      try {
        activeProfile = await sim.setMcuModel(config.mcu.model);
        setMcuProfile(activeProfile);
      } catch (err) {
        modelWarning = err instanceof Error ? err.message : String(err);
      }

      sim.clockHz = config.mcu.clockHz;
      sim.cyclesPerMachine = activeProfile
        ? activeProfile.cyclesPerMachine
        : config.mcu.clockMode === "1T" ? 1 : config.mcu.clockMode === "6T" ? 6 : 12;

      const loaded = loadBoardFromConfig(canvas, config, {
        clockHz: sim.clockHz,
        cyclesPerMachine: sim.cyclesPerMachine,
        setPortKeypadMask: (port, mask) => sim.setPortKeypadMask(port, mask),
        setPortIn: (port, value) => sim.setPortIn(port, value),
      });
      boardRef.current = loaded;

      setPresetId(id);
      setRunning(false);
      setFirmwareRev((r) => r + 1);
      const mcuLabel = activeProfile ? activeProfile.name : config.mcu.model;
      const modeLabel = activeProfile ? activeProfile.clockMode : config.mcu.clockMode;
      setStatus(
        modelWarning
          ? `已加载板卡: ${config.name}（MCU 提示: ${modelWarning}）`
          : `已加载板卡: ${config.name} (${mcuLabel} · ${config.mcu.clockHz / 1e6}MHz ${modeLabel})`,
      );
    },
    [],
  );

  const loadBoard = useCallback(
    async (id: string) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      const config = BOARD_PRESETS[id];
      if (!config) {
        setStatus(`未知板卡预设: ${id}`);
        setPresetId(null);
        return;
      }
      await applyBoardConfig(config, id);
    },
    [applyBoardConfig],
  );

  /** 在不更换外设板卡的前提下切换 MCU 型号（保留当前固件并复位） */
  const handleSelectMcu = useCallback(
    async (modelId: string) => {
      const sim = simRef.current;
      if (!sim || !modelId) return;
      try {
        setRunning(false);
        const profile = await sim.setMcuModel(modelId);
        sim.clockHz = profile.defaultClockHz;
        sim.cyclesPerMachine = profile.cyclesPerMachine;
        boardRef.current?.setClockConfig(sim.clockHz, sim.cyclesPerMachine);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        setMcuProfile(profile);
        setFirmwareRev((r) => r + 1);
        setStatus(
          `已切换 MCU: ${profile.name} (${profile.clockMode}, ${formatMemorySize(profile.romSize)} ROM / ${formatMemorySize(profile.iramSize)} IRAM)`,
        );
      } catch (err) {
        setStatus(`MCU 切换失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [clearAllBpsOnReload],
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
        await applyBoardConfig(config, null);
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
      const validMap = new Map<string, ReadonlySet<number>>();
      for (const f of info.files) {
        validMap.set(f.name, new Set(f.lines.map(([ln]) => ln)));
      }
      setValidSourceLines(validMap);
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
        setValidSourceLines(new Map());
        setCSource("");
        setCFile("");
        setCompileLog(null);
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
      setCompileLog(null);
      try {
        setRunning(false);
        const res = await sim.compileAndLoadC(cPath);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        await refreshDesktopDebugInfo(sim);
        setCdbLoaded(res.cdb_loaded);
        setFirmwareRev((r) => r + 1);
        if (res.log.trim().length > 0) {
          setCompileLog({ title: `SDCC 编译输出 (${fileName})`, ok: true, text: res.log });
        }
        setStatus(
          `编译并加载成功: ${fileName}${res.cdb_loaded ? " (已加载 .cdb 源码调试)" : ""}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCompileLog({ title: `SDCC 编译失败 (${fileName})`, ok: false, text: msg });
        setStatus(`SDCC 编译失败: ${fileName}（详见编译日志）`);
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
          setValidSourceLines(new Map());
          setCSource("");
          setCFile("");
          setCdbLoaded(false);
          setCompileLog(null);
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
          setValidSourceLines(parseCdbValidLines(cdbText));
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
        await loadBoard(ex.recommendedBoard);
      }
      try {
        setRunning(false);
        await sim.loadHex(ex.hexText);
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        if (ex.cdbText && sim.loadCdb) {
          sim.loadCdb(ex.cdbText);
          setValidSourceLines(parseCdbValidLines(ex.cdbText));
          setCdbLoaded(true);
        } else {
          setValidSourceLines(new Map());
          setCdbLoaded(false);
        }
        setCFile(ex.sourceFile);
        setCSource(ex.sourceCode);
        setSourceFiles([{ name: ex.sourceFile, text: ex.sourceCode }]);
        setCompileLog(null);
        setFirmwareRev((r) => r + 1);
        setStatus(`已加载示例: ${ex.name} (含 C 源码与 .cdb)`);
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
    setBpResetRev((r) => r + 1);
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

  const handleUartTxBytes = useCallback(
    (count: number) => {
      if (rightTab !== "uart") {
        setUnreadUart((n) => n + count);
      }
    },
    [rightTab],
  );

  const selectRightTab = useCallback((tab: RightTab) => {
    setRightTab(tab);
    if (tab === "uart") setUnreadUart(0);
  }, []);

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
      void (async () => {
        try {
          const list = await sim.listMcuProfiles();
          setMcuProfiles(list);
        } catch {
          // 忽略列表获取失败，不影响后续初始化
        }
        if (!boardInitRef.current && canvasRef.current) {
          boardInitRef.current = true;
          const config = BOARD_PRESETS[PRESET_IDS[0]];
          if (config) {
            await loadBoard(PRESET_IDS[0]);
            return;
          }
        }
        sim.reset();
        try {
          setMcuProfile(await sim.getMcuProfile());
        } catch {
          // ignore
        }
      })();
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
                await applyBoardConfig(config, null);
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
          <DarkSelect
            value={exampleId}
            onChange={(v) => {
              if (v) void loadExample(v);
              else setExampleId("");
            }}
            disabled={!backend}
            width={190}
            title="内置经典示例固件"
            options={[
              { value: "", label: "📦 示例固件…" },
              ...EXAMPLE_FIRMWARE.map((ex) => ({
                value: ex.id,
                label: ex.name,
                title: ex.description,
              })),
            ]}
          />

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
          <DarkSelect
            value={presetId ?? ""}
            placeholder="自定义板卡"
            onChange={(id) => {
              void loadBoard(id);
            }}
            disabled={!backend}
            minWidth={185}
            options={PRESET_IDS.map((id) => ({
              value: id,
              label: BOARD_PRESETS[id].name,
            }))}
          />
          {/* MCU 型号下拉 */}
          <DarkSelect
            value={mcuProfile?.id ?? ""}
            placeholder="MCU 型号…"
            onChange={(modelId) => {
              void handleSelectMcu(modelId);
            }}
            disabled={!backend || mcuProfiles.length === 0}
            minWidth={185}
            title="切换目标 MCU 型号（保留当前固件并复位运行）"
            options={mcuProfiles.map((p) => ({
              value: p.id,
              label: `${p.name} · ${p.clockMode}`,
              title: `${p.vendor} | ${formatMemorySize(p.romSize)} ROM / ${formatMemorySize(p.iramSize)} IRAM / ${formatMemorySize(p.xramSize)} XRAM — ${p.description}`,
            }))}
          />
          <button
            onClick={() => { setJumpAddrBoth(null); backend?.play(); setRunning(true); }}
            disabled={!backend || running}
            style={{
              padding: "6px 14px",
              background: "#22c55e",
              border: "none",
              borderRadius: 6,
              color: "#fff",
              cursor: !backend || running ? "not-allowed" : "pointer",
              opacity: !backend || running ? 0.5 : 1,
            }}
          >
            ▶ 运行
          </button>
          <button
            onClick={() => { backend?.pause(); setRunning(false); }}
            disabled={!backend || !running}
            style={{
              padding: "6px 14px",
              background: "#ef4444",
              border: "none",
              borderRadius: 6,
              color: "#fff",
              cursor: !backend || !running ? "not-allowed" : "pointer",
              opacity: !backend || !running ? 0.5 : 1,
            }}
          >
            ■ 暂停
          </button>
          <button
            onClick={() => { setJumpAddrBoth(null); backend?.step(); setRunning(false); }}
            disabled={!backend || running}
            style={{
              padding: "6px 14px",
              background: "#3b82f6",
              border: "none",
              borderRadius: 6,
              color: "#fff",
              cursor: !backend || running ? "not-allowed" : "pointer",
              opacity: !backend || running ? 0.5 : 1,
            }}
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

        {compileLog && (
          <div
            style={{
              background: compileLog.ok ? "rgba(245,158,11,0.08)" : "rgba(239,68,68,0.12)",
              border: `1px solid ${compileLog.ok ? "#f59e0b" : "#ef4444"}`,
              borderRadius: 6,
              padding: "8px 10px",
              fontSize: 12,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <strong style={{ color: compileLog.ok ? "#fbbf24" : "#f87171" }}>{compileLog.title}</strong>
              <button
                onClick={() => setCompileLog(null)}
                style={{ padding: "2px 8px", background: "#334155", color: "#cbd5e1", border: "none", borderRadius: 4, cursor: "pointer", fontSize: 11 }}
              >
                关闭
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                maxHeight: 140,
                overflow: "auto",
                color: "#e2e8f0",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                fontSize: 11,
                whiteSpace: "pre-wrap",
              }}
            >
              {compileLog.text}
            </pre>
          </div>
        )}

        <div style={{ marginTop: 4, fontSize: 12, color: "#94a3b8", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {mcuProfile && (
            <span style={{ color: "#38bdf8", fontWeight: 500 }}>
              MCU: {mcuProfile.name} ({mcuProfile.vendor} · {formatMemorySize(mcuProfile.romSize)} ROM / {formatMemorySize(mcuProfile.iramSize)} IRAM / {formatMemorySize(mcuProfile.xramSize)} XRAM{mcuProfile.features.hasTimer2 ? " · Timer2" : ""})
            </span>
          )}
          <span>PC: 0x{pc.toString(16).toUpperCase().padStart(4, "0")}</span>
          {backend && (
            <span>
              · {(backend.clockHz / 1e6).toFixed(4).replace(/\.?0+$/, "")}MHz {backend.cyclesPerMachine}T · {speed}x
            </span>
          )}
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

      {/* 右侧：标签页切换区（寄存器/内存 · 源码/Watch · 串口终端 · 说明） */}
      <div style={{ width: 420, minWidth: 380, padding: 14, borderLeft: "1px solid #334155", background: "#161b22", overflow: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", gap: 6, borderBottom: "1px solid #334155", paddingBottom: 10 }}>
          {(
            [
              { id: "regs", label: "寄存器/内存" },
              { id: "source", label: "源码/Watch", dot: cdbLoaded },
              { id: "uart", label: "串口终端", badge: unreadUart },
              { id: "help", label: "说明" },
            ] as const
          ).map((tab) => {
            const active = rightTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => selectRightTab(tab.id)}
                style={{
                  flex: 1,
                  padding: "6px 8px",
                  fontSize: 12,
                  fontWeight: active ? 600 : 400,
                  border: "none",
                  borderRadius: 6,
                  cursor: "pointer",
                  background: active ? "#3b82f6" : "#0f172a",
                  color: active ? "#fff" : "#94a3b8",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                }}
              >
                <span>{tab.label}</span>
                {"dot" in tab && tab.dot && (
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: active ? "#bbf7d0" : "#22c55e" }} />
                )}
                {"badge" in tab && tab.badge > 0 && (
                  <span
                    style={{
                      padding: "0 5px",
                      borderRadius: 9,
                      background: "#ef4444",
                      color: "#fff",
                      fontSize: 10,
                      lineHeight: "15px",
                    }}
                  >
                    {tab.badge > 99 ? "99+" : tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 寄存器 + 内存（常驻挂载保持状态） */}
        <div style={{ display: rightTab === "regs" ? "flex" : "none", flexDirection: "column", gap: 14 }}>
          {backend && (
            <RegisterPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              mcuProfile={mcuProfile}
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
                mcuProfile={mcuProfile}
                revision={firmwareRev}
                onSnapshotRefresh={setLastSnapshot}
              />
            )}
          </div>
        </div>

        {/* 源码调试 + Watch（常驻挂载保持状态） */}
        <div style={{ display: rightTab === "source" ? "flex" : "none", flexDirection: "column", gap: 10 }}>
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
              validLines={validSourceLines.get(cFile)}
              bpResetRev={bpResetRev}
              onSyncBreakpoint={syncBreakpointSet}
            />
          )}
        </div>

        {/* 串口终端（常驻挂载避免切页丢失收发日志） */}
        <div style={{ display: rightTab === "uart" ? "flex" : "none", flexDirection: "column", gap: 10 }}>
          {backend && (
            <UartPanel
              backend={backend}
              snapshot={lastSnapshot}
              clockHz={backend.clockHz}
              mcuProfile={mcuProfile}
              onTxBytes={handleUartTxBytes}
            />
          )}
        </div>

        {/* 说明 */}
        <div style={{ display: rightTab === "help" ? "flex" : "none", flexDirection: "column", gap: 10 }}>
          <h2 style={{ fontSize: 14, margin: 0, color: "#38bdf8" }}>使用说明</h2>
          <ul style={{ fontSize: 12, color: "#cbd5e1", lineHeight: "1.65", margin: 0, paddingLeft: 16 }}>
            <li><strong>虚拟外设：</strong> led-array、seven-seg-4、lcd1602、matrix-keypad、push-buttons（INT0/INT1/T0/T1）、dip-switch、buzzer、logic-analyzer（点击控制条 P0–P3 切换监测端口）</li>
            <li><strong>MCU 型号切换：</strong> 顶部下拉支持实时切换 STC89C52RC（12T/6T）、AT89C51、AT89C52、STC12C5A60S2（1T）等芯片，切换后保留已加载固件并按芯片特性更新 SFR、IRAM、Timer2 与时钟分频</li>
            <li><strong>内置示例：</strong> 5 个经典 C 示例均内嵌源码与 .cdb 调试映射，加载后即可源码单步、设行断点与 Watch</li>
            <li><strong>本地固件：</strong> 拖拽 .hex/.ihx/.cdb/.c/.json 到画布，或点击“加载固件”按钮</li>
            <li><strong>桌面端编译：</strong> 点击“编译 .c”或直接拖入 .c 文件，调用本地 sdcc --debug 编译加载并显示编译诊断日志</li>
            <li><strong>暂停态编辑：</strong> 双击核心寄存器（含 DPTR）/ SFR（含 Timer 2）或点击 PSW 标志位可即时修改并刷新</li>
            <li><strong>串口终端：</strong> 支持文本 / HEX 收发视图、换行符选择、输入历史与自动波特率推断</li>
            <li><strong>快捷键：</strong> F5 运行/暂停 · Shift+F5 复位 · F10 单步/步过 · F11 步入 · Shift+F11 跳出</li>
            <li><strong>断点：</strong> 点击反汇编行首红点或源码行号区设/取消断点，命中后自动暂停并高亮定位</li>
          </ul>
          <p style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>
            当前运行后端：{desktopMode ? "Tauri 原生桌面后端" : "WebAssembly (Worker) 后端"}
          </p>
        </div>
      </div>
    </div>
  );
}
