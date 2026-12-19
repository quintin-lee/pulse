import { EventKind, type SimEvent } from "../backend/protocol";
import { parsePin, type ParsedPin } from "../board/schema";

/**
 * 按时间顺序遍历一帧内 P0..P3 的引脚电平时间线。
 *
 * - `onSegment(dt, pins)`：在两次引脚变化之间回调一次，dt 为该段持续的机器周期数，
 *   pins 为该段内 4 个端口的电平（只读视图，回调返回后会被修改，不要保存引用）。
 * - `onChange(port, oldVal, newVal, cycle)`：每个 PinChange 事件回调一次，用于边沿解码
 *   （移位寄存器时钟、步进电机相序等）。
 *
 * 帧尾剩余周期也会作为最后一段回调。
 */
export function walkPinTimeline(
  events: readonly SimEvent[],
  prevPins: Uint8Array,
  frameCycles: number,
  onSegment?: (dt: number, pins: Uint8Array) => void,
  onChange?: (port: number, oldVal: number, newVal: number, cycle: number) => void,
): void {
  const pins = new Uint8Array(4);
  pins.set(prevPins.subarray(0, 4));
  let last = 0;
  for (const ev of events) {
    if (ev.kind !== EventKind.PinChange || ev.port > 3) continue;
    const at = Math.min(Math.max(ev.cycleOffset, last), Math.max(frameCycles, last));
    if (onSegment && at > last) onSegment(at - last, pins);
    last = at;
    const old = pins[ev.port];
    if (old !== ev.value) {
      pins[ev.port] = ev.value;
      onChange?.(ev.port, old, ev.value, at);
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
