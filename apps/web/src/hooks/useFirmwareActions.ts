import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { McuProfileInfo, SimulatorBackend } from "../backend/index";
import type { LoadedBoard } from "../board/loader";
import { BOARD_PRESETS } from "../board/presets";
import { validateBoardConfig, type BoardConfig } from "../board/schema";
import { parseSdccDiagnostics, type SdccDiagnostic } from "../components/cSyntax";
import { activeToolchainLabel } from "../components/TopToolbar";
import type { LogicCaptureBuffer } from "../devices/logicCapture";
import { decodeExampleBinHex, EXAMPLE_FIRMWARE, loadExamplePayload } from "../examples/firmware";
import type { CompileLogState, SourceFileItem } from "./useDebuggerState";
import type { ToastKind } from "./useToast";
import type { RightTab } from "./useWorkbenchLayout";

interface UseFirmwareActionsParams {
  desktopMode: boolean;
  simRef: RefObject<SimulatorBackend | null>;
  canvasRef: RefObject<HTMLCanvasElement>;
  boardRef: RefObject<LoadedBoard | null>;
  logicCaptureRef: { current: LogicCaptureBuffer };
  prevStepCyclesRef: { current: number | null };
  mcuProfile: McuProfileInfo | null;
  presetId: string | null;
  compiling: boolean;
  applyBoardConfig: (config: BoardConfig, id: string | null) => Promise<void>;
  loadBoard: (id: string) => Promise<void>;
  pushToast: (kind: ToastKind, text: string) => void;
  setStatus: (msg: string) => void;
  setRunning: (v: boolean) => void;
  setRightTab: (tab: RightTab) => void;
  setStepDeltaCycles: (v: number) => void;
  bumpLogicRev: () => void;
  bumpFirmwareRev: () => void;
  clearAllBpsOnReload: () => void;
  clearCdbMaps: () => void;
  applyCdbText: (cdbText: string) => void;
  resetSourceDebugState: () => void;
  refreshDesktopDebugInfo: (sim: SimulatorBackend) => Promise<boolean>;
  setCSource: (v: string) => void;
  setCFile: (v: string) => void;
  setSourceFiles: (files: SourceFileItem[]) => void;
  setCdbLoaded: (v: boolean) => void;
  setDiagnostics: (diags: SdccDiagnostic[]) => void;
  setCompiling: (v: boolean) => void;
  setCompileLog: (log: CompileLogState | null) => void;
}

/** 管理固件加载、板卡导入、示例切换、SDCC 编译与浏览器/桌面端拖拽 */
export function useFirmwareActions({
  desktopMode,
  simRef,
  canvasRef,
  boardRef,
  logicCaptureRef,
  prevStepCyclesRef,
  mcuProfile,
  presetId,
  compiling,
  applyBoardConfig,
  loadBoard,
  pushToast,
  setStatus,
  setRunning,
  setRightTab,
  setStepDeltaCycles,
  bumpLogicRev,
  bumpFirmwareRev,
  clearAllBpsOnReload,
  clearCdbMaps,
  applyCdbText,
  resetSourceDebugState,
  refreshDesktopDebugInfo,
  setCSource,
  setCFile,
  setSourceFiles,
  setCdbLoaded,
  setDiagnostics,
  setCompiling,
  setCompileLog,
}: UseFirmwareActionsParams) {
  const [exampleId, setExampleId] = useState<string>("");
  const [dragActive, setDragActive] = useState(false);
  const pickingFileRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /** 拖拽导入自定义 board.json */
  const importBoardFromFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      if (!file.name.toLowerCase().endsWith(".json")) {
        const msg = "仅支持 .json 板卡配置文件";
        setStatus(msg);
        pushToast("warning", msg);
        return;
      }
      try {
        const text = await file.text();
        const config = JSON.parse(text) as BoardConfig;
        const { warnings } = validateBoardConfig(config);
        await applyBoardConfig(config, null);
        if (warnings.length > 0) {
          const msg = `已导入板卡: ${config.name}（共享引脚提示：${warnings.join("；")}）`;
          setStatus(msg);
          pushToast("warning", msg);
        } else {
          pushToast("success", `已导入自定义板卡: ${config.name}`);
        }
      } catch (err) {
        const msg = `导入失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [simRef, canvasRef, applyBoardConfig, setStatus, pushToast],
  );

  /** 桌面端：通过本地路径加载固件 */
  const loadDesktopHexPath = useCallback(
    async (path: string) => {
      const sim = simRef.current;
      if (!sim || !desktopMode) return;
      try {
        setRunning(false);
        await sim.loadFirmware({ kind: "file", path, format: "ihx", autoReload: true });
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        resetSourceDebugState();
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        bumpLogicRev();
        const hasCdb = await refreshDesktopDebugInfo(sim);
        bumpFirmwareRev();
        const fileName = path.split(/[\\/]/).pop() ?? path;
        const msg = `已加载固件 (热重载已开启): ${fileName}${hasCdb ? " + .cdb" : ""}`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = `固件加载失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [
      simRef,
      boardRef,
      logicCaptureRef,
      prevStepCyclesRef,
      setRunning,
      setStatus,
      setStepDeltaCycles,
      bumpLogicRev,
      bumpFirmwareRev,
      clearAllBpsOnReload,
      resetSourceDebugState,
      refreshDesktopDebugInfo,
      pushToast,
    ],
  );

  /** 桌面端：调用本地多架构编译器编译 .c 并自动加载固件与调试信息 */
  const compileDesktopCPath = useCallback(
    async (cPath: string) => {
      const sim = simRef.current;
      if (!sim?.compileAndLoadC) return;
      const fileName = cPath.split(/[\\/]/).pop() ?? cPath;
      const toolLabel = activeToolchainLabel(mcuProfile);
      setStatus(`正在使用 ${toolLabel} 编译 ${fileName}…`);
      setCompileLog(null);
      setDiagnostics([]);
      setCompiling(true);
      try {
        setRunning(false);
        const res = await sim.compileAndLoadC(cPath);
        const usedTool = res.toolchain || toolLabel;
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        await refreshDesktopDebugInfo(sim);
        setCdbLoaded(res.cdb_loaded);
        setDiagnostics(parseSdccDiagnostics(res.log));
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        bumpLogicRev();
        bumpFirmwareRev();
        if (res.log.trim().length > 0) {
          setCompileLog({ title: `${usedTool} 编译输出 (${fileName})`, ok: true, text: res.log });
        }
        const msg = `编译并加载成功 (${usedTool}): ${fileName}${res.cdb_loaded ? " (已加载源码调试)" : ""}`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setDiagnostics(parseSdccDiagnostics(msg));
        setCompileLog({ title: `${toolLabel} 编译失败 (${fileName})`, ok: false, text: msg });
        setStatus(`${toolLabel} 编译失败: ${fileName}（详见编译日志）`);
        pushToast("error", `${toolLabel} 编译失败: ${fileName}`);
      } finally {
        setCompiling(false);
      }
    },
    [
      simRef,
      boardRef,
      logicCaptureRef,
      prevStepCyclesRef,
      mcuProfile,
      setStatus,
      setRunning,
      setStepDeltaCycles,
      bumpLogicRev,
      bumpFirmwareRev,
      clearAllBpsOnReload,
      refreshDesktopDebugInfo,
      setCdbLoaded,
      setDiagnostics,
      setCompiling,
      setCompileLog,
      pushToast,
    ],
  );

  /** 桌面端内置编辑器：保存当前修改并调用本地多架构编译器编译加载 */
  const handleSaveAndCompileC = useCallback(
    async (fileName: string, content: string, filePath?: string | null): Promise<boolean> => {
      const sim = simRef.current;
      if (!sim?.saveAndCompileC) return false;
      const toolLabel = activeToolchainLabel(mcuProfile);
      setCompiling(true);
      setStatus(`正在保存并使用 ${toolLabel} 编译 ${fileName}…`);
      setCompileLog(null);
      setDiagnostics([]);
      try {
        setRunning(false);
        const res = await sim.saveAndCompileC(fileName, content, filePath);
        const usedTool = res.toolchain || toolLabel;
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        const hasCdb = await refreshDesktopDebugInfo(sim);
        if (!hasCdb) {
          setCFile(fileName);
          setCSource(content);
          setSourceFiles([{ name: fileName, path: filePath ?? null, text: content }]);
        }
        setCdbLoaded(res.cdb_loaded);
        setDiagnostics(parseSdccDiagnostics(res.log));
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        bumpLogicRev();
        bumpFirmwareRev();
        if (res.log.trim().length > 0) {
          setCompileLog({ title: `${usedTool} 编译输出 (${fileName})`, ok: true, text: res.log });
        }
        const msg = `保存并编译成功 (${usedTool}): ${fileName}${res.cdb_loaded ? " (已更新源码映射)" : ""}`;
        setStatus(msg);
        pushToast("success", msg);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setDiagnostics(parseSdccDiagnostics(msg));
        setCompileLog({ title: `${toolLabel} 编译失败 (${fileName})`, ok: false, text: msg });
        setStatus(`${toolLabel} 编译失败: ${fileName}（已在源码行标红）`);
        pushToast("error", `${toolLabel} 编译失败: ${fileName}`);
        return false;
      } finally {
        setCompiling(false);
      }
    },
    [
      simRef,
      boardRef,
      logicCaptureRef,
      prevStepCyclesRef,
      mcuProfile,
      setStatus,
      setRunning,
      setStepDeltaCycles,
      bumpLogicRev,
      bumpFirmwareRev,
      clearAllBpsOnReload,
      refreshDesktopDebugInfo,
      setCFile,
      setCSource,
      setSourceFiles,
      setCdbLoaded,
      setDiagnostics,
      setCompiling,
      setCompileLog,
      pushToast,
    ],
  );

  /** 桌面端：加载本地 .elf / .bin 固件并重置调试与波形状态 */
  const loadDesktopBinaryPath = useCallback(
    async (path: string) => {
      const sim = simRef.current;
      if (!sim || !desktopMode) return;
      const lower = path.toLowerCase();
      const fmt = lower.endsWith(".elf") ? "elf" : "bin";
      const fileName = path.split(/[\\/]/).pop() ?? path;
      try {
        setRunning(false);
        await sim.loadFirmware({
          kind: "file",
          path,
          format: fmt,
          modelId: mcuProfile?.id,
          baseAddr: mcuProfile?.flashBase,
        });
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        resetSourceDebugState();
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        bumpLogicRev();
        const hasDebug = await refreshDesktopDebugInfo(sim);
        bumpFirmwareRev();
        const msg = `已加载固件: ${fileName}${hasDebug ? " (+ DWARF)" : ""}`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = `打开固件失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [
      simRef,
      boardRef,
      logicCaptureRef,
      prevStepCyclesRef,
      mcuProfile,
      setRunning,
      setStatus,
      setStepDeltaCycles,
      clearAllBpsOnReload,
      resetSourceDebugState,
      refreshDesktopDebugInfo,
      bumpLogicRev,
      bumpFirmwareRev,
      pushToast,
    ],
  );

  const handleOpenFirmwareClick = useCallback(async () => {
    const sim = simRef.current;
    if (desktopMode && sim?.pickFile) {
      if (pickingFileRef.current) return;
      pickingFileRef.current = true;
      try {
        const path = await sim.pickFile(
          "选择固件 (.hex / .ihx / .elf / .bin)",
          "MCU Firmware",
          ["hex", "ihx", "elf", "bin"],
        );
        if (path) {
          const lower = path.toLowerCase();
          if (lower.endsWith(".elf") || lower.endsWith(".bin")) {
            await loadDesktopBinaryPath(path);
          } else {
            await loadDesktopHexPath(path);
          }
        }
      } catch (err) {
        const msg = `打开固件失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      } finally {
        pickingFileRef.current = false;
      }
      return;
    }
    fileInputRef.current?.click();
  }, [desktopMode, simRef, loadDesktopBinaryPath, loadDesktopHexPath, setStatus, pushToast]);

  const handleCompileCClick = useCallback(async () => {
    const sim = simRef.current;
    if (!sim?.pickFile || compiling || pickingFileRef.current) return;
    pickingFileRef.current = true;
    let path: string | null = null;
    try {
      path = await sim.pickFile(
        `选择 C 源文件 (.c · ${activeToolchainLabel(mcuProfile)})`,
        "C 源文件",
        ["c"],
      );
    } catch (err) {
      const msg = `打开文件选择框失败: ${err instanceof Error ? err.message : String(err)}`;
      setStatus(msg);
      pushToast("error", msg);
      return;
    } finally {
      pickingFileRef.current = false;
    }
    if (path) await compileDesktopCPath(path);
  }, [simRef, compileDesktopCPath, compiling, setStatus, pushToast]);

  /** 统一导入浏览器文件（拖拽与按钮选择共用） */
  const importBrowserFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      const name = file.name.toLowerCase();
      if (name.endsWith(".json")) {
        await importBoardFromFile(file);
        return;
      }
      if (
        name.endsWith(".hex") ||
        name.endsWith(".ihx") ||
        name.endsWith(".elf") ||
        name.endsWith(".bin")
      ) {
        if (!sim) return;
        try {
          setRunning(false);
          let hasDebug = false;
          if (name.endsWith(".elf") || name.endsWith(".bin")) {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const isElf =
              name.endsWith(".elf") ||
              (bytes.length >= 4 &&
                bytes[0] === 0x7f &&
                bytes[1] === 0x45 &&
                bytes[2] === 0x4c &&
                bytes[3] === 0x46);
            await sim.loadFirmware({
              kind: "bytes",
              format: isElf ? "elf" : "bin",
              data: bytes,
              baseAddr: mcuProfile?.flashBase ?? 0,
            });
            boardRef.current?.renderer.reset();
            boardRef.current?.syncInputs();
            clearAllBpsOnReload();
            resetSourceDebugState();
            if (isElf) {
              hasDebug = await refreshDesktopDebugInfo(sim);
            }
          } else {
            const hexText = await file.text();
            await sim.loadFirmware({ kind: "bytes", format: "ihx", data: hexText });
            boardRef.current?.renderer.reset();
            boardRef.current?.syncInputs();
            clearAllBpsOnReload();
            resetSourceDebugState();
          }
          setStepDeltaCycles(0);
          prevStepCyclesRef.current = null;
          logicCaptureRef.current.reset();
          bumpLogicRev();
          bumpFirmwareRev();
          const msg = `已加载固件: ${file.name}${hasDebug ? " (+ DWARF)" : ""}`;
          setStatus(msg);
          pushToast("success", msg);
        } catch (err) {
          const msg = `固件加载失败: ${err instanceof Error ? err.message : String(err)}`;
          setStatus(msg);
          pushToast("error", msg);
        }
        return;
      }
      if (name.endsWith(".cdb")) {
        if (!sim || !sim.loadCdb) return;
        try {
          const cdbText = await file.text();
          sim.loadCdb(cdbText);
          applyCdbText(cdbText);
          const msg = `已加载调试信息: ${file.name}`;
          setStatus(msg);
          pushToast("success", msg);
        } catch (err) {
          const msg = `调试信息加载失败: ${err instanceof Error ? err.message : String(err)}`;
          setStatus(msg);
          pushToast("error", msg);
        }
        return;
      }
      if (name.endsWith(".c")) {
        try {
          const cText = await file.text();
          setCSource(cText);
          setCFile(file.name);
          setSourceFiles([{ name: file.name, text: cText }]);
          setRightTab("source");
          const msg = `已导入 C 源码: ${file.name}`;
          setStatus(msg);
          pushToast("info", msg);
        } catch (err) {
          const msg = `C 源码导入失败: ${err instanceof Error ? err.message : String(err)}`;
          setStatus(msg);
          pushToast("error", msg);
        }
        return;
      }
      const msg = "不支持的文件类型：仅支持 .json / .hex / .ihx / .elf / .bin / .cdb / .c";
      setStatus(msg);
      pushToast("warning", msg);
    },
    [
      simRef,
      boardRef,
      logicCaptureRef,
      prevStepCyclesRef,
      importBoardFromFile,
      clearAllBpsOnReload,
      resetSourceDebugState,
      applyCdbText,
      mcuProfile,
      setRunning,
      setStatus,
      setStepDeltaCycles,
      bumpLogicRev,
      bumpFirmwareRev,
      setCSource,
      setCFile,
      setSourceFiles,
      setRightTab,
      pushToast,
    ],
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
      const recBoard = ex.recommendedBoard ? BOARD_PRESETS[ex.recommendedBoard] : null;
      if (
        ex.recommendedBoard &&
        (ex.recommendedBoard !== presetId || (recBoard && mcuProfile?.id !== recBoard.mcu.model))
      ) {
        await loadBoard(ex.recommendedBoard);
      }
      try {
        setRunning(false);
        const payload = await loadExamplePayload(ex);
        if (ex.format === "bin" && payload.binHex) {
          const bytes = decodeExampleBinHex(payload.binHex);
          await sim.loadFirmware({
            kind: "bytes",
            format: "bin",
            data: bytes,
            baseAddr: ex.baseAddr ?? 0,
          });
        } else {
          await sim.loadFirmware({ kind: "bytes", format: "ihx", data: payload.hexText });
        }
        boardRef.current?.renderer.reset();
        boardRef.current?.syncInputs();
        clearAllBpsOnReload();
        if (payload.cdbText && sim.loadCdb) {
          sim.loadCdb(payload.cdbText);
          applyCdbText(payload.cdbText);
        } else {
          sim.loadCdb?.("");
          clearCdbMaps();
        }
        setDiagnostics([]);
        setCFile(ex.sourceFile);
        setCSource(payload.sourceCode);
        setSourceFiles([{ name: ex.sourceFile, text: payload.sourceCode }]);
        setCompileLog(null);
        setStepDeltaCycles(0);
        prevStepCyclesRef.current = null;
        logicCaptureRef.current.reset();
        bumpLogicRev();
        bumpFirmwareRev();
        const msg = payload.cdbText
          ? `已加载示例: ${ex.name} (含 C 源码与 .cdb)`
          : `已加载示例: ${ex.name} (含 C 参考源码)`;
        setStatus(msg);
        pushToast("success", msg);
      } catch (err) {
        const msg = `示例加载失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [
      simRef,
      boardRef,
      logicCaptureRef,
      prevStepCyclesRef,
      loadBoard,
      presetId,
      mcuProfile?.id,
      clearAllBpsOnReload,
      applyCdbText,
      clearCdbMaps,
      setRunning,
      setDiagnostics,
      setCFile,
      setCSource,
      setSourceFiles,
      setCompileLog,
      setStepDeltaCycles,
      bumpLogicRev,
      bumpFirmwareRev,
      setStatus,
      pushToast,
    ],
  );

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

  /** 桌面端原生文件拖拽支持 */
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
            } else if (lower.endsWith(".elf") || lower.endsWith(".bin")) {
              await loadDesktopBinaryPath(path);
            } else if (lower.endsWith(".json") && sim?.readBoardJson) {
              try {
                const jsonText = await sim.readBoardJson(path);
                const config = JSON.parse(jsonText) as BoardConfig;
                const { warnings } = validateBoardConfig(config);
                await applyBoardConfig(config, null);
                if (warnings.length > 0) {
                  const msg = `已导入板卡: ${config.name}（共享引脚提示：${warnings.join("；")}）`;
                  setStatus(msg);
                  pushToast("warning", msg);
                } else {
                  pushToast("success", `已导入板卡: ${config.name}`);
                }
              } catch (err) {
                const msg = `板卡导入失败: ${err instanceof Error ? err.message : String(err)}`;
                setStatus(msg);
                pushToast("error", msg);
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
  }, [
    desktopMode,
    simRef,
    boardRef,
    compileDesktopCPath,
    loadDesktopBinaryPath,
    loadDesktopHexPath,
    applyBoardConfig,
    clearAllBpsOnReload,
    mcuProfile,
    setRunning,
    setStatus,
    bumpLogicRev,
    bumpFirmwareRev,
    pushToast,
  ]);

  return {
    exampleId,
    setExampleId,
    dragActive,
    fileInputRef,
    handleSaveAndCompileC,
    handleOpenFirmwareClick,
    handleCompileCClick,
    handleDrop,
    handleFileInput,
    handleDragOver,
    handleDragLeave,
    loadExample,
  };
}
