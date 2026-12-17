export interface DisasmLine {
  addr: number;
  bytes: string;
  mnemonic: string;
  operands: string;
}

/** 解析核心库 `disasm_window_tsv` 输出：addr \t bytes \t mnemonic \t operands \t target */
export function parseDisasmTsv(tsv: string): DisasmLine[] {
  const out: DisasmLine[] = [];
  for (const line of tsv.split("\n")) {
    if (!line.trim()) continue;
    const [addr, bytes = "", mnemonic = "", operands = ""] = line.split("\t");
    out.push({ addr: parseInt(addr, 16), bytes, mnemonic, operands });
  }
  return out;
}

interface Props {
  lines: DisasmLine[];
  pc: number;
  breakpoints: ReadonlySet<number>;
  onToggleBreakpoint: (addr: number) => void;
}

const h4 = (v: number) => v.toString(16).toUpperCase().padStart(4, "0");

export function Disassembly({ lines, pc, breakpoints, onToggleBreakpoint }: Props) {
  if (lines.length === 0) return <div class="hint">加载固件后显示反汇编。</div>;
  return (
    <div class="disasm">
      {lines.map((l) => (
        <div key={l.addr} class={`dis-line${l.addr === pc ? " pc" : ""}`}>
          <span
            class={`gutter${breakpoints.has(l.addr) ? " bp" : ""}`}
            title="点击切换断点"
            onClick={() => onToggleBreakpoint(l.addr)}
          >
            ●
          </span>
          <span class="addr">{h4(l.addr)}</span>
          <span class="bytes">{l.bytes}</span>
          <span class="mn">{l.mnemonic}</span>
          <span class="ops">{l.operands}</span>
        </div>
      ))}
    </div>
  );
}
