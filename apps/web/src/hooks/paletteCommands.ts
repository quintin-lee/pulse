import { BOARD_PRESETS } from "../board/presets";
import { EXAMPLE_FIRMWARE } from "../examples/firmware";
import type { BoardConfig } from "../board/schema";
import type { McuProfileInfo } from "../backend/index";
import type { PaletteCommand } from "./interactionUtils";
import type { RightTabItem } from "./rightTabs";
import type { BottomTab, RightTab, UiTheme, UiMode, BoardViewMode, ZoomMode } from "./useWorkbenchLayout";

/** buildPaletteCommands 需要的最小命令面板状态与动作集合（避免 App.tsx 再堆 280 行） */
export interface PaletteCommandDeps {
  backendReady: boolean;
  running: boolean;
  cdbLoaded: boolean;
  viewMode: BoardViewMode;
  bottomCollapsed: boolean;
  focusMode: boolean;
  uiMode: UiMode;
  theme: UiTheme;
  largeFont: boolean;
  notificationsOpen: boolean;
  unreadCount: number;
  showBuildTab: boolean;
  desktopMode: boolean;
  activeBoardConfig: BoardConfig | null;
  mcuProfile: McuProfileInfo | null;
  rightTabItems: readonly RightTabItem[];
  handlePlay: () => void;
  handlePause: () => void;
  handleStep: (source: boolean) => void;
  handleReset: () => void;
  handleExportProject: () => void;
  handleOpenFirmwareClick: () => void;
  loadExample: (id: string) => void | Promise<void>;
  loadBoard: (id: string) => void | Promise<void>;
  changeViewMode: (m: BoardViewMode) => void;
  changeZoomMode: (m: ZoomMode) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  toggleBottomCollapsed: () => void;
  toggleFocusMode: () => void;
  toggleUiMode: () => void;
  toggleTheme: () => void;
  toggleLargeFont: () => void;
  selectRightTab: (tab: RightTab) => void;
  openBottomTab: (tab: BottomTab) => void;
  resetLayout: () => void;
  setNotificationsOpen: (updater: (open: boolean) => boolean) => void;
  setPluginsModalOpen: (open: boolean) => void;
  setLessonsModalOpen: (open: boolean) => void;
  setShareModalOpen: (open: boolean) => void;
  setMcuModalOpen: (open: boolean) => void;
  setBoardBuilderOpen: (open: boolean) => void;
  openProjectImport: () => void;
}

/** 构造命令面板命令列表（纯函数，便于单测；不再依赖 App 内部状态闭包） */
export function buildPaletteCommands(deps: PaletteCommandDeps): PaletteCommand[] {
  const {
    backendReady: ready,
    running,
    cdbLoaded,
    viewMode,
    bottomCollapsed,
    focusMode,
    uiMode,
    theme,
    largeFont,
    notificationsOpen,
    unreadCount,
    showBuildTab,
    desktopMode,
    activeBoardConfig,
    mcuProfile,
    rightTabItems,
    handlePlay,
    handlePause,
    handleStep,
    handleReset,
    handleExportProject,
    handleOpenFirmwareClick,
    loadExample,
    loadBoard,
    changeViewMode,
    changeZoomMode,
    zoomIn,
    zoomOut,
    toggleBottomCollapsed,
    toggleFocusMode,
    toggleUiMode,
    toggleTheme,
    toggleLargeFont,
    selectRightTab,
    openBottomTab,
    resetLayout,
    setNotificationsOpen,
    setPluginsModalOpen,
    setLessonsModalOpen,
    setShareModalOpen,
    setMcuModalOpen,
    setBoardBuilderOpen,
    openProjectImport,
  } = deps;

  const cmds: PaletteCommand[] = [
    {
      id: "sim-toggle",
      group: "仿真控制",
      label: running ? "暂停仿真" : "运行仿真",
      shortcut: "F5",
      keywords: "play pause run stop",
      disabled: !ready,
      disabledReason: !ready ? "后端初始化中" : undefined,
      run: running ? handlePause : handlePlay,
    },
    {
      id: "sim-step",
      group: "仿真控制",
      label: cdbLoaded ? "源码步过" : "单条指令步进",
      shortcut: "F10",
      keywords: "step next",
      disabled: !ready || running,
      disabledReason: !ready ? "后端初始化中" : running ? "运行中不可单步" : undefined,
      run: () => handleStep(cdbLoaded),
    },
    {
      id: "sim-reset",
      group: "仿真控制",
      label: "复位 MCU 与外设",
      shortcut: "Shift+F5",
      keywords: "reset reboot",
      disabled: !ready,
      disabledReason: !ready ? "后端初始化中" : undefined,
      run: handleReset,
    },
    {
      id: "view-2d",
      group: "视图与布局",
      label: "切换到 2D 平面开发板",
      keywords: "canvas 2d board",
      run: () => changeViewMode("2d"),
    },
    {
      id: "view-3d",
      group: "视图与布局",
      label: "切换到 3D 交互开发板",
      keywords: "three webgl 3d board",
      run: () => changeViewMode("3d"),
    },
    {
      id: "zoom-in",
      group: "视图与布局",
      label: "放大 2D 板卡",
      shortcut: "Ctrl+滚轮",
      keywords: "zoom in",
      disabled: viewMode !== "2d",
      disabledReason: viewMode !== "2d" ? "请先切换到 2D 视图" : undefined,
      run: zoomIn,
    },
    {
      id: "zoom-out",
      group: "视图与布局",
      label: "缩小 2D 板卡",
      keywords: "zoom out",
      disabled: viewMode !== "2d",
      disabledReason: viewMode !== "2d" ? "请先切换到 2D 视图" : undefined,
      run: zoomOut,
    },
    {
      id: "zoom-fit",
      group: "视图与布局",
      label: "板卡缩放适应舞台",
      keywords: "fit zoom",
      disabled: viewMode !== "2d",
      disabledReason: viewMode !== "2d" ? "请先切换到 2D 视图" : undefined,
      run: () => changeZoomMode("fit"),
    },
    {
      id: "drawer-toggle",
      group: "视图与布局",
      label: bottomCollapsed ? "展开底部抽屉" : "收起底部抽屉",
      shortcut: "Ctrl+J",
      keywords: "drawer bottom collapse",
      run: toggleBottomCollapsed,
    },
    {
      id: "focus-toggle",
      group: "视图与布局",
      label: focusMode
        ? "退出专注模式（恢复侧栏与底部抽屉）"
        : "进入专注模式（隐藏右侧面板与底部抽屉）",
      shortcut: "Ctrl+\\",
      keywords: "focus zen distraction hide panes 专注 全屏",
      disabled: uiMode === "kids",
      disabledReason: uiMode === "kids" ? "教学模式不可用" : undefined,
      run: toggleFocusMode,
    },
    {
      id: "notifications-toggle",
      group: "视图与布局",
      label: notificationsOpen
        ? "关闭通知中心"
        : `打开通知中心${unreadCount > 0 ? `（${unreadCount} 条未读）` : ""}`,
      keywords: "notifications history toast 通知 消息 历史",
      run: () => setNotificationsOpen((open) => !open),
    },
    {
      id: "layout-reset",
      group: "视图与布局",
      label: "重置工作台布局",
      keywords: "reset layout default",
      run: resetLayout,
    },
    {
      id: "ui-mode-toggle",
      group: "视图与布局",
      label: uiMode === "kids" ? "切回专家模式" : "切换到教学模式（精简少儿工作台）",
      keywords: "kids classroom pro mode teaching 教学 专家",
      run: toggleUiMode,
    },
    {
      id: "peripheral-plugins",
      group: "教学与积木",
      label: "管理外设插件（运行时加载）",
      keywords: "plugin peripheral extension 动态 插件 外设",
      run: () => setPluginsModalOpen(true),
    },
    {
      id: "ui-theme-toggle",
      group: "视图与布局",
      label: theme === "light" ? "切换到暗色主题" : "切换到明亮护眼教学主题",
      keywords: "theme light dark bright 明亮 暗色 主题",
      run: toggleTheme,
    },
    {
      id: "ui-font-toggle",
      group: "视图与布局",
      label: largeFont ? "关闭投影大字号" : "开启投影大字号模式",
      keywords: "font large big projector 大字号 投影",
      run: toggleLargeFont,
    },
    ...rightTabItems.map((tab) => ({
      id: `tab-${tab.id}`,
      group: "右侧面板",
      label: tab.paletteLabel,
      shortcut: tab.shortcut,
      keywords: tab.keywords,
      run: () => selectRightTab(tab.id),
    })),
    {
      id: "bot-disasm",
      group: "底部抽屉",
      label: "打开反汇编面板",
      keywords: "disasm assembly pc",
      run: () => openBottomTab("disasm"),
    },
    {
      id: "bot-logic",
      group: "底部抽屉",
      label: "打开逻辑分析仪",
      keywords: "logic analyzer waveform",
      run: () => openBottomTab("logic"),
    },
    ...(showBuildTab
      ? [
          {
            id: "bot-build",
            group: "底部抽屉",
            label: "打开编译输出",
            keywords: "build compile log",
            run: () => openBottomTab("build"),
          },
        ]
      : []),
    {
      id: "classroom-lessons",
      group: "教学与积木",
      label: "打开互动闯关课（8 关）",
      keywords: "lesson classroom kids course 闯关 课程 教学",
      run: () => setLessonsModalOpen(true),
    },
    {
      id: "classroom-share",
      group: "教学与积木",
      label: "分享积木作品（链接 / 二维码）",
      keywords: "share qr link classroom 分享 二维码 作业",
      run: () => setShareModalOpen(true),
    },
    {
      id: "hw-mcu",
      group: "硬件与工程",
      label: "打开 MCU 型号选择",
      keywords: "mcu chip model",
      disabled: !ready,
      disabledReason: !ready ? "后端初始化中" : undefined,
      run: () => setMcuModalOpen(true),
    },
    {
      id: "hw-builder",
      group: "硬件与工程",
      label: "打开板卡编辑器",
      keywords: "board builder edit",
      disabled: !ready,
      disabledReason: !ready ? "后端初始化中" : undefined,
      run: () => setBoardBuilderOpen(true),
    },
    {
      id: "proj-export",
      group: "硬件与工程",
      label: "导出工程 (.pulseproj)",
      keywords: "export save project",
      disabled: !ready || !activeBoardConfig || !mcuProfile,
      disabledReason: !ready ? "后端初始化中" : "当前板卡未就绪",
      run: handleExportProject,
    },
    {
      id: "proj-import",
      group: "硬件与工程",
      label: "导入工程 (.pulseproj)",
      keywords: "import open project",
      disabled: !ready,
      disabledReason: !ready ? "后端初始化中" : undefined,
      run: () => openProjectImport(),
    },
    {
      id: "fw-open",
      group: "硬件与工程",
      label: "加载本地固件",
      keywords: "open firmware hex ihx elf bin",
      disabled: !ready,
      disabledReason: !ready ? "后端初始化中" : undefined,
      run: () => void handleOpenFirmwareClick(),
    },
    ];

    for (const [id, preset] of Object.entries(BOARD_PRESETS)) {
      const qemuOnly = id === "esp32-devkitc" || id === "esp32-s3-iot";
      cmds.push({
        id: `board-${id}`,
        group: "板卡预设",
        label: preset.name,
        subtitle: qemuOnly && !desktopMode ? "仅桌面端 QEMU" : preset.mcu.model,
        keywords: `board preset ${id} ${preset.mcu.model}`,
        disabled: !ready || (qemuOnly && !desktopMode),
        disabledReason: !ready ? "后端初始化中" : qemuOnly && !desktopMode ? "仅桌面端 QEMU 可用" : undefined,
        run: () => void loadBoard(id),
      });
    }

    for (const ex of EXAMPLE_FIRMWARE) {
      cmds.push({
        id: `ex-${ex.id}`,
        group: `示例 · ${ex.category}`,
        label: ex.name,
        subtitle: ex.description,
        keywords: `example ${ex.id} ${ex.category} ${ex.sourceFile}`,
        disabled: !ready,
        disabledReason: !ready ? "后端初始化中" : undefined,
        run: () => void loadExample(ex.id),
      });
    }

  return cmds;
}
