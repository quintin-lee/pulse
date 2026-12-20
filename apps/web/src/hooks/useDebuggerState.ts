import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { SimulatorBackend } from "../backend/index";
import type { LoadedBoard } from "../board/loader";
import type { SdccDiagnostic } from "../components/cSyntax";
import { parseCdbMaps } from "./storage";
import type { BottomTab, RightTab } from "./useWorkbenchLayout";
import type { ToastKind } from "./useToast";

export interface SourceFileItem {
  name: string;
  path?: string | null;
  text: string;
}

export interface CompileLogState {
  title: string;
  ok: boolean;
  text: string;
}

interface UseDebuggerStateParams {
  simRef: RefObject<SimulatorBackend | null>;
  boardRef: RefObject<LoadedBoard | null>;
  pushToast: (kind: ToastKind, text: string) => void;
  openBottomTab: (tab: BottomTab) => void;
  setRightTab: (tab: RightTab) => void;
  setRunning: (v: boolean) => void;
  setStatus: (msg: string) => void;
}

/** 管理断点、反汇编跳转、C 源码调试映射与编译状态 */
export function useDebuggerState({
  simRef,
  boardRef,
  pushToast,
  openBottomTab,
  setRightTab,
  setRunning,
  setStatus,
}: UseDebuggerStateParams) {
  /** 启用中的断点地址集合 */
  const [breakpoints, setBreakpoints] = useState<ReadonlySet<number>>(new Set());
  const [bpResetRev, setBpResetRev] = useState(0);
  /** 手动跳转目标地址（非 null 时 DisasmPanel 围绕该地址渲染而非 PC） */
  const [jumpAddr, setJumpAddr] = useState<number | null>(null);
  const jumpAddrRef = useRef<number | null>(null);
  const setJumpAddrBoth = useCallback((v: number | null) => {
    jumpAddrRef.current = v;
    setJumpAddr(v);
  }, []);

  /** C 源码调试状态 */
  const [cSource, setCSource] = useState("");
  const [cFile, setCFile] = useState("");
  const [sourceFiles, setSourceFiles] = useState<SourceFileItem[]>([]);
  const [cdbLoaded, setCdbLoaded] = useState(false);
  const [validSourceLines, setValidSourceLines] = useState<Map<string, ReadonlySet<number>>>(
    new Map(),
  );
  const [lineToAddrMap, setLineToAddrMap] = useState<Map<string, Map<number, number>>>(
    new Map(),
  );
  const [addrToLoc, setAddrToLoc] = useState<Map<number, { file: string; line: number }>>(
    new Map(),
  );
  const [diagnostics, setDiagnostics] = useState<SdccDiagnostic[]>([]);
  const [compiling, setCompiling] = useState(false);
  const [compileLog, setCompileLog] = useState<CompileLogState | null>(null);
  const [sourceFocusReq, setSourceFocusReq] = useState<{
    file: string;
    line: number;
    seq: number;
  } | null>(null);

  /** 编译失败时自动展开底部抽屉并切到“编译输出” */
  useEffect(() => {
    if (!compileLog || compileLog.ok) return;
    openBottomTab("build");
  }, [compileLog, openBottomTab]);

  /** 固件/板卡重载时清除全部断点与跳转 */
  const clearAllBpsOnReload = useCallback(() => {
    const sim = simRef.current;
    setBreakpoints((prev) => {
      for (const addr of prev) sim?.setBreakpoint(addr, false);
      return new Set();
    });
    setBpResetRev((r) => r + 1);
    setJumpAddrBoth(null);
  }, [simRef, setJumpAddrBoth]);

  const clearCdbMaps = useCallback(() => {
    setValidSourceLines(new Map());
    setLineToAddrMap(new Map());
    setAddrToLoc(new Map());
    setCdbLoaded(false);
  }, []);

  const applyCdbText = useCallback((cdbText: string) => {
    const maps = parseCdbMaps(cdbText);
    setValidSourceLines(maps.validLines);
    setLineToAddrMap(maps.lineToAddr);
    setAddrToLoc(maps.addrToLoc);
    setCdbLoaded(true);
  }, []);

  const resetSourceDebugState = useCallback(() => {
    setSourceFiles([]);
    clearCdbMaps();
    setDiagnostics([]);
    setCSource("");
    setCFile("");
    setCompileLog(null);
  }, [clearCdbMaps]);

  /** 桌面端：同步后端 .cdb 解析出的多文件源码列表与地址映射 */
  const refreshDesktopDebugInfo = useCallback(async (sim: SimulatorBackend): Promise<boolean> => {
    if (!sim.getDebugInfo) return false;
    try {
      const info = await sim.getDebugInfo();
      const loadedFiles = info.files
        .filter(
          (f): f is { name: string; path: string | null; text: string; lines: [number, number][] } =>
            Boolean(f.text),
        )
        .map((f) => ({ name: f.name, path: f.path, text: f.text }));
      setSourceFiles(loadedFiles);
      const validMap = new Map<string, ReadonlySet<number>>();
      const l2aMap = new Map<string, Map<number, number>>();
      const a2lMap = new Map<number, { file: string; line: number }>();
      for (const f of info.files) {
        validMap.set(f.name, new Set(f.lines.map(([ln]) => ln)));
        const fileL2a = new Map<number, number>();
        for (const [ln, addr] of f.lines) {
          fileL2a.set(ln, addr);
          if (!a2lMap.has(addr)) a2lMap.set(addr, { file: f.name, line: ln });
        }
        l2aMap.set(f.name, fileL2a);
      }
      setValidSourceLines(validMap);
      setLineToAddrMap(l2aMap);
      setAddrToLoc(a2lMap);
      if (loadedFiles.length > 0) {
        setCFile(loadedFiles[0].name);
        setCSource(loadedFiles[0].text);
      }
      const hasLines = info.files.some((f) => f.lines.length > 0);
      let hasDebug = hasLines || info.files.length > 0;
      if (!hasDebug) {
        try {
          const globalsTsv = await sim.getGlobals();
          hasDebug = globalsTsv.trim().length > 0;
        } catch {
          // ignore
        }
      }
      setCdbLoaded(hasDebug);
      return hasDebug;
    } catch {
      return false;
    }
  }, []);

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

  /** 内置编辑器纯本地更新源码内容（Web 端或新建模板） */
  const handleSourceChange = useCallback(
    (fileName: string, content: string) => {
      setCFile(fileName);
      setCSource(content);
      setSourceFiles((prev) => {
        if (prev.length === 0) return [{ name: fileName, text: content }];
        const exists = prev.some((f) => f.name === fileName);
        return exists
          ? prev.map((f) => (f.name === fileName ? { ...f, text: content } : f))
          : [...prev, { name: fileName, text: content }];
      });
      setDiagnostics([]);
      setStatus(`已更新源码缓冲区: ${fileName}`);
    },
    [setStatus],
  );

  /** 切换某地址断点 */
  const toggleBreakpoint = useCallback(
    (addr: number) => {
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
    },
    [simRef],
  );

  const clearBreakpoints = useCallback(() => {
    const sim = simRef.current;
    setBreakpoints((prev) => {
      for (const addr of prev) sim?.setBreakpoint(addr, false);
      return new Set();
    });
    setBpResetRev((r) => r + 1);
    setJumpAddrBoth(null);
  }, [simRef, setJumpAddrBoth]);

  const syncBreakpointSet = useCallback((addr: number, enabled: boolean) => {
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (enabled) next.add(addr);
      else next.delete(addr);
      return next;
    });
  }, []);

  const handleJumpTo = useCallback(
    (addr: number) => {
      setJumpAddrBoth(addr);
      openBottomTab("disasm");
    },
    [setJumpAddrBoth, openBottomTab],
  );

  /** 反汇编 -> C 源码联动跳转 */
  const handleJumpToSource = useCallback(
    (file: string, line: number) => {
      setRightTab("source");
      const found = sourceFiles.find((sf) => sf.name === file);
      if (found && found.name !== cFile) {
        setCFile(found.name);
        setCSource(found.text);
      }
      setSourceFocusReq({ file, line, seq: Date.now() });
    },
    [sourceFiles, cFile, setRightTab],
  );

  /** 断点命中后自动定位反汇编面板 */
  const onBreakpointHit = useCallback(
    (bpPc: number) => {
      const width = bpPc > 0xffff ? 8 : 4;
      const msg = `断点命中 PC=0x${bpPc.toString(16).toUpperCase().padStart(width, "0")}`;
      setStatus(msg);
      pushToast("warning", msg);
      boardRef.current?.pause();
      setRunning(false);
      setJumpAddrBoth(bpPc);
      openBottomTab("disasm");
    },
    [boardRef, setRunning, setStatus, setJumpAddrBoth, openBottomTab, pushToast],
  );
  const onBreakpointHitRef = useRef(onBreakpointHit);
  onBreakpointHitRef.current = onBreakpointHit;

  return {
    breakpoints,
    bpResetRev,
    jumpAddr,
    jumpAddrRef,
    setJumpAddrBoth,
    cSource,
    setCSource,
    cFile,
    setCFile,
    sourceFiles,
    setSourceFiles,
    cdbLoaded,
    setCdbLoaded,
    validSourceLines,
    lineToAddrMap,
    addrToLoc,
    diagnostics,
    setDiagnostics,
    compiling,
    setCompiling,
    compileLog,
    setCompileLog,
    sourceFocusReq,
    clearAllBpsOnReload,
    clearCdbMaps,
    applyCdbText,
    resetSourceDebugState,
    refreshDesktopDebugInfo,
    handleSelectSourceFile,
    handleSourceChange,
    toggleBreakpoint,
    clearBreakpoints,
    syncBreakpointSet,
    handleJumpTo,
    handleJumpToSource,
    onBreakpointHitRef,
  };
}
