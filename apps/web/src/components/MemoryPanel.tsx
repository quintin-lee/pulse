import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { CpuSnapshot, DebugBackend, McuProfileInfo, SimEngineBackend } from "../backend/index";
import { formatMemorySize } from "../backend/mcu";

type MemSpace = "iram" | "sfr" | "xram" | "ccm" | "rom";

const SPACES: MemSpace[] = ["iram", "sfr", "xram", "rom"];
const CCM_BASE = 0x1000_0000;
const PAGE_SIZE = 256;
const COLS = 8;

/** 把字节数组渲染为 8 列 Hex + ASCII 的一行 */
interface HexRow {
  addr: number;
  hexCells: string[];  // 16 个 2 字符 hex
  ascii: string;       // 16 个可打印 ASCII（不可打印 → '·'）
}

function buildRows(data: Uint8Array, baseAddr: number): HexRow[] {
  const rows: HexRow[] = [];
  for (let r = 0; r * COLS < data.length; r++) {
    const start = r * COLS;
    const hexCells: string[] = [];
    let ascii = "";
    for (let c = 0; c < COLS; c++) {
      const i = start + c;
      const b = i < data.length ? data[i] : 0;
      hexCells.push(b.toString(16).toUpperCase().padStart(2, "0"));
      ascii += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "·";
    }
    rows.push({ addr: baseAddr + start, hexCells, ascii });
  }
  return rows;
}

const fmtAddr4 = (a: number) => (a >>> 0).toString(16).toUpperCase().padStart(4, "0");
const fmtAddr6 = (a: number) => (a >>> 0).toString(16).toUpperCase().padStart(6, "0");
const fmtAddr8 = (a: number) => (a >>> 0).toString(16).toUpperCase().padStart(8, "0");

interface Props {
  backend: DebugBackend & Pick<SimEngineBackend, "fetchSnapshot">;
  snapshot: CpuSnapshot | null;
  running: boolean;
  mcuProfile?: McuProfileInfo | null;
  revision?: number;
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
}

export default function MemoryPanel({
  backend,
  snapshot,
  running,
  mcuProfile,
  revision = 0,
  onSnapshotRefresh,
}: Props) {
  const [space, setSpace] = useState<MemSpace>("xram");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Uint8Array | null>(null);
  const [loading, setLoading] = useState(false);
  const [editingAddr, setEditingAddr] = useState<number | null>(null);
  const [editVal, setEditVal] = useState("");
  const [jumpAddr, setJumpAddr] = useState("");
  const [highlightedAddr, setHighlightedAddr] = useState<number | null>(null);
  const cancelEditRef = useRef(false);
  const scrollBoxRef = useRef<HTMLDivElement>(null);

  const isMcs51 = !mcuProfile || mcuProfile.arch === "mcs51";
  const iramSize = mcuProfile?.iramSize ?? 256;
  const romSize = mcuProfile?.romSize ?? 65536;
  const xramSize = mcuProfile?.xramSize ?? 65536;
  const hasExtBus = mcuProfile?.hasExternalBus ?? true;
  const flashBase = mcuProfile?.flashBase ?? 0;
  const ramBase = mcuProfile?.ramBase ?? 0;
  const hasSecondaryRam =
    !isMcs51 &&
    (mcuProfile?.family === "STM32F4" ||
      mcuProfile?.family === "STM32L4" ||
      mcuProfile?.family === "STM32H7") &&
    xramSize > 0;
  const secondaryRamBase = mcuProfile?.family === "STM32H7" ? 0x2400_0000 : CCM_BASE;
  const secondaryRamLabel =
    mcuProfile?.family === "STM32H7"
      ? "AXI SRAM"
      : mcuProfile?.family === "STM32L4"
        ? "SRAM2"
        : "CCM";
  const visibleSpaces: MemSpace[] = isMcs51
    ? SPACES
    : hasSecondaryRam
      ? ["xram", "ccm", "rom"]
      : ["xram", "rom"];
  const spaceLabels: Record<MemSpace, string> = isMcs51
    ? {
        iram: `IRAM (${formatMemorySize(iramSize)})`,
        sfr: "SFR (128B)",
        xram: `XRAM (${xramSize > 0 ? formatMemorySize(xramSize) : hasExtBus ? "外部" : "0B"})`,
        ccm: "CCM",
        rom: `ROM (${formatMemorySize(romSize)})`,
      }
    : {
        iram: "IRAM",
        sfr: "SFR",
        xram: `SRAM (${formatMemorySize(iramSize)})`,
        ccm: `${secondaryRamLabel} (${formatMemorySize(xramSize)})`,
        rom: `Flash (${formatMemorySize(romSize)})`,
      };
  const effectiveRamBytes = isMcs51 ? xramSize : iramSize;
  const maxPage =
    space === "rom"
      ? hasExtBus
        ? 255
        : Math.max(0, Math.ceil(romSize / PAGE_SIZE) - 1)
      : space === "ccm"
        ? Math.max(0, Math.ceil(xramSize / PAGE_SIZE) - 1)
        : space === "xram"
          ? hasExtBus
            ? 255
            : Math.max(0, Math.ceil(effectiveRamBytes / PAGE_SIZE) - 1)
          : 0;

  useEffect(() => {
    if (!isMcs51 && (space === "iram" || space === "sfr")) {
      setSpace("rom");
      setPage(0);
    } else if (!hasSecondaryRam && space === "ccm") {
      setSpace("rom");
      setPage(0);
    }
  }, [isMcs51, hasSecondaryRam, space]);

  useEffect(() => {
    setPage((p) => Math.min(p, maxPage));
  }, [maxPage]);

  // IRAM/SFR 直接来自 snapshot（实时，无异步）
  const iramData = snapshot?.iram ?? null;
  const sfrData  = snapshot?.sfr  ?? null;

  // 当前 SP 值（IRAM 视图中高亮栈顶）：SP @ 0x81
  const spActual = snapshot ? snapshot.sfr[0x81 - 0x80] : 0;

  // 当前寄存器组 bank：PSW @ 0xD0 → SFR offset 0xD0 - 0x80 = 0x50
  const psw = snapshot ? snapshot.sfr[0xD0 - 0x80] : 0;
  const bank = (psw >> 3) & 3;

  /** XRAM / CCM / ROM 页数据拉取 */
  const fetchPage = useCallback(async (sp: MemSpace, pg: number) => {
    if (sp !== "xram" && sp !== "ccm" && sp !== "rom") return;
    setLoading(true);
    try {
      const spaceParam = sp === "rom" ? 0 : sp === "ccm" ? 2 : 1;
      const addr = sp === "ccm" ? secondaryRamBase + pg * PAGE_SIZE : pg * PAGE_SIZE;
      const d = await backend.readMemory(spaceParam, addr, PAGE_SIZE);
      setData(new Uint8Array(d));
    } catch {
      setData(new Uint8Array(PAGE_SIZE));
    } finally {
      setLoading(false);
    }
  }, [backend, secondaryRamBase]);

  const pausedCycleKey = running ? -1 : Number(snapshot?.totalCycles ?? 0);
  useEffect(() => {
    if (space === "xram" || space === "ccm" || space === "rom") void fetchPage(space, page);
  }, [space, page, revision, pausedCycleKey, fetchPage]);

  /** 单击字节编辑（仅暂停态） */
  const startEdit = useCallback((addr: number, currentByte: number) => {
    if (running) return;
    cancelEditRef.current = false;
    setEditingAddr(addr);
    setEditVal(currentByte.toString(16).toUpperCase().padStart(2, "0"));
  }, [running]);

  const commitEdit = useCallback(async () => {
    if (editingAddr === null) return;
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      setEditingAddr(null);
      setEditVal("");
      return;
    }
    const v = parseInt(editVal, 16);
    if (Number.isNaN(v) || v < 0 || v > 0xff) {
      setEditingAddr(null);
      setEditVal("");
      return;
    }
    const sp = space as MemSpace;
    if (sp === "iram") {
      // space 0 = IRAM, editingAddr is absolute IRAM addr (0-255)
      backend.writeRegisterOrMem(0, editingAddr, v);
    } else if (sp === "sfr") {
      // space 1 = SFR, editingAddr is absolute SFR addr (0x80-0xFF)
      backend.writeRegisterOrMem(1, editingAddr, v);
    } else if (sp === "xram" || sp === "ccm") {
      // space 2 = 物理总线写（8051 XRAM 或 ARM SRAM/CCM）
      backend.writeRegisterOrMem(2, editingAddr, v);
    }
    // ROM: 只读，不写
    setEditingAddr(null);
    setEditVal("");
    // 刷新当前页
    if (sp === "xram" || sp === "ccm" || sp === "rom") {
      await fetchPage(sp, page);
    } else {
      try {
        const snap = await backend.fetchSnapshot();
        onSnapshotRefresh?.(snap);
      } catch { /* ignore */ }
    }
  }, [editingAddr, editVal, space, page, backend, fetchPage, onSnapshotRefresh]);

  /** 地址跳转与高亮定位 */
  const handleJump = useCallback(() => {
    const raw = jumpAddr.trim().replace(/^0[xX]/i, "");
    const v = raw === "" ? 0 : parseInt(raw, 16);
    if (Number.isNaN(v) || v < 0) return;
    let targetAddr = v;
    if (space === "iram") {
      targetAddr = Math.min(iramSize - 1, v);
      setPage(0);
    } else if (space === "sfr") {
      targetAddr = Math.min(0xff, Math.max(0x80, v < 0x80 ? v + 0x80 : v));
      setPage(0);
    } else {
      const baseOff = isMcs51 ? 0 : space === "rom" ? flashBase : space === "ccm" ? secondaryRamBase : ramBase;
      const rel = !isMcs51 && v >= baseOff ? v - baseOff : v;
      targetAddr = baseOff + Math.min(maxPage * PAGE_SIZE + PAGE_SIZE - 1, rel);
      const pg = Math.min(Math.floor((targetAddr - baseOff) / PAGE_SIZE), maxPage);
      setPage(pg);
    }
    setHighlightedAddr(targetAddr);
    setJumpAddr("");
    requestAnimationFrame(() => {
      const el = scrollBoxRef.current?.querySelector(`[data-mem-addr="${targetAddr}"]`);
      if (el) (el as HTMLElement).scrollIntoView({ block: "center", behavior: "auto" });
    });
  }, [jumpAddr, space, iramSize, maxPage, isMcs51, flashBase, ramBase, secondaryRamBase]);

  /** 当前显示数据 */
  let displayData: Uint8Array | null = null;
  let displayBase = 0;
  if (space === "iram") {
    if (!iramData) return <PlaceholderPanel running={running} />;
    displayData = iramData.subarray(0, iramSize);
    displayBase = 0;
  } else if (space === "sfr") {
    if (!sfrData) return <PlaceholderPanel running={running} />;
    displayData = sfrData;
    displayBase = 0x80;
  } else {
    if (!data) return <PlaceholderPanel running={running} />;
    displayData = data;
    const baseOff = space === "rom" ? flashBase : space === "ccm" ? secondaryRamBase : ramBase;
    displayBase = baseOff + page * PAGE_SIZE;
  }

  const rows = buildRows(displayData, displayBase);

  /** 高亮辅助 */
  const isSpAddr = (addr: number) => space === "iram" && spActual < iramSize && addr === spActual;
  const isRBank = (addr: number) =>
    space === "iram" && addr >= bank * 8 && addr < bank * 8 + 8;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {/* Tab 切换栏 */}
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
        {visibleSpaces.map((sp) => (
          <button
            key={sp}
            onClick={() => { setSpace(sp); setPage(0); setHighlightedAddr(null); setEditingAddr(null); }}
            style={{
              padding: "3px 8px",
              fontSize: 12,
              background: space === sp ? "var(--accent)" : "var(--bg-elevated)",
              color: space === sp ? "#fff" : "var(--text-secondary)",
              border: "none",
              borderRadius: 4,
              cursor: "pointer",
            }}
          >
            {spaceLabels[sp]}
          </button>
        ))}
      </div>

      {/* 页导航（XRAM/ROM）+ 地址跳转（全空间） */}
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        {(space === "xram" || space === "ccm" || space === "rom") && (
          <>
            <button
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0}
              style={{
                padding: "2px 6px", fontSize: 12, background: "var(--bg-elevated)",
                color: page === 0 ? "var(--text-muted)" : "var(--text-primary)",
                border: "1px solid var(--border-subtle)", borderRadius: 3, cursor: page === 0 ? "default" : "pointer",
              }}
            >
              ◀ 上页
            </button>
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              页 {page} / {maxPage}（
              {isMcs51
                ? `${fmtAddr4(page * PAGE_SIZE)}–${fmtAddr4(page * PAGE_SIZE + 255)}`
                : `${fmtAddr8(displayBase)}–${fmtAddr8(displayBase + 255)}`}
              ）
            </span>
            <button
              onClick={() => setPage((p) => Math.min(maxPage, p + 1))}
              disabled={page >= maxPage}
              style={{
                padding: "2px 6px", fontSize: 12, background: "var(--bg-elevated)",
                color: page >= maxPage ? "var(--text-muted)" : "var(--text-primary)",
                border: "1px solid var(--border-subtle)", borderRadius: 3, cursor: page >= maxPage ? "default" : "pointer",
              }}
            >
              下页 ▶
            </button>
          </>
        )}
        <span style={{ marginLeft: "auto" }} />
        <input
          value={jumpAddr}
          onInput={(e) => setJumpAddr(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && handleJump()}
          placeholder={space === "sfr" ? "80–FF" : "hex addr"}
          style={{
            width: 74, padding: "2px 6px", background: "var(--bg-inset)",
            border: "1px solid var(--border-strong)", borderRadius: 3,
            color: "var(--text-primary)", fontSize: 12, fontFamily: "var(--font-mono)",
          }}
        />
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={handleJump}
        >
          Go
        </button>
      </div>

      {/* IRAM 特殊标记说明 */}
      {space === "iram" && (
        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
          寄存器组 R0-R7 @ {bank * 8}–{bank * 8 + 7}{" "}
          <span style={{ color: "var(--warning)" }}>SP=0x{spActual.toString(16).padStart(2, "0")}</span>
        </div>
      )}

      {/* 表头 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: `${isMcs51 ? "6ch" : "9ch"} 19ch 8ch`,
          gap: "2px 8px",
          fontSize: 12,
          color: "var(--text-muted)",
          padding: "2px 4px",
          fontFamily: "var(--font-mono)",
        }}
      >
        <span>ADDR</span>
        <span>00 01 02 03 04 05 06 07</span>
        <span>ASCII</span>
      </div>

      {/* 数据区（可滚动） */}
      <div
        ref={scrollBoxRef}
        style={{
          overflowY: "auto",
          overflowX: "auto",
          maxHeight: space === "xram" || space === "ccm" || space === "rom" ? 320 : 400,
          background: "var(--bg-inset)",
          border: "1px solid var(--border-strong)",
          borderRadius: 6,
          fontFamily: "var(--font-mono)",
          fontSize: 12,
          padding: "4px 0",
        }}
      >
        {loading ? (
          <div style={{ padding: 8, color: "var(--text-muted)" }}>正在读取…</div>
        ) : rows.map((row) => (
          <div
            key={row.addr}
            style={{
              display: "grid",
              gridTemplateColumns: `${isMcs51 ? "6ch" : "9ch"} 19ch 8ch`,
              gap: "0 8px",
              padding: "0 4px",
              lineHeight: 1.45,
              alignItems: "center",
            }}
          >
            {/* 地址 */}
            <span style={{ color: "var(--text-muted)" }}>
              {!isMcs51 ? fmtAddr8(row.addr) : space === "xram" || space === "rom" ? fmtAddr6(row.addr) : fmtAddr4(row.addr)}
            </span>

            {/* Hex 单元格 */}
            <div style={{ display: "flex", gap: 4, flexWrap: "nowrap" }}>
              {row.hexCells.map((hex, ci) => {
                const cellAddr = row.addr + ci;
                const isSp = isSpAddr(cellAddr);
                const isR = isRBank(cellAddr);
                const isJump = highlightedAddr !== null && cellAddr === highlightedAddr;
                const isEditing = editingAddr !== null && cellAddr === editingAddr;

                const bg = isEditing
                  ? "var(--tone-danger-bg)"
                  : isSp
                  ? "var(--tone-warning-bg)"
                  : isJump
                  ? "var(--tone-cyan-bg)"
                  : isR
                  ? "var(--tone-info-bg)"
                  : "transparent";

                const color = isEditing
                  ? "var(--tone-danger-text)"
                  : isSp
                  ? "var(--tone-warning-text)"
                  : isJump
                  ? "var(--tone-cyan-text)"
                  : isR
                  ? "var(--tone-info-text)"
                  : "var(--text-primary)";

                if (isEditing) {
                  return (
                    <input
                      key={ci}
                      data-mem-addr={cellAddr}
                      autoFocus
                      value={editVal}
                      onInput={(e) => setEditVal(e.currentTarget.value)}
                      onBlur={() => void commitEdit()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void commitEdit();
                        else if (e.key === "Escape") {
                          cancelEditRef.current = true;
                          setEditingAddr(null);
                          setEditVal("");
                        }
                      }}
                      style={{
                        width: 22, padding: "0 1px",
                        background: "var(--bg-elevated)", border: "1px solid var(--danger)",
                        borderRadius: 2, color: "var(--danger)",
                        fontSize: 12, fontFamily: "inherit", textAlign: "center",
                      }}
                    />
                  );
                }

                const canEdit = !running && space !== "rom";
                const cursor = canEdit ? "pointer" : "default";
                const title = canEdit
                  ? `点击编辑 ${!isMcs51 ? fmtAddr8(cellAddr) : space === "xram" ? fmtAddr6(cellAddr) : fmtAddr4(cellAddr)}`
                  : undefined;

                // 从 hex 字符串反解出字节值（避免 displayData 索引偏移问题）
                const byteVal = parseInt(hex, 16) & 0xff;

                return (
                  <span
                    key={ci}
                    data-mem-addr={cellAddr}
                    onClick={() => canEdit && startEdit(cellAddr, byteVal)}
                    title={title}
                    style={{
                      minWidth: 16,
                      padding: "0 1px",
                      background: bg,
                      color,
                      borderRadius: 2,
                      outline: isJump ? "1px solid var(--cyan)" : undefined,
                      cursor,
                      userSelect: "none",
                    }}
                  >
                    {hex}
                  </span>
                );
              })}
            </div>

            {/* ASCII 列 */}
            <span style={{ color: "var(--text-muted)", whiteSpace: "pre" }}>{row.ascii}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PlaceholderPanel({ running }: { running: boolean }) {
  return (
    <div style={{ fontSize: 12, color: "var(--text-muted)", padding: 8 }}>
      {running ? "运行中 — 内存查看器在暂停后显示" : "等待快照数据…"}
    </div>
  );
}
