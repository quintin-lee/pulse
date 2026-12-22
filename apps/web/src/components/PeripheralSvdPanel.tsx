import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  CpuSnapshot,
  DebugBackend,
  McuProfileInfo,
  SimEngineBackend,
} from "../backend/index";
import { parseCmsisSvdXml } from "../backend/svd/svdXmlParser";
import {
  clearCustomSvdGroups,
  decodeBitField,
  formatFieldValue,
  getCustomSvdSourceName,
  loadPeripheralGroupsForProfile,
  setCustomSvdGroups,
  subscribeCustomSvd,
  type SvdPeripheralGroup,
} from "../backend/svdCatalog";

interface Props {
  backend: DebugBackend & Pick<SimEngineBackend, "fetchSnapshot">;
  snapshot: CpuSnapshot | null;
  running: boolean;
  mcuProfile?: McuProfileInfo | null;
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
}

const hex8 = (v: number) => `0x${(v >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;

export default function PeripheralSvdPanel({
  backend,
  snapshot,
  running,
  mcuProfile,
  onSnapshotRefresh,
}: Props) {
  const [groups, setGroups] = useState<readonly SvdPeripheralGroup[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [regValues, setRegValues] = useState<Record<number, number>>({});
  const [loading, setLoading] = useState(false);
  const [editingAddr, setEditingAddr] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [customSource, setCustomSource] = useState<string | null>(() => getCustomSvdSourceName());
  const [svdError, setSvdError] = useState<string | null>(null);
  const svdInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const reload = () => {
      setCustomSource(getCustomSvdSourceName());
      void loadPeripheralGroupsForProfile(mcuProfile).then((next) => {
        if (!cancelled) setGroups(next);
      });
    };
    reload();
    const unsub = subscribeCustomSvd(reload);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [mcuProfile]);

  const handleImportSvdFile = useCallback(async (file: File) => {
    try {
      const xml = await file.text();
      const parsed = parseCmsisSvdXml(xml);
      if (parsed.groups.length === 0) {
        setSvdError("SVD 文件中未解析到任何有效外设节点");
        return;
      }
      setSvdError(null);
      setCustomSvdGroups(parsed.groups, file.name);
      setSelectedId(parsed.groups[0].id);
    } catch (err) {
      setSvdError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === selectedId) ?? groups[0] ?? null,
    [groups, selectedId],
  );

  useEffect(() => {
    if (groups.length > 0 && !groups.some((g) => g.id === selectedId)) {
      setSelectedId(groups[0].id);
    }
  }, [groups, selectedId]);

  const refreshGroup = useCallback(async () => {
    if (!activeGroup) return;
    setLoading(true);
    try {
      const entries = await Promise.all(
        activeGroup.registers.map(async (reg) => {
          const bytes = await backend.readMemory(2, reg.addr, 4);
          if (bytes.length < 4) return [reg.addr, 0] as const;
          const v =
            (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
          return [reg.addr, v] as const;
        }),
      );
      const next: Record<number, number> = {};
      for (const [addr, v] of entries) next[addr] = v;
      setRegValues(next);
    } catch {
      // 忽略暂不支持 MMIO 读的后端（例如 QEMU 运行中）
    } finally {
      setLoading(false);
    }
  }, [activeGroup, backend]);

  const writeReg32 = useCallback(
    async (addr: number, value: number) => {
      const v = value >>> 0;
      await Promise.all(
        [0, 1, 2, 3].map((i) =>
          Promise.resolve(backend.writeRegisterOrMem(2, addr + i, (v >>> (i * 8)) & 0xff)),
        ),
      );
      await refreshGroup();
      try {
        const snap = await backend.fetchSnapshot();
        onSnapshotRefresh?.(snap);
      } catch {
        // ignore snapshot refresh error
      }
    },
    [backend, refreshGroup, onSnapshotRefresh],
  );

  const commitEdit = useCallback(() => {
    if (editingAddr === null) return;
    const addr = editingAddr;
    setEditingAddr(null);
    const cleaned = editText.trim().replace(/^0[xX]/, "");
    if (!/^[0-9a-fA-F]{1,8}$/.test(cleaned)) return;
    void writeReg32(addr, parseInt(cleaned, 16) >>> 0);
  }, [editingAddr, editText, writeReg32]);

  const totalCycles = snapshot ? Number(snapshot.totalCycles) : 0;

  // 切换外设、暂停时推进单步、或暂停态恢复时自动刷新（运行态不刷 60Hz 避免挤占 IPC）
  useEffect(() => {
    if (!activeGroup || running) return;
    void refreshGroup();
  }, [activeGroup, running, totalCycles, refreshGroup]);

  if (groups.length === 0 || !activeGroup) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span
          style={{
            fontSize: 12,
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: 1,
          }}
        >
          外设寄存器语义视图 (SVD){customSource ? ` · ${customSource}` : ""}
        </span>
        <div style={{ display: "flex", gap: 4 }}>
          <input
            ref={svdInputRef}
            type="file"
            accept=".svd,.xml"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void handleImportSvdFile(file);
            }}
          />
          <button
            type="button"
            onClick={() => svdInputRef.current?.click()}
            style={{
              padding: "2px 8px",
              fontSize: 12,
              borderRadius: 4,
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              color: "var(--text-secondary)",
              cursor: "pointer",
              fontFamily: "inherit",
            }}
            title="导入厂商官方 CMSIS-SVD (.svd) XML 文件"
          >
            导入 .svd
          </button>
          {customSource && (
            <button
              type="button"
              onClick={() => {
                setSvdError(null);
                clearCustomSvdGroups();
              }}
              style={{
                padding: "2px 8px",
                fontSize: 12,
                borderRadius: 4,
                border: "1px solid var(--border-strong)",
                background: "var(--bg-elevated)",
                color: "var(--text-primary)",
                cursor: "pointer",
                fontFamily: "inherit",
              }}
              title="恢复内置芯片 SVD 定义"
            >
              恢复内置
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshGroup()}
            disabled={loading}
            style={{
              padding: "2px 8px",
              fontSize: 12,
              borderRadius: 4,
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              color: "var(--text-secondary)",
              cursor: loading ? "wait" : "pointer",
              fontFamily: "inherit",
            }}
            title="无副作用读取当前外设寄存器状态"
          >
            {loading ? "读取中…" : "刷新"}
          </button>
        </div>
      </div>

      {svdError && (
        <div
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            background: "var(--tone-danger-bg)",
            border: "1px solid var(--tone-danger-border)",
            color: "var(--tone-danger-text)",
            fontSize: 12,
          }}
        >
          SVD 导入失败：{svdError}
        </div>
      )}

      {/* 外设选择器 */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {groups.map((g) => {
          const active = g.id === activeGroup.id;
          return (
            <button
              key={g.id}
              type="button"
              onClick={() => setSelectedId(g.id)}
              style={{
                padding: "2px 7px",
                fontSize: 12,
                borderRadius: 4,
                border: `1px solid ${active ? "var(--cyan)" : "var(--border-subtle)"}`,
                background: active ? "var(--tone-cyan-bg)" : "var(--bg-inset)",
                color: active ? "var(--tone-cyan-text)" : "var(--text-secondary)",
                fontWeight: active ? 600 : 400,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
              title={`${g.name} @ ${hex8(g.baseAddr)}`}
            >
              {g.name}
            </button>
          );
        })}
      </div>

      {/* 寄存器与位域拆解 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {activeGroup.registers.map((reg) => {
          const val = regValues[reg.addr] ?? 0;
          return (
            <div
              key={reg.addr}
              style={{
                background: "var(--bg-inset)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 6,
                padding: "6px 8px",
                fontSize: 12,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 4,
                }}
                title={reg.desc}
              >
                <span>
                  <strong style={{ color: "var(--text-primary)" }}>{reg.name}</strong>
                  <span style={{ color: "var(--text-muted)", marginLeft: 6 }}>@{hex8(reg.addr)}</span>
                </span>
                {editingAddr === reg.addr ? (
                  <input
                    autoFocus
                    value={editText}
                    onInput={(e) => setEditText(e.currentTarget.value)}
                    onBlur={commitEdit}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitEdit();
                      else if (e.key === "Escape") setEditingAddr(null);
                    }}
                    style={{
                      width: 86,
                      padding: "0 4px",
                      fontSize: 12,
                      fontFamily: "inherit",
                      background: "var(--bg-surface)",
                      color: "var(--cyan)",
                      border: "1px solid var(--cyan)",
                      borderRadius: 3,
                    }}
                  />
                ) : (
                  <span
                    onDblClick={() => {
                      if (running) return;
                      setEditingAddr(reg.addr);
                      setEditText((val >>> 0).toString(16).toUpperCase().padStart(8, "0"));
                    }}
                    title={running ? undefined : "暂停态双击编辑 32 位寄存器值 (HEX)"}
                    style={{
                      color: "var(--cyan)",
                      fontWeight: 600,
                      cursor: running ? "default" : "pointer",
                    }}
                  >
                    {hex8(val)}
                  </span>
                )}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {reg.fields.map((f) => {
                  const fv = decodeBitField(val, f.lsb, f.width);
                  const nonZero = fv !== 0;
                  const bitRange =
                    f.width === 1 ? `[${f.lsb}]` : `[${f.lsb + f.width - 1}:${f.lsb}]`;
                  const toggleable = f.width === 1 && !running;
                  return (
                    <span
                      key={`${reg.addr}-${f.name}-${f.lsb}`}
                      title={`${f.name} ${bitRange}: ${f.desc}${toggleable ? "（点击翻转）" : ""}`}
                      onClick={
                        toggleable
                          ? () => void writeReg32(reg.addr, (val ^ (1 << f.lsb)) >>> 0)
                          : undefined
                      }
                      style={{
                        padding: "1px 5px",
                        borderRadius: 3,
                        fontSize: 12,
                        background: nonZero ? "var(--tone-success-bg)" : "var(--bg-elevated)",
                        border: `1px solid ${nonZero ? "var(--tone-success-border)" : "var(--border-subtle)"}`,
                        color: nonZero ? "var(--tone-success-text)" : "var(--text-muted)",
                        cursor: toggleable ? "pointer" : "default",
                        userSelect: "none",
                      }}
                    >
                      {f.name}={formatFieldValue(fv, f.width)}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
