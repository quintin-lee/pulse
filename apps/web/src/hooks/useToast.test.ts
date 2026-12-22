import { describe, expect, it } from "vitest";
import {
  MAX_NOTIFICATIONS,
  appendNotification,
  countUnread,
  formatNotificationTime,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationItem,
} from "./useToast";

function makeNotification(id: number, read = false): NotificationItem {
  return {
    id,
    kind: "info",
    text: `通知 ${id}`,
    timestamp: 1_700_000_000_000 + id,
    read,
  };
}

describe("notification history helpers", () => {
  it("prepends new notifications and keeps only the latest entries", () => {
    let list: NotificationItem[] = [];
    for (let i = 1; i <= MAX_NOTIFICATIONS + 5; i++) {
      list = appendNotification(list, makeNotification(i));
    }
    expect(list).toHaveLength(MAX_NOTIFICATIONS);
    expect(list[0]?.id).toBe(MAX_NOTIFICATIONS + 5);
    expect(list[list.length - 1]?.id).toBe(6);
  });

  it("counts unread entries and marks one or all as read", () => {
    let list = [makeNotification(3), makeNotification(2), makeNotification(1, true)];
    expect(countUnread(list)).toBe(2);

    list = markNotificationRead(list, 2);
    expect(list.find((n) => n.id === 2)?.read).toBe(true);
    expect(countUnread(list)).toBe(1);

    list = markAllNotificationsRead(list);
    expect(countUnread(list)).toBe(0);
    expect(list.every((n) => n.read)).toBe(true);
  });

  it("formats notification timestamps as HH:MM:SS", () => {
    expect(formatNotificationTime(1_700_000_000_000)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("retains optional action metadata on notifications", () => {
    const onClick = () => {};
    const list = appendNotification([], {
      ...makeNotification(1),
      action: { label: "查看日志", onClick },
    });
    expect(list[0]?.action?.label).toBe("查看日志");
    expect(list[0]?.action?.onClick).toBe(onClick);
  });
});
