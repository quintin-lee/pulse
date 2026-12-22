import type { ComponentType } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";
import type { BoardBlockContext } from "../blocks/boardContext";
import type { BlockDraftStore } from "../blocks/draftStore";
import type { LessonCheckResult, LessonDef } from "../lessons/catalog";
import type { BlockProgram, GeneratedCResult } from "../blocks/types";
import type { BoardConfig } from "../board/schema";
import type { SdccDiagnostic } from "./cSyntax";
import { resolveTabListNavIndex } from "../hooks/focusTrapUtils";
import type { UiMode } from "../hooks/storage";
import type { ToastAction, ToastKind } from "../hooks/useToast";
import type { SourceFileItem } from "../hooks/useDebuggerState";
import { buildRightTabItems } from "../hooks/rightTabs";
import type { RightTab } from "../hooks/useWorkbenchLayout";
import type { BlocksWorkspacePanelProps } from "./blocks/BlocksWorkspacePanel";
import MemoryPanel from "./MemoryPanel";
import PinoutPanel from "./PinoutPanel";
import RegisterPanel from "./RegisterPanel";
import SourceDebugPanel from "./SourceDebugPanel";
import Stm32PeripheralsPanel from "./Stm32PeripheralsPanel";
import UartPanel from "./UartPanel";
import WifiNetworkPanel, { type WifiEventLogItem } from "./WifiNetworkPanel";

interface Props {
  backend: SimulatorBackend | null;
  lastSnapshot: CpuSnapshot | null;
  running: boolean;
  desktopMode: boolean;
  uiMode?: UiMode;
  rightTab: RightTab;
  rightRatio: number;
  unreadUart: number;
  fullWidth?: boolean;
  hidden?: boolean;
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
  externalVars?: ReadonlyArray<{ name: string; val: number }>;
  runnerRunning?: boolean;
  blocksWideMode: boolean;
  onToggleBlocksWideMode: () => void;
  onBlockProgramChange: (next: BlockProgram) => void;
  onRunBlocksProgram: (
    program: BlockProgram,
    generated: GeneratedCResult,
    ctx: BoardBlockContext,
  ) => Promise<void>;
  slowTrace?: boolean;
  slowTraceMs?: number;
  onToggleSlowTrace?: (
    program: BlockProgram,
    generated: GeneratedCResult,
    ctx: BoardBlockContext,
  ) => Promise<void>;
  onSlowTraceMsChange?: (ms: number) => void;
  onOpenBlocksAsCSource: (generated: GeneratedCResult) => void;
  onHighlightDevice?: (deviceId: string | null) => void;
  locateDeviceReq?: { deviceId: string; seq: number } | null;
  draftStore?: BlockDraftStore;
  onSelectDraft?: (id: string) => void;
  onCreateDraft?: (name: string) => void;
  onDuplicateDraft?: (id: string) => void;
  onRenameDraft?: (id: string, name: string) => void;
  onDeleteDraft?: (id: string) => void;
  onOpenShare?: () => void;
  onOpenBoardBuilder?: () => void;
  onNotify?: (kind: ToastKind, text: string, action?: ToastAction) => void;
  activeLesson?: LessonDef | null;
  lessonChecks?: LessonCheckResult[] | null;
  lessonPassed?: boolean;
  hasNextLesson?: boolean;
  onCheckLesson?: () => void;
  onResetLesson?: () => void;
  onNextLesson?: () => void;
  onExitLesson?: () => void;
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
  uiMode = "pro",
  rightTab,
  rightRatio,
  unreadUart,
  fullWidth = false,
  hidden = false,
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
  externalVars,
  runnerRunning = false,
  blocksWideMode,
  onToggleBlocksWideMode,
  onBlockProgramChange,
  onRunBlocksProgram,
  slowTrace = false,
  slowTraceMs = 450,
  onToggleSlowTrace,
  onSlowTraceMsChange,
  onOpenBlocksAsCSource,
  onHighlightDevice,
  locateDeviceReq = null,
  draftStore,
  onSelectDraft,
  onCreateDraft,
  onDuplicateDraft,
  onRenameDraft,
  onDeleteDraft,
  onOpenShare,
  onOpenBoardBuilder,
  onNotify,
  activeLesson,
  lessonChecks,
  lessonPassed,
  hasNextLesson,
  onCheckLesson,
  onResetLesson,
  onNextLesson,
  onExitLesson,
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
  const tabBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (rightTab !== "blocks" || BlocksPanelComp) return;
    void import("./blocks/BlocksWorkspacePanel").then((mod) => {
      setBlocksPanelComp(() => mod.default);
    });
  }, [rightTab, BlocksPanelComp]);

  const tabItems = buildRightTabItems({
    uiMode,
    supportsWifi: Boolean(mcuProfile?.supportsWifi || mcuProfile?.runtimeEngine === "qemu"),
    supportsStm32Io: mcuProfile?.arch === "arm-cm",
  }).map((tab) => ({
    ...tab,
    dot: tab.id === "source" && cdbLoaded,
    badge: tab.id === "uart" ? unreadUart : 0,
  }));

  return (
    <aside
      className="pane-right"
      style={{
        width: fullWidth ? "100%" : `${rightRatio * 100}%`,
        display: hidden ? "none" : undefined,
      }}
    >
      <div className="tab-bar tab-bar-top tab-bar-fill" role="tablist" aria-label="右侧面板">
        {tabItems.map((tab, idx) => (
          <button
            ref={(el) => {
              tabBtnRefs.current[idx] = el;
            }}
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={rightTab === tab.id}
            tabIndex={rightTab === tab.id ? 0 : -1}
            className={`tab-btn${rightTab === tab.id ? " active" : ""}`}
            title={`${tab.label} (${tab.shortcut})`}
            onClick={() => onSelectRightTab(tab.id)}
            onKeyDown={(e) => {
              const nextIdx = resolveTabListNavIndex(tabItems.length, idx, e.key);
              if (nextIdx === null) return;
              e.preventDefault();
              const nextTab = tabItems[nextIdx];
              if (nextTab) {
                onSelectRightTab(nextTab.id);
                tabBtnRefs.current[nextIdx]?.focus();
              }
            }}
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
          <h2 className="panel-heading">寄存器</h2>
          {backend && (
            <RegisterPanel
              backend={backend}
              snapshot={lastSnapshot}
              running={running}
              mcuProfile={mcuProfile}
              onSnapshotRefresh={onManualSnapshotRefresh}
            />
          )}
        </div>

        <div
          style={{
            display: rightTab === "memory" ? "flex" : "none",
            flexDirection: "column",
            gap: 14,
          }}
        >
          <h2 className="panel-heading">内存查看器</h2>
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
              onHighlightDevice={onHighlightDevice}
              locateDeviceReq={locateDeviceReq}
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
              uiMode={uiMode}
              compiling={compiling}
              running={running}
              lastSnapshot={lastSnapshot}
              activeBlockId={activeBlockId}
              breakpoints={breakpoints}
              lineToAddr={blockLineToAddr}
              compiledVarAddrs={compiledVarAddrs}
              externalVars={externalVars}
              runnerRunning={runnerRunning}
              wideMode={blocksWideMode}
              onToggleWideMode={onToggleBlocksWideMode}
              onSyncBreakpoint={onSyncBreakpoint}
              onRunProgram={onRunBlocksProgram}
              slowTrace={slowTrace}
              slowTraceMs={slowTraceMs}
              onToggleSlowTrace={onToggleSlowTrace}
              onSlowTraceMsChange={onSlowTraceMsChange}
              onOpenAsCSource={onOpenBlocksAsCSource}
              onHighlightDevice={onHighlightDevice}
              draftStore={draftStore}
              onSelectDraft={onSelectDraft}
              onCreateDraft={onCreateDraft}
              onDuplicateDraft={onDuplicateDraft}
              onRenameDraft={onRenameDraft}
              onDeleteDraft={onDeleteDraft}
              onOpenShare={onOpenShare}
              onOpenBoardBuilder={onOpenBoardBuilder}
              onNotify={onNotify}
              activeLesson={activeLesson}
              lessonChecks={lessonChecks}
              lessonPassed={lessonPassed}
              hasNextLesson={hasNextLesson}
              onCheckLesson={onCheckLesson}
              onResetLesson={onResetLesson}
              onNextLesson={onNextLesson}
              onExitLesson={onExitLesson}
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
            height: "100%",
            minHeight: 0,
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
            height: "100%",
            minHeight: 0,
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
            display: rightTab === "stm32-io" ? "flex" : "none",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {backend && (
            <Stm32PeripheralsPanel
              backend={backend}
              mcuProfile={mcuProfile}
              running={running}
              visible={rightTab === "stm32-io"}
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
              <strong>工作台布局与缩放：</strong> 左右/上下分割线支持拖拽并可<strong>双击复位默认比例</strong>，标签页与缩放偏好自动持久化；2D 画布支持 <code>−/+</code> 与 <code>Ctrl/Cmd+滚轮</code> 平滑缩放（适应 / 1:1 / 自定义），双击百分比复位适应；也可在 3D 交互开发板间一键切换
            </li>
            <li>
              <strong>外设反向高亮联动：</strong> 在“芯片引脚”页悬停/锁定外设，或在“积木”页悬停/选中外设积木时，2D 开发板舞台会自动用虚线高亮框标出对应板载器件位置
            </li>
            <li>
              <strong>顶部工具栏与命令面板：</strong> 顶部运行/暂停合并为单一状态按钮，示例下拉支持模糊搜索，“更多”菜单集中收拢 <code>.pulseproj</code> 导入导出、布局复位与命令面板；按 <code>Ctrl/Cmd+K</code> 或 <code>?</code> 可快速搜索命令、切换标签、板卡预设与示例固件
            </li>
            <li>
              <strong>MCU 与晶振配置：</strong> 点击顶部芯片按钮（或底栏型号标签）打开 MCU 规格弹窗，默认展示 6 款推荐主力芯片，其余变体折叠在“更多兼容型号”中；支持搜索全部型号与在线调整晶振频率
            </li>
            <li>
              <strong>SFR 位域解码：</strong> “寄存器”标签页中的各分组可折叠，位域解码器默认收起；单击核心 SFR（如 TMOD、IE、SCON、T2CON、AUXR、WDT_CONTR）后展开即可查看每位功能及配置摘要，暂停态可直接点击翻转位
            </li>
            <li>
              <strong>内存查看器：</strong> 右侧“内存”标签页独立查看 IRAM / SFR / XRAM / CCM / ROM 十六进制数据，支持分页、跳转与暂停态改值
            </li>
            <li>
              <strong>芯片引脚与连线：</strong> 在“芯片引脚”标签页查看实时引脚电平与板卡外设连线映射（8051 DIP-40 / STM32 / ESP32），支持悬停外设高亮引脚与 2D 器件，并在暂停态翻转输出位
            </li>
            <li>
              <strong>图形化积木与 C 源码联动：</strong> “积木”页支持 8051 16 位有符号离线直译（含单步映射、断点、IRAM 观察与慢动作追踪）、32 位浏览器直跑及多架构 C 生成（内置 21 套模板），并提供触控拖拽与多作品草稿本；“源码”页支持语法高亮、内置编辑器（桌面端 Ctrl+S 编译重载、Web 端应用/导出 .c），反汇编与 C 行可双向跳转
            </li>
            <li>
              <strong>少儿课堂与互动闯关：</strong> 支持一键切换教学模式（<code>?mode=kids</code>）、明亮护眼主题与投影大字号，内置 8 关自动批改互动闯关课（含锁定填空积木与阶梯提示），并支持离线链接 / 二维码作品分享
            </li>
            <li>
              <strong>多通道逻辑分析仪与板卡编辑器：</strong> 底部抽屉是统一主逻辑分析仪入口（支持多架构跨端口波形采集、边沿触发与 A/B 游标测频），也可在反汇编与编译器输出间切换；顶部“编辑板卡”按需懒加载，支持拖拽编排外设并导出 board.json
            </li>
            <li>
              <strong>虚拟外设：</strong> 共 23 类板载外设由 <code>deviceRegistry</code> 单源注册（新增红绿灯、SG90 舵机、光/声/距离环境传感器；逻辑分析仪已收敛至底部抽屉），内置 25 套预设板卡（含 STM32C0/G0/L4/H7/WB），3D 视图对未定制器件自动提供通用封装占位；全架构统一采用 Wire v2 (<code>"P2"</code>) 二进制帧通信
            </li>
            <li>
              <strong>STM32 外设后端与时序：</strong> 选中 ARM Cortex-M 芯片时右侧新增“外设后端”标签页，支持周期级时序开关、ETH 虚拟局域网 (ARP/ICMP/DHCP)、SDIO/SDMMC <code>.img</code> 镜像挂载与导出、USB 虚拟主机 (CDC-ACM/HID/MSC BOT 枚举与收发) 以及 DCMI 彩条/PPM 摄像头抓拍预览
            </li>
            <li>
              <strong>统一拖拽导入：</strong> 支持直接拖拽 <code>.pulseproj</code> / <code>.pulseblocks.json</code> / <code>board.json</code> / <code>.hex</code> / <code>.ihx</code> / <code>.elf</code> / <code>.bin</code> / <code>.cdb</code> / <code>.c</code> 到窗口，多文件同时拖入会自动按依赖顺序处理（避免 <code>.cdb</code> 被覆盖）；桌面端支持多架构工具链编译及固件变更热重载
            </li>
            <li>
              <strong>快捷键：</strong> Ctrl/Cmd+K 命令面板 · ? 速查 · Ctrl/Cmd+\ 专注模式 · Ctrl/Cmd+J 展开/收起底部抽屉 · Alt+1..{tabItems.length} 切换右侧标签 · Ctrl/Cmd+滚轮 缩放 2D 板卡 · F5 运行/暂停 · Shift+F5 复位 · F10 单步/步过 · F11 步入 · Shift+F11 跳出
            </li>
          </ul>
          <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
            当前运行后端：{desktopMode ? "Tauri 原生桌面后端" : "WebAssembly (Worker) 后端"}
          </p>
        </div>
      </div>
    </aside>
  );
}
