import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { filterPaletteCommands, type PaletteCommand } from "../hooks/interactionUtils";
import { IconSearch } from "./Icons";

interface Props {
  open: boolean;
  commands: readonly PaletteCommand[];
  rightTabCount?: number;
  onClose: () => void;
}

export default function CommandPaletteModal({
  open,
  commands,
  rightTabCount = 6,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const filtered = useMemo(() => filterPaletteCommands(commands, query), [commands, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const firstEnabled = commands.findIndex((c) => !c.disabled);
    setActiveIdx(firstEnabled >= 0 ? firstEnabled : 0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open, commands]);

  useEffect(() => {
    if (!open) return;
    const firstEnabled = filtered.findIndex((c) => !c.disabled);
    setActiveIdx(firstEnabled >= 0 ? firstEnabled : 0);
  }, [query, open, filtered]);

  useEffect(() => {
    if (!open || activeIdx < 0) return;
    itemRefs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIdx]);

  const execute = useCallback(
    (cmd: PaletteCommand | undefined) => {
      if (!cmd || cmd.disabled) return;
      onClose();
      cmd.run();
    },
    [onClose],
  );

  const move = useCallback(
    (dir: 1 | -1) => {
      const len = filtered.length;
      if (len === 0) return;
      let idx = activeIdx;
      for (let i = 0; i < len; i++) {
        idx = (idx + dir + len) % len;
        if (!filtered[idx]?.disabled) {
          setActiveIdx(idx);
          return;
        }
      }
    },
    [filtered, activeIdx],
  );

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(filtered[activeIdx]);
    }
  };

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      style={{ alignItems: "flex-start", paddingTop: "11vh" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cmd-palette-card"
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        onKeyDown={handleKeyDown}
      >
        <div className="cmd-palette-input-row">
          <IconSearch size={15} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder="输入命令、切换标签、板卡预设或示例固件…"
            onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
          />
          <span className="cmd-palette-kbd">Esc</span>
        </div>

        <div className="cmd-palette-list" role="listbox">
          {filtered.length === 0 ? (
            <div className="cmd-palette-empty">未找到匹配命令或示例</div>
          ) : (
            filtered.map((cmd, idx) => {
              const showGroup = idx === 0 || filtered[idx - 1]?.group !== cmd.group;
              const isActive = idx === activeIdx;
              return (
                <>
                  {showGroup && (
                    <div key={`g-${cmd.group}-${idx}`} className="cmd-palette-group">
                      {cmd.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    key={cmd.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    disabled={cmd.disabled}
                    className={`cmd-palette-item${isActive ? " active" : ""}${cmd.disabled ? " disabled" : ""}`}
                    onMouseEnter={() => {
                      if (!cmd.disabled) setActiveIdx(idx);
                    }}
                    onClick={() => execute(cmd)}
                  >
                    <span className="cmd-palette-item-main">
                      <span className="cmd-palette-item-label">{cmd.label}</span>
                      {cmd.subtitle && (
                        <span className="cmd-palette-item-sub">{cmd.subtitle}</span>
                      )}
                    </span>
                    {cmd.shortcut && <span className="cmd-palette-kbd">{cmd.shortcut}</span>}
                  </button>
                </>
              );
            })
          )}
        </div>

        <div className="cmd-palette-footer">
          F5 运行/暂停 · F10 单步 · Shift+F5 复位 · Ctrl+J 底部抽屉 · Ctrl+\\ 专注模式 · Alt+1..{rightTabCount} 右侧标签 · Ctrl+滚轮 缩放板卡
        </div>
      </div>
    </div>
  );
}
