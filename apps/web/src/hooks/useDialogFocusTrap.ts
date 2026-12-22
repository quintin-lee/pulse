import type { RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { FOCUSABLE_SELECTOR, resolveTabCycleTarget } from "./focusTrapUtils";

export interface DialogFocusTrapOptions {
  initialFocusRef?: RefObject<HTMLElement>;
  handleEscape?: boolean;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getAttribute("aria-hidden") !== "true" && el.offsetParent !== null,
  );
}

/**
 * Keep keyboard Tab focus trapped inside an open dialog, support Escape close,
 * and restore focus back to the trigger element on unmount/close.
 */
export function useDialogFocusTrap(
  open: boolean,
  dialogRef: RefObject<HTMLElement>,
  onClose: () => void,
  options?: DialogFocusTrapOptions,
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const initialFocusRefHolder = useRef(options?.initialFocusRef);
  initialFocusRefHolder.current = options?.initialFocusRef;
  const handleEscape = options?.handleEscape ?? true;

  useLayoutEffect(() => {
    if (!open) return;
    const prevActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusInitial = () => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const targetRef = initialFocusRefHolder.current;
      if (targetRef?.current && dialog.contains(targetRef.current)) {
        targetRef.current.focus();
        return;
      }
      const focusable = getFocusableElements(dialog);
      if (focusable.length > 0) {
        focusable[0].focus();
      } else {
        dialog.focus();
      }
    };

    focusInitial();
    const rafId = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (dialog && !dialog.contains(document.activeElement)) {
        focusInitial();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (handleEscape && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      const currentIdx = active ? focusable.indexOf(active) : -1;
      const nextIdx = resolveTabCycleTarget(focusable.length, currentIdx, e.shiftKey);
      if (nextIdx >= 0) {
        e.preventDefault();
        focusable[nextIdx]?.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener("keydown", onKeyDown, true);
      if (prevActive && prevActive.isConnected) {
        requestAnimationFrame(() => {
          if (!document.querySelector('[role="dialog"]') && prevActive.isConnected) {
            prevActive.focus();
          }
        });
      }
    };
  }, [open, dialogRef, handleEscape]);
}
