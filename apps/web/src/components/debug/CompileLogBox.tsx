import type { SdccDiagnostic } from "../cSyntax";

interface Props {
  diagnostics: readonly SdccDiagnostic[];
  onSelectLine: (line: number) => void;
}

export default function CompileLogBox({ diagnostics, onSelectLine }: Props) {
  if (diagnostics.length === 0) return null;
  return (
    <div
      style={{
        maxHeight: 84,
        overflowY: "auto",
        background: "rgba(239,68,68,0.08)",
        border: "1px solid rgba(239,68,68,0.35)",
        borderRadius: 5,
        padding: "4px 6px",
        display: "flex",
        flexDirection: "column",
        gap: 2,
      }}
    >
      {diagnostics.map((d, idx) => (
        <button
          key={idx}
          type="button"
          onClick={() => onSelectLine(d.line)}
          style={{
            textAlign: "left",
            background: "transparent",
            border: "none",
            padding: "1px 4px",
            fontSize: 11,
            fontFamily: "var(--font-mono)",
            color: d.severity === "error" ? "#fca5a5" : "#fde68a",
            cursor: "pointer",
          }}
        >
          {d.file}:{d.line}: {d.message}
        </button>
      ))}
    </div>
  );
}
