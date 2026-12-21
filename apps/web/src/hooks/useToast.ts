import { useCallback, useEffect, useRef, useState } from "preact/hooks";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastMessage {
  id: number;
  kind: ToastKind;
  text: string;
  action?: ToastAction;
}

export interface ToastStyle {
  bg: string;
  border: string;
  color: string;
}

const MAX_TOASTS = 3;

export function getToastStyle(kind: ToastKind): ToastStyle {
  if (kind === "success") {
    return { bg: "rgba(22, 163, 74, 0.22)", border: "#22c55e", color: "#bbf7d0" };
  }
  if (kind === "warning") {
    return { bg: "rgba(245, 158, 11, 0.22)", border: "#f59e0b", color: "#fde68a" };
  }
  if (kind === "error") {
    return { bg: "rgba(220, 38, 38, 0.24)", border: "#ef4444", color: "#fecaca" };
  }
  return { bg: "rgba(59, 130, 246, 0.2)", border: "#3b82f6", color: "#bfdbfe" };
}

function toastDuration(kind: ToastKind, hasAction = false): number {
  if (hasAction) return 7000;
  return kind === "error" || kind === "warning" ? 5500 : 3200;
}

/** 堆叠式顶部/右下通知队列（最多同时保留 3 条，悬停暂停自动消失） */
export function useToast() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const timersRef = useRef<Map<number, number>>(new Map());
  const seqRef = useRef(0);

  const clearTimer = useCallback((id: number) => {
    const t = timersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
  }, []);

  const dismissToast = useCallback(
    (id: number) => {
      clearTimer(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    },
    [clearTimer],
  );

  const scheduleTimer = useCallback(
    (id: number, delayMs: number) => {
      clearTimer(id);
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, delayMs);
      timersRef.current.set(id, timer);
    },
    [clearTimer],
  );

  const pushToast = useCallback(
    (kind: ToastKind, text: string, action?: ToastAction) => {
      setToasts((prev) => {
        const newest = prev[prev.length - 1];
        if (!action && newest && !newest.action && newest.kind === kind && newest.text === text) {
          scheduleTimer(newest.id, toastDuration(kind, false));
          return prev;
        }
        const id = ++seqRef.current;
        scheduleTimer(id, toastDuration(kind, Boolean(action)));
        const next = [...prev, { id, kind, text, ...(action ? { action } : {}) }];
        if (next.length > MAX_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_TOASTS);
          for (const item of evicted) clearTimer(item.id);
          return next.slice(next.length - MAX_TOASTS);
        }
        return next;
      });
    },
    [clearTimer, scheduleTimer],
  );

  const pauseToast = useCallback(
    (id: number) => {
      clearTimer(id);
    },
    [clearTimer],
  );

  const resumeToast = useCallback(
    (id: number) => {
      setToasts((prev) => {
        if (prev.some((item) => item.id === id)) {
          scheduleTimer(id, 1800);
        }
        return prev;
      });
    },
    [scheduleTimer],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  return { toasts, pushToast, dismissToast, pauseToast, resumeToast };
}
