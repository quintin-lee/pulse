import { useEffect, useMemo, useState } from "preact/hooks";
import {
  isTauriEnv,
  type McuProfileInfo,
  type QemuDownloadManifest,
  type QemuDownloadProgress,
  type QemuRuntimeStatus,
  type SimulatorBackend,
} from "../backend/index";
import { formatMemorySize } from "../backend/mcu";
import DarkSelect from "./DarkSelect";
import { IconCheck, IconChip, IconClose, IconSearch } from "./Icons";
import { CLOCK_PRESETS_HZ, formatClockMHz } from "./TopToolbar";

interface Props {
  open: boolean;
  profiles: McuProfileInfo[];
  currentProfile: McuProfileInfo | null;
  currentClockHz: number;
  backend?: SimulatorBackend | null;
  onClose: () => void;
  onApply: (modelId: string, customClockHz?: number) => void;
}

const FLAGSHIP_MCU_IDS = new Set([
  "stc89c52rc",
  "stc12c5a60s2",
  "stm32f103c8t6",
  "stm32f407zet6",
  "esp32-c3",
  "esp32-s3-devkitc",
]);

export default function McuPickerModal({
  open,
  profiles,
  currentProfile,
  currentClockHz,
  backend,
  onClose,
  onApply,
}: Props) {
  const [query, setQuery] = useState("");
  const [previewId, setPreviewId] = useState<string>(currentProfile?.id ?? "");
  const [selectedClockHz, setSelectedClockHz] = useState<number>(currentClockHz);
  const [qemuStatus, setQemuStatus] = useState<QemuRuntimeStatus | null>(null);
  const [qemuManifest, setQemuManifest] = useState<QemuDownloadManifest | null>(null);
  const [dlProgress, setDlProgress] = useState<QemuDownloadProgress | null>(null);
  const [dlError, setDlError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [showVariants, setShowVariants] = useState(false);
  const desktopMode = isTauriEnv();

  useEffect(() => {
    if (!open) return;
    const initId = currentProfile?.id ?? profiles[0]?.id ?? "";
    setPreviewId(initId);
    setSelectedClockHz(currentClockHz || currentProfile?.defaultClockHz || 11_059_200);
    setQuery("");
    setShowVariants(Boolean(initId && !FLAGSHIP_MCU_IDS.has(initId)));
  }, [open, currentProfile, currentClockHz, profiles]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p) =>
      [p.name, p.id, p.vendor, p.family, p.description, p.clockMode]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [profiles, query]);

  const hasQuery = query.trim().length > 0;
  const flagshipList = useMemo(
    () => profiles.filter((p) => FLAGSHIP_MCU_IDS.has(p.id)),
    [profiles],
  );
  const variantList = useMemo(
    () => profiles.filter((p) => !FLAGSHIP_MCU_IDS.has(p.id)),
    [profiles],
  );
  const groupedByVendor = useMemo(() => {
    const map = new Map<string, McuProfileInfo[]>();
    for (const p of filtered) {
      const list = map.get(p.vendor) ?? [];
      list.push(p);
      map.set(p.vendor, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const preview = useMemo(
    () =>
      profiles.find((p) => p.id === previewId) ??
      filtered[0] ??
      currentProfile ??
      profiles[0] ??
      null,
    [profiles, filtered, previewId, currentProfile],
  );

  const isPreviewQemu = preview?.runtimeEngine === "qemu";
  const isRiscvQemu = preview?.arch === "riscv32";
  const targetArch = isRiscvQemu ? "riscv32" : "xtensa";
  const expectedBin = isRiscvQemu ? "qemu-system-riscv32" : "qemu-system-xtensa";
  const requiredMachine = isRiscvQemu ? "esp32c3" : "esp32";
  const targetBinPath = isRiscvQemu ? qemuStatus?.riscvPath : qemuStatus?.xtensaPath;
  const qemuArchInstalled = Boolean(targetBinPath);

  useEffect(() => {
    if (!open || !desktopMode || !backend?.getQemuStatus) return;
    let cancelled = false;
    backend
      .getQemuStatus()
      .then((st) => {
        if (!cancelled) setQemuStatus(st);
      })
      .catch(() => {
        // 忽略探测异常，避免阻断 MCU 切换弹窗
      });
    return () => {
      cancelled = true;
    };
  }, [open, desktopMode, backend]);

  useEffect(() => {
    if (!open || !desktopMode || !isPreviewQemu || !backend?.getQemuManifest) {
      setQemuManifest(null);
      return;
    }
    let cancelled = false;
    setDlError(null);
    backend
      .getQemuManifest(targetArch)
      .then((m) => {
        if (!cancelled) setQemuManifest(m);
      })
      .catch(() => {
        if (!cancelled) setQemuManifest(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, desktopMode, isPreviewQemu, targetArch, backend]);

  const handleDownloadQemu = async () => {
    if (!backend?.downloadQemuRuntime || downloading) return;
    setDownloading(true);
    setDlError(null);
    setDlProgress({
      stage: "prepare",
      downloadedBytes: 0,
      totalBytes: null,
      percent: 0,
      message: `正在准备下载 ${expectedBin}…`,
    });
    try {
      const st = await backend.downloadQemuRuntime((p) => setDlProgress(p), targetArch);
      setQemuStatus(st);
    } catch (err) {
      setDlError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(false);
    }
  };

  if (!open) return null;

  const selectPreview = (p: McuProfileInfo) => {
    setPreviewId(p.id);
    setSelectedClockHz(p.id === currentProfile?.id ? currentClockHz : p.defaultClockHz);
  };

  const clockChoices = (() => {
    const list = [...CLOCK_PRESETS_HZ] as number[];
    if (preview && !list.includes(preview.defaultClockHz)) list.push(preview.defaultClockHz);
    if (selectedClockHz > 0 && !list.includes(selectedClockHz)) list.push(selectedClockHz);
    list.sort((a, b) => a - b);
    return list.map((hz) => ({
      value: String(hz),
      label: formatClockMHz(hz) + (preview && hz === preview.defaultClockHz ? " (默认)" : ""),
    }));
  })();

  const notableSfrs = preview
    ? preview.sfrs.filter(
        (s) =>
          s.group !== "core" &&
          s.group !== "port" &&
          (s.group === "timer2" || s.group === "aux" || s.group === "wdt" || s.watch),
      )
    : [];

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="选择目标 MCU">
        {/* Header */}
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: "var(--bg-panel)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <IconChip size={16} />
            <span style={{ fontSize: 15, fontWeight: 600 }}>目标 MCU 型号与硬件规格</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="关闭"
          >
            <IconClose size={13} />
          </button>
        </div>

        {/* Body */}
        <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
          {/* Left: Search & Grouped List */}
          <div
            style={{
              width: 340,
              borderRight: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              background: "var(--bg-app)",
            }}
          >
            <div style={{ padding: 10, borderBottom: "1px solid var(--border-subtle)" }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "6px 8px",
                  borderRadius: 6,
                  background: "var(--bg-inset)",
                  border: "1px solid var(--border-strong)",
                }}
              >
                <IconSearch size={13} />
                <input
                  autoFocus
                  value={query}
                  onInput={(e) => setQuery(e.currentTarget.value)}
                  placeholder="搜索型号 / 厂商 / 1T / Timer2…"
                  style={{
                    flex: 1,
                    background: "transparent",
                    border: "none",
                    outline: "none",
                    color: "var(--text-primary)",
                    fontSize: 12,
                    fontFamily: "inherit",
                  }}
                />
              </div>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 12 }}>
              {(() => {
                const renderChipButton = (p: McuProfileInfo) => {
                  const isCurrent = p.id === currentProfile?.id;
                  const isPreview = p.id === preview?.id;
                  const badgeColor =
                    p.clockMode === "1T"
                      ? "#38bdf8"
                      : p.clockMode === "6T"
                      ? "#f59e0b"
                      : "#94a3b8";
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => selectPreview(p)}
                      onDblClick={() => onApply(p.id, p.defaultClockHz)}
                      style={{
                        textAlign: "left",
                        padding: "8px 10px",
                        borderRadius: 6,
                        border: `1px solid ${isPreview ? "var(--accent)" : "var(--border-subtle)"}`,
                        background: isPreview ? "rgba(59,130,246,0.12)" : "var(--bg-panel)",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</span>
                        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                          {isCurrent && (
                            <span
                              style={{
                                fontSize: 10,
                                padding: "1px 5px",
                                borderRadius: 4,
                                background: "rgba(34,197,94,0.16)",
                                color: "#4ade80",
                              }}
                            >
                              当前
                            </span>
                          )}
                          {p.arch === "mcs51" && (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                padding: "1px 5px",
                                borderRadius: 4,
                                background: "var(--bg-elevated)",
                                color: badgeColor,
                              }}
                            >
                              {p.clockMode}
                            </span>
                          )}
                        </div>
                      </div>
                      <div style={{ fontSize: 11, color: "var(--text-secondary)", fontFamily: "var(--font-mono)" }}>
                        Flash {formatMemorySize(p.romSize)} · {p.arch === "mcs51" ? "RAM" : "SRAM"} {formatMemorySize(p.iramSize)}
                        {p.xramSize > 0 ? ` · XRAM ${formatMemorySize(p.xramSize)}` : ""}
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        <FeatureTag label={p.arch.toUpperCase()} accent />
                        {p.runtimeEngine === "qemu" && <FeatureTag label="仅桌面 QEMU" />}
                        {p.supportsWifi && <FeatureTag label="Wi-Fi" accent />}
                        {p.features.arch === "mcs51" && (
                          <>
                            {p.features.hasTimer2 && <FeatureTag label="Timer2" />}
                            {p.features.hasDualDptr && <FeatureTag label="Dual DPTR" />}
                            {p.features.has1tTimers && <FeatureTag label="1T Timers" accent />}
                            {p.features.hasWdt && <FeatureTag label="WDT" />}
                          </>
                        )}
                        {p.features.arch === "arm-cm" && (
                          <>
                            {p.features.hasFpu && <FeatureTag label="FPv4-SP FPU" accent />}
                            {p.features.hasCcmRam && <FeatureTag label="CCM RAM" />}
                            {p.features.hasDma && <FeatureTag label="DMA" />}
                          </>
                        )}
                        {p.features.arch === "riscv32" && (
                          <>
                            {p.features.hasUsbJtag && <FeatureTag label="USB-JTAG" />}
                            {p.features.hasLedc && <FeatureTag label="LEDC PWM" />}
                            {p.features.hasSarAdc && <FeatureTag label="SAR ADC" />}
                          </>
                        )}
                        {p.features.arch === "xtensa" && (
                          <>
                            {p.features.dualCore && <FeatureTag label="Dual Core" />}
                            {p.features.hasOpeneth && <FeatureTag label="OpenETH" />}
                            {p.features.hasPsram && <FeatureTag label="PSRAM" />}
                          </>
                        )}
                      </div>
                    </button>
                  );
                };

                if (hasQuery) {
                  if (groupedByVendor.length === 0) {
                    return (
                      <div style={{ fontSize: 12, color: "var(--text-muted)", padding: 12, textAlign: "center" }}>
                        无匹配 MCU 型号
                      </div>
                    );
                  }
                  return groupedByVendor.map(([vendor, items]) => (
                    <div key={vendor} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.8, paddingLeft: 4 }}>
                        {vendor}
                      </div>
                      {items.map(renderChipButton)}
                    </div>
                  ));
                }

                return (
                  <>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--cyan)", letterSpacing: 0.6, paddingLeft: 4 }}>
                        推荐主力芯片 ({flagshipList.length})
                      </div>
                      {flagshipList.map(renderChipButton)}
                    </div>
                    {variantList.length > 0 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => setShowVariants((v) => !v)}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            padding: "6px 8px",
                            borderRadius: 5,
                            border: "1px solid var(--border-subtle)",
                            background: "var(--bg-panel)",
                            color: "var(--text-secondary)",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                          <span>更多兼容型号（{variantList.length} 款变体）</span>
                          <span>{showVariants ? "▾" : "▸"}</span>
                        </button>
                        {showVariants && variantList.map(renderChipButton)}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>

          {/* Right: Detail Inspector */}
          <div style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
            {preview ? (
              <>
                <div>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                    <h3 style={{ margin: 0, fontSize: 18, color: "var(--text-primary)" }}>{preview.name}</h3>
                    <span style={{ fontSize: 12, color: "var(--cyan)" }}>{preview.vendor}</span>
                    <span style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                      {preview.arch.toUpperCase()} / {preview.family}
                    </span>
                  </div>
                  <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                    {preview.description}
                  </p>
                </div>

                {/* Specs Grid */}
                {preview.arch === "mcs51" ? (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
                    <SpecTile label="程序 Flash/ROM" value={formatMemorySize(preview.romSize)} />
                    <SpecTile label="内部 IRAM" value={formatMemorySize(preview.iramSize)} />
                    <SpecTile label="片内扩展 XRAM" value={formatMemorySize(preview.xramSize)} />
                    <SpecTile label="指令周期模式" value={`${preview.clockMode} (${preview.cyclesPerMachine}T)`} />
                    <SpecTile label="GPIO 端口" value={`${preview.portCount} × 8-bit`} />
                    <SpecTile label="中断源数量" value={`${preview.irqCount} 个`} />
                    <SpecTile label="外部总线" value={preview.hasExternalBus ? "支持 MOVX" : "仅片内"} />
                    <SpecTile label="默认晶振" value={formatClockMHz(preview.defaultClockHz)} />
                  </div>
                ) : (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
                    <SpecTile label="程序 Flash" value={formatMemorySize(preview.romSize)} />
                    <SpecTile label="片内 SRAM" value={formatMemorySize(preview.iramSize)} />
                    <SpecTile label="架构 / 内核" value={`${preview.arch.toUpperCase()} (${preview.family})`} />
                    <SpecTile label="运行时引擎" value={preview.runtimeEngine === "qemu" ? "QEMU (桌面)" : "Rust 原生"} />
                    <SpecTile label="GPIO 引脚" value={`${preview.pinCount} pins`} />
                    <SpecTile label="中断源数量" value={`${preview.irqCount} 个`} />
                    <SpecTile label="网络能力" value={preview.supportsWifi ? "Wi-Fi" : "无"} />
                    <SpecTile label="默认主频" value={formatClockMHz(preview.defaultClockHz)} />
                  </div>
                )}

                {/* Arch-specific Hardware Features */}
                <div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.8 }}>
                    硬件外设与指令扩展特性
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 12 }}>
                    {preview.features.arch === "mcs51" && (
                      <>
                        <FeatureRow label="Timer 2 (16位自动重载/捕获)" enabled={preview.features.hasTimer2} />
                        <FeatureRow label="上 128B 间接寻址 IRAM (80–FF)" enabled={preview.features.hasUpperIram} />
                        <FeatureRow label="双数据指针 (DPTR0/DPTR1)" enabled={preview.features.hasDualDptr} />
                        <FeatureRow label="AUX 辅助寄存器 (0x8E)" enabled={preview.features.hasAuxr} />
                        <FeatureRow label="1T/12T 定时器与 UART 分频开关" enabled={preview.features.has1tTimers} />
                        <FeatureRow label="片内硬件看门狗 (WDT_CONTR)" enabled={preview.features.hasWdt} />
                      </>
                    )}
                    {preview.features.arch === "arm-cm" && (
                      <>
                        <FeatureRow label="FPv4-SP 单精度 FPU" enabled={preview.features.hasFpu} />
                        <FeatureRow label="DMA 控制器" enabled={preview.features.hasDma} />
                        <FeatureRow label="CCM 紧耦合 RAM" enabled={preview.features.hasCcmRam} />
                        <FeatureRow label="独立看门狗 (IWDG)" enabled={preview.features.hasIwdg} />
                      </>
                    )}
                    {preview.features.arch === "riscv32" && (
                      <>
                        <FeatureRow label="USB-Serial/JTAG 控制台" enabled={preview.features.hasUsbJtag} />
                        <FeatureRow label="LEDC PWM 控制器" enabled={preview.features.hasLedc} />
                        <FeatureRow label="SAR ADC 模拟输入" enabled={preview.features.hasSarAdc} />
                      </>
                    )}
                    {preview.features.arch === "xtensa" && (
                      <>
                        <FeatureRow label="双核 Xtensa 处理" enabled={preview.features.dualCore} />
                        <FeatureRow label="OpenETH 虚拟以太网" enabled={preview.features.hasOpeneth} />
                        <FeatureRow label="PSRAM 扩展内存" enabled={preview.features.hasPsram} />
                      </>
                    )}
                  </div>
                </div>

                {/* QEMU Runtime Prompt */}
                {isPreviewQemu && desktopMode && qemuStatus && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      padding: "10px 12px",
                      borderRadius: 6,
                      background: qemuArchInstalled ? "rgba(34,197,94,0.08)" : "rgba(245,158,11,0.1)",
                      border: `1px solid ${qemuArchInstalled ? "rgba(34,197,94,0.28)" : "rgba(245,158,11,0.38)"}`,
                      fontSize: 12,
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
                      <span style={{ color: qemuArchInstalled ? "#4ade80" : "#fbbf24" }}>
                        {qemuArchInstalled
                          ? `Espressif QEMU 就绪: ${targetBinPath}`
                          : `未检测到支持 ${requiredMachine} 的 Espressif 定制版 ${expectedBin}`}
                      </span>
                      {!qemuArchInstalled &&
                        backend?.downloadQemuRuntime &&
                        qemuManifest?.supported &&
                        !downloading && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => void handleDownloadQemu()}
                          >
                            下载安装 {expectedBin}
                          </button>
                        )}
                      {downloading && backend?.cancelQemuDownload && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => void backend.cancelQemuDownload?.()}
                        >
                          取消下载
                        </button>
                      )}
                    </div>
                    {!qemuArchInstalled && qemuManifest && !downloading && (
                      <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                        目标平台: {qemuManifest.targetOs}/{qemuManifest.targetArch}
                        {qemuStatus.managedBinDir ? ` · 安装目录: ${qemuStatus.managedBinDir}` : ""}
                        {!qemuManifest.supported ? " · 当前平台暂不支持一键下载，请手动指定路径" : ""}
                      </div>
                    )}
                    {downloading && dlProgress && (
                      <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                        {dlProgress.message}
                        {typeof dlProgress.percent === "number" ? ` (${dlProgress.percent}%)` : ""}
                      </div>
                    )}
                    {dlError && (
                      <div style={{ fontSize: 11, color: "#f87171" }}>下载失败: {dlError}</div>
                    )}
                  </div>
                )}

                {/* Clock Override */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "10px 12px",
                    borderRadius: 6,
                    background: "var(--bg-panel)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>切换后晶振频率</div>
                    <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                      可沿用芯片默认频率或自定义外部晶振（影响定时器与串口波特率）
                    </div>
                  </div>
                  <DarkSelect
                    value={String(selectedClockHz)}
                    onChange={(v) => setSelectedClockHz(Number(v))}
                    width={165}
                    menuPlacement="top"
                    menuAlign="right"
                    options={clockChoices}
                  />
                </div>

                {/* SFR Preview */}
                {preview.arch === "mcs51" && (
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.8 }}>
                      架构关键 SFR ({preview.sfrs.length} 个已注册)
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      {notableSfrs.map((s) => (
                        <span
                          key={`${s.name}-${s.addr}`}
                          title={`复位值 0x${s.resetValue.toString(16).toUpperCase().padStart(2, "0")} · 分组 ${s.group}`}
                          style={{
                            padding: "3px 7px",
                            borderRadius: 4,
                            fontSize: 11,
                            fontFamily: "var(--font-mono)",
                            background: s.group === "core" ? "var(--bg-panel)" : "rgba(56,189,248,0.1)",
                            border: "1px solid var(--border-subtle)",
                            color: s.group === "timer2" || s.group === "aux" || s.group === "wdt" ? "var(--cyan)" : "var(--text-secondary)",
                          }}
                        >
                          {s.name} (0x{s.addr.toString(16).toUpperCase().padStart(2, "0")})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: "10px 16px",
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-panel)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {preview?.runtimeEngine === "qemu" && !desktopMode
              ? "⚠️ 该型号需通过 Tauri 桌面端集成 QEMU 运行（网页 WASM 端不可用）"
              : preview?.runtimeEngine === "qemu" && desktopMode && qemuStatus && !qemuArchInstalled
                ? `⚠️ 尚未检测到支持 ${requiredMachine} 的 ${expectedBin}，可先在上方或 Wi-Fi 面板一键下载`
                : "切换 MCU 将保留当前同架构固件与调试符号，并按新芯片规格复位硬件状态"}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!preview || (preview.runtimeEngine === "qemu" && !isTauriEnv())}
              onClick={() => preview && onApply(preview.id, selectedClockHz)}
            >
              <IconCheck size={13} />
              <span>{preview ? `应用 ${preview.name}` : "应用"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function FeatureTag({ label, accent }: { label: string; accent?: boolean }) {
  return (
    <span
      style={{
        fontSize: 10,
        padding: "1px 5px",
        borderRadius: 4,
        background: accent ? "rgba(56,189,248,0.14)" : "var(--bg-elevated)",
        color: accent ? "var(--cyan)" : "var(--text-secondary)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      {label}
    </span>
  );
}

function SpecTile({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        padding: "8px 10px",
        borderRadius: 6,
        background: "var(--bg-panel)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div style={{ fontSize: 10, color: "var(--text-muted)", marginBottom: 3 }}>{label}</div>
      <div style={{ fontSize: 13, fontWeight: 600, fontFamily: "var(--font-mono)", color: "var(--text-primary)" }}>
        {value}
      </div>
    </div>
  );
}

function FeatureRow({ label, enabled }: { label: string; enabled: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "5px 8px",
        borderRadius: 5,
        background: enabled ? "rgba(34,197,94,0.08)" : "var(--bg-inset)",
        border: `1px solid ${enabled ? "rgba(34,197,94,0.28)" : "var(--border-subtle)"}`,
        color: enabled ? "var(--text-primary)" : "var(--text-muted)",
      }}
    >
      <span style={{ color: enabled ? "#4ade80" : "#475569", fontWeight: 700 }}>
        {enabled ? "✓" : "–"}
      </span>
      <span>{label}</span>
    </div>
  );
}
