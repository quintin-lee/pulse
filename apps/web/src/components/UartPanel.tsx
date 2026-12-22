import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { ArchId, type CpuSnapshot, type McuProfileInfo, type SimEngineBackend } from "../backend/index";
import { mcs51Features } from "../backend/mcu";
import DarkSelect from "./DarkSelect";

/**
 * SFR 偏移 = 地址 - 0x80（见 crates/pulse-mcs51/src/memory.rs）
 * SCON 0x98 → idx 0x18, TH1 0x8D → idx 0x0D, PCON 0x87 → idx 0x07,
 * TMOD 0x89 → idx 0x09, TL1 0x8B → idx 0x0B
 */
const IDX_AUXR = 0x8e - 0x80;
const IDX_SCON = 0x98 - 0x80;
const IDX_TH1 = 0x8d - 0x80;
const IDX_PCON = 0x87 - 0x80;
const IDX_TMOD = 0x89 - 0x80;
const IDX_T2CON = 0xc8 - 0x80;
const IDX_RCAP2L = 0xca - 0x80;
const IDX_RCAP2H = 0xcb - 0x80;

const PCON_SMOD = 0x80;
const T2CON_RCLK_TCLK = 0x30;

/** 常见波特率（用于就近标注） */
const STD_BAUD = [300, 600, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400];

/**
 * 根据 SCON 模式 / Timer1 / Timer2 / PCON.SMOD / AUXR / 振荡频率推断 UART 波特率。
 */
function inferBaudRate(
  snapshot: CpuSnapshot,
  clockHz: number,
  cyclesPerMachine = 12,
  mcuProfile?: McuProfileInfo | null,
): { label: string; value: number | null; mode: string } {
  if (
    (snapshot.archId !== undefined && snapshot.archId !== ArchId.Mcs51) ||
    snapshot.sfr.length === 0
  ) {
    return {
      label: "硬件 UART",
      value: null,
      mode:
        snapshot.archId === ArchId.ArmCm
          ? "USART1（按固件 BRR 配置）"
          : "UART0 / USB-Serial（按固件配置）",
    };
  }
  const scon = snapshot.sfr[IDX_SCON];
  const mode = (scon >> 6) & 3;
  const smod = (snapshot.sfr[IDX_PCON] & PCON_SMOD) !== 0;
  const t1Mode = (snapshot.sfr[IDX_TMOD] >> 4) & 3;
  const t2con = snapshot.sfr[IDX_T2CON];
  const auxr = snapshot.sfr[IDX_AUXR];
  const f51 = mcs51Features(mcuProfile);
  const hasTimer2 = f51?.hasTimer2 ?? true;
  const has1tTimers = f51?.has1tTimers ?? false;

  switch (mode) {
    case 2: {
      const div = smod ? 32 : 64;
      const value = clockHz / div;
      return { label: fmtBps(value), value, mode: "Mode 2（固定波特率）" };
    }
    case 1:
    case 3: {
      if (hasTimer2 && (t2con & T2CON_RCLK_TCLK) !== 0) {
        const rcap2 = (snapshot.sfr[IDX_RCAP2H] << 8) | snapshot.sfr[IDX_RCAP2L];
        const period = 65536 - rcap2;
        const value = clockHz / (32 * period);
        return {
          label: fmtBps(value),
          value,
          mode: `Mode ${mode}（Timer 2, RCAP2=0x${rcap2.toString(16).toUpperCase().padStart(4, "0")}）`,
        };
      }
      if (t1Mode !== 2) {
        return { label: "—", value: null, mode: "Mode 1/3（T1 非 Mode 2，无法推断）" };
      }
      const th1 = snapshot.sfr[IDX_TH1];
      const period = 256 - th1;
      const ovfPerBit = smod ? 16 : 32;
      const t1Div = has1tTimers ? ((auxr & 0x40) !== 0 ? 1 : 12) : cyclesPerMachine;
      const timerHz = clockHz / t1Div;
      const value = timerHz / (period * ovfPerBit);
      const t1Tag = has1tTimers && (auxr & 0x40) !== 0 ? ", T1x12=1" : "";
      return {
        label: fmtBps(value),
        value,
        mode: `Mode ${mode}（T1 Mode 2, TH1=0x${th1.toString(16).toUpperCase().padStart(2, "0")}${smod ? ", SMOD=1" : ""}${t1Tag}）`,
      };
    }
    default: {
      // Mode 0：同步移位寄存器，默认 fosc/12（STC12 UART_M0x6=1 时为 fosc/2）
      const m0Div = has1tTimers && (auxr & 0x20) !== 0 ? 2 : 12;
      const value = clockHz / m0Div;
      return { label: fmtBps(value), value, mode: "Mode 0（同步移位）" };
    }
  }
}

function fmtBps(v: number): string {
  const rounded = Math.round(v);
  // 就近匹配标准波特率（误差 < 2%）
  for (const s of STD_BAUD) {
    if (Math.abs(rounded - s) / s < 0.02) return `${s} bps`;
  }
  return `${rounded} bps`;
}

/** 解析 hex 输入（如 "0A FF 10"）为字节数组；非法字符返回 null */
function parseHexBytes(input: string): Uint8Array | null {
  const tokens = input.trim().split(/[\s,]+/).filter(Boolean);
  if (tokens.length === 0) return new Uint8Array(0);
  const out = new Uint8Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) {
    let t = tokens[i].replace(/^0[xX]/, "");
    if (t.length === 1) t = "0" + t;
    if (!/^[0-9a-fA-F]{2}$/.test(t)) return null;
    const v = parseInt(t, 16);
    if (v > 0xff) return null;
    out[i] = v;
  }
  return out;
}

type NewlineMode = "none" | "\n" | "\r\n";
type ViewMode = "text" | "hex";

interface Props {
  backend: SimEngineBackend;
  snapshot: CpuSnapshot | null;
  clockHz: number;
  mcuProfile?: McuProfileInfo | null;
  onTxBytes?: (count: number) => void;
}

interface UartEntry {
  id: number;
  dir: "rx" | "tx";
  ts: string;
  raw?: Uint8Array;
  text?: string;
}

function formatNowTs(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export default function UartPanel({ backend, snapshot, clockHz, mcuProfile, onTxBytes }: Props) {
  /** 按收发时间顺序合并存储 TX 与 RX 记录 */
  const [entries, setEntries] = useState<UartEntry[]>([]);
  const nextIdRef = useRef(1);
  /** 累计字节计数 */
  const [txBytes, setTxBytes] = useState(0);
  const [rxBytes, setRxBytes] = useState(0);

  const [view, setView] = useState<ViewMode>("text");
  const [showTs, setShowTs] = useState(false);
  const [copied, setCopied] = useState(false);
  const [input, setInput] = useState("");
  const [newline, setNewline] = useState<NewlineMode>("\n");
  const [sendHex, setSendHex] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);

  const logRef = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const autoScrollRef = useRef(true);
  autoScrollRef.current = autoScroll;

  const appendEntry = useCallback((entry: Omit<UartEntry, "id" | "ts">) => {
    const id = nextIdRef.current++;
    setEntries((prev) => {
      const next = [...prev, { ...entry, id, ts: formatNowTs() }];
      return next.length > 500 ? next.slice(-500) : next;
    });
  }, []);

  const appendTxChunk = useCallback((chunk: Uint8Array) => {
    if (chunk.length === 0) return;
    setEntries((prev) => {
      const next = [...prev];
      let offset = 0;
      while (offset < chunk.length) {
        const nlIdx = chunk.indexOf(0x0a, offset);
        const end = nlIdx >= 0 ? nlIdx + 1 : chunk.length;
        const slice = chunk.subarray(offset, end);
        offset = end;

        const last = next[next.length - 1];
        if (
          last &&
          last.dir === "tx" &&
          last.raw &&
          last.raw[last.raw.length - 1] !== 0x0a &&
          last.raw.length + slice.length <= 512
        ) {
          const merged = new Uint8Array(last.raw.length + slice.length);
          merged.set(last.raw, 0);
          merged.set(slice, last.raw.length);
          next[next.length - 1] = { ...last, raw: merged };
        } else {
          next.push({ id: nextIdRef.current++, dir: "tx", ts: formatNowTs(), raw: new Uint8Array(slice) });
        }
      }
      return next.length > 500 ? next.slice(-500) : next;
    });
  }, []);

  /** 接入 backend.onUartTx（挂载时注册，卸载时注销） */
  const onTxBytesRef = useRef(onTxBytes);
  onTxBytesRef.current = onTxBytes;
  useEffect(() => {
    const prev = backend.onUartTx;
    backend.onUartTx = (_text: string, rawBytes: Uint8Array) => {
      appendTxChunk(rawBytes);
      setTxBytes((n) => n + rawBytes.length);
      onTxBytesRef.current?.(rawBytes.length);
      prev?.(_text, rawBytes);
    };
    return () => {
      backend.onUartTx = prev;
    };
  }, [backend, appendTxChunk]);

  /** 新数据到达时自动滚底 */
  useEffect(() => {
    if (autoScrollRef.current && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [entries]);

  /** 滚动手势检测：滚到非底部则关闭自动滚底 */
  const handleScroll = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    setAutoScroll(atBottom);
  }, []);

  /** 发送一行 */
  const doSend = useCallback(
    (text: string) => {
      if (sendHex) {
        const bytes = parseHexBytes(text);
        if (bytes === null) {
          appendEntry({ dir: "rx", text: `⚠ 非法 HEX: "${text}"` });
          return;
        }
        if (bytes.length === 0) return;
        backend.sendUartBytes(bytes);
        appendEntry({ dir: "rx", raw: new Uint8Array(bytes), text: `[HEX] ${bytesToHex(bytes)}` });
        setRxBytes((n) => n + bytes.length);
      } else {
        const payload = text + newline;
        if (payload.length === 0) return;
        backend.sendUartText(payload);
        appendEntry({
          dir: "rx",
          text: `[TXT] ${text}${newline === "\n" ? "⏎" : newline === "\r\n" ? "⏎⌫" : ""}`,
        });
        setRxBytes((n) => n + new TextEncoder().encode(payload).length);
      }
      if (text !== "") setHistory((h) => [...h, text]);
      setHistIdx(-1);
      setInput("");
    },
    [sendHex, newline, backend, appendEntry],
  );

  /** 输入栏键盘：Enter 发送，Up/Down 浏览历史 */
  const handleInputKey = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (input.trim() !== "" || (!sendHex && newline !== "none")) doSend(input);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (history.length === 0) return;
        const next = histIdx < 0 ? history.length - 1 : Math.max(0, histIdx - 1);
        setHistIdx(next);
        setInput(history[next]);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (histIdx < 0) return;
        const next = histIdx + 1;
        if (next >= history.length) {
          setHistIdx(-1);
          setInput("");
        } else {
          setHistIdx(next);
          setInput(history[next]);
        }
      }
    },
    [input, history, histIdx, doSend],
  );

  const clearAll = useCallback(() => {
    setEntries([]);
    setTxBytes(0);
    setRxBytes(0);
    // 保留发送历史（用户可能继续用 ↑↓ 引用）
  }, []);

  /** 波特率推断（随 snapshot 每帧刷新） */
  const baud = snapshot ? inferBaudRate(snapshot, clockHz, backend.cyclesPerMachine, mcuProfile) : null;

  /** TX 日志渲染：按当前视图转换（文本视图使用非 fatal 解码避免半字中断） */
  const renderTxLine = useCallback(
    (raw: Uint8Array): string => {
      if (view === "hex") return bytesToHex(raw);
      return new TextDecoder("utf-8", { fatal: false }).decode(raw);
    },
    [view],
  );

  const copyLogs = useCallback(() => {
    const text = entries
      .map((entry) => {
        const prefix = `${showTs ? `[${entry.ts}] ` : ""}${entry.dir === "rx" ? "» " : "« "}`;
        const body =
          entry.dir === "rx"
            ? entry.raw && view === "hex"
              ? `[HEX] ${bytesToHex(entry.raw)}`
              : entry.text ?? ""
            : entry.raw
              ? renderTxLine(entry.raw)
              : "";
        return prefix + body;
      })
      .join("\n");
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }, [entries, showTs, view, renderTxLine]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minHeight: 0, height: "100%" }}>
      {/* 顶部工具栏：视图切换 + 计数 + 清空 */}
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <button
          onClick={() => setView("text")}
          style={{
            padding: "2px 8px", fontSize: 12,
            background: view === "text" ? "var(--accent)" : "var(--bg-elevated)",
            color: view === "text" ? "#fff" : "var(--text-secondary)",
            border: "none", borderRadius: 4, cursor: "pointer",
          }}
        >
          文本
        </button>
        <button
          onClick={() => setView("hex")}
          style={{
            padding: "2px 8px", fontSize: 12,
            background: view === "hex" ? "var(--accent)" : "var(--bg-elevated)",
            color: view === "hex" ? "#fff" : "var(--text-secondary)",
            border: "none", borderRadius: 4, cursor: "pointer",
          }}
        >
          HEX
        </button>
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
          TX {txBytes}B · RX {rxBytes}B
        </span>
        <span style={{ marginLeft: "auto" }} />
        <button
          type="button"
          className={`btn btn-sm ${showTs ? "btn-secondary" : "btn-ghost"}`}
          aria-pressed={showTs}
          onClick={() => setShowTs((v) => !v)}
          title="显示或隐藏接收时间戳"
        >
          时间
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={entries.length === 0}
          onClick={copyLogs}
          title="复制当前日志内容到剪贴板"
        >
          {copied ? "已复制" : "复制"}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={clearAll}
        >
          清空
        </button>
      </div>

      {/* 波特率推断栏 */}
      {baud && (
        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          推断波特率：<span style={{ color: "var(--warning)", fontWeight: 600 }}>{baud.label}</span>
          <span style={{ color: "var(--text-muted)" }}>（{baud.mode}）</span>
        </div>
      )}

      {/* 日志区 */}
      <div style={{ position: "relative", flex: 1, minHeight: 200, display: "flex", flexDirection: "column" }}>
        <div
          ref={logRef}
          onScroll={handleScroll}
          style={{
            flex: 1,
            minHeight: 200,
            overflowY: "auto",
            background: "var(--bg-inset)",
            border: "1px solid var(--border-strong)",
            borderRadius: 6,
            padding: "4px 8px",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            lineHeight: 1.5,
          }}
        >
          {entries.length === 0 ? (
            <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
              {view === "hex" ? "等待串口数据（HEX 视图）…" : "等待串口数据（文本视图）…"}
              <br />
              下方输入栏可直接向单片机发送串口数据。
            </div>
          ) : (
            entries.map((entry) =>
              entry.dir === "rx" ? (
                <div key={entry.id} style={{ color: "var(--cyan)" }}>
                  {showTs && (
                    <span style={{ color: "var(--text-muted)", marginRight: 6 }}>[{entry.ts}]</span>
                  )}
                  <span style={{ color: "var(--text-muted)", marginRight: 4 }}>»</span>
                  {entry.raw && view === "hex" ? `[HEX] ${bytesToHex(entry.raw)}` : entry.text}
                </div>
              ) : (
                <div key={entry.id} style={{ color: "var(--text-primary)", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                  {showTs && (
                    <span style={{ color: "var(--text-muted)", marginRight: 6 }}>[{entry.ts}]</span>
                  )}
                  <span style={{ color: "var(--text-muted)", marginRight: 4 }}>«</span>
                  {entry.raw ? renderTxLine(entry.raw) : ""}
                </div>
              ),
            )
          )}
        </div>
        {!autoScroll && entries.length > 0 && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ position: "absolute", right: 10, bottom: 10, boxShadow: "var(--shadow-popover)" }}
            onClick={() => {
              setAutoScroll(true);
              if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
            }}
          >
            ↓ 跳到最新
          </button>
        )}
      </div>

      {/* HEX 发送开关 */}
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <input
          type="checkbox"
          id="uart-send-hex"
          checked={sendHex}
          onChange={(e) => setSendHex(e.currentTarget.checked)}
        />
        <label htmlFor="uart-send-hex" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          HEX 发送模式（输入如 <code style={{ color: "var(--text-primary)" }}>0A FF 10</code>）
        </label>
      </div>

      {/* 输入栏 */}
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input
          value={input}
          onInput={(e) => setInput(e.currentTarget.value)}
          onKeyDown={handleInputKey}
          placeholder={sendHex ? "hex bytes, e.g. 48 49" : "向单片机发送（Enter 发送，↑↓ 历史）"}
          style={{
            flex: 1,
            padding: "4px 8px",
            background: "var(--bg-inset)",
            border: "1px solid var(--border-strong)",
            borderRadius: 4,
            color: "var(--text-primary)",
            fontSize: 12,
            fontFamily: sendHex ? "var(--font-mono)" : "inherit",
          }}
        />
        <DarkSelect
          value={newline}
          onChange={(v) => setNewline(v as NewlineMode)}
          disabled={sendHex}
          compact
          menuPlacement="top"
          menuAlign="right"
          minWidth={84}
          title="追加换行（仅文本模式）"
          options={[
            { value: "none", label: "无换行" },
            { value: "\n", label: "LF (\\n)" },
            { value: "\r\n", label: "CRLF (\\r\\n)" },
          ]}
        />
        <button
          type="button"
          className="btn btn-success btn-sm"
          onClick={() => (input.trim() !== "" || (!sendHex && newline !== "none")) && doSend(input)}
        >
          发送
        </button>
      </div>
    </div>
  );
}

/** 字节流 → "0A FF 10" 风格 hex 字符串 */
function bytesToHex(bytes: Uint8Array): string {
  const parts: string[] = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    parts[i] = bytes[i].toString(16).toUpperCase().padStart(2, "0");
  }
  return parts.join(" ");
}
