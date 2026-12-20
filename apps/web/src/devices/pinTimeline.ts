import { ArchId, EventKind, type SimEvent } from "../backend/protocol";
import { parsePin, type ParsedPin } from "../board/schema";

/** 扁平 GPIO 位图最大字节数（覆盖 STM32F4 144pin=18B、ESP32 49pin=7B、8051 32pin=4B） */
export const MAX_GPIO_BYTES = 18;

/**
 * 将单条 PinChange 事件增量应用到扁平 GPIO 位图：
 * - 非 MCS51 且带 pinOrSub 时视为 Wire v2 单引脚事件（pinId = ev.pinOrSub, value = 0|1）
 * - 否则视为 8051 端口整字节事件（byteIdx = ev.port, value = 0..255）
 */
export function applyPinChangeToBitmap(
  pins: Uint8Array,
  ev: SimEvent,
  archId: number = ArchId.Mcs51,
): { byteIdx: number; oldVal: number; newVal: number } | null {
  if (ev.kind !== EventKind.PinChange) return null;
  if (archId !== ArchId.Mcs51 && ev.pinOrSub !== undefined) {
    const pinId = ev.pinOrSub;
    const byteIdx = pinId >> 3;
    if (byteIdx >= pins.length) return null;
    const mask = 1 << (pinId & 7);
    const oldVal = pins[byteIdx];
    const newVal = ev.value ? (oldVal | mask) : (oldVal & ~mask);
    if (oldVal === newVal) return null;
    pins[byteIdx] = newVal;
    return { byteIdx, oldVal, newVal };
  }
  const byteIdx = ev.port;
  if (byteIdx >= pins.length) return null;
  const oldVal = pins[byteIdx];
  const newVal = ev.value & 0xff;
  if (oldVal === newVal) return null;
  pins[byteIdx] = newVal;
  return { byteIdx, oldVal, newVal };
}

/** 按全局 pinId 读取扁平位图电平（0/1） */
export function pinLevelById(pins: ArrayLike<number>, pinId: number): number {
  return ((pins[pinId >> 3] ?? 0) >> (pinId & 7)) & 1;
}

/**
 * 按时间顺序遍历一帧内 GPIO 引脚电平时间线（兼容 8051 P0..P3 与 Wire v2 STM32/ESP32）。
 *
 * - `onSegment(dt, pins)`：在两次引脚变化之间回调一次，dt 为该段持续的周期数，
 *   pins 为该段内扁平引脚位图（只读视图，回调返回后会被修改，不要保存引用）。
 * - `onChange(byteIdx, oldVal, newVal, cycle)`：每个 PinChange 事件回调一次，用于边沿解码
 *   （移位寄存器时钟、步进电机相序等）。
 *
 * 帧尾剩余周期也会作为最后一段回调。
 */
export function walkPinTimeline(
  events: readonly SimEvent[],
  prevPins: Uint8Array,
  frameCycles: number,
  onSegment?: (dt: number, pins: Uint8Array) => void,
  onChange?: (byteIdx: number, oldVal: number, newVal: number, cycle: number) => void,
  archId: number = ArchId.Mcs51,
): void {
  const len = Math.max(4, prevPins.length, archId === ArchId.Mcs51 ? 4 : MAX_GPIO_BYTES);
  const pins = new Uint8Array(len);
  pins.set(prevPins.subarray(0, len));
  let last = 0;
  for (const ev of events) {
    if (ev.kind !== EventKind.PinChange) continue;
    const at = Math.min(Math.max(ev.cycleOffset, last), Math.max(frameCycles, last));
    if (onSegment && at > last) onSegment(at - last, pins);
    last = at;
    const diff = applyPinChangeToBitmap(pins, ev, archId);
    if (diff) {
      onChange?.(diff.byteIdx, diff.oldVal, diff.newVal, at);
    }
  }
  if (onSegment && frameCycles > last) onSegment(frameCycles - last, pins);
}

/** 读取引脚电平（0/1） */
export function pinLevel(pins: ArrayLike<number>, port: number, bit: number): number {
  return (pins[port] >> bit) & 1;
}

/** 解析通用引脚名（P0.0..P3.7 / PA0..PE15 / GPIO0..GPIO48），非法输入抛错 */
export function parsePinName(name: string): ParsedPin {
  return parsePin(name);
}

/** 平滑追踪：新值按系数混合，模拟人眼余辉 / 机械惯性 */
export function smooth(prev: number, next: number, keep: number): number {
  return prev * keep + next * (1 - keep);
}

/** 画布公用：带圆角的器件底板 + 标题 */
export function drawDevicePanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
): void {
  ctx.fillStyle = "#181a1f";
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 10);
  ctx.fill();
  ctx.fillStyle = "#94a3b8";
  ctx.font = "10px ui-monospace, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(title, x + 10, y + 15);
}
