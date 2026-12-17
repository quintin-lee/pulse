import { useRef } from "preact/hooks";
import type { CpuSnapshot } from "../backend/protocol";

const SFR = (snap: CpuSnapshot, addr: number) => snap.sfr[addr - 0x80];
const h2 = (v: number) => v.toString(16).toUpperCase().padStart(2, "0");
const h4 = (v: number) => v.toString(16).toUpperCase().padStart(4, "0");

interface Props {
  snapshot: CpuSnapshot | null;
  /** P0..P3 外部输入电平（1 = 悬空/高，0 = 外部拉低） */
  externalIn: number[];
  onToggleInput: (port: number, bit: number) => void;
}

const PSW_FLAGS: Array<[string, number]> = [
  ["CY", 0x80], ["AC", 0x40], ["F0", 0x20], ["RS1", 0x10], ["RS0", 0x08], ["OV", 0x04], ["P", 0x01],
];

export function CpuPanel({ snapshot, externalIn, onToggleInput }: Props) {
  const prev = useRef<Record<string, number>>({});
  if (!snapshot) return <div class="hint">等待仿真器就绪…</div>;

  const psw = SFR(snapshot, 0xd0);
  const bank = (psw >> 3) & 3;
  const regs: Array<[string, string, number]> = [
    ["PC", h4(snapshot.pc), snapshot.pc],
    ["A", h2(SFR(snapshot, 0xe0)), SFR(snapshot, 0xe0)],
    ["B", h2(SFR(snapshot, 0xf0)), SFR(snapshot, 0xf0)],
    ["SP", h2(SFR(snapshot, 0x81)), SFR(snapshot, 0x81)],
    ["DPTR", h4((SFR(snapshot, 0x83) << 8) | SFR(snapshot, 0x82)), (SFR(snapshot, 0x83) << 8) | SFR(snapshot, 0x82)],
    ["PSW", h2(psw), psw],
    ["BANK", String(bank), bank],
    ["IRQ", h2(snapshot.irqActiveMask), snapshot.irqActiveMask],
  ];
  for (let i = 0; i < 8; i++) {
    const v = snapshot.iram[bank * 8 + i];
    regs.push([`R${i}`, h2(v), v]);
  }
  const sfrs: Array<[string, number]> = [
    ["TCON", 0x88], ["TMOD", 0x89], ["TH0", 0x8c], ["TL0", 0x8a],
    ["TH1", 0x8d], ["TL1", 0x8b], ["IE", 0xa8], ["IP", 0xb8],
    ["SCON", 0x98], ["PCON", 0x87],
  ];
  for (const [name, addr] of sfrs) {
    const v = SFR(snapshot, addr);
    regs.push([name, h2(v), v]);
  }

  const changed: Record<string, boolean> = {};
  const next: Record<string, number> = {};
  for (const [k, , raw] of regs) {
    next[k] = raw;
    changed[k] = prev.current[k] !== undefined && prev.current[k] !== raw && k !== "PC";
  }
  prev.current = next;

  return (
    <div>
      <div class="regs">
        {regs.map(([k, v]) => (
          <div class="reg" key={k}>
            <span class="k">{k}</span>
            <span class={`v${changed[k] ? " changed" : ""}`}>{v}</span>
          </div>
        ))}
      </div>
      <div class="flags">
        {PSW_FLAGS.map(([name, mask]) => (
          <span key={name} class={`flag${psw & mask ? " on" : ""}`}>{name}</span>
        ))}
      </div>
      <div class="ports">
        {[0, 1, 2, 3].map((p) => (
          <div class="port-row" key={p}>
            <span class="name">P{p}</span>
            <span class="hex" title="引脚 / 锁存器">
              {h2(snapshot.pins[p])}/{h2(snapshot.latches[p])}
            </span>
            {[7, 6, 5, 4, 3, 2, 1, 0].map((b) => {
              const hi = (snapshot.pins[p] >> b) & 1;
              const forced = ((externalIn[p] >> b) & 1) === 0;
              return (
                <button
                  key={b}
                  class={`bit${hi ? " hi" : ""}${forced ? " forced" : ""}`}
                  title={`P${p}.${b}：点击切换外部拉低`}
                  onClick={() => onToggleInput(p, b)}
                >
                  {b}
                </button>
              );
            })}
          </div>
        ))}
        <div class="hint">绿色 = 引脚高电平；点击位可模拟外部拉低（橙框），用于按键/开关输入。</div>
      </div>
    </div>
  );
}
