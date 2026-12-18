import { useCallback, useEffect, useRef, useState } from "preact/hooks";

export interface DarkSelectOption {
  value: string;
  label: string;
  title?: string;
}

interface Props {
  value: string;
  options: readonly DarkSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  width?: number | string;
  minWidth?: number;
  compact?: boolean;
  menuPlacement?: "bottom" | "top";
  menuAlign?: "left" | "right";
}

export default function DarkSelect({
  value,
  options,
  onChange,
  placeholder = "请选择…",
  disabled = false,
  title,
  width,
  minWidth,
  compact = false,
  menuPlacement = "bottom",
  menuAlign = "left",
}: Props) {
  const [open, setOpen] = useState(false);
  const [hoveredTrigger, setHoveredTrigger] = useState(false);
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const rootRef = useRef<HTMLDivElement>(null);

  const selectedIdx = options.findIndex((o) => o.value === value);
  const selectedOpt = selectedIdx >= 0 ? options[selectedIdx] : null;
  const isPlaceholder = !selectedOpt || selectedOpt.value === "";

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    setActiveIdx(selectedIdx >= 0 ? selectedIdx : 0);
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, selectedIdx]);

  const commit = useCallback(
    (opt: DarkSelectOption) => {
      setOpen(false);
      if (opt.value !== value) onChange(opt.value);
    },
    [onChange, value],
  );

  const handleKeyDown = (e: KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (options.length > 0) setActiveIdx((i) => (i + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (options.length > 0) setActiveIdx((i) => (i - 1 + options.length) % options.length);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const target = options[activeIdx >= 0 ? activeIdx : 0];
      if (target) commit(target);
    }
  };

  const triggerBg = hoveredTrigger && !disabled ? "#1e293b" : compact ? "#1e293b" : "#161b22";

  return (
    <div
      ref={rootRef}
      style={{
        position: "relative",
        display: "inline-block",
        width,
        minWidth,
      }}
    >
      <button
        type="button"
        disabled={disabled}
        title={title ?? selectedOpt?.title}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={handleKeyDown}
        onMouseEnter={() => setHoveredTrigger(true)}
        onMouseLeave={() => setHoveredTrigger(false)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: compact ? 4 : 8,
          padding: compact ? "3px 6px" : "6px 10px",
          borderRadius: compact ? 4 : 6,
          border: `1px solid ${open ? "#3b82f6" : "#334155"}`,
          background: triggerBg,
          color: disabled ? "#475569" : isPlaceholder ? "#94a3b8" : "#e2e8f0",
          opacity: disabled ? 0.6 : 1,
          fontSize: compact ? 11 : 13,
          fontFamily: "inherit",
          lineHeight: 1.35,
          cursor: disabled ? "not-allowed" : "pointer",
          textAlign: "left",
        }}
      >
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {selectedOpt ? selectedOpt.label : placeholder}
        </span>
        <span
          style={{
            flexShrink: 0,
            fontSize: compact ? 9 : 10,
            color: "#94a3b8",
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 0.12s ease",
          }}
        >
          ▾
        </span>
      </button>

      {open && (
        <div
          role="listbox"
          style={{
            position: "absolute",
            ...(menuPlacement === "top"
              ? { bottom: "calc(100% + 4px)" }
              : { top: "calc(100% + 4px)" }),
            ...(menuAlign === "right" ? { right: 0 } : { left: 0 }),
            zIndex: 1000,
            minWidth: "100%",
            width: "max-content",
            maxWidth: 320,
            maxHeight: 260,
            overflowY: "auto",
            background: "#111827",
            border: "1px solid #334155",
            borderRadius: 6,
            boxShadow: "0 10px 28px rgba(0, 0, 0, 0.55)",
            padding: 4,
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isActive = idx === activeIdx;
            return (
              <button
                key={opt.value || "__empty__"}
                type="button"
                role="option"
                aria-selected={isSelected}
                title={opt.title}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => commit(opt)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: compact ? "4px 8px" : "6px 10px",
                  border: "none",
                  borderRadius: 4,
                  background: isSelected
                    ? "rgba(59, 130, 246, 0.22)"
                    : isActive
                    ? "#1e293b"
                    : "transparent",
                  color: isSelected ? "#93c5fd" : isActive ? "#f8fafc" : "#cbd5e1",
                  fontSize: compact ? 11 : 13,
                  fontFamily: "inherit",
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {opt.label}
                </span>
                {isSelected && (
                  <span style={{ flexShrink: 0, fontSize: 11, color: "#60a5fa" }}>✓</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
