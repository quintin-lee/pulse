import type { CpuSnapshot, GdbServerStatus, McuProfileInfo } from "../backend/index";
import { formatMemorySize } from "../backend/mcu";
import type { UiMode } from "../hooks/storage";
import { formatClockMHz } from "./TopToolbar";

interface Props {
  desktopMode: boolean;
  uiMode?: UiMode;
  running: boolean;
  status: string;
  snapshot: CpuSnapshot | null;
  mcuProfile: McuProfileInfo | null;
  clockHz: number;
  cyclesPerMachine: number;
  speed: number;
  fps: number;
  stepDeltaCycles: number;
  gdbStatus?: GdbServerStatus | null;
  onToggleGdbServer?: () => void;
  onToggleUiMode?: () => void;
  onOpenMcuPicker: () => void;
  onToggleRunPause?: () => void;
  onJumpToPc?: () => void;
  onOpenCommandPalette?: () => void;
  unreadCount?: number;
  notificationsOpen?: boolean;
  onToggleNotifications?: () => void;
}

export default function StatusBar({
  desktopMode,
  uiMode = "pro",
  running,
  status,
  snapshot,
  mcuProfile,
  clockHz,
  cyclesPerMachine,
  speed,
  fps,
  stepDeltaCycles,
  gdbStatus = null,
  onToggleGdbServer,
  onToggleUiMode,
  onOpenMcuPicker,
  onToggleRunPause,
  onJumpToPc,
  onOpenCommandPalette,
  unreadCount = 0,
  notificationsOpen = false,
  onToggleNotifications,
}: Props) {
  const isKids = uiMode === "kids";
  const isBpHit = snapshot?.status === 1 && !running;
  const isFault = snapshot?.status === 2 && !running;
  const isSleeping = snapshot?.status === 3 && !running;
  const isQemuDown = snapshot?.status === 4 && !running;
  const dotColor = running
    ? "#22c55e"
    : isBpHit || isFault || isQemuDown
      ? "#ef4444"
      : isSleeping
        ? "#38bdf8"
        : "#f59e0b";
  const stateLabel = running
    ? "运行中"
    : isBpHit
      ? "断点命中"
      : isFault
        ? "硬件异常"
        : isSleeping
          ? "休眠/停机"
          : isQemuDown
            ? "QEMU 断开"
            : "已暂停";

  const is32Bit = Boolean(mcuProfile && mcuProfile.arch !== "mcs51");
  const pcHex = snapshot
    ? `0x${(snapshot.pc >>> 0).toString(16).toUpperCase().padStart(is32Bit || snapshot.pc > 0xffff ? 8 : 4, "0")}`
    : is32Bit
      ? "0x00000000"
      : "0x0000";

  const totalCycles = snapshot ? Number(snapshot.totalCycles) : 0;
  const equivMs = clockHz > 0 ? totalCycles * ((cyclesPerMachine * 1000) / clockHz) : 0;
  const equivStr =
    equivMs < 1000 ? `${equivMs.toFixed(2)} ms` : `${(equivMs / 1000).toFixed(3)} s`;

  const deltaUs =
    stepDeltaCycles > 0 && clockHz > 0
      ? (stepDeltaCycles * cyclesPerMachine * 1_000_000) / clockHz
      : 0;
  const deltaStr =
    deltaUs >= 1000 ? `${(deltaUs / 1000).toFixed(2)} ms` : `${deltaUs.toFixed(1)} μs`;

  return (
    <footer className="status-bar">
      {/* 左侧：运行态指示 + 最近消息 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          minWidth: 0,
          flex: 1,
        }}
      >
        {onToggleRunPause ? (
          <button
            type="button"
            className="status-pill-btn"
            onClick={onToggleRunPause}
            title="点击切换运行/暂停 (F5)"
            style={{ color: dotColor, fontWeight: 600 }}
          >
            <span
              className={running ? "status-dot-pulse" : undefined}
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: dotColor,
                display: "inline-block",
              }}
            />
            {stateLabel}
          </button>
        ) : (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              color: dotColor,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            <span
              className={running ? "status-dot-pulse" : undefined}
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: dotColor,
                display: "inline-block",
              }}
            />
            {stateLabel}
          </span>
        )}
        <span style={{ color: "var(--border-strong)" }}>|</span>
        <span
          title={status}
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            color: "var(--text-secondary)",
          }}
        >
          {status}
        </span>
      </div>

      {/* 右侧：关键硬件遥测（教学模式精简显示） */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexShrink: 0,
          fontFamily: "var(--font-mono)",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {isKids ? (
          <>
            <span style={{ color: "var(--text-secondary)", fontFamily: "var(--font-sans)" }}>
              速度 {speed}x
            </span>
            {onToggleUiMode && (
              <button
                type="button"
                className="status-pill-btn"
                onClick={onToggleUiMode}
                title="切回专家模式查看寄存器、反汇编与更多工具"
                style={{
                  padding: "1px 8px",
                  borderRadius: 4,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                  fontSize: 12,
                  fontFamily: "var(--font-sans)",
                }}
              >
                切回专家模式
              </button>
            )}
          </>
        ) : (
          <>
            {onJumpToPc ? (
              <button
                type="button"
                className="status-pill-btn"
                onClick={onJumpToPc}
                title="点击在底部反汇编面板定位当前 PC"
                style={{ color: "var(--cyan)", fontFamily: "var(--font-mono)" }}
              >
                PC {pcHex}
              </button>
            ) : (
              <span style={{ color: "var(--cyan)" }}>PC {pcHex}</span>
            )}
            <span>周期 {totalCycles.toLocaleString()}</span>
            {!running && stepDeltaCycles > 0 && (
              <span
                title="上次单步推进消耗的机器周期与等效真实时间"
                style={{
                  padding: "1px 6px",
                  borderRadius: 4,
                  background: "rgba(34, 197, 94, 0.14)",
                  color: "#4ade80",
                  border: "1px solid rgba(34, 197, 94, 0.3)",
                }}
              >
                +{stepDeltaCycles} cyc ({deltaStr})
              </span>
            )}
            <span>{equivStr}</span>
            <span>{fps} FPS</span>
            <button
              type="button"
              onClick={onOpenMcuPicker}
              title="点击切换 MCU 型号与查看芯片规格"
              style={{
                padding: "1px 7px",
                borderRadius: 4,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
                fontSize: 12,
                fontFamily: "var(--font-sans)",
                cursor: "pointer",
              }}
            >
              {mcuProfile
                ? `${mcuProfile.name} (${formatMemorySize(mcuProfile.romSize)}) · ${formatClockMHz(clockHz)}${mcuProfile.arch === "mcs51" ? ` ${cyclesPerMachine}T` : ""} · ${speed}x`
                : `${formatClockMHz(clockHz)} ${cyclesPerMachine}T · ${speed}x`}
            </button>
            {desktopMode && mcuProfile?.runtimeEngine !== "qemu" && onToggleGdbServer && (
              <button
                type="button"
                onClick={onToggleGdbServer}
                title={
                  gdbStatus?.running
                    ? `点击停止 GDB RSP Server (${gdbStatus.address}) · VS Code / gdb-multiarch 可执行 target remote ${gdbStatus.address}`
                    : "点击在 127.0.0.1:3333 启动本地 GDB RSP Server（供 VS Code / CLion / gdb-multiarch 接入）"
                }
                style={{
                  padding: "1px 7px",
                  borderRadius: 4,
                  background: gdbStatus?.running ? "rgba(34,197,94,0.18)" : "var(--bg-elevated)",
                  border: `1px solid ${gdbStatus?.running ? "rgba(34,197,94,0.5)" : "var(--border-subtle)"}`,
                  color: gdbStatus?.running ? "#4ade80" : "var(--text-muted)",
                  fontSize: 12,
                  fontFamily: "var(--font-mono)",
                  cursor: "pointer",
                }}
              >
                {gdbStatus?.running ? `GDB :${gdbStatus.port}` : "GDB off"}
              </button>
            )}
            {onOpenCommandPalette && (
              <button
                type="button"
                className="status-pill-btn"
                onClick={onOpenCommandPalette}
                title="打开命令面板与快捷键速查 (Ctrl+K / ?)"
                style={{
                  padding: "1px 6px",
                  borderRadius: 4,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                  fontSize: 12,
                  fontFamily: "var(--font-mono)",
                }}
              >
                Ctrl+K
              </button>
            )}
            <span
              style={{
                padding: "1px 6px",
                borderRadius: 4,
                background: desktopMode ? "rgba(14,165,233,0.14)" : "rgba(139,92,246,0.14)",
                color: desktopMode ? "#38bdf8" : "#c084fc",
                fontFamily: "var(--font-sans)",
              }}
            >
              {desktopMode ? "Tauri" : "WASM"}
            </span>
          </>
        )}
        {onToggleNotifications && (
          <button
            type="button"
            data-notif-trigger="true"
            className={`status-pill-btn status-notif-btn${notificationsOpen ? " active" : ""}`}
            onClick={onToggleNotifications}
            aria-label={unreadCount > 0 ? `通知中心，${unreadCount} 条未读` : "通知中心"}
            aria-expanded={notificationsOpen}
            title="打开通知中心（历史通知与未读提醒）"
          >
            <span>通知</span>
            {unreadCount > 0 && (
              <span className="status-notif-badge">
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            )}
          </button>
        )}
      </div>
    </footer>
  );
}
