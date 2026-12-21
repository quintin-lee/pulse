import { EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import type { VirtualDevice } from "./types";

export interface OledSsd1306Config {
  id?: string;
  x: number;
  y: number;
  i2cAddr?: number;
  color?: string;
}

/** 128x64 SSD1306 I2C OLED 虚拟外设（消费 EventKind.I2cTx 事件渲染单色点阵） */
export class OledSsd1306Device implements VirtualDevice {
  public readonly id: string;
  private x: number;
  private y: number;
  private i2cAddr: number;
  private color: string;

  private gddram = new Uint8Array(128 * 8);
  private expectControl = true;
  private isDataStream = false;
  private col = 0;
  private page = 0;
  private colStart = 0;
  private colEnd = 127;
  private pageStart = 0;
  private pageEnd = 7;
  private pendingCmdArgs = 0;
  private lastCmd = 0;
  private displayOn = true;
  private inverted = false;

  constructor(cfg: OledSsd1306Config) {
    this.id = cfg.id ?? "oled-ssd1306";
    this.x = cfg.x;
    this.y = cfg.y;
    this.i2cAddr = cfg.i2cAddr ?? 0x3c;
    this.color = cfg.color ?? "#38bdf8";
  }

  public getSnapshot(): {
    gddram: Uint8Array;
    displayOn: boolean;
    inverted: boolean;
    color: string;
    i2cAddr: number;
  } {
    return {
      gddram: this.gddram,
      displayOn: this.displayOn,
      inverted: this.inverted,
      color: this.color,
      i2cAddr: this.i2cAddr,
    };
  }

  public reset(): void {
    this.gddram.fill(0);
    this.expectControl = true;
    this.isDataStream = false;
    this.col = 0;
    this.page = 0;
    this.colStart = 0;
    this.colEnd = 127;
    this.pageStart = 0;
    this.pageEnd = 7;
    this.pendingCmdArgs = 0;
    this.lastCmd = 0;
    this.displayOn = true;
    this.inverted = false;
  }

  public clearDirect(): void {
    this.gddram.fill(0);
    this.displayOn = true;
  }

  public writePageBytesDirect(page: number, col: number, bytes: readonly number[]): void {
    const p = Math.max(0, Math.min(7, Math.trunc(page)));
    const startCol = Math.max(0, Math.trunc(col));
    for (let i = 0; i < bytes.length; i++) {
      const c = startCol + i;
      if (c >= 128) break;
      this.gddram[p * 128 + c] = bytes[i] & 0xff;
    }
    this.displayOn = true;
  }

  private handleByte(byte: number): void {
    // 兼容简单控制帧头：0x00=命令流, 0x40=显存数据流
    if (this.expectControl && (byte === 0x00 || byte === 0x40)) {
      this.isDataStream = byte === 0x40;
      this.expectControl = false;
      return;
    }

    if (this.isDataStream) {
      const idx = this.page * 128 + this.col;
      if (idx >= 0 && idx < this.gddram.length) {
        this.gddram[idx] = byte & 0xff;
      }
      this.col++;
      if (this.col > this.colEnd) {
        this.col = this.colStart;
        this.page++;
        if (this.page > this.pageEnd) {
          this.page = this.pageStart;
        }
      }
      return;
    }

    // 命令解码（列/页寻址与开关）
    if (this.pendingCmdArgs > 0) {
      this.pendingCmdArgs--;
      if (this.lastCmd === 0x21) {
        if (this.pendingCmdArgs === 1) this.colStart = byte & 0x7f;
        else {
          this.colEnd = Math.min(127, byte & 0x7f);
          this.col = this.colStart;
        }
      } else if (this.lastCmd === 0x22) {
        if (this.pendingCmdArgs === 1) this.pageStart = byte & 7;
        else {
          this.pageEnd = Math.min(7, byte & 7);
          this.page = this.pageStart;
        }
      }
      return;
    }

    if (byte === 0xae) this.displayOn = false;
    else if (byte === 0xaf) this.displayOn = true;
    else if (byte === 0xa6) this.inverted = false;
    else if (byte === 0xa7) this.inverted = true;
    else if ((byte & 0xf8) === 0xb0) this.page = byte & 0x07;
    else if (byte <= 0x0f) this.col = (this.col & 0xf0) | (byte & 0x0f);
    else if ((byte & 0xf0) === 0x10) this.col = (this.col & 0x0f) | ((byte & 0x0f) << 4);
    else if (byte === 0x21 || byte === 0x22) {
      this.lastCmd = byte;
      this.pendingCmdArgs = 2;
    }
  }

  public update(
    events: readonly SimEvent[],
    _prevPins: Uint8Array,
    _snapshot: CpuSnapshot,
    _frameCycles: number,
  ): void {
    for (const ev of events) {
      if (ev.kind !== EventKind.I2cTx) continue;
      const addr = ev.pinOrSub ?? 0x3c;
      if (addr !== this.i2cAddr && addr !== 0) continue;
      const b = ev.value & 0xff;
      // 显式重同步标记 bit 8..9 (0x100 = START/CTRL reset) 若扩展推送也兼容
      if ((ev.value & 0x100) !== 0) {
        this.expectControl = true;
      }
      this.handleByte(b);
    }
  }

  public render(ctx: CanvasRenderingContext2D): void {
    const w = 276;
    const h = 158;
    const screenX = this.x + 10;
    const screenY = this.y + 22;

    ctx.save();
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(this.x, this.y, w, h, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 11px ui-monospace, monospace";
    ctx.fillText(`SSD1306 OLED (0x${this.i2cAddr.toString(16).toUpperCase()})`, this.x + 10, this.y + 15);

    ctx.fillStyle = "#020617";
    ctx.fillRect(screenX, screenY, 256, 128);
    ctx.strokeStyle = "#1e293b";
    ctx.strokeRect(screenX, screenY, 256, 128);

    if (this.displayOn) {
      ctx.fillStyle = this.color;
      for (let page = 0; page < 8; page++) {
        for (let col = 0; col < 128; col++) {
          const byte = this.gddram[page * 128 + col];
          const bits = this.inverted ? (~byte & 0xff) : byte;
          if (bits === 0) continue;
          for (let bit = 0; bit < 8; bit++) {
            if ((bits & (1 << bit)) !== 0) {
              const px = screenX + col * 2;
              const py = screenY + (page * 8 + bit) * 2;
              ctx.fillRect(px, py, 2, 2);
            }
          }
        }
      }
    }
    ctx.restore();
  }
}
