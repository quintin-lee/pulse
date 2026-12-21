import type { ComponentType } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";
import type { BoardBlockContext } from "../blocks/boardContext";
import type { BlockProgram, GeneratedCResult } from "../blocks/types";
import type { BoardConfig } from "../board/schema";
import type { SdccDiagnostic } from "./cSyntax";
import type { SourceFileItem } from "../hooks/useDebuggerState";
import type { RightTab } from "../hooks/useWorkbenchLayout";
import type { BlocksWorkspacePanelProps } from "./blocks/BlocksWorkspacePanel";
import MemoryPanel from "./MemoryPanel";
import PinoutPanel from "./PinoutPanel";
import RegisterPanel from "./RegisterPanel";
import SourceDebugPanel from "./SourceDebugPanel";
import UartPanel from "./UartPanel";
import WifiNetworkPanel, { type WifiEventLogItem } from "./WifiNetworkPanel";

interface Props {
  backend: SimulatorBackend | null;
  lastSnapshot: CpuSnapshot | null;
  running: boolean;
  desktopMode: boolean;
  rightTab: RightTab;
  rightRatio: number;
  unreadUart: number;
  firmwareRev: number;
  clockHz: number;
  mcuProfile: McuProfileInfo | null;
  activeBoardConfig: BoardConfig | null;
  wifiEvents: WifiEventLogItem[];
  cSource: string;
  cFile: string;
  sourceFiles: SourceFileItem[];
  cdbLoaded: boolean;
  validLines?: ReadonlySet<number>;
  lineToAddr?: Map<number, number>;
  breakpoints: ReadonlySet<number>;
  focusRequest: { file: string; line: number; seq: number } | null;
  diagnostics: readonly SdccDiagnostic[];
  compiling: boolean;
  bpResetRev: number;
  blockProgram: BlockProgram;
  activeBlockId: string | null;
  blockLineToAddr?: ReadonlyMap<number, number>;
  compiledVarAddrs: ReadonlyMap<string, number>;
  blocksWideMode: boolean;
  onToggleBlocksWideMode: () => void;
  onBlockProgramChange: (next: BlockProgram) => void;
  onRunBlocksProgram: (
    program: BlockProgram,
    generated: GeneratedCResult,
    ctx: BoardBlockContext,
  ) => Promise<void>;
  onOpenBlocksAsCSource: (generated: GeneratedCResult) => void;
  onSelectRightTab: (tab: RightTab) => void;
  onManualSnapshotRefresh: (snap: CpuSnapshot) => void;
  onOpenMcuPicker: () => void;
  onSelectSourceFile: (name: string) => void;
  onSyncBreakpoint: (addr: number, enabled: boolean) => void;
  onJumpToDisasm: (addr: number) => void;
  onStepSource: (mode: 0 | 1 | 2) => void;
  onSaveAndCompile: (fileName: string, content: string, filePath?: string | null) => Promise<boolean>;
  onSourceChange: (fileName: string, content: string) => void;
  onUartTxBytes: (n: number) => void;
}

export default function WorkbenchRightPane({
  backend,
  lastSnapshot,
  running,
  desktopMode,
  rightTab,
  rightRatio,
  unreadUart,
  firmwareRev,
  clockHz,
  mcuProfile,
  activeBoardConfig,
  wifiEvents,
  cSource,
  cFile,
  sourceFiles,
  cdbLoaded,
  validLines,
  lineToAddr,
  breakpoints,
  focusRequest,
  diagnostics,
  compiling,
  bpResetRev,
  blockProgram,
  activeBlockId,
  blockLineToAddr,
  compiledVarAddrs,
  blocksWideMode,
  onToggleBlocksWideMode,
  onBlockProgramChange,
  onRunBlocksProgram,
  onOpenBlocksAsCSource,
  onSelectRightTab,
  onManualSnapshotRefresh,
  onOpenMcuPicker,
  onSelectSourceFile,
  onSyncBreakpoint,
  onJumpToDisasm,
  onStepSource,
  onSaveAndCompile,
  onSourceChange,
  onUartTxBytes,
}: Props) {
  const [BlocksPanelComp, setBlocksPanelComp] =
    useState<ComponentType<BlocksWorkspacePanelProps> | null>(null);

  useEffect(() => {
    if (rightTab !== "blocks" || BlocksPanelComp) return;
    void import("./blocks/BlocksWorkspacePanel").then((mod) => {
      setBlocksPanelComp(() => mod.default);
    });
  }, [rightTab, BlocksPanelComp]);

  return (
    <aside className="pane-right" style={{ width: `${rightRatio * 100}%` }}>
      <div className="tab-bar tab-bar-top tab-bar-fill">
        {(
          [
            { id: "regs", label: "寄存器" },
            { id: "pinout", label: "芯片引脚" },
            { id: "blocks", label: "积木" },
            { id: "source", label: "源码", dot: cdbLoaded },
            { id: "uart", label: "串口", badge: unreadUart },
            ...(mcuProfile?.supportsWifi || mcuProfile?.runtimeEngine === "qemu"
              ? ([{ id: "wifi", label: "网络" }] as const)
              : []),
            { id: "help", label: "说明" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`tab-btn${rightTab === tab.id ? " active" : ""}`}
            onClick={() => onSelectRightTab(tab.id)}
          >
            <span>{tab.label}</span>
            {"dot" in tab && tab.dot && (
              <span
                className="tab-dot"
                style={{ background: "var(--success)" }}
                title="已加载源码调试信息 (.cdb / DWARF)"
              />
            )}
            {"badge" in tab && tab.badge > 0 && (
              <span className="tab-badge">{tab.badge > 99 ? "99+" : tab.badge}</span>
            )}
          </button>
        ))}
      </div>

      <div className="right-tab-body">
        <div
          style={{
            display: rightTab === "regs" ? "flex" : "none",
            flexDirection: "column",
            gap: 14,
          }}
        >
          {backend && (
            <RegisterPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              mcuProfile={mcuProfile}
              onSnapshotRefresh={onManualSnapshotRefresh}
            />
          )}
          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 12 }}>
            <h2 style={{ fontSize: 14, margin: "0 0 8px", color: "var(--cyan)" }}>内存查看器</h2>
            {backend && (
              <MemoryPanel
                backend={backend}
                snapshot={lastSnapshot}
                running={running}
                mcuProfile={mcuProfile}
                revision={firmwareRev}
                onSnapshotRefresh={onManualSnapshotRefresh}
              />
            )}
          </div>
        </div>

        <div
          style={{
            display: rightTab === "pinout" ? "flex" : "none",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {backend && (
            <PinoutPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              mcuProfile={mcuProfile}
              boardConfig={activeBoardConfig}
              clockHz={clockHz}
              onOpenMcuPicker={onOpenMcuPicker}
              onSnapshotRefresh={onManualSnapshotRefresh}
            />
          )}
        </div>

        <div
          style={{
            display: rightTab === "blocks" ? "flex" : "none",
            flexDirection: "column",
            height: "100%",
            minHeight: 0,
          }}
        >
          {BlocksPanelComp ? (
            <BlocksPanelComp
              program={blockProgram}
              onChange={onBlockProgramChange}
              boardConfig={activeBoardConfig}
              mcuProfile={mcuProfile}
              desktopMode={desktopMode}
              compiling={compiling}
              running={running}
              lastSnapshot={lastSnapshot}
              activeBlockId={activeBlockId}
              breakpoints={breakpoints}
              lineToAddr={blockLineToAddr}
              compiledVarAddrs={compiledVarAddrs}
              wideMode={blocksWideMode}
              onToggleWideMode={onToggleBlocksWideMode}
              onSyncBreakpoint={onSyncBreakpoint}
              onRunProgram={onRunBlocksProgram}
              onOpenAsCSource={onOpenBlocksAsCSource}
            />
          ) : (
            <div style={{ padding: 16, fontSize: 12, color: "var(--text-muted)" }}>
              正在加载图形化积木编辑器…
            </div>
          )}
        </div>

        <div
          style={{
            display: rightTab === "source" ? "flex" : "none",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {backend && (
            <SourceDebugPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              revision={firmwareRev}
              cSource={cSource}
              cFile={cFile}
              sourceFiles={sourceFiles}
              onSelectFile={onSelectSourceFile}
              cdbLoaded={cdbLoaded}
              validLines={validLines}
              lineToAddr={lineToAddr}
              breakpoints={breakpoints}
              focusRequest={focusRequest}
              diagnostics={diagnostics}
              desktopMode={desktopMode}
              mcuProfile={mcuProfile}
              compiling={compiling}
              bpResetRev={bpResetRev}
              onSyncBreakpoint={onSyncBreakpoint}
              onJumpToDisasm={onJumpToDisasm}
              onStepSource={onStepSource}
              onSaveAndCompile={onSaveAndCompile}
              onSourceChange={onSourceChange}
            />
          )}
        </div>

        <div
          style={{
            display: rightTab === "uart" ? "flex" : "none",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {backend && (
            <UartPanel
              backend={backend}
              snapshot={lastSnapshot}
              clockHz={clockHz}
              mcuProfile={mcuProfile}
              onTxBytes={onUartTxBytes}
            />
          )}
        </div>

        <div
          style={{
            display: rightTab === "wifi" ? "flex" : "none",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {backend && (
            <WifiNetworkPanel
              backend={backend}
              snapshot={lastSnapshot}
              mcuProfile={mcuProfile}
              desktopMode={desktopMode}
              defaultSsid={activeBoardConfig?.network?.defaultSsid}
              wifiEvents={wifiEvents}
            />
          )}
        </div>

        <div
          style={{
            display: rightTab === "help" ? "flex" : "none",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <h2 style={{ fontSize: 14, margin: 0, color: "var(--cyan)" }}>使用说明</h2>
          <ul
            style={{
              fontSize: 12,
              color: "var(--text-primary)",
              lineHeight: "1.65",
              margin: 0,
              paddingLeft: 16,
            }}
          >
            <li>
              <strong>工作台布局：</strong> 左右/上下分割线可拖拽，尺寸按窗口比例自动保存；板卡舞台右下角支持在 2D（适应 / 1:1）与 3D 交互开发板（斜视 / 俯视、自由旋转缩放、直接点击器件）之间一键切换；顶部工具栏集中管理固件、MCU、晶振频率与全局仿真倍速，窄屏时按钮只显示图标
            </li>
            <li>
              <strong>MCU 与晶振配置：</strong> 点击顶部芯片按钮（或底栏型号标签）打开 MCU 规格弹窗，默认展示 6 款推荐主力芯片，其余变体折叠在“更多兼容型号”中；支持搜索全部 20 款型号与在线调整晶振频率
            </li>
            <li>
              <strong>SFR 位域解码：</strong> 在“寄存器”标签页单击核心 SFR（如 TMOD、IE、SCON、T2CON、AUXR、WDT_CONTR），可查看每位功能及配置摘要，暂停态可直接点击翻转位
            </li>
            <li>
              <strong>芯片引脚与连线：</strong> 在“芯片引脚”标签页查看实时引脚电平与板卡外设连线映射（8051 DIP-40 / STM32 / ESP32），支持悬停外设高亮引脚及暂停态翻转输出位
            </li>
            <li>
              <strong>C 源码编辑与双向联动：</strong> “源码”页支持语法高亮、内置编辑器（桌面端 Ctrl+S 保存并调用对应架构工具链编译重载、Web 端应用/导出 .c），点击行末地址可跳反汇编，点击反汇编行源码标签可跳回 C 行
            </li>
            <li>
              <strong>多通道逻辑分析仪与板卡编辑器：</strong> 底部抽屉是统一主逻辑分析仪入口（支持多架构跨端口波形采集、边沿触发与 A/B 游标测频），也可在反汇编与编译器输出间切换；顶部“编辑板卡”按需懒加载，支持拖拽编排外设并导出 board.json
            </li>
            <li>
              <strong>虚拟外设：</strong> 共 19 类板载外设由 <code>deviceRegistry</code> 单源注册（逻辑分析仪已收敛至底部抽屉），3D 视图对未定制器件自动提供通用封装占位；全架构统一采用 Wire v2 (<code>"P2"</code>) 二进制帧通信
            </li>
            <li>
              <strong>本地与桌面编译：</strong> 拖拽 .hex/.ihx/.elf/.bin/.cdb/.c/.json 到窗口即可导入；桌面端支持多架构工具链（sdcc / arm-none-eabi-gcc / riscv32-gcc / idf.py）编译及固件变更热重载
            </li>
            <li>
              <strong>快捷键：</strong> F5 运行/暂停 · Shift+F5 复位 · F10 单步/步过 · F11 步入 · Shift+F11 跳出
            </li>
          </ul>
          <p style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
            当前运行后端：{desktopMode ? "Tauri 原生桌面后端" : "WebAssembly (Worker) 后端"}
          </p>
        </div>
      </div>
    </aside>
  );
}
