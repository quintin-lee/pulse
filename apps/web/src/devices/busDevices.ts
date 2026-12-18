import { drawDevicePanel } from "./pinTimeline";
import type { VirtualDevice } from "./types";

/**
 * 总线器件（DS18B20 / AT24C02 / DS1302）的协议状态机运行在仿真核心内，
 * 前端只负责显示与交互：通过 setParam 写参数，通过轮询 getBusDeviceState 刷新显示。
 */
export interface BusDeviceHooks {
  setParam(key: string, value: number): void;
}

export type BusState = Record<string, string>;

export function parseBusState(text: string): BusState {
  const out: BusState = {};
  for (const part of text.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}

export abstract class BusDeviceBase implements VirtualDevice {
  public readonly id: string;
  protected state: BusState = {};
  protected x: number;
  protected y: number;

  constructor(
    id: string,
    x: number,
    y: number,
    protected hooks: BusDeviceHooks,
    readonly size: { w: number; h: number },
  ) {
    this.id = id;
    this.x = x;
    this.y = y;
  }

  /** 由宿主轮询核心状态后写入；返回 true 表示显示内容有变化 */
  public applyState(text: string): boolean {
    if (!text) return false;
    const next = parseBusState(text);
    const changed = JSON.stringify(next) !== JSON.stringify(this.state);
    this.state = next;
    return changed;
  }

  public update() {
    // 协议在核心内完成，无需逐帧解析引脚事件
  }

  public reset() {
    // 外部芯片不随 MCU 复位丢失状态
  }

  protected inside(px: number, py: number, rx: number, ry: number, rw: number, rh: number): boolean {
    return px >= this.x + rx && px <= this.x + rx + rw && py >= this.y + ry && py <= this.y + ry + rh;
  }

  public hitTest(px: number, py: number): boolean {
    return this.inside(px, py, 0, 0, this.size.w, this.size.h);
  }

  public onPointerDown(_px: number, _py: number): boolean {
    return false;
  }

  public onWheel(_px: number, _py: number, _deltaY: number): boolean {
    return false;
  }

  public abstract render(ctx: CanvasRenderingContext2D): void;
}

function drawButton(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, label: string) {
  ctx.fillStyle = "#2a2e37";
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 5);
  ctx.fill();
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "bold 11px ui-sans-serif, system-ui";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + w / 2, y + h / 2 + 0.5);
  ctx.textBaseline = "alphabetic";
}

/* ---------------------------------- DS18B20 ---------------------------------- */

export const DS18B20_SIZE = { w: 180, h: 96 } as const;

export class Ds18b20Device extends BusDeviceBase {
  private tempMc: number;
  private dqLabel: string;

  constructor(id: string, x: number, y: number, dq: string, hooks: BusDeviceHooks, initialTempMc = 25000) {
    super(id, x, y, hooks, DS18B20_SIZE);
    this.dqLabel = dq;
    this.tempMc = initialTempMc;
    hooks.setParam("temp_mc", initialTempMc);
  }

  public applyState(text: string): boolean {
    const changed = super.applyState(text);
    const t = Number(this.state.temp_mc);
    if (Number.isFinite(t)) this.tempMc = t;
    return changed;
  }

  private setTemp(mc: number) {
    this.tempMc = Math.max(-55000, Math.min(125000, Math.round(mc)));
    this.hooks.setParam("temp_mc", this.tempMc);
  }

  public getSnapshot(): { tempMc: number; res: string; converting: boolean; dq: string } {
    return {
      tempMc: this.tempMc,
      res: this.state.res ?? "--",
      converting: this.state.converting === "1",
      dq: this.dqLabel,
    };
  }

  public adjustTemp(deltaMc: number) {
    this.setTemp(this.tempMc + deltaMc);
  }

  public onPointerDown(px: number, py: number): boolean {
    if (this.inside(px, py, 120, 30, 24, 24)) {
      this.setTemp(this.tempMc - 500);
      return true;
    }
    if (this.inside(px, py, 148, 30, 24, 24)) {
      this.setTemp(this.tempMc + 500);
      return true;
    }
    return false;
  }

  public onWheel(px: number, py: number, deltaY: number): boolean {
    if (!this.hitTest(px, py)) return false;
    this.setTemp(this.tempMc + (deltaY < 0 ? 500 : -500));
    return true;
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this;
    const { w, h } = this.size;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, `DS18B20  DQ ${this.dqLabel}`);

    // 温度计图标
    const ratio = (this.tempMc + 55000) / 180000;
    ctx.fillStyle = "#0f1115";
    ctx.beginPath();
    ctx.roundRect(x + 14, y + 24, 12, 50, 6);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + 20, y + 78, 9, 0, Math.PI * 2);
    ctx.fill();
    const hot = this.tempMc >= 40000 ? "#f87171" : this.tempMc <= 0 ? "#60a5fa" : "#fbbf24";
    ctx.fillStyle = hot;
    const fillH = Math.max(4, 46 * ratio);
    ctx.fillRect(x + 17, y + 72 - fillH, 6, fillH);
    ctx.beginPath();
    ctx.arc(x + 20, y + 78, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 20px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.fillText(`${(this.tempMc / 1000).toFixed(1)}°C`, x + 36, y + 50);
    ctx.font = "9px ui-monospace, monospace";
    ctx.fillStyle = "#94a3b8";
    const res = this.state.res ? `${this.state.res}-bit` : "--";
    const conv = this.state.converting === "1" ? " · 转换中" : "";
    ctx.fillText(`${res}${conv}`, x + 36, y + 68);
    ctx.fillStyle = "#64748b";
    ctx.fillText("滚轮/按钮 ±0.5°C", x + 36, y + 86);

    drawButton(ctx, x + 120, y + 30, 24, 24, "−");
    drawButton(ctx, x + 148, y + 30, 24, 24, "+");
    ctx.restore();
  }
}

/* ---------------------------------- AT24C02 ---------------------------------- */

export const AT24C02_SIZE = { w: 284, h: 120 } as const;

export class At24c02Device extends BusDeviceBase {
  private pinsLabel: string;
  private addr: number;

  constructor(id: string, x: number, y: number, scl: string, sda: string, addr: number, hooks: BusDeviceHooks) {
    super(id, x, y, hooks, AT24C02_SIZE);
    this.pinsLabel = `SCL ${scl} SDA ${sda}`;
    this.addr = addr;
  }

  public getSnapshot(): { addr: number; ptr: number; mem: string } {
    const ptr = Number(this.state.ptr ?? -1);
    return {
      addr: this.addr,
      ptr: Number.isFinite(ptr) ? ptr : -1,
      mem: this.state.mem ?? "",
    };
  }

  public clearMem() {
    this.hooks.setParam("clear", 0);
  }

  public onPointerDown(px: number, py: number): boolean {
    if (this.inside(px, py, 236, 4, 40, 18)) {
      this.hooks.setParam("clear", 0);
      return true;
    }
    return false;
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this;
    const { w, h } = this.size;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, `AT24C02 @0x${(0x50 | this.addr).toString(16).toUpperCase()}  ${this.pinsLabel}`);
    drawButton(ctx, x + 236, y + 4, 40, 18, "清空");

    const mem = this.state.mem ?? "";
    const ptr = Number(this.state.ptr ?? -1);
    ctx.font = "10px ui-monospace, monospace";
    ctx.textAlign = "left";
    // 前 32 字节 hex dump（4 行 × 8 字节）
    for (let row = 0; row < 4; row++) {
      const base = row * 8;
      ctx.fillStyle = "#64748b";
      ctx.fillText(base.toString(16).toUpperCase().padStart(2, "0"), x + 10, y + 38 + row * 15);
      for (let col = 0; col < 8; col++) {
        const addr = base + col;
        const byte = mem.slice(addr * 2, addr * 2 + 2) || "--";
        const px = x + 32 + col * 22;
        const py = y + 38 + row * 15;
        if (addr === ptr) {
          ctx.fillStyle = "rgba(59,130,246,0.35)";
          ctx.fillRect(px - 2, py - 10, 19, 13);
        }
        ctx.fillStyle = byte === "FF" ? "#475569" : "#e2e8f0";
        ctx.fillText(byte, px, py);
      }
    }
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`PTR ${ptr >= 0 ? `0x${ptr.toString(16).toUpperCase().padStart(2, "0")}` : "--"}`, x + 210, y + 38);
    let used = 0;
    for (let i = 0; i + 1 < mem.length; i += 2) if (mem.slice(i, i + 2) !== "FF") used++;
    ctx.fillText(`非空 ${used}B`, x + 210, y + 53);
    ctx.fillStyle = "#64748b";
    ctx.fillText("256B · 8B/页", x + 210, y + 68);
    ctx.fillText("显示 0x00-0x1F", x + 10, y + h - 8);
    ctx.restore();
  }
}

/* ---------------------------------- DS1302 ----------------------------------- */

export const DS1302_SIZE = { w: 210, h: 96 } as const;

/** 本地墙上时间（不含时区）对应的 Unix 秒，作为 DS1302 的朴素时间 */
export function localNaiveEpoch(date = new Date()): number {
  return Math.floor(date.getTime() / 1000) - date.getTimezoneOffset() * 60;
}

export class Ds1302Device extends BusDeviceBase {
  private pinsLabel: string;

  constructor(id: string, x: number, y: number, rst: string, sclk: string, io: string, hooks: BusDeviceHooks) {
    super(id, x, y, hooks, DS1302_SIZE);
    this.pinsLabel = `RST ${rst} CLK ${sclk} IO ${io}`;
  }

  public getSnapshot(): { time: string; halt: boolean; wp: boolean } {
    return {
      time: this.state.time ?? "",
      halt: this.state.halt === "1",
      wp: this.state.wp === "1",
    };
  }

  public syncNow() {
    this.hooks.setParam("epoch", localNaiveEpoch());
  }

  public onPointerDown(px: number, py: number): boolean {
    if (this.inside(px, py, 140, 62, 62, 24)) {
      this.hooks.setParam("epoch", localNaiveEpoch());
      return true;
    }
    return false;
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this;
    const { w, h } = this.size;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, `DS1302  ${this.pinsLabel}`);
    const [date = "----", time = "--:--:--"] = (this.state.time ?? "").split(" ");
    ctx.fillStyle = "#0b1a12";
    ctx.beginPath();
    ctx.roundRect(x + 10, y + 24, 124, 42, 5);
    ctx.fill();
    ctx.fillStyle = "#4ade80";
    ctx.font = "bold 18px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.fillText(time, x + 18, y + 51);
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(date, x + 140, y + 40);
    const halt = this.state.halt === "1";
    const wp = this.state.wp === "1";
    ctx.fillStyle = halt ? "#f87171" : "#4ade80";
    ctx.fillText(halt ? "CH 停振" : "运行中", x + 140, y + 54);
    ctx.fillStyle = wp ? "#fbbf24" : "#64748b";
    ctx.fillText(wp ? "写保护" : "可写", x + 10, y + 84);
    drawButton(ctx, x + 140, y + 62, 62, 24, "同步时间");
    ctx.restore();
  }
}
