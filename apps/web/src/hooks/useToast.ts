import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastMessage {
  id: number;
  kind: ToastKind;
  text: string;
}

export interface ToastStyle {
  bg: string;
  border: string;
  color: string;
}

/** 轻量级顶部浮层 Toast 状态管理 */
export function useToast() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const timerRef = useRef<number | null>(null);

  const pushToast = useCallback((kind: ToastKind, text: string) => {
    const id = Date.now() + Math.random();
    setToast({ id, kind, text });
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
      timerRef.current = null;
    }, 3500);
  }, []);

  const dismissToast = useCallback(() => {
    setToast(null);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const toastStyle: ToastStyle | null = useMemo(() => {
    if (!toast) return null;
    if (toast.kind === "success") {
      return { bg: "rgba(22, 163, 74, 0.22)", border: "#22c55e", color: "#bbf7d0" };
    }
    if (toast.kind === "warning") {
      return { bg: "rgba(245, 158, 11, 0.22)", border: "#f59e0b", color: "#fde68a" };
    }
    if (toast.kind === "error") {
      return { bg: "rgba(220, 38, 38, 0.24)", border: "#ef4444", color: "#fecaca" };
    }
    return { bg: "rgba(59, 130, 246, 0.2)", border: "#3b82f6", color: "#bfdbfe" };
  }, [toast]);

  return { toast, toastStyle, pushToast, dismissToast };
}
