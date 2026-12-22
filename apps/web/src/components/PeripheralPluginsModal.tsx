import { useEffect, useRef, useState } from "preact/hooks";
import type { SimulatorBackend } from "../backend";
import { useDialogFocusTrap } from "../hooks/useDialogFocusTrap";
import {
  loadPeripheralPluginFromJsSource,
  loadPeripheralPluginFromJson,
  SAMPLE_PLUGIN_TEMPLATES,
  subscribePeripheralPlugins,
  listPeripheralPlugins,
  unregisterPeripheralPlugin,
  type RegisteredPeripheralPlugin,
} from "../board/pluginSystem";

interface Props {
  open: boolean;
  onClose: () => void;
  backend: SimulatorBackend | null;
  onNotify?: (kind: "success" | "error" | "info", msg: string) => void;
}

export default function PeripheralPluginsModal({ open, onClose, backend, onNotify }: Props) {
  const [plugins, setPlugins] = useState<RegisteredPeripheralPlugin[]>(() => listPeripheralPlugins());
  const [sourceText, setSourceText] = useState("");
  const [mode, setMode] = useState<"json" | "js">("json");
  const [nativePath, setNativePath] = useState("");
  const [nativeSpec, setNativeSpec] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(open, dialogRef, onClose);

  useEffect(() => {
    if (!open) return;
    setPlugins(listPeripheralPlugins());
    return subscribePeripheralPlugins(() => setPlugins(listPeripheralPlugins()));
  }, [open]);

  if (!open) return null;

  const syncCoreIfNeeded = async (entry: RegisteredPeripheralPlugin) => {
    if (entry.corePlugin && backend?.loadDeclarativePlugin) {
      await backend.loadDeclarativePlugin(JSON.stringify(entry.corePlugin));
    }
  };

  const handleInstallSample = async (manifest: object) => {
    setError(null);
    try {
      const entry = loadPeripheralPluginFromJson(JSON.stringify(manifest, null, 2));
      await syncCoreIfNeeded(entry);
      onNotify?.("success", `已加载插件：${entry.descriptor.label} (${entry.type})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLoadFromText = async () => {
    setError(null);
    const trimmed = sourceText.trim();
    if (!trimmed) {
      setError("请先粘贴 JSON 清单或 ESM JS 源码");
      return;
    }
    setBusy(true);
    try {
      const entry =
        mode === "json"
          ? loadPeripheralPluginFromJson(trimmed)
          : await loadPeripheralPluginFromJsSource(trimmed, "inline-plugin.mjs");
      await syncCoreIfNeeded(entry);
      setSourceText("");
      onNotify?.("success", `已加载插件：${entry.descriptor.label} (${entry.type})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const text = await file.text();
      const lower = file.name.toLowerCase();
      const entry =
        lower.endsWith(".js") || lower.endsWith(".mjs")
          ? await loadPeripheralPluginFromJsSource(text, file.name)
          : loadPeripheralPluginFromJson(text, file.name);
      await syncCoreIfNeeded(entry);
      onNotify?.("success", `已从文件加载插件：${entry.descriptor.label} (${entry.type})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadNative = async () => {
    if (!backend?.loadNativePlugin) return;
    setError(null);
    const path = nativePath.trim();
    if (!path) {
      setError("请输入原生动态库路径（.so / .dylib / .dll）");
      return;
    }
    setBusy(true);
    try {
      const summary = await backend.loadNativePlugin(path, nativeSpec.trim());
      onNotify?.("success", `已加载原生外设动态库：${summary}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExportJson = (entry: RegisteredPeripheralPlugin) => {
    if (!entry.rawJson) return;
    const blob = new Blob([entry.rawJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${entry.plugin.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1300,
        background: "rgba(2, 6, 23, 0.72)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="外设插件管理"
        tabIndex={-1}
        style={{
          width: "min(760px, 96vw)",
          maxHeight: "88vh",
          background: "var(--bg-panel)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 10,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          color: "var(--text-primary)",
        }}
      >
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 700 }}>外设插件管理（运行时加载）</div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
              无需重新编译核心：支持声明式 JSON、ESM JS 渲染模块与桌面端原生 C-ABI 动态库
            </div>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
          {error && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 6,
                background: "rgba(239,68,68,0.14)",
                border: "1px solid rgba(239,68,68,0.45)",
                color: "#fca5a5",
                fontSize: 12,
              }}
            >
              {error}
            </div>
          )}

          {/* 示例一键安装 */}
          <section>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>一键体验示例插件</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
              {SAMPLE_PLUGIN_TEMPLATES.map((tpl) => {
                const installed = plugins.some((p) => p.type === `plugin:${tpl.key}`);
                return (
                  <div
                    key={tpl.key}
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      border: "1px solid var(--border-subtle)",
                      background: "var(--bg-app)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>{tpl.label}</span>
                      <span style={{ fontSize: 12, color: tpl.manifest.color }}>{tpl.manifest.shortTag}</span>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.4 }}>{tpl.desc}</div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleInstallSample(tpl.manifest)}
                    >
                      {installed ? "重新加载" : "安装到组件库"}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 已加载插件列表 */}
          <section>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>
              已注册外设插件 ({plugins.length})
            </div>
            {plugins.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)", padding: 8 }}>
                尚未加载任何自定义外设插件。可在上方一键体验或导入 `.json` / `.js` / `.mjs`。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {plugins.map((entry) => (
                  <div
                    key={entry.type}
                    style={{
                      padding: "8px 10px",
                      borderRadius: 6,
                      border: "1px solid var(--border-subtle)",
                      background: "var(--bg-app)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>
                        {entry.descriptor.label}{" "}
                        <span style={{ fontSize: 12, color: "var(--cyan)", fontWeight: 400 }}>
                          {entry.type}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        类型：{entry.source === "json" ? "声明式 JSON" : "ESM JS 模块"}
                        {entry.corePlugin ? ` · 含核心 ${entry.corePlugin.kind.toUpperCase()} 桥接` : ""}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      {entry.rawJson && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => handleExportJson(entry)}
                        >
                          导出 JSON
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ color: "#f87171" }}
                        onClick={() => {
                          unregisterPeripheralPlugin(entry.type);
                          onNotify?.("info", `已卸载插件 ${entry.type}`);
                        }}
                      >
                        卸载
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 导入文件或源码 */}
          <section>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>加载 JSON / ESM 插件</span>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <label className="btn btn-ghost btn-sm" style={{ cursor: "pointer" }}>
                  选择文件…
                  <input
                    type="file"
                    accept=".json,.js,.mjs"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.currentTarget.files?.[0];
                      void handleFileChange(f);
                      e.currentTarget.value = "";
                    }}
                  />
                </label>
                <button
                  type="button"
                  className={mode === "json" ? "btn btn-sm" : "btn btn-ghost btn-sm"}
                  onClick={() => setMode("json")}
                >
                  JSON
                </button>
                <button
                  type="button"
                  className={mode === "js" ? "btn btn-sm" : "btn btn-ghost btn-sm"}
                  onClick={() => setMode("js")}
                >
                  ESM JS
                </button>
              </div>
            </div>
            <textarea
              value={sourceText}
              onInput={(e) => setSourceText(e.currentTarget.value)}
              placeholder={
                mode === "json"
                  ? '{"apiVersion":1,"id":"my-led","name":"自定义指示灯","shortTag":"MYL","category":"display","color":"#38bdf8","size":{"w":160,"h":64},"pins":[{"key":"in","label":"IN","kind":"pin","default51":"P1.0","defaultArm":"PA1","defaultEsp":"GPIO2"}],"widget":{"kind":"indicator","pinKey":"in"}}'
                  : 'export default { apiVersion: 1, id: "my-dev", name: "自定义模块", shortTag: "MOD", category: "display", color: "#a855f7", size: { w: 160, h: 64 }, pins: [], createDevice(cfg) { return { id: cfg.id, update() {}, reset() {}, render(ctx) { ctx.fillStyle = "#a855f7"; ctx.fillRect(cfg.x, cfg.y, 160, 64); } }; } };'
              }
              rows={5}
              style={{
                width: "100%",
                padding: 8,
                borderRadius: 6,
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-app)",
                color: "var(--text-primary)",
                fontFamily: "ui-monospace, monospace",
                fontSize: 12,
                resize: "vertical",
              }}
            />
            <div style={{ marginTop: 8, display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleLoadFromText()}
              >
                {busy ? "加载中…" : "解析并加载"}
              </button>
            </div>
          </section>

          {/* 桌面端原生 C-ABI 动态库 */}
          {backend?.loadNativePlugin && (
            <section>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>
                桌面端原生 C-ABI 动态库（.so / .dylib / .dll）
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr auto", gap: 6 }}>
                <input
                  value={nativePath}
                  onInput={(e) => setNativePath(e.currentTarget.value)}
                  placeholder="/path/to/libsample_i2c_sensor.so"
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-app)",
                    color: "var(--text-primary)",
                    fontSize: 12,
                  }}
                />
                <input
                  value={nativeSpec}
                  onInput={(e) => setNativeSpec(e.currentTarget.value)}
                  placeholder="可选参数 addr=0x68"
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-app)",
                    color: "var(--text-primary)",
                    fontSize: 12,
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void handleLoadNative()}
                >
                  动态加载
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
