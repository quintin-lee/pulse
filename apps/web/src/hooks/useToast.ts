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

export interface NotificationItem {
  id: number;
  kind: ToastKind;
  text: string;
  timestamp: number;
  read: boolean;
  action?: ToastAction;
}

export interface ToastStyle {
  bg: string;
  border: string;
  color: string;
}

const MAX_TOASTS = 3;
export const MAX_NOTIFICATIONS = 50;

export function appendNotification(
  list: readonly NotificationItem[],
  item: NotificationItem,
): NotificationItem[] {
  return [item, ...list].slice(0, MAX_NOTIFICATIONS);
}

export function countUnread(list: readonly NotificationItem[]): number {
  let count = 0;
  for (const item of list) {
    if (!item.read) count += 1;
  }
  return count;
}

export function markNotificationRead(
  list: readonly NotificationItem[],
  id: number,
): NotificationItem[] {
  let changed = false;
  const next = list.map((item) => {
    if (item.id === id && !item.read) {
      changed = true;
      return { ...item, read: true };
    }
    return item;
  });
  return changed ? next : (list as NotificationItem[]);
}

export function markAllNotificationsRead(
  list: readonly NotificationItem[],
): NotificationItem[] {
  if (!list.some((item) => !item.read)) return list as NotificationItem[];
  return list.map((item) => (item.read ? item : { ...item, read: true }));
}

export function formatNotificationTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function getToastStyle(kind: ToastKind): ToastStyle {
  if (kind === "success") {
    return {
      bg: "var(--tone-success-bg)",
      border: "var(--tone-success-border)",
      color: "var(--tone-success-text)",
    };
  }
  if (kind === "warning") {
    return {
      bg: "var(--tone-warning-bg)",
      border: "var(--tone-warning-border)",
      color: "var(--tone-warning-text)",
    };
  }
  if (kind === "error") {
    return {
      bg: "var(--tone-danger-bg)",
      border: "var(--tone-danger-border)",
      color: "var(--tone-danger-text)",
    };
  }
  return {
    bg: "var(--tone-info-bg)",
    border: "var(--tone-info-border)",
    color: "var(--tone-info-text)",
  };
}

function toastDuration(kind: ToastKind, hasAction = false): number {
  if (hasAction) return 7000;
  return kind === "error" || kind === "warning" ? 5500 : 3200;
}

/** 堆叠式右下通知队列（最多同时保留 3 条，悬停暂停自动消失）+ 通知中心历史 */
export function useToast() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const toastsRef = useRef<ToastMessage[]>([]);
  const notificationsRef = useRef<NotificationItem[]>([]);
  const timersRef = useRef<Map<number, number>>(new Map());
  const seqRef = useRef(0);

  const commitToasts = useCallback((next: ToastMessage[]) => {
    toastsRef.current = next;
    setToasts(next);
  }, []);

  const clearTimer = useCallback((id: number) => {
    const t = timersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
  }, []);

  const removeToast = useCallback(
    (id: number) => {
      clearTimer(id);
      commitToasts(toastsRef.current.filter((item) => item.id !== id));
    },
    [clearTimer, commitToasts],
  );

  const dismissToast = removeToast;

  const scheduleTimer = useCallback(
    (id: number, delayMs: number) => {
      clearTimer(id);
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        const next = toastsRef.current.filter((item) => item.id !== id);
        toastsRef.current = next;
        setToasts(next);
      }, delayMs);
      timersRef.current.set(id, timer);
    },
    [clearTimer],
  );

  const pushToast = useCallback(
    (kind: ToastKind, text: string, action?: ToastAction) => {
      const prev = toastsRef.current;
      const newest = prev[prev.length - 1];
      if (!action && newest && !newest.action && newest.kind === kind && newest.text === text) {
        scheduleTimer(newest.id, toastDuration(kind, false));
        return;
      }
      const id = ++seqRef.current;
      scheduleTimer(id, toastDuration(kind, Boolean(action)));
      let next = [...prev, { id, kind, text, ...(action ? { action } : {}) }];
      if (next.length > MAX_TOASTS) {
        const evicted = next.slice(0, next.length - MAX_TOASTS);
        for (const item of evicted) clearTimer(item.id);
        next = next.slice(next.length - MAX_TOASTS);
      }
      commitToasts(next);
      const notification: NotificationItem = {
        id,
        kind,
        text,
        timestamp: Date.now(),
        read: false,
        ...(action ? { action } : {}),
      };
      const nextNotifications = appendNotification(notificationsRef.current, notification);
      notificationsRef.current = nextNotifications;
      setNotifications(nextNotifications);
    },
    [clearTimer, commitToasts, scheduleTimer],
  );

  const pauseToast = useCallback(
    (id: number) => {
      clearTimer(id);
    },
    [clearTimer],
  );

  const resumeToast = useCallback(
    (id: number) => {
      if (toastsRef.current.some((item) => item.id === id)) {
        scheduleTimer(id, 1800);
      }
    },
    [scheduleTimer],
  );

  const markNotificationReadById = useCallback((id: number) => {
    const next = markNotificationRead(notificationsRef.current, id);
    if (next === notificationsRef.current) return;
    notificationsRef.current = next;
    setNotifications(next);
  }, []);

  const markAllNotificationsReadState = useCallback(() => {
    const next = markAllNotificationsRead(notificationsRef.current);
    if (next === notificationsRef.current) return;
    notificationsRef.current = next;
    setNotifications(next);
  }, []);

  const clearNotifications = useCallback(() => {
    notificationsRef.current = [];
    setNotifications([]);
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  return {
    toasts,
    notifications,
    unreadCount: countUnread(notifications),
    pushToast,
    dismissToast,
    pauseToast,
    resumeToast,
    markNotificationRead: markNotificationReadById,
    markAllNotificationsRead: markAllNotificationsReadState,
    clearNotifications,
  };
}
