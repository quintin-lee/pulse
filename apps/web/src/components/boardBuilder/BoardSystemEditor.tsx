import type { BoardBusConfig, BoardConfig, BoardNetworkConfig, PinName } from "../../board/schema";
import DarkSelect from "../DarkSelect";
import { FieldRow, inputStyle } from "./shared";

export function BoardSystemEditor({
  draft,
  pinsList,
  onChange,
}: {
  draft: BoardConfig;
  pinsList: readonly PinName[];
  onChange: (updater: (prev: BoardConfig) => BoardConfig) => void;
}) {
  const buses = draft.buses ?? [];
  const net = draft.network ?? {};
  const forwards = net.portForwards ?? [];
  const pinOpts = [{ value: "", label: "（未指定）" }, ...pinsList.map((p) => ({ value: p, label: p }))];

  const updateBuses = (nextBuses: BoardBusConfig[]) => {
    onChange((prev) => ({
      ...prev,
      version: nextBuses.length > 0 || prev.network ? "2.0" : prev.version,
      buses: nextBuses.length > 0 ? nextBuses : undefined,
    }));
  };

  const updateNet = (patch: Partial<BoardNetworkConfig>) => {
    onChange((prev) => {
      const merged: BoardNetworkConfig = { ...(prev.network ?? {}), ...patch };
      const empty =
        !merged.defaultSsid &&
        !merged.defaultPassword &&
        merged.allowInternet === undefined &&
        (!merged.portForwards || merged.portForwards.length === 0);
      return {
        ...prev,
        version: empty && !(prev.buses && prev.buses.length > 0) ? prev.version : "2.0",
        network: empty ? undefined : merged,
      };
    });
  };

  const busPinFields = (kind: BoardBusConfig["kind"]): Array<keyof BoardBusConfig> => {
    if (kind === "i2c") return ["scl", "sda"];
    if (kind === "spi") return ["sck", "mosi", "miso", "cs"];
    return ["tx", "rx"];
  };

  return (
    <div style={{ flex: 1, minHeight: 0, padding: 12, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
      {/* 总线配置 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--cyan)" }}>总线定义 (I2C/SPI/UART)</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => updateBuses([...buses, { id: `i2c${buses.length}`, kind: "i2c" }])}
          >
            + 添加
          </button>
        </div>
        {buses.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>未配置板级总线（可选，配置后自动升级为 v2.0）</div>
        ) : (
          buses.map((bus, i) => (
            <div
              key={i}
              style={{
                padding: 8,
                borderRadius: 6,
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-inset)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  value={bus.id}
                  onInput={(e) => {
                    const next = [...buses];
                    next[i] = { ...bus, id: e.currentTarget.value };
                    updateBuses(next);
                  }}
                  style={inputStyle("100%")}
                />
                <div style={{ width: 82, flexShrink: 0 }}>
                  <DarkSelect
                    width="100%"
                    value={bus.kind}
                    onChange={(kind) => {
                      const next = [...buses];
                      next[i] = { id: bus.id, kind: kind as BoardBusConfig["kind"] };
                      updateBuses(next);
                    }}
                    options={[
                      { value: "i2c", label: "I2C" },
                      { value: "spi", label: "SPI" },
                      { value: "uart", label: "UART" },
                    ]}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => updateBuses(buses.filter((_, idx) => idx !== i))}
                >
                  删
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                {busPinFields(bus.kind).map((field) => (
                  <FieldRow key={field} label={field.toUpperCase()}>
                    <DarkSelect
                      width="100%"
                      value={(bus[field] as string | undefined) ?? ""}
                      onChange={(v) => {
                        const next = [...buses];
                        next[i] = { ...bus, [field]: v ? (v as PinName) : undefined };
                        updateBuses(next);
                      }}
                      options={pinOpts}
                    />
                  </FieldRow>
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      {/* 网络配置 */}
      <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--cyan)" }}>默认网络 / Wi-Fi (QEMU)</span>
        <FieldRow label="默认 SSID">
          <input
            value={net.defaultSsid ?? ""}
            placeholder="如 PulseAP"
            onInput={(e) => updateNet({ defaultSsid: e.currentTarget.value || undefined })}
            style={inputStyle("100%")}
          />
        </FieldRow>
        <FieldRow label="默认密码 (仅写入板卡配置)">
          <input
            value={net.defaultPassword ?? ""}
            placeholder="留空为开放网络"
            onInput={(e) => updateNet({ defaultPassword: e.currentTarget.value || undefined })}
            style={inputStyle("100%")}
          />
        </FieldRow>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={net.allowInternet ?? false}
            onChange={(e) => updateNet({ allowInternet: e.currentTarget.checked })}
          />
          <span>默认允许外网访问</span>
        </label>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 4 }}>
          <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>端口转发规则</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() =>
              updateNet({
                portForwards: [...forwards, { protocol: "tcp", hostPort: 8080, guestPort: 80 }],
              })
            }
          >
            + 添加
          </button>
        </div>
        {forwards.map((pf, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <div style={{ width: 64 }}>
              <DarkSelect
                width="100%"
                value={pf.protocol}
                onChange={(protocol) => {
                  const next = [...forwards];
                  next[i] = { ...pf, protocol: protocol as "tcp" | "udp" };
                  updateNet({ portForwards: next });
                }}
                options={[
                  { value: "tcp", label: "TCP" },
                  { value: "udp", label: "UDP" },
                ]}
              />
            </div>
            <input
              type="number"
              min={1}
              max={65535}
              value={pf.hostPort}
              onInput={(e) => {
                const next = [...forwards];
                next[i] = { ...pf, hostPort: Math.max(1, Math.min(65535, Number(e.currentTarget.value) || 8080)) };
                updateNet({ portForwards: next });
              }}
              style={inputStyle(62)}
              title="宿主机端口"
            />
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>→</span>
            <input
              type="number"
              min={1}
              max={65535}
              value={pf.guestPort}
              onInput={(e) => {
                const next = [...forwards];
                next[i] = { ...pf, guestPort: Math.max(1, Math.min(65535, Number(e.currentTarget.value) || 80)) };
                updateNet({ portForwards: next });
              }}
              style={inputStyle(62)}
              title="板卡端口"
            />
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => updateNet({ portForwards: forwards.filter((_, idx) => idx !== i) })}
            >
              删
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
