import { useRef } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";
import type { BoardConfig } from "../board/schema";
import type { LogicCaptureBuffer } from "../devices/logicCapture";
import { resolveTabListNavIndex } from "../hooks/focusTrapUtils";
import { DRAWER_COLLAPSED_H } from "../hooks/storage";
import type { CompileLogState } from "../hooks/useDebuggerState";
import type { BottomTab } from "../hooks/useWorkbenchLayout";
import DisasmPanel from "./DisasmPanel";
import { IconChevronDown, IconChevronUp } from "./Icons";
import LogicAnalyzerDrawer from "./LogicAnalyzerDrawer";

interface Props {
  backend: SimulatorBackend | null;
  lastSnapshot: CpuSnapshot | null;
  running: boolean;
  firmwareRev: number;
  logicRev: number;
  clockHz: number;
  cyclesPerMachine: number;
  mcuProfile: McuProfileInfo | null;
  activeBoardConfig: BoardConfig | null;
  logicCapture: LogicCaptureBuffer;
  activeBottomTab: BottomTab;
  showBuildTab: boolean;
  bottomCollapsed: boolean;
  bottomRatio: number;
  activePcHex: string;
  jumpAddr: number | null;
  breakpoints: ReadonlySet<number>;
  addrToLoc: Map<number, { file: string; line: number }>;
  compileLog: CompileLogState | null;
  onSetBottomTab: (tab: BottomTab) => void;
  onToggleBottomCollapsed: () => void;
  onClearCompileLog: () => void;
  onToggleBreakpoint: (addr: number) => void;
  onClearBreakpoints: () => void;
  onJumpTo: (addr: number) => void;
  onBackToPc: () => void;
  onStepInstruction: () => void;
  onJumpToSource: (file: string, line: number) => void;
  onTriggerPause?: () => void;
}

export default function WorkbenchBottomDrawer({
  backend,
  lastSnapshot,
  running,
  firmwareRev,
  logicRev,
  clockHz,
  cyclesPerMachine,
  mcuProfile,
  activeBoardConfig,
  logicCapture,
  activeBottomTab,
  showBuildTab,
  bottomCollapsed,
  bottomRatio,
  activePcHex,
  jumpAddr,
  breakpoints,
  addrToLoc,
  compileLog,
  onSetBottomTab,
  onToggleBottomCollapsed,
  onClearCompileLog,
  onToggleBreakpoint,
  onClearBreakpoints,
  onJumpTo,
  onBackToPc,
  onStepInstruction,
  onJumpToSource,
  onTriggerPause,
}: Props) {
  const tabBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const bottomTabs: Array<{ id: BottomTab; label: string }> = [
    { id: "disasm", label: "反汇编" },
    { id: "logic", label: "逻辑分析仪" },
    ...(showBuildTab ? [{ id: "build" as const, label: "编译输出" }] : []),
  ];
  return (
    <div
      className={`bottom-drawer${bottomCollapsed ? "" : " expanded"}`}
      style={{
        height: bottomCollapsed ? DRAWER_COLLAPSED_H : `${bottomRatio * 100}%`,
      }}
    >
      <div className="bottom-drawer-header">
        <div className="tab-bar" role="tablist" aria-label="底部调试抽屉">
          {bottomTabs.map((tab, idx) => (
            <button
              ref={(el) => {
                tabBtnRefs.current[idx] = el;
              }}
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeBottomTab === tab.id && !bottomCollapsed}
              tabIndex={activeBottomTab === tab.id ? 0 : -1}
              className={`tab-btn${activeBottomTab === tab.id && !bottomCollapsed ? " active" : ""}`}
              onClick={() => {
                onSetBottomTab(tab.id);
                if (bottomCollapsed) onToggleBottomCollapsed();
              }}
              onKeyDown={(e) => {
                const nextIdx = resolveTabListNavIndex(bottomTabs.length, idx, e.key);
                if (nextIdx === null) return;
                e.preventDefault();
                const nextTab = bottomTabs[nextIdx];
                if (nextTab) {
                  onSetBottomTab(nextTab.id);
                  if (bottomCollapsed) onToggleBottomCollapsed();
                  tabBtnRefs.current[nextIdx]?.focus();
                }
              }}
            >
              <span>{tab.label}</span>
              {tab.id === "build" && compileLog && (
                <span
                  className="tab-dot"
                  style={{
                    background: compileLog.ok ? "var(--warning)" : "var(--danger)",
                  }}
                />
              )}
            </button>
          ))}
        </div>
        <div className="drawer-meta">
          {activeBottomTab === "disasm" && (
            <>
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 12,
                  color: jumpAddr !== null ? "var(--tone-warning-text)" : "var(--text-secondary)",
                }}
              >
                {jumpAddr !== null ? `查看 0x${activePcHex}` : `PC 0x${activePcHex}`}
              </span>
              {breakpoints.size > 0 && (
                <span
                  style={{
                    padding: "0 6px",
                    borderRadius: 9,
                    background: "var(--tone-danger-bg)",
                    color: "var(--tone-danger-text)",
                    fontSize: 12,
                  }}
                >
                  {breakpoints.size} 断点
                </span>
              )}
            </>
          )}
          {activeBottomTab === "logic" && (
            <span
              style={{
                fontSize: 12,
                color: "var(--text-muted)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {mcuProfile?.arch === "arm-cm"
                ? "PA–PI GPIO 边沿采样"
                : mcuProfile?.arch === "riscv32" || mcuProfile?.arch === "xtensa"
                  ? "GPIO 全引脚边沿采样"
                  : "P0–P3 全端口边沿采样"}{" "}
              · 滚轮缩放 · 左键设 A/B 游标测频
            </span>
          )}
          {activeBottomTab === "build" && compileLog && (
            <strong
              style={{
                fontSize: 12,
                color: compileLog.ok ? "var(--tone-warning-text)" : "var(--tone-danger-text)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {compileLog.title}
            </strong>
          )}
        </div>
        <div className="drawer-actions">
          {activeBottomTab === "build" && compileLog && !bottomCollapsed && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onClearCompileLog}
              title="清除编译输出"
            >
              清除
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onToggleBottomCollapsed}
            title={bottomCollapsed ? "展开底部面板" : "收起底部面板"}
          >
            {bottomCollapsed ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
            <span>{bottomCollapsed ? "展开" : "收起"}</span>
          </button>
        </div>
      </div>

      {!bottomCollapsed && backend && (
        <div className="bottom-drawer-body">
          {activeBottomTab === "disasm" && (
            <DisasmPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              revision={firmwareRev}
              breakpoints={breakpoints}
              onToggleBreakpoint={onToggleBreakpoint}
              onClearBreakpoints={onClearBreakpoints}
              onJumpTo={onJumpTo}
              onBackToPc={onBackToPc}
              onStepInstruction={onStepInstruction}
              jumpAddr={jumpAddr}
              addrToLoc={addrToLoc}
              onJumpToSource={onJumpToSource}
            />
          )}
          {activeBottomTab === "logic" && (
            <LogicAnalyzerDrawer
              capture={logicCapture}
              revision={logicRev}
              clockHz={clockHz}
              cyclesPerMachine={cyclesPerMachine}
              boardConfig={activeBoardConfig}
              mcuProfile={mcuProfile}
              onTriggerPause={onTriggerPause}
            />
          )}
          {activeBottomTab === "build" &&
            (compileLog ? (
              <pre className="build-log">{compileLog.text}</pre>
            ) : (
              <div style={{ fontSize: 12, color: "var(--text-muted)", padding: "6px 2px" }}>
                暂无编译输出。使用顶部“编译 .c”或在源码页 Ctrl+S 保存编译后，编译器日志会显示在这里。
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
