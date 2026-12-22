import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";

interface Props {
  title: ComponentChildren;
  meta?: ComponentChildren;
  defaultOpen?: boolean;
  children: ComponentChildren;
}

/** 寄存器页可折叠分组：按钮带 aria-expanded，默认展开，解码器可设为默认收起 */
export default function CollapsibleSection({
  title,
  meta,
  defaultOpen = true,
  children,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`reg-section${open ? " open" : ""}`}>
      <button
        type="button"
        className="reg-section-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="reg-section-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        <span className="reg-section-title">{title}</span>
        {meta && <span className="reg-section-meta">{meta}</span>}
      </button>
      {open && <div className="reg-section-body">{children}</div>}
    </section>
  );
}
