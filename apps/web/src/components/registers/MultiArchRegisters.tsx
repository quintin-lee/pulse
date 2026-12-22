import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../../backend/index";
import { ArchId } from "../../backend/protocol";
import PeripheralSvdPanel from "../PeripheralSvdPanel";
import { FPU_ROUND_MODES, formatF32Bits, hex, type RegEditHandler } from "./shared";

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot;
  running: boolean;
  mcuProfile?: McuProfileInfo | null;
  startEdit: RegEditHandler;
  regFlash: (key: string, text: string) => ComponentChildren;
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
  editModal: ComponentChildren;
  equivStr: string;
  totalCycles: number;
}

export default function MultiArchRegisters({
  backend,
  snapshot,
  running,
  mcuProfile,
  startEdit,
  regFlash,
  onSnapshotRefresh,
  editModal,
  equivStr,
  totalCycles,
}: Props) {
  const [fpuMode, setFpuMode] = useState<"f32" | "hex">("f32");
  const [fpuExpanded, setFpuExpanded] = useState(false);

  const arm = snapshot.armCm;
  const armFpu = snapshot.armFpu;
  const rv = snapshot.riscv32;
  const xt = snapshot.xtensa;
  const gpio = snapshot.gpio;

  const renderGpio16Banks = () => {
    if (!gpio || gpio.levels.length === 0) return null;
    const isArm = Boolean(arm) || snapshot.archId === ArchId.ArmCm;
    const bankCount = Math.ceil(gpio.levels.length / 2);
    const armBankNames = [
      "GPIOA", "GPIOB", "GPIOC", "GPIOD", "GPIOE", "GPIOF", "GPIOG", "GPIOH", "GPIOI",
    ];
    return (
      <div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
          GPIO 端口状态 (16-bit)
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
          {Array.from({ length: bankCount }, (_, b) => {
            const val = (gpio.levels[b * 2] ?? 0) | ((gpio.levels[b * 2 + 1] ?? 0) << 8);
            const dir = (gpio.dirs[b * 2] ?? 0) | ((gpio.dirs[b * 2 + 1] ?? 0) << 8);
            const bankLabel = isArm
              ? (armBankNames[b] ?? `BANK${b}`)
              : `GPIO${b * 16}–${Math.min(gpio.pinCount - 1, b * 16 + 15)}`;
            return (
              <div key={b} style={{ background: "var(--bg-inset)", padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-subtle)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ color: "var(--text-secondary)" }}>{bankLabel}</span>
                  <span style={{ color: "var(--text-primary)" }}>IDR={hex(val, 4)} · DIR={hex(dir, 4)}</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(16, 1fr)", gap: 2 }}>
                  {Array.from({ length: 16 }, (_, idx) => {
                    const bit = 15 - idx;
                    const pinIndex = b * 16 + bit;
                    if (!isArm && pinIndex >= gpio.pinCount) {
                      return <div key={bit} style={{ fontSize: 12, padding: "2px 0" }} />;
                    }
                    const high = ((val >> bit) & 1) !== 0;
                    const isOut = ((dir >> bit) & 1) !== 0;
                    const pinTitle = isArm
                      ? `P${String.fromCharCode(65 + b)}${bit}`
                      : `GPIO${pinIndex}`;
                    return (
                      <div
                        key={bit}
                        title={`${pinTitle}: ${high ? "H" : "L"} (${isOut ? "OUT" : "IN"})`}
                        style={{
                          textAlign: "center",
                          fontSize: 12,
                          padding: "2px 0",
                          borderRadius: 2,
                          background: high ? "var(--tone-success-bg)" : "var(--bg-elevated)",
                          color: high ? "var(--tone-success-text)" : "var(--text-muted)",
                          borderBottom: `2px solid ${isOut ? "var(--cyan)" : "var(--border-strong)"}`,
                        }}
                      >
                        {bit}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: "var(--font-mono)" }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 12 }}>
        <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "6px 10px" }}>
          <div style={{ color: "var(--text-muted)", fontSize: 10 }}>累计周期</div>
          <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>{totalCycles.toLocaleString()}</div>
        </div>
        <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "6px 10px" }}>
          <div style={{ color: "var(--text-muted)", fontSize: 10 }}>等效真实时间</div>
          <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>{equivStr}</div>
        </div>
      </div>

      {arm && (
        <>
          <div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
              ARM Cortex-M 核心寄存器（暂停态双击改值）
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 12 }}>
              {Array.from({ length: 16 }, (_, i) => {
                const label = i === 13 ? "SP" : i === 14 ? "LR" : i === 15 ? "PC" : `R${i}`;
                const v = (arm.r[i] ?? 0) >>> 0;
                return (
                  <div
                    key={i}
                    onDblClick={() =>
                      startEdit(
                        label,
                        (nv) => backend.writeRegisterOrMem(i === 15 ? 3 : 0, i === 15 ? 0 : i, nv >>> 0),
                        0xffffffff,
                      )
                    }
                    style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
                  >
                    <span style={{ color: i >= 13 ? "var(--cyan)" : "var(--text-secondary)" }}>{label}</span>
                    {regFlash(`R${i}`, hex(v, 8))}
                  </div>
                );
              })}
              <div
                onDblClick={() => startEdit("MSP", (nv) => backend.writeRegisterOrMem(0, 17, nv >>> 0), 0xffffffff)}
                style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
                title="双击编辑 MSP"
              >
                <span style={{ color: "var(--text-secondary)" }}>MSP</span>
                {regFlash("MSP", hex(arm.msp >>> 0, 8))}
              </div>
              <div
                onDblClick={() => startEdit("PSP", (nv) => backend.writeRegisterOrMem(0, 18, nv >>> 0), 0xffffffff)}
                style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
                title="双击编辑 PSP"
              >
                <span style={{ color: "var(--text-secondary)" }}>PSP</span>
                {regFlash("PSP", hex(arm.psp >>> 0, 8))}
              </div>
            </div>
          </div>

          <div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 12, color: "var(--text-muted)", marginBottom: 6 }}>
              <span
                onDblClick={() => startEdit("xPSR", (nv) => backend.writeRegisterOrMem(0, 16, nv >>> 0), 0xffffffff)}
                style={{ cursor: running ? "default" : "pointer" }}
                title="双击编辑 xPSR"
              >
                xPSR = {hex(arm.xpsr >>> 0, 8)}
              </span>
              <span>·</span>
              <span
                onDblClick={() => startEdit("PRIMASK", (nv) => backend.writeRegisterOrMem(0, 19, nv & 1), 1)}
                style={{ cursor: running ? "default" : "pointer" }}
                title="双击编辑 PRIMASK (0/1)"
              >
                PRIMASK = {arm.primask & 1}
              </span>
              {arm.basepri !== undefined && (
                <>
                  <span>·</span>
                  <span
                    onDblClick={() => startEdit("BASEPRI", (nv) => backend.writeRegisterOrMem(0, 20, nv & 0xf0), 0xff)}
                    style={{ cursor: running ? "default" : "pointer" }}
                    title="双击编辑 BASEPRI (高 4 位优先级)"
                  >
                    BASEPRI = {hex(arm.basepri & 0xff, 2)}
                  </span>
                </>
              )}
              {arm.faultmask !== undefined && (
                <>
                  <span>·</span>
                  <span
                    onDblClick={() => startEdit("FAULTMASK", (nv) => backend.writeRegisterOrMem(0, 21, nv & 1), 1)}
                    style={{ cursor: running ? "default" : "pointer" }}
                    title="双击编辑 FAULTMASK (0/1)"
                  >
                    FAULTMASK = {arm.faultmask & 1}
                  </span>
                </>
              )}
              {arm.control !== undefined && (
                <>
                  <span>·</span>
                  <span
                    onDblClick={() => startEdit("CONTROL", (nv) => backend.writeRegisterOrMem(0, 22, nv & 7), 7)}
                    style={{ cursor: running ? "default" : "pointer" }}
                    title="双击编辑 CONTROL (0..7)"
                  >
                    CONTROL = {hex(arm.control & 7, 1)}
                  </span>
                </>
              )}
              <span>· EXC = {arm.xpsr & 0x1ff}</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4 }}>
              {[
                { label: "N", on: ((arm.xpsr >>> 31) & 1) !== 0 },
                { label: "Z", on: ((arm.xpsr >>> 30) & 1) !== 0 },
                { label: "C", on: ((arm.xpsr >>> 29) & 1) !== 0 },
                { label: "V", on: ((arm.xpsr >>> 28) & 1) !== 0 },
              ].map((f) => (
                <div
                  key={f.label}
                  style={{
                    textAlign: "center",
                    padding: "4px 2px",
                    borderRadius: 4,
                    background: f.on ? "var(--tone-info-bg)" : "var(--bg-inset)",
                    color: f.on ? "var(--tone-info-text)" : "var(--text-muted)",
                    border: `1px solid ${f.on ? "var(--accent)" : "var(--border-subtle)"}`,
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  {f.label}={f.on ? "1" : "0"}
                </div>
              ))}
            </div>
          </div>

          {armFpu && (
            <div style={{ background: "var(--bg-inset)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "8px 10px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6, gap: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 1 }}>
                    FPv4-SP FPU
                  </span>
                  {(armFpu.fpccr & 1) !== 0 && (
                    <span
                      title="FPCCR.LSPACT=1: 延迟浮点上下文压栈待冲刷"
                      style={{
                        fontSize: 12,
                        padding: "0 5px",
                        borderRadius: 3,
                        background: "var(--tone-warning-bg)",
                        color: "var(--tone-warning-text)",
                        border: "1px solid var(--tone-warning-border)",
                      }}
                    >
                      LSPACT
                    </span>
                  )}
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => setFpuMode((m) => (m === "f32" ? "hex" : "f32"))}
                    style={{
                      padding: "1px 6px",
                      fontSize: 12,
                      borderRadius: 3,
                      border: "1px solid var(--border-strong)",
                      background: "var(--bg-elevated)",
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    {fpuMode === "f32" ? "f32" : "hex"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFpuExpanded((e) => !e)}
                    style={{
                      padding: "1px 6px",
                      fontSize: 12,
                      borderRadius: 3,
                      border: "1px solid var(--border-strong)",
                      background: "var(--bg-elevated)",
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    {fpuExpanded ? "收起 S16–S31" : "展开 S16–S31"}
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>
                <span
                  onDblClick={() => startEdit("FPSCR", (nv) => backend.writeRegisterOrMem(0, 64, nv >>> 0), 0xffffffff)}
                  style={{ cursor: running ? "default" : "pointer" }}
                  title="双击编辑 FPSCR"
                >
                  FPSCR={regFlash("FPSCR", hex(armFpu.fpscr >>> 0, 8))}
                </span>
                <span>RM={FPU_ROUND_MODES[(armFpu.fpscr >>> 22) & 0x03]}</span>
                <span>FZ={(armFpu.fpscr >>> 24) & 1}</span>
                <span>FPCCR={hex(armFpu.fpccr >>> 0, 8)}</span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 12 }}>
                {Array.from({ length: fpuExpanded ? 32 : 16 }, (_, i) => {
                  const bits = (armFpu.s[i] ?? 0) >>> 0;
                  const display = fpuMode === "f32" ? formatF32Bits(bits) : hex(bits, 8);
                  return (
                    <div
                      key={i}
                      onDblClick={() =>
                        startEdit(
                          `S${i}`,
                          (nv) => backend.writeRegisterOrMem(0, 32 + i, nv >>> 0),
                          0xffffffff,
                        )
                      }
                      title={`S${i}: ${formatF32Bits(bits)} (${hex(bits, 8)}) · 双击按 Hex 修改`}
                      style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
                    >
                      <span style={{ color: "var(--text-secondary)" }}>S{i}</span>
                      {regFlash(`S${i}`, display)}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {rv && (
        <div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 6 }}>
            RISC-V RV32 寄存器（暂停态双击改值）· mstatus={hex(rv.mstatus >>> 0, 8)} mcause={hex(rv.mcause >>> 0, 8)}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 12 }}>
            <div
              onDblClick={() => startEdit("pc", (nv) => backend.writeRegisterOrMem(3, 0, nv >>> 0), 0xffffffff)}
              style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            >
              <span style={{ color: "var(--cyan)" }}>pc</span>
              {regFlash("PC", hex(rv.pc >>> 0, 8))}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--text-secondary)" }}>mepc</span>
              {regFlash("mepc", hex(rv.mepc >>> 0, 8))}
            </div>
            {Array.from({ length: 32 }, (_, i) => (
              <div
                key={i}
                onDblClick={
                  i > 0
                    ? () => startEdit(`x${i}`, (nv) => backend.writeRegisterOrMem(0, i, nv >>> 0), 0xffffffff)
                    : undefined
                }
                style={{ display: "flex", justifyContent: "space-between", cursor: i > 0 && !running ? "pointer" : "default" }}
              >
                <span style={{ color: "var(--text-secondary)" }}>x{i}</span>
                {regFlash(`x${i}`, hex((rv.x[i] ?? 0) >>> 0, 8))}
              </div>
            ))}
          </div>
        </div>
      )}

      {xt && (
        <div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 6 }}>
            Xtensa LX6/LX7 寄存器 · PS={hex(xt.ps >>> 0, 8)} SAR={xt.sar}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--cyan)" }}>PC</span>
              {regFlash("PC", hex(xt.pc >>> 0, 8))}
            </div>
            {Array.from({ length: 16 }, (_, i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--text-secondary)" }}>A{i}</span>
                {regFlash(`A${i}`, hex((xt.a[i] ?? 0) >>> 0, 8))}
              </div>
            ))}
          </div>
        </div>
      )}

      {renderGpio16Banks()}
      <PeripheralSvdPanel
        backend={backend}
        snapshot={snapshot}
        running={running}
        mcuProfile={mcuProfile}
        onSnapshotRefresh={onSnapshotRefresh}
      />
      {editModal}

      <div style={{ display: "flex", gap: 16, fontSize: 12, color: "var(--text-secondary)" }}>
        <span>
          状态:{" "}
          <span style={{ color: snapshot.status === 1 || snapshot.status === 2 || snapshot.status === 4 ? "var(--danger)" : snapshot.status === 3 ? "var(--cyan)" : "var(--success)" }}>
            {snapshot.status === 1
              ? "断点命中"
              : snapshot.status === 2
                ? "硬件异常"
                : snapshot.status === 3
                  ? "休眠/停机"
                  : snapshot.status === 4
                    ? "QEMU 断开"
                    : running
                      ? "运行"
                      : "暂停"}
          </span>
        </span>
      </div>
    </div>
  );
}
