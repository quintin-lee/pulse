import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { DcmiPreviewFrame, McuProfileInfo, SimulatorBackend } from "../backend/index";
import { ARM_CAP, armCaps } from "../backend/mcu";

export interface Stm32PeripheralCaps {
  hasEth: boolean;
  hasDcmi: boolean;
  hasSdio: boolean;
  hasUsb: boolean;
}

export interface PluginStatusSummary {
  id: string;
  kind: string;
  transport: string;
  detail: string;
}

export function getStm32PeripheralCaps(
  profile: McuProfileInfo | null | undefined,
): Stm32PeripheralCaps {
  if (!profile || profile.arch !== "arm-cm") {
    return { hasEth: false, hasDcmi: false, hasSdio: false, hasUsb: false };
  }
  const caps = armCaps(profile);
  const fam = profile.family;
  return {
    hasEth: (caps & ARM_CAP.ETH) !== 0,
    hasDcmi: (caps & ARM_CAP.DCMI) !== 0,
    hasSdio: fam === "STM32F4" || fam === "STM32H7",
    hasUsb:
      fam === "STM32F1" ||
      fam === "STM32F4" ||
      fam === "STM32L4" ||
      fam === "STM32H7" ||
      fam === "STM32WB",
  };
}

export function parsePluginStatusMap(json: string): Record<string, PluginStatusSummary> {
  try {
    const arr = JSON.parse(json) as unknown;
    if (!Array.isArray(arr)) return {};
    const out: Record<string, PluginStatusSummary> = {};
    for (const item of arr) {
      if (item && typeof item === "object" && "kind" in item && typeof item.kind === "string") {
        const rec = item as Partial<PluginStatusSummary> & { kind: string };
        out[rec.kind] = {
          id: typeof rec.id === "string" ? rec.id : rec.kind,
          kind: rec.kind,
          transport: typeof rec.transport === "string" ? rec.transport : "runtime",
          detail: typeof rec.detail === "string" ? rec.detail : "",
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

interface Props {
  backend: SimulatorBackend;
  mcuProfile: McuProfileInfo | null;
  running: boolean;
  visible: boolean;
}

const CAM_RESOLUTIONS = [
  { label: "64×48", width: 64, height: 48 },
  { label: "160×120", width: 160, height: 120 },
  { label: "320×240", width: 320, height: 240 },
] as const;

export default function Stm32PeripheralsPanel({ backend, mcuProfile, running, visible }: Props) {
  const caps = useMemo(() => getStm32PeripheralCaps(mcuProfile), [mcuProfile]);
  const [accurateTiming, setAccurateTiming] = useState(false);
  const [pluginMap, setPluginMap] = useState<Record<string, PluginStatusSummary>>({});
  const [usbMode, setUsbMode] = useState<"off" | "cdc" | "hid" | "msc">("off");
  const [usbTxText, setUsbTxText] = useState("");
  const [usbRxLog, setUsbRxLog] = useState("");
  const [camResIdx, setCamResIdx] = useState(0);
  const [camSensor, setCamSensor] = useState<"none" | "ov2640" | "ov7670">("ov2640");
  const [previewInfo, setPreviewInfo] = useState<string>("暂无帧");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sdInputRef = useRef<HTMLInputElement | null>(null);
  const ppmInputRef = useRef<HTMLInputElement | null>(null);

  const renderPreview = useCallback((frame: DcmiPreviewFrame | null) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!frame) {
      setPreviewInfo("暂无帧");
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    canvas.width = frame.width;
    canvas.height = frame.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const pixels = new Uint8ClampedArray(frame.rgba.length);
    pixels.set(frame.rgba);
    const img = new ImageData(pixels, frame.width, frame.height);
    ctx.putImageData(img, 0, 0);
    setPreviewInfo(`${frame.width}×${frame.height} RGB565→RGBA`);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const [timing, pluginsJson] = await Promise.all([
        backend.getCycleAccurateTiming ? backend.getCycleAccurateTiming() : Promise.resolve(false),
        backend.listLoadedPlugins ? backend.listLoadedPlugins() : Promise.resolve("[]"),
      ]);
      setAccurateTiming(Boolean(timing));
      const map = parsePluginStatusMap(pluginsJson);
      setPluginMap(map);
      if (!map.usb) {
        setUsbMode("off");
      }
      if (backend.dcmiPreviewFrame) {
        const frame = await backend.dcmiPreviewFrame();
        if (frame) renderPreview(frame);
      }
    } catch {
      // ignore transient errors while switching MCU
    }
  }, [backend, renderPreview]);

  useEffect(() => {
    if (!visible) return;
    void refreshStatus();
  }, [visible, mcuProfile?.id, refreshStatus]);

  useEffect(() => {
    if (!visible || !running) return;
    const id = window.setInterval(() => {
      void refreshStatus();
      if (backend.usbHostTakeRx && usbMode !== "off") {
        void backend.usbHostTakeRx().then((bytes) => {
          if (bytes.length > 0) {
            const text = new TextDecoder().decode(bytes);
            setUsbRxLog((prev) => (prev + text).slice(-2048));
          }
        });
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [visible, running, refreshStatus, backend, usbMode]);

  const handleToggleTiming = () => {
    if (!backend.setCycleAccurateTiming) return;
    const next = !accurateTiming;
    backend.setCycleAccurateTiming(next);
    setAccurateTiming(next);
    setMessage(next ? "已开启外设周期级时序" : "已切回即时收发/转换模式");
  };

  const handleToggleEth = async () => {
    if (!backend.configureEthLan || !caps.hasEth) return;
    setBusy(true);
    try {
      const next = !pluginMap.eth;
      const res = await backend.configureEthLan(next);
      setMessage(next ? `ETH 虚拟局域网已启用 (${res})` : "ETH 虚拟局域网已关闭");
      await refreshStatus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleMountBlankSd = async () => {
    if (!backend.configureSdImage || !caps.hasSdio) return;
    setBusy(true);
    try {
      const res = await backend.configureSdImage(new Uint8Array(0));
      setMessage(`已挂载空白 1MB SDHC 镜像 (${res})`);
      await refreshStatus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportSd = async (file: File | undefined) => {
    if (!file || !backend.configureSdImage) return;
    setBusy(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const res = await backend.configureSdImage(buf);
      setMessage(`已导入 SD 镜像 ${file.name} (${res})`);
      await refreshStatus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExportSd = async () => {
    if (!backend.exportSdImage) return;
    setBusy(true);
    try {
      const bytes = await backend.exportSdImage();
      if (bytes.length === 0) {
        setMessage("当前无 SD 镜像可导出");
        return;
      }
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      const blob = new Blob([copy], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "pulse-sdhc.img";
      a.click();
      URL.revokeObjectURL(url);
      setMessage(`已导出 pulse-sdhc.img (${Math.round(bytes.length / 1024)}KB)`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDetachSd = async () => {
    backend.detachSdImage?.();
    setMessage("已卸载外部 SDHC 镜像（恢复内置虚拟卡）");
    await refreshStatus();
  };

  const handleUsbMode = async (mode: "off" | "cdc" | "hid" | "msc") => {
    if (!backend.configureUsbHost || !caps.hasUsb) return;
    setBusy(true);
    try {
      await backend.configureUsbHost(mode);
      setUsbMode(mode);
      setMessage(mode === "off" ? "已关闭虚拟 USB 主机" : `虚拟 USB 主机已切换为 ${mode.toUpperCase()}`);
      await refreshStatus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUsbSend = () => {
    if (!backend.usbHostWrite) return;
    const data = new TextEncoder().encode(usbTxText);
    backend.usbHostWrite(data);
    setUsbTxText("");
    setMessage(
      usbMode === "msc"
        ? "已下发 MSC BOT INQUIRY 命令"
        : `已注入 ${data.length} 字节至虚拟 USB 主机 OUT 队列`,
    );
  };

  const handleUsbPullRx = async () => {
    if (!backend.usbHostTakeRx) return;
    const bytes = await backend.usbHostTakeRx();
    if (bytes.length > 0) {
      const text = new TextDecoder().decode(bytes);
      setUsbRxLog((prev) => (prev + text).slice(-2048));
    } else {
      setMessage("USB 主机暂无新 RX 数据");
    }
  };

  const handleMountColorBars = async () => {
    if (!backend.configureCameraBars || !caps.hasDcmi) return;
    const res = CAM_RESOLUTIONS[camResIdx] ?? CAM_RESOLUTIONS[0];
    setBusy(true);
    try {
      const summary = await backend.configureCameraBars(res.width, res.height, camSensor);
      setMessage(`已挂载彩条摄像头 (${summary}, sensor=${camSensor})`);
      await refreshStatus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportPpm = async (file: File | undefined) => {
    if (!file || !backend.configureCameraPpm || !caps.hasDcmi) return;
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const summary = await backend.configureCameraPpm(bytes, camSensor);
      setMessage(`已挂载 PPM 图像源 ${file.name} (${summary})`);
      await refreshStatus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCapture = async () => {
    if (!backend.dcmiTriggerCapture || !caps.hasDcmi) return;
    setBusy(true);
    try {
      const ok = await backend.dcmiTriggerCapture();
      const frame = backend.dcmiPreviewFrame ? await backend.dcmiPreviewFrame() : null;
      renderPreview(frame);
      setMessage(ok ? "已触发 DCMI 抓拍并更新预览" : "未触发抓拍（请先挂载图像源或检查 FCRC 分频）");
      await refreshStatus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDetachCamera = async () => {
    backend.detachCamera?.();
    renderPreview(null);
    setMessage("已卸载 DCMI 摄像头");
    await refreshStatus();
  };

  const cardStyle = {
    padding: 10,
    borderRadius: 6,
    border: "1px solid var(--border-subtle)",
    background: "var(--bg-elevated)",
    display: "flex",
    flexDirection: "column" as const,
    gap: 8,
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h2 style={{ fontSize: 14, margin: 0, color: "var(--cyan)" }}>STM32 外设后端与时序</h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refreshStatus()}>
          刷新状态
        </button>
      </div>

      {message && (
        <div
          style={{
            fontSize: 11,
            padding: "6px 8px",
            borderRadius: 5,
            background: "rgba(56, 189, 248, 0.1)",
            border: "1px solid rgba(56, 189, 248, 0.3)",
            color: "var(--text-primary)",
          }}
        >
          {message}
        </div>
      )}

      {/* 1. Cycle-accurate timing */}
      <section style={cardStyle}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>外设周期级时序</span>
          <button
            type="button"
            className={accurateTiming ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost"}
            onClick={handleToggleTiming}
          >
            {accurateTiming ? "已开启" : "已关闭"}
          </button>
        </div>
        <div style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.5 }}>
          开启后按波特率/分频模拟 USART、SPI、I2C 收发延时与 ADC 采样周期（默认关闭以保持即时收发兼容）。
        </div>
      </section>

      {/* 2. ETH Virtual LAN */}
      <section style={cardStyle}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>ETH 虚拟局域网 (ARP/ICMP/DHCP)</span>
          <button
            type="button"
            className={pluginMap.eth ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost"}
            disabled={!caps.hasEth || busy}
            onClick={() => void handleToggleEth()}
          >
            {!caps.hasEth ? "当前型号无 ETH" : pluginMap.eth ? "关闭 LAN" : "启用虚拟 LAN"}
          </button>
        </div>
        <div style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
          {caps.hasEth
            ? pluginMap.eth
              ? `GW 192.168.1.1 · DHCP 192.168.1.100 · ${pluginMap.eth.detail || "ready"}`
              : "未挂载（启用后支持 lwIP/smoltcp 自动 ARP、Ping、DHCP）"
            : "仅 STM32F407 / STM32H743 具备 ETH MAC"}
        </div>
      </section>

      {/* 3. SDIO / SDMMC Block Storage */}
      <section style={cardStyle}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>SDIO / SDMMC 虚拟 SDHC 卡</span>
          <span style={{ fontSize: 10, color: "var(--text-muted)" }}>
            {caps.hasSdio ? (pluginMap.sdio ? pluginMap.sdio.detail || "已挂载" : "内置默认卡") : "无 SDIO"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-sm" disabled={!caps.hasSdio || busy} onClick={() => void handleMountBlankSd()}>
            挂载空白 1MB
          </button>
          <input
            ref={sdInputRef}
            type="file"
            accept=".img,.bin"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              void handleImportSd(f);
            }}
          />
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!caps.hasSdio || busy}
            onClick={() => sdInputRef.current?.click()}
          >
            导入 .img
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!caps.hasSdio || busy}
            onClick={() => void handleExportSd()}
          >
            导出 .img
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!caps.hasSdio || !pluginMap.sdio || busy}
            onClick={() => void handleDetachSd()}
          >
            卸载
          </button>
        </div>
      </section>

      {/* 4. USB Virtual Host */}
      <section style={cardStyle}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>USB 虚拟主机 (枚举 / 类协议)</span>
          <span style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
            {caps.hasUsb ? pluginMap.usb?.detail || "off" : "无 USB"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(["off", "cdc", "hid", "msc"] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={usbMode === m ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost"}
              disabled={!caps.hasUsb || busy}
              onClick={() => void handleUsbMode(m)}
            >
              {m === "off" ? "关闭" : m.toUpperCase()}
            </button>
          ))}
        </div>
        {caps.hasUsb && usbMode !== "off" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                type="text"
                value={usbTxText}
                placeholder={usbMode === "msc" ? "留空或 INQUIRY" : "输入发送给设备的文本"}
                onInput={(e) => setUsbTxText(e.currentTarget.value)}
                style={{
                  flex: 1,
                  padding: "4px 6px",
                  borderRadius: 4,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-panel)",
                  color: "var(--text-primary)",
                  fontSize: 12,
                }}
              />
              <button type="button" className="btn btn-sm" onClick={handleUsbSend}>
                发送
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void handleUsbPullRx()}>
                拉取 RX
              </button>
            </div>
            {usbRxLog && (
              <pre
                style={{
                  margin: 0,
                  padding: 6,
                  borderRadius: 4,
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: 11,
                  maxHeight: 90,
                  overflowY: "auto",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-all",
                }}
              >
                {usbRxLog}
              </pre>
            )}
          </div>
        )}
      </section>

      {/* 5. DCMI Camera & SCCB */}
      <section style={cardStyle}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>DCMI 数字摄像头 &amp; SCCB</span>
          <span style={{ fontSize: 10, color: "var(--text-muted)" }}>
            {caps.hasDcmi ? pluginMap.dcmi?.detail || previewInfo : "无 DCMI"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <select
            value={camResIdx}
            disabled={!caps.hasDcmi}
            onChange={(e) => setCamResIdx(Number(e.currentTarget.value))}
            style={{
              padding: "4px 6px",
              borderRadius: 4,
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-panel)",
              color: "var(--text-primary)",
              fontSize: 11,
            }}
          >
            {CAM_RESOLUTIONS.map((r, i) => (
              <option key={r.label} value={i}>
                {r.label}
              </option>
            ))}
          </select>
          <select
            value={camSensor}
            disabled={!caps.hasDcmi}
            onChange={(e) => setCamSensor(e.currentTarget.value as "none" | "ov2640" | "ov7670")}
            style={{
              padding: "4px 6px",
              borderRadius: 4,
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-panel)",
              color: "var(--text-primary)",
              fontSize: 11,
            }}
          >
            <option value="ov2640">OV2640 (0x30)</option>
            <option value="ov7670">OV7670 (0x21)</option>
            <option value="none">无 SCCB 从机</option>
          </select>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-sm" disabled={!caps.hasDcmi || busy} onClick={() => void handleMountColorBars()}>
            挂载彩条源
          </button>
          <input
            ref={ppmInputRef}
            type="file"
            accept=".ppm"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              void handleImportPpm(f);
            }}
          />
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!caps.hasDcmi || busy}
            onClick={() => ppmInputRef.current?.click()}
          >
            导入 PPM
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!caps.hasDcmi || busy}
            onClick={() => void handleCapture()}
          >
            触发抓拍
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!caps.hasDcmi || busy}
            onClick={() => void handleDetachCamera()}
          >
            卸载
          </button>
        </div>
        {caps.hasDcmi && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <canvas
              ref={canvasRef}
              width={64}
              height={48}
              style={{
                width: "100%",
                maxWidth: 256,
                aspectRatio: "4 / 3",
                borderRadius: 4,
                border: "1px solid var(--border-subtle)",
                background: "#020617",
                imageRendering: "pixelated",
              }}
            />
            <span style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
              {previewInfo}
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
