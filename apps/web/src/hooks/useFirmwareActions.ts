import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { McuProfileInfo, SimulatorBackend } from "../backend/index";
import type { BoardBlockContext } from "../blocks/boardContext";
import { compileBlocksTo8051 } from "../blocks/compiler8051";
import {
  formatFriendlyBlockError,
  formatFriendlyBlockWarning,
  programHasNonAsciiText,
  programUsesBuzzer,
} from "../blocks/friendlyMessages";
import { validateBlockProgram } from "../blocks/treeOps";
import { importCubeMxIoc } from "../board/importers/cubemxIoc";
import { importWokwiDiagram, isWokwiDiagram } from "../board/importers/wokwiDiagram";
import type { BlockProgram, GeneratedCResult } from "../blocks/types";
import type { LoadedBoard } from "../board/loader";
import { BOARD_PRESETS } from "../board/presets";
import { validateBoardConfig, type BoardConfig } from "../board/schema";
import { parseSdccDiagnostics, type SdccDiagnostic } from "../components/cSyntax";
import { activeToolchainLabel } from "../components/TopToolbar";
import type { LogicCaptureBuffer } from "../devices/logicCapture";
import { EXAMPLE_FIRMWARE, loadExamplePayload } from "../examples/firmware";
import { sortImportFiles } from "./interactionUtils";
import type { CompileLogState, SourceFileItem } from "./useDebuggerState";
import type { ToastAction, ToastKind } from "./useToast";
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
  pushToast: (kind: ToastKind, text: string, action?: ToastAction) => void;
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
  onCompiledVarAddrs?: (addrs: ReadonlyMap<string, number>) => void;
  onImportProjectText?: (text: string) => Promise<void>;
  onImportBlocksProgram?: (program: BlockProgram) => void;
  onFirmwareLoaded?: () => void;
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
  onCompiledVarAddrs,
  onImportProjectText,
  onImportBlocksProgram,
  onFirmwareLoaded,
}: UseFirmwareActionsParams) {
  const [exampleId, setExampleId] = useState<string>("");
  const [dragActive, setDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  const pickingFileRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const hasDraggedFiles = (e: DragEvent): boolean => {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes("Files");
  };

  /** 解析并应用自定义 board.json（浏览器与桌面拖拽共用） */
  const applyImportedBoardJson = useCallback(
    async (text: string) => {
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
    },
    [applyBoardConfig, setStatus, pushToast],
  );

  /** 固件加载/编译成功后统一重置画布、断点、步进计数与逻辑分析仪 */
  const resetRuntimeAfterFirmwareLoad = useCallback(
    (opts?: { resetSourceDebug?: boolean }) => {
      boardRef.current?.renderer.reset();
      boardRef.current?.syncInputs();
      clearAllBpsOnReload();
      if (opts?.resetSourceDebug) {
        resetSourceDebugState();
      }
      setStepDeltaCycles(0);
      prevStepCyclesRef.current = null;
      logicCaptureRef.current.reset();
      bumpLogicRev();
      bumpFirmwareRev();
      onCompiledVarAddrs?.(new Map());
      onFirmwareLoaded?.();
    },
    [
      boardRef,
      clearAllBpsOnReload,
      resetSourceDebugState,
      setStepDeltaCycles,
      prevStepCyclesRef,
      logicCaptureRef,
      bumpLogicRev,
      bumpFirmwareRev,
      onCompiledVarAddrs,
      onFirmwareLoaded,
    ],
  );

  /** 统一路由 JSON 文本：支持 .pulseproj 工程、.pulseblocks.json 积木与 board.json 板卡 */
  const routeImportedJsonText = useCallback(
    async (text: string, lowerName: string) => {
      if (lowerName.endsWith(".pulseproj")) {
        if (onImportProjectText) {
          await onImportProjectText(text);
          return;
        }
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        const msg = `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
        return;
      }
      const schema =
        parsed && typeof parsed === "object"
          ? (parsed as { schema?: unknown }).schema
          : undefined;
      if (schema === "pulse-project/v1") {
        if (onImportProjectText) {
          await onImportProjectText(text);
          return;
        }
      }
      if (lowerName.endsWith(".pulseblocks.json") || schema === "pulseblocks/v1") {
        const res = validateBlockProgram(parsed);
        if (!res.ok) {
          const msg = `积木导入失败: ${res.error}`;
          setStatus(msg);
          pushToast("error", msg);
          return;
        }
        onImportBlocksProgram?.(res.program);
        return;
      }
      if (isWokwiDiagram(parsed)) {
        const res = importWokwiDiagram(parsed, lowerName);
        const { warnings: schemaWarnings } = validateBoardConfig(res.board);
        await applyBoardConfig(res.board, null);
        const allWarnings = [...res.warnings, ...schemaWarnings];
        if (allWarnings.length > 0) {
          const msg = `已导入 Wokwi 板卡: ${res.board.name}（提示：${allWarnings.slice(0, 3).join("；")}）`;
          setStatus(msg);
          pushToast("warning", msg);
        } else {
          pushToast("success", `已导入 Wokwi 板卡: ${res.board.name}`);
        }
        return;
      }
      await applyImportedBoardJson(text);
    },
    [onImportProjectText, onImportBlocksProgram, applyImportedBoardJson, setStatus, pushToast],
  );

  /** 拖拽导入自定义 board.json */
  const importBoardFromFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      const lower = file.name.toLowerCase();
      if (!lower.endsWith(".json") && !lower.endsWith(".pulseproj")) {
        const msg = "仅支持 .json / .pulseproj 配置文件";
        setStatus(msg);
        pushToast("warning", msg);
        return;
      }
      try {
        await routeImportedJsonText(await file.text(), lower);
      } catch (err) {
        const msg = `导入失败: ${err instanceof Error ? err.message : String(err)}`;
        setStatus(msg);
        pushToast("error", msg);
      }
    },
    [simRef, canvasRef, routeImportedJsonText, setStatus, pushToast],
  );

  /** 桌面端：按扩展名统一加载本地 .hex/.ihx/.elf/.bin 固件 */
  const loadDesktopFirmwarePath = useCallback(
    async (path: string) => {
      const sim = simRef.current;
      if (!sim || !desktopMode) return;
      const lower = path.toLowerCase();
      const format = lower.endsWith(".elf")
        ? "elf"
        : lower.endsWith(".bin")
          ? "bin"
          : "ihx";
      const fileName = path.split(/[\\/]/).pop() ?? path;
      try {
        setRunning(false);
        await sim.loadFirmware(
          format === "ihx"
            ? { kind: "file", path, format: "ihx", autoReload: true }
            : {
                kind: "file",
                path,
                format,
                modelId: mcuProfile?.id,
                baseAddr: mcuProfile?.flashBase,
              },
        );
        resetRuntimeAfterFirmwareLoad({ resetSourceDebug: true });
        const hasDebug = await refreshDesktopDebugInfo(sim);
        const reloadTag = format === "ihx" ? " (热重载已开启)" : "";
        const debugTag = hasDebug
          ? format === "ihx"
            ? " + .cdb"
            : " (+ DWARF)"
          : "";
        const msg = `已加载固件${reloadTag}: ${fileName}${debugTag}`;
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
      desktopMode,
      mcuProfile?.id,
      mcuProfile?.flashBase,
      setRunning,
      refreshDesktopDebugInfo,
      resetRuntimeAfterFirmwareLoad,
      setStatus,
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
        await refreshDesktopDebugInfo(sim);
        setCdbLoaded(res.cdb_loaded);
        setDiagnostics(parseSdccDiagnostics(res.log));
        resetRuntimeAfterFirmwareLoad();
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
      mcuProfile,
      setStatus,
      setRunning,
      refreshDesktopDebugInfo,
      resetRuntimeAfterFirmwareLoad,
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
        const hasCdb = await refreshDesktopDebugInfo(sim);
        if (!hasCdb) {
          setCFile(fileName);
          setCSource(content);
          setSourceFiles([{ name: fileName, path: filePath ?? null, text: content }]);
        }
        setCdbLoaded(res.cdb_loaded);
        setDiagnostics(parseSdccDiagnostics(res.log));
        resetRuntimeAfterFirmwareLoad();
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
      mcuProfile,
      setStatus,
      setRunning,
      refreshDesktopDebugInfo,
      resetRuntimeAfterFirmwareLoad,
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
          await loadDesktopFirmwarePath(path);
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
  }, [desktopMode, simRef, loadDesktopFirmwarePath, setStatus, pushToast]);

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
      if (name.endsWith(".ioc")) {
        try {
          const iocText = await file.text();
          const res = importCubeMxIoc(iocText, file.name);
          const { warnings: schemaWarnings } = validateBoardConfig(res.board);
          await applyBoardConfig(res.board, null);
          const allWarnings = [...res.warnings, ...schemaWarnings];
          if (allWarnings.length > 0) {
            const msg = `已导入 CubeMX 板卡: ${res.board.name}（提示：${allWarnings.slice(0, 3).join("；")}）`;
            setStatus(msg);
            pushToast("warning", msg);
          } else {
            pushToast("success", `已导入 CubeMX 板卡: ${res.board.name}`);
          }
        } catch (err) {
          const msg = `CubeMX .ioc 导入失败: ${err instanceof Error ? err.message : String(err)}`;
          setStatus(msg);
          pushToast("error", msg);
        }
        return;
      }
      if (name.endsWith(".pulseproj") || name.endsWith(".pulseblocks.json") || name.endsWith(".json")) {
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
            resetRuntimeAfterFirmwareLoad({ resetSourceDebug: true });
            if (isElf) {
              hasDebug = await refreshDesktopDebugInfo(sim);
            }
          } else {
            const hexText = await file.text();
            await sim.loadFirmware({ kind: "bytes", format: "ihx", data: hexText });
            resetRuntimeAfterFirmwareLoad({ resetSourceDebug: true });
          }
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
      const msg = "不支持的文件类型：仅支持 .pulseproj / .pulseblocks.json / .json / .hex / .ihx / .elf / .bin / .cdb / .c";
      setStatus(msg);
      pushToast("warning", msg);
    },
    [
      simRef,
      importBoardFromFile,
      refreshDesktopDebugInfo,
      resetRuntimeAfterFirmwareLoad,
      applyCdbText,
      mcuProfile,
      setRunning,
      setStatus,
      setCSource,
      setCFile,
      setSourceFiles,
      setRightTab,
      pushToast,
    ],
  );

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      dragDepthRef.current = 0;
      setDragActive(false);
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const ordered = sortImportFiles(Array.from(files));
      for (const file of ordered) {
        await importBrowserFile(file);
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
        if (ex.format === "bin" && payload.binData) {
          await sim.loadFirmware({
            kind: "bytes",
            format: "bin",
            data: payload.binData,
            baseAddr: ex.baseAddr ?? 0,
          });
        } else {
          await sim.loadFirmware({ kind: "bytes", format: "ihx", data: payload.hexText });
        }
        resetRuntimeAfterFirmwareLoad();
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
      loadBoard,
      presetId,
      mcuProfile?.id,
      resetRuntimeAfterFirmwareLoad,
      applyCdbText,
      clearCdbMaps,
      setRunning,
      setDiagnostics,
      setCFile,
      setCSource,
      setSourceFiles,
      setCompileLog,
      setStatus,
      pushToast,
    ],
  );

  const handleFileInput = useCallback(
    (e: Event) => {
      const input = e.currentTarget as HTMLInputElement;
      const files = input.files;
      if (files && files.length > 0) {
        const ordered = sortImportFiles(Array.from(files));
        void (async () => {
          for (const file of ordered) {
            await importBrowserFile(file);
          }
        })();
      }
      input.value = "";
    },
    [importBrowserFile],
  );

  const handleDragEnter = useCallback((e: DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current++;
    setDragActive(true);
  }, []);

  const handleDragOver = useCallback((e: DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    setDragActive(true);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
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
          dragDepthRef.current = 0;
          setDragActive(false);
        } else if (event.payload.type === "drop") {
          dragDepthRef.current = 0;
          setDragActive(false);
          const sim = simRef.current;
          const orderedPaths = sortImportFiles(
            event.payload.paths.map((p) => ({ name: p })),
          ).map((entry) => entry.name);
          for (const path of orderedPaths) {
            const lower = path.toLowerCase();
            if (lower.endsWith(".c")) {
              await compileDesktopCPath(path);
            } else if (
              lower.endsWith(".hex") ||
              lower.endsWith(".ihx") ||
              lower.endsWith(".elf") ||
              lower.endsWith(".bin")
            ) {
              await loadDesktopFirmwarePath(path);
            } else if (
              (lower.endsWith(".pulseproj") ||
                lower.endsWith(".pulseblocks.json") ||
                lower.endsWith(".json")) &&
              sim?.readBoardJson
            ) {
              try {
                await routeImportedJsonText(await sim.readBoardJson(path), lower);
              } catch (err) {
                const msg = `导入失败: ${err instanceof Error ? err.message : String(err)}`;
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
    compileDesktopCPath,
    loadDesktopFirmwarePath,
    routeImportedJsonText,
    setStatus,
    pushToast,
  ]);

  /** 图形化积木编译/直译运行：桌面端走本地工具链（8051 缺 sdcc 时自动回退内置编译器），Web 8051 直接直译为 IHX+CDB */
  const handleRunBlocksProgram = useCallback(
    async (
      program: BlockProgram,
      generated: GeneratedCResult,
      ctx: BoardBlockContext,
      options?: { startPaused?: boolean },
    ): Promise<boolean> => {
      const sim = simRef.current;
      if (!sim) return false;
      const startPaused = Boolean(options?.startPaused);

      const runBuiltin8051 = async (fallbackReason?: string): Promise<boolean> => {
        const res = compileBlocksTo8051(
          program,
          ctx,
          generated.blockIdToLine,
          generated.fileName,
        );
        if (!res.ok) {
          const friendlyError = formatFriendlyBlockError(res.error);
          setCompileLog({ title: "内置 8051 积木编译失败", ok: false, text: friendlyError });
          setStatus(`积木编译失败: ${friendlyError}`);
          pushToast("error", `积木编译失败: ${friendlyError}`);
          return false;
        }
        try {
          setRunning(false);
          await sim.loadFirmware({ kind: "bytes", format: "ihx", data: res.hex });
          resetRuntimeAfterFirmwareLoad();
          onCompiledVarAddrs?.(res.varAddrs);
          if (sim.loadCdb) {
            sim.loadCdb(res.cdb);
          }
          applyCdbText(res.cdb);
          setDiagnostics([]);
          setCFile(generated.fileName);
          setCSource(generated.code);
          setSourceFiles([{ name: generated.fileName, text: generated.code }]);
          const friendlyWarnings = res.warnings.map(formatFriendlyBlockWarning);
          const asciiHint = programHasNonAsciiText(program)
            ? "提示：LCD/串口屏幕暂仅支持英文和数字，中文会显示为 ?"
            : null;
          const logNotes = [
            ...(fallbackReason ? [fallbackReason] : []),
            ...friendlyWarnings.map((w) => w.message),
            ...(asciiHint ? [asciiHint] : []),
          ];
          setCompileLog(
            logNotes.length > 0
              ? {
                  title: `内置 8051 编译完成 (${res.romBytes} B)`,
                  ok: true,
                  text: logNotes.join("\n"),
                }
              : null,
          );
          if (startPaused) {
            setRunning(false);
            void sim.stepSource(1);
            setStatus(`慢动作追踪就绪 (${res.romBytes} 字节)`);
          } else {
            sim.play();
            setRunning(true);
            const msg = `积木已直译运行 (${res.romBytes} 字节 8051 机器码 · 含单步映射)`;
            setStatus(msg);
            pushToast("success", msg);
          }

          if (!startPaused && programUsesBuzzer(program) && boardRef.current?.hasMutedBuzzer()) {
            pushToast("warning", "程序包含声音，但蜂鸣器当前静音哦", {
              label: "开启声音",
              onClick: () => {
                boardRef.current?.unmuteAllBuzzers();
                pushToast("success", "已开启蜂鸣器声音");
              },
            });
          }

          const firstSuggested = friendlyWarnings.find((w) => w.suggestedBoardId);
          if (firstSuggested?.suggestedBoardId) {
            const targetBoardId = firstSuggested.suggestedBoardId;
            pushToast("warning", firstSuggested.message, {
              label: "切换推荐板卡",
              onClick: () => {
                void loadBoard(targetBoardId);
              },
            });
          } else if (asciiHint && !startPaused) {
            pushToast("info", asciiHint);
          }
          return true;
        } catch (err) {
          const msg = `积木固件加载失败: ${err instanceof Error ? err.message : String(err)}`;
          setStatus(msg);
          pushToast("error", msg);
          return false;
        }
      };

      if (desktopMode && sim.saveAndCompileC) {
        const ok = await handleSaveAndCompileC(generated.fileName, generated.code, null);
        if (ok) {
          if (startPaused) {
            setRunning(false);
            void sim.stepSource(1);
          } else {
            sim.play();
            setRunning(true);
          }
          return true;
        } else if (ctx.arch === "mcs51") {
          return await runBuiltin8051("未检测到 sdcc，已自动回退至内置 8051 编译器直译运行");
        }
        return false;
      }

      if (ctx.arch === "mcs51") {
        return await runBuiltin8051();
      }

      setCFile(generated.fileName);
      setCSource(generated.code);
      setSourceFiles([{ name: generated.fileName, text: generated.code }]);
      setRightTab("source");
      const msg = `已生成 ${ctx.arch === "arm-cm" ? "STM32" : "ESP32-C3"} C 代码至“源码”页（桌面端可直接调用本地 GCC 编译运行）`;
      setStatus(msg);
      pushToast("warning", msg);
      return false;
    },
    [
      simRef,
      boardRef,
      loadBoard,
      desktopMode,
      handleSaveAndCompileC,
      resetRuntimeAfterFirmwareLoad,
      applyCdbText,
      setRunning,
      setDiagnostics,
      setCFile,
      setCSource,
      setSourceFiles,
      setCompileLog,
      setRightTab,
      setStatus,
      pushToast,
      onCompiledVarAddrs,
    ],
  );

  return {
    exampleId,
    setExampleId,
    dragActive,
    fileInputRef,
    handleSaveAndCompileC,
    handleRunBlocksProgram,
    handleOpenFirmwareClick,
    handleCompileCClick,
    handleDrop,
    handleFileInput,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    loadExample,
  };
}
