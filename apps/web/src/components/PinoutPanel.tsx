import { useMemo, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";
import { formatMemorySize, mcs51Features } from "../backend/mcu";
import { extractBoardPinMap, type PinAttachment } from "../board/pinMap";
import type { BoardConfig } from "../board/schema";
import { IconChip } from "./Icons";
import { formatClockMHz } from "./TopToolbar";

const PORT_SFR_ADDR = [0x80, 0x90, 0xa0, 0xb0] as const;

interface DipPinDef {
  pinNum: number;
  name: string;
  alt?: string;
  port?: number;
  bit?: number;
  kind: "gpio" | "power" | "ctrl";
}

function buildDip40Layout(profile: McuProfileInfo | null): {
  left: DipPinDef[];
  right: DipPinDef[];
} {
  const hasTimer2 = mcs51Features(profile)?.hasTimer2 ?? true;
  const isStc12 = profile?.id === "stc12c5a60s2";

  const p1Alts = (b: number): string | undefined => {
    if (b === 0) return hasTimer2 ? (isStc12 ? "T2/ADC0" : "T2") : undefined;
    if (b === 1) return hasTimer2 ? (isStc12 ? "T2EX/ADC1" : "T2EX") : undefined;
    if (isStc12 && b === 2) return "ECI/ADC2";
    if (isStc12 && b === 3) return "CCP0/ADC3";
    return isStc12 ? `ADC${b}` : undefined;
  };

  const left: DipPinDef[] = [
    ...Array.from({ length: 8 }, (_, b) => ({
      pinNum: b + 1,
      name: `P1.${b}`,
      alt: p1Alts(b),
      port: 1,
      bit: b,
      kind: "gpio" as const,
    })),
    { pinNum: 9, name: "RST", alt: "高电平复位", kind: "ctrl" },
    { pinNum: 10, name: "P3.0", alt: "RXD", port: 3, bit: 0, kind: "gpio" },
    { pinNum: 11, name: "P3.1", alt: "TXD", port: 3, bit: 1, kind: "gpio" },
    { pinNum: 12, name: "P3.2", alt: "INT0", port: 3, bit: 2, kind: "gpio" },
    { pinNum: 13, name: "P3.3", alt: "INT1", port: 3, bit: 3, kind: "gpio" },
    { pinNum: 14, name: "P3.4", alt: "T0", port: 3, bit: 4, kind: "gpio" },
    { pinNum: 15, name: "P3.5", alt: "T1", port: 3, bit: 5, kind: "gpio" },
    { pinNum: 16, name: "P3.6", alt: "WR", port: 3, bit: 6, kind: "gpio" },
    { pinNum: 17, name: "P3.7", alt: "RD", port: 3, bit: 7, kind: "gpio" },
    { pinNum: 18, name: "XTAL2", alt: "晶振输出", kind: "ctrl" },
    { pinNum: 19, name: "XTAL1", alt: "晶振输入", kind: "ctrl" },
    { pinNum: 20, name: "GND", alt: "地 0V", kind: "power" },
  ];

  const right: DipPinDef[] = [
    { pinNum: 40, name: "VCC", alt: "电源 +5V", kind: "power" },
    ...Array.from({ length: 8 }, (_, b) => ({
      pinNum: 39 - b,
      name: `P0.${b}`,
      alt: `AD${b}`,
      port: 0,
      bit: b,
      kind: "gpio" as const,
    })),
    { pinNum: 31, name: "EA/VPP", alt: "片内ROM允许", kind: "ctrl" },
    { pinNum: 30, name: "ALE", alt: "地址锁存", kind: "ctrl" },
    { pinNum: 29, name: "PSEN", alt: "外ROM选通", kind: "ctrl" },
    ...Array.from({ length: 8 }, (_, idx) => {
      const b = 7 - idx;
      return {
        pinNum: 28 - idx,
        name: `P2.${b}`,
        alt: `A${8 + b}`,
        port: 2,
        bit: b,
        kind: "gpio" as const,
      };
    }),
  ];

  return { left, right };
}

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot | null;
  running: boolean;
  mcuProfile: McuProfileInfo | null;
  boardConfig: BoardConfig | null;
  clockHz: number;
  onOpenMcuPicker: () => void;
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
}

interface MultiArchPinDef {
  pinId: number;
  name: string;
  bankLabel: string;
}

function buildMultiArchPins(profile: McuProfileInfo): {
  packageLabel: string;
  pins: MultiArchPinDef[];
  banks: string[];
} {
  if (profile.arch === "arm-cm") {
    const portCount = Math.max(1, Math.min(9, profile.portCount || Math.ceil((profile.pinCount || 48) / 16)));
    const banks: string[] = [];
    const pins: MultiArchPinDef[] = [];
    for (let b = 0; b < portCount; b++) {
      const bankName = `P${String.fromCharCode(65 + b)}`;
      banks.push(bankName);
      for (let bit = 0; bit < 16; bit++) {
        pins.push({
          pinId: b * 16 + bit,
          name: `${bankName}${bit}`,
          bankLabel: bankName,
        });
      }
    }
    const pkg = profile.family === "STM32F4" ? "LQFP-144" : `LQFP-${profile.pinCount || 48}`;
    return { packageLabel: pkg, pins, banks };
  }
  const totalPins = Math.max(1, profile.pinCount || (profile.arch === "riscv32" ? 22 : 40));
  const banks: string[] = [];
  const pins: MultiArchPinDef[] = [];
  for (let i = 0; i < totalPins; i++) {
    const groupStart = Math.floor(i / 16) * 16;
    const bankLabel = `GPIO${groupStart}–${Math.min(totalPins - 1, groupStart + 15)}`;
    if (!banks.includes(bankLabel)) banks.push(bankLabel);
    pins.push({
      pinId: i,
      name: `GPIO${i}`,
      bankLabel,
    });
  }
  const pkg = profile.arch === "riscv32" ? `QFN-${totalPins}` : `${totalPins}-Pin`;
  return { packageLabel: pkg, pins, banks };
}

export default function PinoutPanel({
  backend,
  snapshot,
  running,
  mcuProfile,
  boardConfig,
  clockHz,
  onOpenMcuPicker,
  onSnapshotRefresh,
}: Props) {
  const [selectedPinNum, setSelectedPinNum] = useState<number>(1);
  const [hoveredDeviceId, setHoveredDeviceId] = useState<string | null>(null);
  const [lockedDeviceId, setLockedDeviceId] = useState<string | null>(null);
  const [multiFilter, setMultiFilter] = useState<string>("wired");
  const [selectedMultiPinName, setSelectedMultiPinName] = useState<string>("");

  const isMultiArch = Boolean(mcuProfile && mcuProfile.arch !== "mcs51");
  const pinMap = useMemo(() => extractBoardPinMap(boardConfig), [boardConfig]);
  const layout = useMemo(() => buildDip40Layout(mcuProfile), [mcuProfile]);
  const allPins = useMemo(() => [...layout.left, ...layout.right], [layout]);
  const multiLayout = useMemo(
    () => (mcuProfile && mcuProfile.arch !== "mcs51" ? buildMultiArchPins(mcuProfile) : null),
    [mcuProfile],
  );

  const activeDeviceId = hoveredDeviceId ?? lockedDeviceId;
  const highlightedPins = useMemo(() => {
    if (!activeDeviceId) return new Set<string>();
    const found = pinMap.devices.find((d) => d.deviceId === activeDeviceId);
    return new Set(found?.pins ?? []);
  }, [activeDeviceId, pinMap]);

  const selectedPin = allPins.find((p) => p.pinNum === selectedPinNum) ?? layout.left[0];
  const selectedAttachments: PinAttachment[] =
    selectedPin.port !== undefined ? pinMap.byPin.get(selectedPin.name) ?? [] : [];

  const getPinState = (p: DipPinDef) => {
    if (!snapshot || p.port === undefined || p.bit === undefined) return null;
    const pinLevel = (snapshot.pins[p.port] >> p.bit) & 1;
    const latchLevel = (snapshot.latches[p.port] >> p.bit) & 1;
    return {
      pinLevel,
      latchLevel,
      diff: pinLevel !== latchLevel,
    };
  };

  const getMultiPinState = (pinId: number) => {
    const gpio = snapshot?.gpio;
    if (!gpio) return null;
    const byteIdx = pinId >> 3;
    const bit = pinId & 7;
    if (byteIdx >= gpio.levels.length) return null;
    const level = (gpio.levels[byteIdx] >> bit) & 1;
    const dir = (gpio.dirs[byteIdx] >> bit) & 1;
    return { level, isOut: dir !== 0 };
  };

  const injectMultiPin = (pinId: number, level: 0 | 1 | 2) => {
    if (running || !backend.setPinInput) return;
    backend.setPinInput(pinId, level, 0);
    void backend
      .fetchSnapshot()
      .then((snap) => onSnapshotRefresh?.(snap))
      .catch(() => {});
  };

  const toggleLatchBit = (port: number, bit: number) => {
    if (running || !snapshot) return;
    const curLatch = snapshot.latches[port];
    const nextVal = (curLatch ^ (1 << bit)) & 0xff;
    backend.writeRegisterOrMem(1, PORT_SFR_ADDR[port], nextVal);
    void backend
      .fetchSnapshot()
      .then((snap) => onSnapshotRefresh?.(snap))
      .catch(() => {});
  };

  const selectedState = getPinState(selectedPin);

  const visibleMultiPins = useMemo(() => {
    if (!multiLayout) return [];
    if (multiFilter === "all") return multiLayout.pins;
    if (multiFilter === "wired") {
      const wired = multiLayout.pins.filter((p) => pinMap.byPin.has(p.name));
      return wired.length > 0 ? wired : multiLayout.pins.slice(0, 32);
    }
    return multiLayout.pins.filter((p) => p.bankLabel === multiFilter);
  }, [multiLayout, multiFilter, pinMap]);

  const activeMultiPin = useMemo(() => {
    if (!multiLayout || multiLayout.pins.length === 0) return null;
    return (
      multiLayout.pins.find((p) => p.name === selectedMultiPinName) ??
      visibleMultiPins[0] ??
      multiLayout.pins[0]
    );
  }, [multiLayout, selectedMultiPinName, visibleMultiPins]);

  const multiAttachments: PinAttachment[] = activeMultiPin
    ? pinMap.byPin.get(activeMultiPin.name) ?? []
    : [];
  const multiSelectedState = activeMultiPin ? getMultiPinState(activeMultiPin.pinId) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* MCU Header Card */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "8px 10px",
          borderRadius: 6,
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <IconChip size={14} />
            <strong style={{ fontSize: 13 }}>{mcuProfile?.name ?? "8051 MCU"}</strong>
            <span
              style={{
                fontSize: 10,
                padding: "1px 5px",
                borderRadius: 4,
                background: "var(--bg-elevated)",
                color: "var(--cyan)",
              }}
            >
              {multiLayout ? multiLayout.packageLabel : "DIP-40"}
            </span>
          </div>
          <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 2 }}>
            {mcuProfile
              ? `${mcuProfile.vendor} · ${formatMemorySize(mcuProfile.romSize)} ${isMultiArch ? "Flash" : "ROM"} · ${formatClockMHz(clockHz)}${mcuProfile.arch === "mcs51" ? ` ${mcuProfile.clockMode}` : ""}`
              : formatClockMHz(clockHz)}
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenMcuPicker}>
          更换芯片
        </button>
      </div>

      {/* Board Peripheral Wiring Legend */}
      {pinMap.devices.length > 0 && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 6,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
            当前板卡外设连线（悬停或点击高亮对应引脚）
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
            {pinMap.devices.map((dev) => {
              const active = activeDeviceId === dev.deviceId;
              return (
                <button
                  key={dev.deviceId}
                  type="button"
                  onMouseEnter={() => setHoveredDeviceId(dev.deviceId)}
                  onMouseLeave={() => setHoveredDeviceId(null)}
                  onClick={() =>
                    setLockedDeviceId((cur) => (cur === dev.deviceId ? null : dev.deviceId))
                  }
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "3px 7px",
                    borderRadius: 4,
                    fontSize: 11,
                    fontFamily: "inherit",
                    cursor: "pointer",
                    background: active ? "rgba(59,130,246,0.18)" : "var(--bg-elevated)",
                    border: `1px solid ${active ? dev.color : "var(--border-subtle)"}`,
                    color: active ? "#fff" : "var(--text-primary)",
                  }}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: "50%",
                      background: dev.color,
                    }}
                  />
                  <span>{dev.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {multiLayout ? (
        <>
          {/* Bank / Wiring Filter */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {[
              { id: "wired", label: "已接线" },
              { id: "all", label: `全部 (${multiLayout.pins.length})` },
              ...multiLayout.banks.map((b) => ({ id: b, label: b })),
            ].map((tab) => {
              const active = multiFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMultiFilter(tab.id)}
                  style={{
                    padding: "2px 7px",
                    borderRadius: 4,
                    fontSize: 11,
                    fontFamily: "var(--font-mono)",
                    cursor: "pointer",
                    border: `1px solid ${active ? "#38bdf8" : "var(--border-subtle)"}`,
                    background: active ? "rgba(56,189,248,0.16)" : "var(--bg-surface)",
                    color: active ? "#38bdf8" : "var(--text-secondary)",
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Multi-arch GPIO Grid */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
              gap: 4,
              maxHeight: 280,
              overflowY: "auto",
              padding: 6,
              borderRadius: 8,
              background: "var(--bg-inset)",
              border: "1px solid var(--border-strong)",
            }}
          >
            {visibleMultiPins.map((pin) => {
              const st = getMultiPinState(pin.pinId);
              const atts = pinMap.byPin.get(pin.name) ?? [];
              const firstTag = atts[0];
              const selected = activeMultiPin?.name === pin.name;
              const highlighted = highlightedPins.has(pin.name);
              return (
                <button
                  key={pin.name}
                  type="button"
                  onClick={() => setSelectedMultiPinName(pin.name)}
                  title={`${pin.name}${atts.length > 0 ? ` · ${atts.map((a) => `${a.shortTag}:${a.role}`).join(", ")}` : ""}`}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "stretch",
                    gap: 2,
                    padding: "4px 6px",
                    borderRadius: 4,
                    cursor: "pointer",
                    border: `1px solid ${
                      selected
                        ? "var(--accent)"
                        : highlighted && firstTag
                          ? firstTag.color
                          : highlighted
                            ? "var(--cyan)"
                            : "var(--border-subtle)"
                    }`,
                    background: selected
                      ? "rgba(59,130,246,0.2)"
                      : highlighted
                        ? "rgba(56,189,248,0.12)"
                        : "var(--bg-surface)",
                    color: "var(--text-primary)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11 }}>
                    <span style={{ fontWeight: 600 }}>{pin.name}</span>
                    {st && (
                      <span
                        style={{
                          fontSize: 10,
                          padding: "0 4px",
                          borderRadius: 3,
                          background: st.level ? "rgba(34,197,94,0.22)" : "rgba(100,116,139,0.22)",
                          color: st.level ? "#4ade80" : "#94a3b8",
                          borderBottom: `2px solid ${st.isOut ? "#38bdf8" : "#475569"}`,
                        }}
                      >
                        {st.level ? "H" : "L"}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      fontSize: 9,
                      color: firstTag ? firstTag.color : "var(--text-muted)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      textAlign: "left",
                    }}
                  >
                    {firstTag ? `${firstTag.shortTag}:${firstTag.role}` : st ? (st.isOut ? "OUT" : "IN") : "GPIO"}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Multi-arch Pin Inspector */}
          {activeMultiPin && (
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 6,
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                fontSize: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 11,
                      padding: "1px 5px",
                      borderRadius: 4,
                      background: "var(--bg-elevated)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    ID {activeMultiPin.pinId}
                  </span>
                  <strong style={{ color: "var(--cyan)", fontFamily: "var(--font-mono)" }}>
                    {activeMultiPin.name}
                  </strong>
                  <span style={{ color: "var(--text-muted)", fontSize: 11 }}>({activeMultiPin.bankLabel})</span>
                </div>

                {backend.setPinInput && (
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={running}
                      onClick={() => injectMultiPin(activeMultiPin.pinId, 0)}
                    >
                      拉低 0
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={running}
                      onClick={() => injectMultiPin(activeMultiPin.pinId, 1)}
                    >
                      拉高 1
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={running}
                      onClick={() => injectMultiPin(activeMultiPin.pinId, 2)}
                    >
                      浮空
                    </button>
                  </div>
                )}
              </div>

              {multiSelectedState && (
                <div style={{ display: "flex", gap: 12, fontFamily: "var(--font-mono)", fontSize: 11 }}>
                  <span>
                    实时电平:{" "}
                    <strong style={{ color: multiSelectedState.level ? "#4ade80" : "#f87171" }}>
                      {multiSelectedState.level ? "HIGH (1)" : "LOW (0)"}
                    </strong>
                  </span>
                  <span>
                    方向:{" "}
                    <strong style={{ color: multiSelectedState.isOut ? "#38bdf8" : "#94a3b8" }}>
                      {multiSelectedState.isOut ? "OUTPUT" : "INPUT"}
                    </strong>
                  </span>
                </div>
              )}

              {multiAttachments.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 2 }}>
                  {multiAttachments.map((att, i) => (
                    <span
                      key={`${att.deviceId}-${att.role}-${i}`}
                      style={{
                        fontSize: 11,
                        padding: "2px 6px",
                        borderRadius: 4,
                        background: "var(--bg-elevated)",
                        border: `1px solid ${att.color}`,
                        color: "var(--text-primary)",
                      }}
                    >
                      {att.deviceId} · {att.role}
                    </span>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>当前板卡未连接外设到此引脚</div>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          {/* DIP-40 Schematic */}
      <div
        style={{
          padding: 10,
          borderRadius: 8,
          background: "var(--bg-inset)",
          border: "1px solid var(--border-strong)",
          display: "grid",
          gridTemplateColumns: "1fr 68px 1fr",
          gap: 4,
          alignItems: "stretch",
        }}
      >
        {/* Left column: pins 1..20 */}
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {layout.left.map((pin) => (
            <DipPinRow
              key={pin.pinNum}
              side="left"
              pin={pin}
              state={getPinState(pin)}
              attachments={pin.port !== undefined ? pinMap.byPin.get(pin.name) ?? [] : []}
              selected={selectedPinNum === pin.pinNum}
              highlighted={highlightedPins.has(pin.name)}
              onSelect={() => setSelectedPinNum(pin.pinNum)}
            />
          ))}
        </div>

        {/* Center IC Package */}
        <div
          style={{
            background: "linear-gradient(180deg, #1a2230 0%, #11161f 100%)",
            border: "1px solid #334155",
            borderRadius: 6,
            position: "relative",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: 6,
            overflow: "hidden",
          }}
        >
          {/* IC Notch */}
          <div
            style={{
              position: "absolute",
              top: -7,
              width: 22,
              height: 14,
              borderRadius: "0 0 11px 11px",
              background: "var(--bg-inset)",
              border: "1px solid #334155",
            }}
          />
          <div
            style={{
              writingMode: "vertical-rl",
              textOrientation: "mixed",
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: 1.5,
              color: "#64748b",
              userSelect: "none",
            }}
          >
            {mcuProfile?.name ?? "PULSE"}
          </div>
        </div>

        {/* Right column: pins 40..21 */}
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {layout.right.map((pin) => (
            <DipPinRow
              key={pin.pinNum}
              side="right"
              pin={pin}
              state={getPinState(pin)}
              attachments={pin.port !== undefined ? pinMap.byPin.get(pin.name) ?? [] : []}
              selected={selectedPinNum === pin.pinNum}
              highlighted={highlightedPins.has(pin.name)}
              onSelect={() => setSelectedPinNum(pin.pinNum)}
            />
          ))}
        </div>
      </div>

      {/* Selected Pin Detail Inspector */}
      <div
        style={{
          padding: "10px 12px",
          borderRadius: 6,
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
          display: "flex",
          flexDirection: "column",
          gap: 6,
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                padding: "1px 5px",
                borderRadius: 4,
                background: "var(--bg-elevated)",
                color: "var(--text-secondary)",
              }}
            >
              Pin {selectedPin.pinNum}
            </span>
            <strong style={{ color: "var(--cyan)", fontFamily: "var(--font-mono)" }}>
              {selectedPin.name}
            </strong>
            {selectedPin.alt && (
              <span style={{ color: "var(--text-muted)", fontSize: 11 }}>({selectedPin.alt})</span>
            )}
          </div>

          {selectedPin.port !== undefined && selectedPin.bit !== undefined && selectedState && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={running}
              title={running ? "暂停后可手动翻转端口 Latch 位" : "切换此引脚端口锁存器状态"}
              onClick={() => toggleLatchBit(selectedPin.port!, selectedPin.bit!)}
            >
              翻转 Latch ({selectedState.latchLevel ? "1→0" : "0→1"})
            </button>
          )}
        </div>

        {selectedState ? (
          <div style={{ display: "flex", gap: 12, fontFamily: "var(--font-mono)", fontSize: 11 }}>
            <span>
              外部 Pin:{" "}
              <strong style={{ color: selectedState.pinLevel ? "#4ade80" : "#f87171" }}>
                {selectedState.pinLevel ? "HIGH (1)" : "LOW (0)"}
              </strong>
            </span>
            <span>
              锁存 Latch:{" "}
              <strong style={{ color: selectedState.latchLevel ? "#60a5fa" : "#94a3b8" }}>
                {selectedState.latchLevel}
              </strong>
            </span>
            {selectedState.diff && (
              <span style={{ color: "#fbbf24" }}>外部下拉强拉低</span>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
            功能引脚：{selectedPin.alt ?? selectedPin.kind}
          </div>
        )}

        {selectedAttachments.length > 0 ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 2 }}>
            {selectedAttachments.map((att, i) => (
              <span
                key={`${att.deviceId}-${att.role}-${i}`}
                style={{
                  fontSize: 11,
                  padding: "2px 6px",
                  borderRadius: 4,
                  background: "var(--bg-elevated)",
                  border: `1px solid ${att.color}`,
                  color: "var(--text-primary)",
                }}
              >
                {att.deviceId} · {att.role}
              </span>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>当前板卡未连接外设到此引脚</div>
        )}
      </div>
        </>
      )}
    </div>
  );
}

function DipPinRow({
  side,
  pin,
  state,
  attachments,
  selected,
  highlighted,
  onSelect,
}: {
  side: "left" | "right";
  pin: DipPinDef;
  state: { pinLevel: number; latchLevel: number; diff: boolean } | null;
  attachments: PinAttachment[];
  selected: boolean;
  highlighted: boolean;
  onSelect: () => void;
}) {
  const firstTag = attachments[0];
  const levelBg = !state
    ? "var(--bg-elevated)"
    : state.pinLevel
    ? "rgba(34, 197, 94, 0.2)"
    : "rgba(100, 116, 139, 0.2)";
  const levelColor = !state
    ? "var(--text-muted)"
    : state.pinLevel
    ? "#4ade80"
    : "#94a3b8";

  const content =
    side === "left" ? (
      <>
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: 10,
            color: firstTag ? firstTag.color : "var(--text-muted)",
            textAlign: "left",
          }}
        >
          {firstTag ? `${firstTag.shortTag}:${firstTag.role}` : pin.alt ?? ""}
        </span>
        {state && (
          <span
            title={state.diff ? `Pin=${state.pinLevel}, Latch=${state.latchLevel}` : undefined}
            style={{
              width: 15,
              height: 15,
              lineHeight: "15px",
              textAlign: "center",
              borderRadius: 3,
              fontSize: 10,
              fontWeight: 700,
              fontFamily: "var(--font-mono)",
              background: levelBg,
              color: levelColor,
              border: state.diff ? "1px solid #f59e0b" : "1px solid transparent",
              flexShrink: 0,
            }}
          >
            {state.pinLevel}
          </span>
        )}
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            fontWeight: 600,
            color: pin.kind === "power" ? "#f87171" : pin.kind === "ctrl" ? "#fbbf24" : "var(--text-primary)",
            width: pin.kind === "gpio" ? 32 : 42,
            textAlign: "right",
            flexShrink: 0,
          }}
        >
          {pin.name}
        </span>
        <span
          style={{
            width: 18,
            textAlign: "right",
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            color: "var(--text-muted)",
            flexShrink: 0,
          }}
        >
          {pin.pinNum}
        </span>
      </>
    ) : (
      <>
        <span
          style={{
            width: 18,
            textAlign: "left",
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            color: "var(--text-muted)",
            flexShrink: 0,
          }}
        >
          {pin.pinNum}
        </span>
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            fontWeight: 600,
            color: pin.kind === "power" ? "#f87171" : pin.kind === "ctrl" ? "#fbbf24" : "var(--text-primary)",
            width: pin.kind === "gpio" ? 32 : 42,
            textAlign: "left",
            flexShrink: 0,
          }}
        >
          {pin.name}
        </span>
        {state && (
          <span
            title={state.diff ? `Pin=${state.pinLevel}, Latch=${state.latchLevel}` : undefined}
            style={{
              width: 15,
              height: 15,
              lineHeight: "15px",
              textAlign: "center",
              borderRadius: 3,
              fontSize: 10,
              fontWeight: 700,
              fontFamily: "var(--font-mono)",
              background: levelBg,
              color: levelColor,
              border: state.diff ? "1px solid #f59e0b" : "1px solid transparent",
              flexShrink: 0,
            }}
          >
            {state.pinLevel}
          </span>
        )}
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: 10,
            color: firstTag ? firstTag.color : "var(--text-muted)",
            textAlign: "right",
          }}
        >
          {firstTag ? `${firstTag.shortTag}:${firstTag.role}` : pin.alt ?? ""}
        </span>
      </>
    );

  return (
    <button
      type="button"
      onClick={onSelect}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        padding: "2px 5px",
        borderRadius: 4,
        border: `1px solid ${
          selected
            ? "var(--accent)"
            : highlighted && firstTag
            ? firstTag.color
            : highlighted
            ? "var(--cyan)"
            : "transparent"
        }`,
        background: selected
          ? "rgba(59, 130, 246, 0.2)"
          : highlighted
          ? "rgba(56, 189, 248, 0.12)"
          : "var(--bg-surface)",
        color: "inherit",
        cursor: "pointer",
        height: 22,
      }}
    >
      {content}
    </button>
  );
}
