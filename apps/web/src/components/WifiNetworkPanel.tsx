import { useEffect, useState, useCallback } from "preact/hooks";
import type {
  CpuSnapshot,
  DesktopToolchainBackend,
  McuProfileInfo,
  QemuDownloadManifest,
  QemuDownloadProgress,
  QemuRuntimeBackend,
  QemuRuntimeStatus,
  WifiControlResponse,
} from "../backend/index";

export interface WifiEventLogItem {
  id: number;
  sub: number;
  value: number;
  label: string;
}

interface Props {
  backend: QemuRuntimeBackend & Pick<DesktopToolchainBackend, "pickFile">;
  snapshot: CpuSnapshot | null;
  mcuProfile: McuProfileInfo | null;
  desktopMode: boolean;
  defaultSsid?: string;
  wifiEvents: WifiEventLogItem[];
}

export default function WifiNetworkPanel({
  backend,
  snapshot,
  mcuProfile,
  desktopMode,
  defaultSsid = "PulseLab-2.4G",
  wifiEvents,
}: Props) {
  const [qemuStatus, setQemuStatus] = useState<QemuRuntimeStatus | null>(null);
  const [qemuManifest, setQemuManifest] = useState<QemuDownloadManifest | null>(null);
  const [dlProgress, setDlProgress] = useState<QemuDownloadProgress | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [ssid, setSsid] = useState(defaultSsid);
  useEffect(() => {
    setSsid(defaultSsid);
  }, [defaultSsid]);
  const [password, setPassword] = useState("");
  const [linkUp, setLinkUp] = useState(true);
  const [latencyMs, setLatencyMs] = useState(15);
  const [hostPort, setHostPort] = useState("8080");
  const [guestPort, setGuestPort] = useState("80");
  const [proto, setProto] = useState<"tcp" | "udp">("tcp");
  const [ctrlState, setCtrlState] = useState<WifiControlResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refreshQemuStatus = useCallback(async () => {
    if (!backend.getQemuStatus) return;
    try {
      const st = await backend.getQemuStatus();
      setQemuStatus(st);
    } catch {
      // ignore
    }
  }, [backend]);

  const isQemuMcu = mcuProfile?.runtimeEngine === "qemu";
  const isRiscvQemu = mcuProfile?.arch === "riscv32";
  const targetArch = isRiscvQemu ? "riscv32" : "xtensa";
  const expectedBin = isRiscvQemu ? "qemu-system-riscv32" : "qemu-system-xtensa";
  const targetBinPath = isRiscvQemu ? qemuStatus?.riscvPath : qemuStatus?.xtensaPath;
  const archInstalled = isQemuMcu
    ? Boolean(targetBinPath)
    : Boolean(qemuStatus?.installed);

  useEffect(() => {
    void refreshQemuStatus();
    if (desktopMode && backend.getQemuManifest) {
      backend
        .getQemuManifest(targetArch)
        .then((m) => setQemuManifest(m))
        .catch(() => {});
    }
  }, [refreshQemuStatus, mcuProfile?.id, targetArch, desktopMode, backend]);

  const net = snapshot?.netStatus;
  const guestIp = ctrlState?.guestIp ?? net?.ip ?? "10.0.2.15";
  const connected = ctrlState?.connected ?? net?.connected ?? false;
  const activeLinkUp = net ? net.linkUp : linkUp;
  const activeForwards = ctrlState?.activeForwards ?? [];

  const handlePickQemuBinary = async () => {
    if (!backend.pickFile || !backend.setQemuPath) return;
    const picked = await backend.pickFile(`选择 ${expectedBin} 可执行文件`, "QEMU", ["exe", "*"]);
    if (!picked) return;
    try {
      const st = await backend.setQemuPath(picked);
      setQemuStatus(st);
      setMessage(`已绑定 QEMU 运行时: ${picked}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownloadQemu = async () => {
    if (!backend.downloadQemuRuntime || downloading) return;
    setDownloading(true);
    setMessage(null);
    setDlProgress({
      stage: "preparing",
      downloadedBytes: 0,
      totalBytes: null,
      percent: null,
      message: "正在初始化 QEMU 运行时下载…",
    });
    try {
      const st = await backend.downloadQemuRuntime((p) => setDlProgress(p), targetArch);
      setQemuStatus(st);
      setMessage(`QEMU 运行时已安装就绪: ${st.riscvPath ?? st.xtensaPath ?? st.managedBinDir ?? ""}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(false);
    }
  };

  const handleCancelDownload = async () => {
    if (!backend.cancelQemuDownload) return;
    try {
      await backend.cancelQemuDownload();
    } catch {
      // ignore
    }
  };

  const handleApplyAp = async () => {
    if (!backend.wifiControl) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await backend.wifiControl({
        action: "configure_ap",
        ssid: ssid.trim() || "PulseLab-2.4G",
        password,
        linkUp,
        latencyMs: Math.max(0, Math.min(5000, Number(latencyMs) || 0)),
      });
      setCtrlState(res);
      setMessage(`虚拟路由器已更新 (AP: ${ssid.trim() || "PulseLab-2.4G"})`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleLink = async () => {
    if (!backend.wifiControl) return;
    const next = !activeLinkUp;
    setLinkUp(next);
    setBusy(true);
    try {
      const res = await backend.wifiControl({ action: "toggle_link", linkUp: next });
      setCtrlState(res);
      setMessage(next ? "已恢复虚拟 Wi-Fi 链路" : "已模拟 Wi-Fi 断开");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddForward = async () => {
    if (!backend.wifiControl) return;
    const h = Number(hostPort);
    const g = Number(guestPort);
    if (!Number.isInteger(h) || h <= 0 || h > 65535 || !Number.isInteger(g) || g <= 0 || g > 65535) {
      setMessage("端口号必须为 1–65535 整数");
      return;
    }
    setBusy(true);
    try {
      const res = await backend.wifiControl({
        action: "add_hostfwd",
        hostfwd: { protocol: proto, hostPort: h, guestPort: g },
      });
      setCtrlState(res);
      setMessage(`已添加转发 127.0.0.1:${h} -> ${g}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveForward = async (label: string) => {
    if (!backend.wifiControl) return;
    const match = label.match(/^(tcp|udp):127\.0\.0\.1:(\d+)->(\d+)$/);
    if (!match) return;
    setBusy(true);
    try {
      const res = await backend.wifiControl({
        action: "remove_hostfwd",
        hostfwd: {
          protocol: match[1] as "tcp" | "udp",
          hostPort: Number(match[2]),
          guestPort: Number(match[3]),
        },
      });
      setCtrlState(res);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h2 style={{ fontSize: 14, margin: 0, color: "var(--cyan)" }}>Wi-Fi 与虚拟网络</h2>
        <span
          style={{
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 999,
            background: connected ? "rgba(34, 197, 94, 0.16)" : "rgba(148, 163, 184, 0.16)",
            color: connected ? "var(--success)" : "var(--text-muted)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {connected ? `已连接 · ${guestIp}` : activeLinkUp ? "等待 STA 连接" : "链路已断开"}
        </span>
      </div>

      {!desktopMode && (
        <div
          style={{
            fontSize: 11,
            padding: "8px 10px",
            borderRadius: 6,
            border: "1px solid rgba(251, 191, 36, 0.4)",
            background: "rgba(251, 191, 36, 0.08)",
            color: "var(--text-primary)",
          }}
        >
          [4001:UNSUPPORTED_IN_WEB] 经典 ESP32 / OpenETH / 虚拟 Wi-Fi 需要桌面端 QEMU 运行时；浏览器端可直接使用 ESP32-C3 (RV32IMC) 或 STM32/8051。
        </div>
      )}

      {desktopMode && qemuStatus && (
        <div
          style={{
            fontSize: 11,
            padding: "8px 10px",
            borderRadius: 6,
            border: "1px solid var(--border-subtle)",
            background: "var(--bg-elevated)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ color: archInstalled ? "var(--success)" : "#fbbf24" }}>
              {archInstalled
                ? `QEMU 就绪: ${targetBinPath ?? qemuStatus.xtensaPath ?? qemuStatus.riscvPath}`
                : `[4041] 未检测到 ${expectedBin}，可一键下载官方运行时或手动指定路径`}
            </span>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {!archInstalled && backend.downloadQemuRuntime && qemuManifest?.supported && !downloading && (
                <button type="button" className="btn-secondary" onClick={() => void handleDownloadQemu()}>
                  一键下载 ({qemuManifest.tag})
                </button>
              )}
              {downloading && backend.cancelQemuDownload && (
                <button type="button" className="btn-secondary" onClick={() => void handleCancelDownload()}>
                  取消下载
                </button>
              )}
              <button type="button" className="btn-secondary" onClick={() => void handlePickQemuBinary()}>
                指定路径
              </button>
            </div>
          </div>
          {!archInstalled && qemuManifest && (
            <div style={{ fontSize: 10, color: "var(--text-muted)", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span>
                目标平台: {qemuManifest.targetOs}/{qemuManifest.targetArch}
                {qemuStatus.managedBinDir ? ` · 安装目录: ${qemuStatus.managedBinDir}` : ""}
              </span>
              {qemuManifest.releasePage && (
                <a
                  href={qemuManifest.releasePage}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--cyan)", textDecoration: "none" }}
                >
                  官方 Release 页
                </a>
              )}
            </div>
          )}
          {dlProgress && (downloading || dlProgress.stage === "done") && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ height: 6, borderRadius: 999, background: "var(--bg-panel)", overflow: "hidden" }}>
                <div
                  style={{
                    height: "100%",
                    width: `${dlProgress.percent ?? (dlProgress.stage === "done" ? 100 : 12)}%`,
                    background: dlProgress.stage === "done" ? "var(--success)" : "var(--cyan)",
                    transition: "width 180ms ease",
                  }}
                />
              </div>
              <div style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "monospace" }}>
                [{dlProgress.stage}] {dlProgress.message}
              </div>
            </div>
          )}
        </div>
      )}

      <div
        style={{
          padding: 10,
          borderRadius: 6,
          border: "1px solid var(--border-subtle)",
          background: "var(--bg-elevated)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-primary)" }}>
          虚拟 AP 配置 (pulse_wifi_shim + OpenETH SLiRP)
        </div>
        <form
          onSubmit={(e) => e.preventDefault()}
          style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}
        >
          <label style={{ fontSize: 11, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 4 }}>
            SSID (1-32 字符)
            <input
              type="text"
              value={ssid}
              maxLength={32}
              autoComplete="off"
              disabled={!desktopMode || !isQemuMcu}
              onInput={(e) => setSsid((e.target as HTMLInputElement).value)}
              style={{
                background: "var(--bg-panel)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
                borderRadius: 4,
                padding: "4px 6px",
                fontSize: 12,
              }}
            />
          </label>
          <label style={{ fontSize: 11, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 4 }}>
            AP 密码 (仅内存态)
            <input
              type="password"
              value={password}
              placeholder="空=无密码认证"
              autoComplete="new-password"
              disabled={!desktopMode || !isQemuMcu}
              onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
              style={{
                background: "var(--bg-panel)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
                borderRadius: 4,
                padding: "4px 6px",
                fontSize: 12,
              }}
            />
          </label>
        </form>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <label style={{ fontSize: 11, color: "var(--text-muted)", display: "flex", alignItems: "center", gap: 6 }}>
            模拟延迟 (ms)
            <input
              type="number"
              min={0}
              max={5000}
              value={latencyMs}
              disabled={!desktopMode || !isQemuMcu}
              onInput={(e) => setLatencyMs(Number((e.target as HTMLInputElement).value) || 0)}
              style={{
                width: 72,
                background: "var(--bg-panel)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
                borderRadius: 4,
                padding: "3px 6px",
                fontSize: 12,
              }}
            />
          </label>
          <button
            type="button"
            className="btn-secondary"
            disabled={!desktopMode || !isQemuMcu || busy}
            onClick={() => void handleApplyAp()}
          >
            应用 AP 设置
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!desktopMode || !isQemuMcu || busy}
            onClick={() => void handleToggleLink()}
          >
            {activeLinkUp ? "模拟断网" : "恢复连接"}
          </button>
        </div>

        {net && (
          <div style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "monospace" }}>
            Guest IP: {net.ip} · RX pkts: {net.rxPackets} · TX pkts: {net.txPackets}
          </div>
        )}
      </div>

      <div
        style={{
          padding: 10,
          borderRadius: 6,
          border: "1px solid var(--border-subtle)",
          background: "var(--bg-elevated)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-primary)" }}>
          本机端口转发 (127.0.0.1 安全隔离)
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <select
            value={proto}
            disabled={!desktopMode || !isQemuMcu}
            onChange={(e) => setProto((e.target as HTMLSelectElement).value as "tcp" | "udp")}
            style={{
              background: "var(--bg-panel)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
              borderRadius: 4,
              padding: "3px 6px",
              fontSize: 12,
            }}
          >
            <option value="tcp">TCP</option>
            <option value="udp">UDP</option>
          </select>
          <input
            type="number"
            value={hostPort}
            placeholder="宿主机端口"
            disabled={!desktopMode || !isQemuMcu}
            onInput={(e) => setHostPort((e.target as HTMLInputElement).value)}
            style={{
              width: 78,
              background: "var(--bg-panel)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
              borderRadius: 4,
              padding: "3px 6px",
              fontSize: 12,
            }}
          />
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>→</span>
          <input
            type="number"
            value={guestPort}
            placeholder="设备端口"
            disabled={!desktopMode || !isQemuMcu}
            onInput={(e) => setGuestPort((e.target as HTMLInputElement).value)}
            style={{
              width: 78,
              background: "var(--bg-panel)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
              borderRadius: 4,
              padding: "3px 6px",
              fontSize: 12,
            }}
          />
          <button
            type="button"
            className="btn-secondary"
            disabled={!desktopMode || !isQemuMcu || busy}
            onClick={() => void handleAddForward()}
          >
            添加映射
          </button>
        </div>
        {activeForwards.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {activeForwards.map((rule) => {
              const hpMatch = rule.match(/^tcp:127\.0\.0\.1:(\d+)->/);
              return (
                <div
                  key={rule}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: 11,
                    fontFamily: "monospace",
                    padding: "4px 6px",
                    borderRadius: 4,
                    background: "var(--bg-panel)",
                  }}
                >
                  <span>{rule}</span>
                  <div style={{ display: "flex", gap: 6 }}>
                    {hpMatch && (
                      <a
                        href={`http://127.0.0.1:${hpMatch[1]}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: "var(--cyan)", textDecoration: "none" }}
                      >
                        打开
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void handleRemoveForward(rule)}
                    >
                      移除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            暂无激活的端口转发规则。添加如 8080 → 80 后，可访问 http://127.0.0.1:8080。
          </div>
        )}
      </div>

      {message && (
        <div style={{ fontSize: 11, color: "var(--cyan)", padding: "2px 4px" }}>{message}</div>
      )}

      <div
        style={{
          padding: 10,
          borderRadius: 6,
          border: "1px solid var(--border-subtle)",
          background: "var(--bg-elevated)",
        }}
      >
        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-primary)", marginBottom: 6 }}>
          Wi-Fi 控制与事件日志
        </div>
        {wifiEvents.length === 0 ? (
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            等待 ESP32 `pulse_wifi_shim` 发送 SCAN / CONNECT / DISCONNECT 事件…
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 3, maxHeight: 140, overflowY: "auto" }}>
            {wifiEvents.map((ev) => (
              <div key={ev.id} style={{ fontSize: 11, fontFamily: "monospace", color: "var(--text-primary)" }}>
                [{ev.sub}] {ev.label}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
