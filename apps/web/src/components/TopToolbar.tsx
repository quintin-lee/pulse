import { useEffect, useRef, useState } from "preact/hooks";
import type { McuProfileInfo } from "../backend/index";
import { BOARD_PRESETS } from "../board/presets";
import { EXAMPLE_FIRMWARE } from "../examples/firmware";
import type { UiMode, UiTheme } from "../hooks/storage";
import DarkSelect from "./DarkSelect";
import {
  IconChevronDown,
  IconChip,
  IconCompile,
  IconDownload,
  IconFolder,
  IconPause,
  IconPlay,
  IconReset,
  IconSearch,
  IconSliders,
  IconStep,
  IconUpload,
} from "./Icons";

export const SPEED_STEPS = [0.1, 0.25, 0.5, 1, 2, 5] as const;

export const CLOCK_PRESETS_HZ = [
  6_000_000,
  11_059_200,
  12_000_000,
  18_432_000,
  22_118_400,
  24_000_000,
  33_177_600,
] as const;

const CLOCK_PRESETS_ARM_HZ = [
  8_000_000,
  16_000_000,
  48_000_000,
  64_000_000,
  72_000_000,
  80_000_000,
  84_000_000,
  168_000_000,
  480_000_000,
] as const;

const CLOCK_PRESETS_ESP_HZ = [
  40_000_000,
  80_000_000,
  160_000_000,
  240_000_000,
] as const;

export function activeToolchainLabel(profile: McuProfileInfo | null | undefined): string {
  switch (profile?.arch) {
    case "arm-cm":
      return "arm-none-eabi-gcc";
    case "riscv32":
      return "riscv32-gcc";
    case "xtensa":
      return "idf.py";
    default:
      return "sdcc";
  }
}

export function formatClockMHz(hz: number): string {
  const mhz = (hz / 1_000_000).toFixed(4).replace(/\.?0+$/, "");
  return `${mhz} MHz`;
}

const PRESET_IDS = Object.keys(BOARD_PRESETS);

/** 工具栏密度：normal 全文字，compact 按钮仅图标，tight 进一步收窄下拉与 MCU 按钮 */
type Density = "normal" | "compact" | "tight";
const COMPACT_QUERY = "(max-width: 1380px)";
const TIGHT_QUERY = "(max-width: 1100px)";

function readDensity(): Density {
  if (typeof window === "undefined" || !window.matchMedia) return "normal";
  if (window.matchMedia(TIGHT_QUERY).matches) return "tight";
  if (window.matchMedia(COMPACT_QUERY).matches) return "compact";
  return "normal";
}

function useToolbarDensity(): Density {
  const [density, setDensity] = useState<Density>(readDensity);
  useEffect(() => {
    if (!window.matchMedia) return;
    const queries = [window.matchMedia(COMPACT_QUERY), window.matchMedia(TIGHT_QUERY)];
    const onChange = () => setDensity(readDensity());
    for (const q of queries) q.addEventListener("change", onChange);
    return () => {
      for (const q of queries) q.removeEventListener("change", onChange);
    };
  }, []);
  return density;
}

interface Props {
  backendReady: boolean;
  desktopMode: boolean;
  compiling?: boolean;
  running: boolean;
  exampleId: string;
  presetId: string | null;
  mcuProfile: McuProfileInfo | null;
  clockHz: number;
  speed: number;
  cdbLoaded: boolean;
  uiMode?: UiMode;
  theme?: UiTheme;
  largeFont?: boolean;
  onToggleUiMode?: () => void;
  onToggleTheme?: () => void;
  onToggleLargeFont?: () => void;
  onOpenLessons?: () => void;
  lessonProgress?: { done: number; total: number };
  onSelectExample: (id: string) => void;
  onOpenFirmware: () => void;
  onCompileC: () => void;
  onSelectBoard: (id: string) => void;
  onOpenBoardBuilder: () => void;
  onOpenMcuPicker: () => void;
  onExportProject?: () => void;
  onImportProject?: () => void;
  onResetLayout?: () => void;
  onOpenCommandPalette?: () => void;
  onClockHzChange: (hz: number) => void;
  onPlay: () => void;
  onPause: () => void;
  onStep: () => void;
  onReset: () => void;
  onSpeedChange: (v: number) => void;
}

export default function TopToolbar({
  backendReady,
  desktopMode,
  compiling = false,
  running,
  exampleId,
  presetId,
  mcuProfile,
  clockHz,
  speed,
  cdbLoaded,
  uiMode = "pro",
  theme = "dark",
  largeFont = false,
  onToggleUiMode,
  onToggleTheme,
  onToggleLargeFont,
  onOpenLessons,
  lessonProgress,
  onSelectExample,
  onOpenFirmware,
  onCompileC,
  onSelectBoard,
  onOpenBoardBuilder,
  onOpenMcuPicker,
  onExportProject,
  onImportProject,
  onResetLayout,
  onOpenCommandPalette,
  onClockHzChange,
  onPlay,
  onPause,
  onStep,
  onReset,
  onSpeedChange,
}: Props) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  const isKids = uiMode === "kids";
  const hasMoreMenu = Boolean(
    onExportProject ||
      onImportProject ||
      onResetLayout ||
      onOpenCommandPalette ||
      onToggleUiMode ||
      onToggleTheme ||
      onToggleLargeFont,
  );
  const clockOptions = (() => {
    const basePresets =
      mcuProfile?.arch === "arm-cm"
        ? CLOCK_PRESETS_ARM_HZ
        : mcuProfile?.arch === "riscv32" || mcuProfile?.arch === "xtensa"
          ? CLOCK_PRESETS_ESP_HZ
          : CLOCK_PRESETS_HZ;
    const list = [...basePresets] as number[];
    if (clockHz > 0 && !list.includes(clockHz)) {
      list.push(clockHz);
      list.sort((a, b) => a - b);
    }
    return list.map((hz) => ({
      value: String(hz),
      label: formatClockMHz(hz),
      title: `设置系统晶振频率为 ${hz.toLocaleString()} Hz`,
    }));
  })();

  const density = useToolbarDensity();
  const compact = density !== "normal";
  const tight = density === "tight";

  const modeColor =
    mcuProfile?.clockMode === "1T"
      ? "#38bdf8"
      : mcuProfile?.clockMode === "6T"
      ? "#f59e0b"
      : "#94a3b8";

  return (
    <header className={`top-toolbar${compact ? " compact" : ""}`}>
      {/* 1. 项目 / 固件加载组 */}
      {!isKids && (
        <>
          <div className="toolbar-group">
            <DarkSelect
              value={exampleId}
              onChange={onSelectExample}
              disabled={!backendReady}
              searchable
              searchPlaceholder="搜索示例名称 / 架构 / 外设…"
              width={tight ? 140 : compact ? 176 : 204}
              title="选择示例模板（自动匹配推荐板卡、芯片与示例固件）"
              options={[
                { value: "", label: `示例模板 (${EXAMPLE_FIRMWARE.length})…` },
                ...EXAMPLE_FIRMWARE.map((ex) => ({
                  value: ex.id,
                  label: ex.name,
                  group: ex.category,
                  subtitle: ex.description,
                  title: ex.description,
                })),
              ]}
            />
            {!compact && (
              <>
                <button
                  type="button"
                  className="btn btn-purple"
                  onClick={onOpenFirmware}
                  disabled={!backendReady}
                  aria-label="加载固件"
                  title={
                    desktopMode
                      ? "打开本地 .hex/.ihx/.elf/.bin 固件（.hex/.ihx 开启变更热重载）"
                      : "选择本地 .hex/.ihx/.elf/.bin/.cdb/.c/.json 文件"
                  }
                >
                  <IconFolder size={13} />
                  <span className="btn-label">加载固件</span>
                </button>
                {desktopMode && (
                  <button
                    type="button"
                    className="btn btn-sky"
                    onClick={onCompileC}
                    disabled={!backendReady || compiling}
                    aria-label={compiling ? "编译中…" : "编译 .c"}
                    title={`调用本地 ${activeToolchainLabel(mcuProfile)} 编译 .c 并自动加载`}
                  >
                    <IconCompile size={13} />
                    <span className="btn-label">{compiling ? "编译中…" : "编译 .c"}</span>
                  </button>
                )}
              </>
            )}
          </div>

          <span className="toolbar-divider" />
        </>
      )}

      {/* 2. 硬件配置组：板卡 + 教学/专家模式 + MCU 弹窗按钮 + 晶振频率 */}
      <div className="toolbar-group">
        <DarkSelect
          value={presetId ?? ""}
          placeholder="自定义板卡"
          onChange={onSelectBoard}
          disabled={!backendReady}
          width={tight ? 136 : compact ? 156 : undefined}
          minWidth={tight || compact ? undefined : 172}
          title="切换虚拟外设实验板卡预设"
          options={PRESET_IDS.map((id) => {
            const preset = BOARD_PRESETS[id];
            const isQemuOnly = id === "esp32-devkitc" || id === "esp32-s3-iot";
            const blockedInWeb = isQemuOnly && !desktopMode;
            return {
              value: id,
              label: blockedInWeb ? `${preset.name} (仅桌面端 QEMU)` : preset.name,
              disabled: blockedInWeb,
              title: blockedInWeb ? "经典 ESP32 / ESP32-S3 需在桌面端通过 QEMU 运行" : undefined,
            };
          })}
        />
        {!isKids && !compact && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onOpenBoardBuilder}
            disabled={!backendReady}
            aria-label="编辑板卡"
            title="可视化拖拽编排外设、编辑引脚映射与导入导出 board.json"
          >
            <IconSliders size={13} />
            <span className="btn-label">编辑板卡</span>
          </button>
        )}
        {onOpenLessons && (
          <button
            type="button"
            className={`btn ${isKids ? "btn-success" : "btn-ghost"}`}
            onClick={onOpenLessons}
            title="打开互动闯关课与自动判题"
          >
            <span>
              闯关课
              {lessonProgress ? ` (${lessonProgress.done}/${lessonProgress.total})` : ""}
            </span>
          </button>
        )}
        {onToggleUiMode && (
          <button
            type="button"
            className={`btn ${isKids ? "btn-sky" : "btn-ghost"}`}
            onClick={onToggleUiMode}
            title={
              isKids
                ? "切回专家模式（显示寄存器、反汇编、MCU 配置与全部工具）"
                : "切换到精简教学模式（聚焦开发板与图形化积木）"
            }
          >
            <span>{isKids ? "切回专家模式" : "教学模式"}</span>
          </button>
        )}
        {isKids && onToggleTheme && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onToggleTheme}
            title={theme === "light" ? "切换到暗色主题" : "切换到明亮护眼教学主题"}
          >
            <span>{theme === "light" ? "暗色" : "明亮"}</span>
          </button>
        )}
        {onToggleLargeFont && (isKids || !compact) && (
          <button
            type="button"
            className={`btn ${largeFont ? "btn-secondary" : "btn-ghost"}`}
            aria-pressed={largeFont}
            onClick={onToggleLargeFont}
            title={largeFont ? "关闭大字号" : "开启大字号 / 投影模式"}
          >
            <span>大字号</span>
          </button>
        )}
        {hasMoreMenu && (
          <div ref={moreRef} className="toolbar-menu-wrap">
            <button
              type="button"
              className="btn btn-ghost"
              aria-label="更多"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
              title="更多操作：加载固件、工程导入导出、显示主题、重置布局与命令面板"
            >
              <span className="btn-label">更多</span>
              <IconChevronDown size={12} />
            </button>
            {moreOpen && (
              <div className="toolbar-menu-popover" role="menu">
                {compact && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="toolbar-menu-item"
                      disabled={!backendReady}
                      onClick={() => {
                        setMoreOpen(false);
                        onOpenFirmware();
                      }}
                    >
                      <IconFolder size={13} />
                      <span>加载固件</span>
                    </button>
                    {desktopMode && (
                      <button
                        type="button"
                        role="menuitem"
                        className="toolbar-menu-item"
                        disabled={!backendReady || compiling}
                        onClick={() => {
                          setMoreOpen(false);
                          onCompileC();
                        }}
                      >
                        <IconCompile size={13} />
                        <span>{compiling ? "编译中…" : "编译 .c"}</span>
                      </button>
                    )}
                    {!isKids && (
                      <button
                        type="button"
                        role="menuitem"
                        className="toolbar-menu-item"
                        disabled={!backendReady}
                        onClick={() => {
                          setMoreOpen(false);
                          onOpenBoardBuilder();
                        }}
                      >
                        <IconSliders size={13} />
                        <span>编辑板卡</span>
                      </button>
                    )}
                    <div className="toolbar-menu-sep" />
                  </>
                )}
                {tight && !isKids && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="toolbar-menu-item"
                      disabled={!backendReady}
                      onClick={() => {
                        setMoreOpen(false);
                        onOpenMcuPicker();
                      }}
                    >
                      <IconChip size={13} />
                      <span>选择 MCU{mcuProfile ? `（${mcuProfile.name}）` : ""}</span>
                    </button>
                    <div className="toolbar-menu-row">
                      <span>系统晶振</span>
                      <DarkSelect
                        value={String(clockHz)}
                        onChange={(v) => {
                          const hz = Number(v);
                          if (Number.isFinite(hz) && hz > 0) onClockHzChange(hz);
                        }}
                        disabled={!backendReady}
                        width={124}
                        menuAlign="right"
                        title="在线调整系统晶振频率"
                        options={clockOptions}
                      />
                    </div>
                    <div className="toolbar-menu-sep" />
                  </>
                )}
                {onToggleUiMode && (
                  <button
                    type="button"
                    role="menuitem"
                    className="toolbar-menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      onToggleUiMode();
                    }}
                  >
                    <span>{isKids ? "切换专家模式" : "切换教学模式"}</span>
                  </button>
                )}
                {onToggleTheme && (
                  <button
                    type="button"
                    role="menuitem"
                    className="toolbar-menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      onToggleTheme();
                    }}
                  >
                    <span>{theme === "light" ? "切换到暗色主题" : "切换到明亮教学主题"}</span>
                  </button>
                )}
                {onToggleLargeFont && (
                  <button
                    type="button"
                    role="menuitem"
                    className="toolbar-menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      onToggleLargeFont();
                    }}
                  >
                    <span>{largeFont ? "关闭投影大字号" : "开启投影大字号"}</span>
                  </button>
                )}
                {(onToggleUiMode || onToggleTheme || onToggleLargeFont) &&
                  (onExportProject || onImportProject) && <div className="toolbar-menu-sep" />}
                {onExportProject && (
                  <button
                    type="button"
                    role="menuitem"
                    className="toolbar-menu-item"
                    disabled={!backendReady}
                    onClick={() => {
                      setMoreOpen(false);
                      onExportProject();
                    }}
                  >
                    <IconDownload size={13} />
                    <span>导出工程 (.pulseproj)</span>
                  </button>
                )}
                {onImportProject && (
                  <button
                    type="button"
                    role="menuitem"
                    className="toolbar-menu-item"
                    disabled={!backendReady}
                    onClick={() => {
                      setMoreOpen(false);
                      onImportProject();
                    }}
                  >
                    <IconUpload size={13} />
                    <span>导入工程 (.pulseproj)</span>
                  </button>
                )}
                {(onExportProject || onImportProject) && (onResetLayout || onOpenCommandPalette) && (
                  <div className="toolbar-menu-sep" />
                )}
                {onResetLayout && (
                  <button
                    type="button"
                    role="menuitem"
                    className="toolbar-menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      onResetLayout();
                    }}
                  >
                    <IconReset size={13} />
                    <span>重置工作台布局</span>
                  </button>
                )}
                {onOpenCommandPalette && (
                  <button
                    type="button"
                    role="menuitem"
                    className="toolbar-menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      onOpenCommandPalette();
                    }}
                  >
                    <span className="cmd-palette-kbd" style={{ marginRight: 2 }}>
                      Ctrl+K
                    </span>
                    <span>命令面板 &amp; 快捷键</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {!isKids && !tight && (
          <>
            <button
              type="button"
              className="btn btn-mcu"
              onClick={onOpenMcuPicker}
              disabled={!backendReady}
              aria-label={mcuProfile ? `选择 MCU：${mcuProfile.name}` : "选择 MCU"}
              title={`${mcuProfile ? `${mcuProfile.name} · ` : ""}打开 MCU 型号与硬件规格选择面板（保留当前固件）`}
            >
              <IconChip size={13} />
              {!tight && <span>{mcuProfile ? mcuProfile.name : "选择 MCU"}</span>}
              {mcuProfile && mcuProfile.arch === "mcs51" && (
                <span
                  style={{
                    padding: "1px 5px",
                    borderRadius: 4,
                    fontSize: 12,
                    fontWeight: 600,
                    background: "rgba(56, 189, 248, 0.14)",
                    color: modeColor,
                  }}
                >
                  {mcuProfile.clockMode}
                </span>
              )}
              {!compact && <IconChevronDown size={12} />}
            </button>
            <DarkSelect
              value={String(clockHz)}
              onChange={(v) => {
                const hz = Number(v);
                if (Number.isFinite(hz) && hz > 0) onClockHzChange(hz);
              }}
              disabled={!backendReady}
              width={128}
              title="在线调整系统晶振频率（影响定时时间与 UART 波特率）"
              options={clockOptions}
            />
          </>
        )}
      </div>

      <div className="toolbar-spacer" />

      {onOpenCommandPalette && (
        <button
          type="button"
          className="btn btn-ghost btn-cmd-trigger"
          onClick={onOpenCommandPalette}
          aria-label="命令面板 (Ctrl+K)"
          aria-keyshortcuts="Control+K"
          title="打开命令面板与快捷键速查 (Ctrl+K / ?)"
        >
          <IconSearch size={13} />
          {!tight && <span className="btn-label">命令</span>}
          {!compact && <kbd className="toolbar-kbd">Ctrl+K</kbd>}
        </button>
      )}

      {/* 3. 仿真控制与全局倍速 */}
      <div className="toolbar-group">
        <button
          type="button"
          className={`btn ${running ? "btn-danger" : "btn-success"}`}
          onClick={running ? onPause : onPlay}
          disabled={!backendReady}
          aria-label={running ? "暂停 (F5)" : "运行 (F5)"}
          aria-keyshortcuts="F5"
          title={running ? "暂停仿真 (F5)" : "开始运行 (F5)"}
        >
          {running ? <IconPause size={12} /> : <IconPlay size={12} />}
          <span className="btn-label">{running ? "暂停" : "运行"}</span>
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onStep}
          disabled={!backendReady || running}
          aria-label="单步 (F10)"
          aria-keyshortcuts="F10"
          title={cdbLoaded ? "源码步过 (F10)" : "单条指令步进 (F10)"}
        >
          <IconStep size={12} />
          <span className="btn-label">单步</span>
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={onReset}
          disabled={!backendReady}
          aria-label="复位 (Shift+F5)"
          aria-keyshortcuts="Shift+F5"
          title="复位 MCU 与外设 (Shift+F5)"
        >
          <IconReset size={12} />
          <span className="btn-label">复位</span>
        </button>
        <DarkSelect
          value={String(speed)}
          onChange={(v) => {
            const next = Number(v);
            if (Number.isFinite(next) && next > 0) onSpeedChange(next);
          }}
          disabled={!backendReady}
          width={tight ? 64 : 72}
          menuAlign="right"
          title="全局仿真时间倍率（不影响机器周期精度）"
          options={SPEED_STEPS.map((s) => ({
            value: String(s),
            label: `${s}x`,
            title: `仿真速度 ${s}x`,
          }))}
        />
      </div>
    </header>
  );
}
