import { useEffect, useRef, useState } from "preact/hooks";

interface Props {
  output: string;
  onSend: (text: string) => void;
  onClear: () => void;
}

export function UartTerminal({ output, onSend, onClear }: Props) {
  const [input, setInput] = useState("");
  const [eol, setEol] = useState<"none" | "lf" | "crlf">("crlf");
  const outRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  const send = () => {
    const suffix = eol === "lf" ? "\n" : eol === "crlf" ? "\r\n" : "";
    if (!input && !suffix) return;
    onSend(input + suffix);
    setInput("");
  };

  return (
    <>
      <pre class="uart-out" ref={outRef}>
        {output || <span style={{ color: "var(--dim)" }}>（单片机串口输出将显示在这里）</span>}
      </pre>
      <div class="uart-in">
        <input
          type="text"
          value={input}
          placeholder="发送到单片机 RX…"
          onInput={(e) => setInput((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") send();
          }}
        />
        <select value={eol} onChange={(e) => setEol((e.target as HTMLSelectElement).value as typeof eol)}>
          <option value="crlf">CRLF</option>
          <option value="lf">LF</option>
          <option value="none">无</option>
        </select>
        <button class="btn" onClick={send}>发送</button>
        <button class="btn" onClick={onClear}>清空</button>
      </div>
    </>
  );
}
