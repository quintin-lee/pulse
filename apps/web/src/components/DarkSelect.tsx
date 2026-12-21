import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";

export interface DarkSelectOption {
  value: string;
  label: string;
  title?: string;
  group?: string;
  subtitle?: string;
  disabled?: boolean;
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
  searchable?: boolean;
  searchPlaceholder?: string;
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
  searchable = false,
  searchPlaceholder = "搜索…",
  menuPlacement = "bottom",
  menuAlign = "left",
}: Props) {
  const [open, setOpen] = useState(false);
  const [hoveredTrigger, setHoveredTrigger] = useState(false);
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const [searchQuery, setSearchQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedOpt = useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value],
  );
  const isPlaceholder = !selectedOpt || selectedOpt.value === "";

  const visibleOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!searchable || !q) return options;
    return options.filter((o) => {
      if (o.value === "") return false;
      const hay = `${o.label} ${o.group ?? ""} ${o.subtitle ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, searchable, searchQuery]);

  const moveActive = useCallback(
    (dir: 1 | -1) => {
      const len = visibleOptions.length;
      if (len === 0) return;
      let idx = activeIdx;
      for (let step = 0; step < len; step++) {
        idx = idx < 0 ? (dir === 1 ? 0 : len - 1) : (idx + dir + len) % len;
        if (!visibleOptions[idx]?.disabled) {
          setActiveIdx(idx);
          return;
        }
      }
    },
    [visibleOptions, activeIdx],
  );

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) {
      setSearchQuery("");
      return;
    }
    const selIdx = options.findIndex((o) => o.value === value);
    setActiveIdx(selIdx >= 0 ? selIdx : 0);
    if (searchable) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, searchable, options, value]);

  useEffect(() => {
    if (!open || activeIdx < 0) return;
    optionRefs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIdx]);

  useEffect(() => {
    if (!open || !searchable) return;
    const firstEnabled = visibleOptions.findIndex((o) => !o.disabled);
    setActiveIdx(firstEnabled);
  }, [searchQuery, open, searchable, visibleOptions]);

  const commit = useCallback(
    (opt: DarkSelectOption) => {
      if (opt.disabled) return;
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
      moveActive(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveActive(-1);
    } else if (e.key === "Enter" || (e.key === " " && !(e.target instanceof HTMLInputElement))) {
      e.preventDefault();
      const target = visibleOptions[activeIdx >= 0 ? activeIdx : 0];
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
            maxWidth: 380,
            maxHeight: 400,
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
          {searchable && (
            <div
              style={{
                position: "sticky",
                top: -4,
                zIndex: 2,
                background: "#111827",
                padding: "2px 2px 4px",
                borderBottom: "1px solid #1e293b",
                marginBottom: 2,
              }}
            >
              <input
                ref={searchRef}
                type="text"
                value={searchQuery}
                placeholder={searchPlaceholder}
                onInput={(e) => setSearchQuery((e.currentTarget as HTMLInputElement).value)}
                onKeyDown={handleKeyDown}
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "5px 8px",
                  borderRadius: 4,
                  border: "1px solid #334155",
                  background: "#090c11",
                  color: "#e2e8f0",
                  fontSize: 12,
                  fontFamily: "inherit",
                  outline: "none",
                }}
              />
            </div>
          )}

          {visibleOptions.length === 0 ? (
            <div style={{ padding: "10px 8px", fontSize: 12, color: "#64748b", textAlign: "center" }}>
              无匹配项
            </div>
          ) : (
            visibleOptions.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isActive = idx === activeIdx;
              const showGroupHeader =
                Boolean(opt.group) &&
                (idx === 0 || visibleOptions[idx - 1]?.group !== opt.group);
              return (
                <>
                  {showGroupHeader && (
                    <div
                      key={`grp-${opt.group}-${idx}`}
                      style={{
                        padding: "4px 8px 2px",
                        marginTop: idx > 0 ? 4 : 0,
                        borderTop: idx > 0 ? "1px solid #1e293b" : "none",
                        fontSize: 10,
                        fontWeight: 600,
                        color: "#38bdf8",
                        letterSpacing: 0.4,
                        userSelect: "none",
                      }}
                    >
                      {opt.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    key={opt.value || "__empty__"}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={opt.disabled || undefined}
                    disabled={opt.disabled}
                    title={opt.title}
                    onMouseEnter={() => {
                      if (!opt.disabled) setActiveIdx(idx);
                    }}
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
                        : isActive && !opt.disabled
                          ? "#1e293b"
                          : "transparent",
                      color: opt.disabled
                        ? "#475569"
                        : isSelected
                          ? "#93c5fd"
                          : isActive
                            ? "#f8fafc"
                            : "#cbd5e1",
                      fontSize: compact ? 11 : 13,
                      fontFamily: "inherit",
                      textAlign: "left",
                      cursor: opt.disabled ? "not-allowed" : "pointer",
                    }}
                  >
                    <span style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {opt.label}
                      </span>
                      {opt.subtitle && (
                        <span
                          style={{
                            fontSize: 10,
                            color: "#64748b",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            marginTop: 1,
                          }}
                        >
                          {opt.subtitle}
                        </span>
                      )}
                    </span>
                    {isSelected && (
                      <span style={{ flexShrink: 0, fontSize: 11, color: "#60a5fa" }}>✓</span>
                    )}
                  </button>
                </>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
