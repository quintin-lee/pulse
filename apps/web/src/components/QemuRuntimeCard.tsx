import type { QemuRuntimeController } from "../hooks/useQemuRuntime";

interface Props {
  runtime: QemuRuntimeController;
  canCancel?: boolean;
  allowPickPath?: boolean;
  showProgressBar?: boolean;
  showReleaseLink?: boolean;
  compact?: boolean;
  readyText?: string;
  missingText?: string;
  downloadLabel?: string;
  buttonVariant?: "primary" | "secondary";
}

/** 共享 QEMU 运行时状态、一键下载、进度条与手动指定路径卡片 */
export default function QemuRuntimeCard({
  runtime,
  canCancel = false,
  allowPickPath = false,
  showProgressBar = false,
  showReleaseLink = false,
  compact = false,
  readyText,
  missingText,
  downloadLabel,
  buttonVariant = "primary",
}: Props) {
  const {
    status,
    manifest,
    progress,
    error,
    downloading,
    expectedBin,
    requiredMachine,
    targetBinPath,
    archInstalled,
    canDownload,
    download,
    cancel,
    pickBinary,
  } = runtime;

  if (!status) return null;

  const isPrimary = buttonVariant === "primary";
  const dlBtnClass = isPrimary ? "btn btn-sm btn-primary" : "btn-secondary";
  const ghostBtnClass = isPrimary ? "btn btn-sm btn-ghost" : "btn-secondary";
  const resolvedReadyText =
    readyText ??
    (compact
      ? `QEMU 就绪: ${targetBinPath ?? status.xtensaPath ?? status.riscvPath}`
      : `Espressif QEMU 就绪: ${targetBinPath}`);
  const resolvedMissingText =
    missingText ??
    (compact
      ? `[4041] 未检测到 ${expectedBin}，可一键下载官方运行时或手动指定路径`
      : `未检测到支持 ${requiredMachine} 的 Espressif 定制版 ${expectedBin}`);
  const resolvedDownloadLabel =
    downloadLabel ??
    (compact && manifest ? `一键下载 (${manifest.tag})` : `下载安装 ${expectedBin}`);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: compact ? "8px 10px" : "10px 12px",
        borderRadius: 6,
        background: compact
          ? "var(--bg-elevated)"
          : archInstalled
            ? "rgba(34,197,94,0.08)"
            : "rgba(245,158,11,0.1)",
        border: compact
          ? "1px solid var(--border-subtle)"
          : `1px solid ${archInstalled ? "rgba(34,197,94,0.28)" : "rgba(245,158,11,0.38)"}`,
        fontSize: compact ? 11 : 12,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <span
          style={{
            color: archInstalled
              ? compact
                ? "var(--success)"
                : "#4ade80"
              : "#fbbf24",
          }}
        >
          {archInstalled ? resolvedReadyText : resolvedMissingText}
        </span>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {!archInstalled && canDownload && !downloading && (
            <button type="button" className={dlBtnClass} onClick={() => void download()}>
              {resolvedDownloadLabel}
            </button>
          )}
          {downloading && canCancel && (
            <button type="button" className={ghostBtnClass} onClick={() => void cancel()}>
              取消下载
            </button>
          )}
          {allowPickPath && (
            <button type="button" className={ghostBtnClass} onClick={() => void pickBinary()}>
              指定路径
            </button>
          )}
        </div>
      </div>

      {!archInstalled && manifest && (compact || !downloading) && (
        <div
          style={{
            fontSize: compact ? 10 : 11,
            color: compact ? "var(--text-muted)" : "var(--text-secondary)",
            display: "flex",
            gap: 8,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <span>
            目标平台: {manifest.targetOs}/{manifest.targetArch}
            {status.managedBinDir ? ` · 安装目录: ${status.managedBinDir}` : ""}
            {!compact && !manifest.supported
              ? " · 当前平台暂不支持一键下载，请手动指定路径"
              : ""}
          </span>
          {showReleaseLink && manifest.releasePage && (
            <a
              href={manifest.releasePage}
              target="_blank"
              rel="noreferrer"
              style={{ color: "var(--cyan)", textDecoration: "none" }}
            >
              官方 Release 页
            </a>
          )}
        </div>
      )}

      {showProgressBar && progress && (downloading || progress.stage === "done") && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div
            style={{
              height: 6,
              borderRadius: 999,
              background: "var(--bg-panel)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                height: "100%",
                width: `${progress.percent ?? (progress.stage === "done" ? 100 : 12)}%`,
                background: progress.stage === "done" ? "var(--success)" : "var(--cyan)",
                transition: "width 180ms ease",
              }}
            />
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", fontFamily: "monospace" }}>
            [{progress.stage}] {progress.message}
          </div>
        </div>
      )}

      {!showProgressBar && downloading && progress && (
        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          {progress.message}
          {typeof progress.percent === "number" ? ` (${progress.percent}%)` : ""}
        </div>
      )}

      {!compact && error && (
        <div style={{ fontSize: 12, color: "#f87171" }}>下载失败: {error}</div>
      )}
    </div>
  );
}
