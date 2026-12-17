import { EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import type { VirtualDevice } from "./types";

export interface Lcd1602Config {
  id?: string;
  dataPort?: number; // 默认 P0
  ctrlPort?: number; // 默认 P2
  rsBit?: number;    // 默认 P2.6
  rwBit?: number;    // 默认 P2.5
  eBit?: number;     // 默认 P2.7
  x: number;
  y: number;
}

export class Lcd1602Device implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<Lcd1602Config>;
  private ddram = new Uint8Array(128).fill(0x20);
  private addr = 0;
  private increment = true;
  private displayOn = true;
  private cursorOn = false;

  constructor(config: Lcd1602Config) {
    this.cfg = {
      ...config,
      id: config.id ?? "lcd1602",
      dataPort: config.dataPort ?? 0,
      ctrlPort: config.ctrlPort ?? 2,
      rsBit: config.rsBit ?? 6,
      rwBit: config.rwBit ?? 5,
      eBit: config.eBit ?? 7,
    };
    this.id = this.cfg.id;
  }

  public reset() {
    this.ddram.fill(0x20);
    this.addr = 0;
    this.increment = true;
    this.displayOn = true;
    this.cursorOn = false;
  }

  public update(events: readonly SimEvent[], prevPins: Uint8Array) {
    const { dataPort, ctrlPort, rsBit, rwBit, eBit } = this.cfg;
    let curData = prevPins[dataPort];
    let curCtrl = prevPins[ctrlPort];

    for (const ev of events) {
      if (ev.kind !== EventKind.PinChange) continue;
      if (ev.port === dataPort) {
        curData = ev.value;
      } else if (ev.port === ctrlPort) {
        const prevE = (curCtrl >> eBit) & 1;
        const nextE = (ev.value >> eBit) & 1;
        curCtrl = ev.value;

        // HD44780 写周期在 E 引脚下降沿（1 -> 0）锁存数据
        if (prevE === 1 && nextE === 0) {
          const rw = (curCtrl >> rwBit) & 1;
          const rs = (curCtrl >> rsBit) & 1;
          if (rw === 0) {
            this.onWrite(rs === 1, curData);
          }
        }
      }
    }
  }

  private onWrite(isData: boolean, val: number) {
    if (!isData) {
      if (val === 0x01) {
        this.ddram.fill(0x20);
        this.addr = 0;
      } else if ((val & 0xFE) === 0x02) {
        this.addr = 0;
      } else if ((val & 0xFC) === 0x04) {
        this.increment = (val & 0x02) !== 0;
      } else if ((val & 0xF8) === 0x08) {
        this.displayOn = (val & 0x04) !== 0;
        this.cursorOn = (val & 0x02) !== 0;
      } else if ((val & 0x80) !== 0) {
        this.addr = val & 0x7F;
      }
    } else {
      this.ddram[this.addr & 0x7F] = val;
      this.addr = (this.addr + (this.increment ? 1 : -1)) & 0x7F;
    }
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this.cfg;
    ctx.save();

    // 黑色外框 + 经典黄绿背光屏
    ctx.fillStyle = "#1a1d21";
    ctx.beginPath();
    ctx.roundRect(x, y, 312, 92, 10);
    ctx.fill();

    ctx.fillStyle = "#8cb842";
    ctx.beginPath();
    ctx.roundRect(x + 12, y + 12, 288, 68, 4);
    ctx.fill();

    const rowBases = [0x00, 0x40];
    ctx.font = "bold 18px ui-monospace, 'Courier New', monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 16; c++) {
        const cx = x + 22 + c * 17;
        const cy = y + 20 + r * 30;

        // 隐约的 5×8 液晶底格
        ctx.fillStyle = "rgba(25, 45, 10, 0.12)";
        ctx.fillRect(cx - 6, cy, 13, 22);

        if (this.displayOn) {
          const code = this.ddram[rowBases[r] + c];
          const ch = code >= 0x20 && code <= 0x7E ? String.fromCharCode(code) : " ";
          ctx.fillStyle = "#182908";
          ctx.fillText(ch, cx + 0.5, cy + 12);

          // 下划线光标
          if (this.cursorOn && this.addr === rowBases[r] + c) {
            ctx.fillRect(cx - 6, cy + 20, 13, 2);
          }
        }
      }
    }
    ctx.restore();
  }
}
