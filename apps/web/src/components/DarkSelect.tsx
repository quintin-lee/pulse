import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";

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
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const [searchQuery, setSearchQuery] = useState("");
  const [menuStyle, setMenuStyle] = useState<Record<string, string | number> | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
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

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const placeTop =
      menuPlacement === "top"
        ? spaceAbove >= 120 || spaceAbove >= spaceBelow
        : spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(100, Math.min(300, placeTop ? spaceAbove : spaceBelow));
    const estWidth = Math.max(rect.width, menuRef.current?.offsetWidth ?? rect.width);
    const desiredLeft = menuAlign === "right" ? rect.right - estWidth : rect.left;
    const left = Math.max(8, Math.min(desiredLeft, vw - Math.min(estWidth, vw - 16) - 8));
    setMenuStyle({
      position: "fixed",
      zIndex: 1300,
      minWidth: `${Math.round(rect.width)}px`,
      maxWidth: `${Math.max(120, Math.min(380, vw - 16))}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      left: `${Math.round(left)}px`,
      ...(placeTop
        ? { bottom: `${Math.round(vh - rect.top + 4)}px`, top: "auto" }
        : { top: `${Math.round(rect.bottom + 4)}px`, bottom: "auto" }),
    });
  }, [menuAlign, menuPlacement]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuStyle(null);
      return;
    }
    updateMenuPosition();
    const onResize = () => updateMenuPosition();
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      updateMenuPosition();
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, updateMenuPosition, visibleOptions.length]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => updateMenuPosition());
  }, [open, updateMenuPosition, searchQuery]);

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

  return (
    <div ref={rootRef} className="dark-select" style={{ width, minWidth }}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        title={title ?? selectedOpt?.title}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`dark-select-trigger${compact ? " is-compact" : ""}${open ? " is-open" : ""}${isPlaceholder ? " is-placeholder" : ""}`}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={handleKeyDown}
      >
        <span className="dark-select-value">
          {selectedOpt ? selectedOpt.label : placeholder}
        </span>
        <span className={`dark-select-caret${open ? " is-open" : ""}`}>▾</span>
      </button>

      {open && (
        <div
          ref={menuRef}
          role="listbox"
          className="dark-select-menu"
          style={
            menuStyle ?? {
              ...(menuPlacement === "top"
                ? { bottom: "calc(100% + 4px)" }
                : { top: "calc(100% + 4px)" }),
              ...(menuAlign === "right" ? { right: 0 } : { left: 0 }),
              visibility: "hidden",
            }
          }
        >
          {searchable && (
            <div className="dark-select-search-wrap">
              <input
                ref={searchRef}
                type="text"
                value={searchQuery}
                placeholder={searchPlaceholder}
                className="dark-select-search"
                onInput={(e) => setSearchQuery((e.currentTarget as HTMLInputElement).value)}
                onKeyDown={handleKeyDown}
              />
            </div>
          )}

          {visibleOptions.length === 0 ? (
            <div className="dark-select-empty">无匹配项</div>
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
                      className={`dark-select-group${idx > 0 ? " has-sep" : ""}`}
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
                    className={`dark-select-option${compact ? " is-compact" : ""}${isSelected ? " is-selected" : ""}${isActive && !opt.disabled ? " is-active" : ""}`}
                    onMouseEnter={() => {
                      if (!opt.disabled) setActiveIdx(idx);
                    }}
                    onClick={() => commit(opt)}
                  >
                    <span style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {opt.label}
                      </span>
                      {opt.subtitle && (
                        <span className="dark-select-option-sub">{opt.subtitle}</span>
                      )}
                    </span>
                    {isSelected && <span className="dark-select-check">✓</span>}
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
