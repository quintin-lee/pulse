import { EventKind, type SimEvent } from "../backend/protocol";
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
  /** 4-bit 接口模式（Function Set 0x28 后生效） */
  bitMode?: 4 | 8;
  /** 启用 CGRAM 8×5×8 自定义字符渲染 */
  cgram?: boolean;
}

const DDRAM_SIZE = 128;
const CGRAM_SIZE = 64; // 8 chars × 8 rows

export class Lcd1602Device implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<Lcd1602Config>;

  // DDRAM / CGRAM
  private ddram = new Uint8Array(DDRAM_SIZE).fill(0x20);
  private cgram = new Uint8Array(CGRAM_SIZE);

  // 控制器状态
  private addr = 0;
  private cgramMode = false;
  private increment = true;
  private displayOn = true;
  private cursorOn = false;
  private cursorBlink = false;

  // 4-bit 模式：先上 nibble 后下 nibble
  private nibbleHi = 0;
  private nibblePhase = 0; // 0 = 等待上 nibble, 1 = 等待下 nibble

  /** 读忙标志回写回调（loader.ts 连接 setPortIn） */
  public onLcdRead?: (port: number, value: number) => void;

  constructor(config: Lcd1602Config) {
    this.cfg = {
      id: config.id ?? "lcd1602",
      dataPort: config.dataPort ?? 0,
      ctrlPort: config.ctrlPort ?? 2,
      rsBit: config.rsBit ?? 6,
      rwBit: config.rwBit ?? 5,
      eBit: config.eBit ?? 7,
      bitMode: config.bitMode ?? 8,
      cgram: config.cgram ?? false,
      ...config,
    } as Required<Lcd1602Config>;
    this.id = this.cfg.id;
  }

  public reset() {
    this.ddram.fill(0x20);
    this.cgram.fill(0);
    this.addr = 0;
    this.cgramMode = false;
    this.increment = true;
    this.displayOn = true;
    this.cursorOn = false;
    this.cursorBlink = false;
    this.nibbleHi = 0;
    this.nibblePhase = 0;
  }

  public update(events: readonly SimEvent[], prevPins: Uint8Array) {
    const { dataPort, ctrlPort, rsBit, rwBit, eBit, bitMode } = this.cfg;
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
        const rs = (curCtrl >> rsBit) & 1;
        const rw = (curCtrl >> rwBit) & 1;

        // E 下降沿：写/读周期锁存（HD44780 统一在 E↓ 锁存）
        if (prevE === 1 && nextE === 0) {
          if (rw === 0) {
            // 写操作：根据 bitMode 决定 8-bit 或 4-bit
            if (bitMode === 4) {
              const nibbleVal = (curData >> 4) & 0x0F;
              if (this.nibblePhase === 0) {
                this.nibbleHi = nibbleVal;
                this.nibblePhase = 1;
              } else {
                this.onWrite(rs === 1, (this.nibbleHi << 4) | nibbleVal);
                this.nibblePhase = 0;
              }
            } else {
              this.onWrite(rs === 1, curData);
            }
          } else {
            // 读操作（RW=1）：回写状态字到数据端口外部输入
            // BF=0（空闲）+ 当前地址，使 while(LCD_Busy()) 不会死循环
            if (rs === 0) {
              const status = this.addr & 0x3F;
              this.onLcdRead?.(dataPort, status);
            }
          }
        }
      }
    }
  }

  private onWrite(isData: boolean, val: number) {
    if (!isData) {
      this.handleCommand(val & 0x7F);
    } else if (this.cgramMode) {
      const row = this.addr & (CGRAM_SIZE - 1);
      this.cgram[row] = val;
      this.addr = (this.addr + 1) & (CGRAM_SIZE - 1);
      if (this.addr === 0) this.cgramMode = false;
    } else {
      this.ddram[this.addr & 0x7F] = val;
      this.addr = (this.addr + (this.increment ? 1 : -1)) & 0x7F;
    }
  }

  private handleCommand(cmd: number) {
    if (cmd === 0x00) {
      this.ddram.fill(0x20);
      this.addr = 0;
      this.cgramMode = false;
      return;
    }
    if (cmd === 0x01) {
      this.addr = 0;
      this.cgramMode = false;
      return;
    }
    if (cmd === 0x02) {
      this.increment = (cmd & 0x04) !== 0;
      return;
    }
    if (cmd === 0x03) {
      this.displayOn = (cmd & 0x08) !== 0;
      this.cursorOn = (cmd & 0x04) !== 0;
      this.cursorBlink = (cmd & 0x02) !== 0;
      return;
    }
    if (cmd === 0x04) {
      // Function Set / cursor shift — 此处仅处理光标
      return;
    }
    if (cmd === 0x10) {
      // Set CGRAM address (0x10..0x17 → 0x00..0x3F)
      this.addr = cmd << 1;
      this.cgramMode = true;
      return;
    }
    if ((cmd & 0x80) !== 0) {
      // Set DDRAM address (0x80..0x7F)
      this.addr = cmd & 0x7F;
      this.cgramMode = false;
      return;
    }
    // 其他命令（cursor shift 等）暂不处理
  }

  private getGlyph(code: number): Uint8Array | null {
    if (this.cfg.cgram && code <= 0x07) {
      const base = code * 8;
      return this.cgram.subarray(base, base + 8);
    }
    return null;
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
          const glyph = this.getGlyph(code);

          if (glyph && glyph.some((b) => b !== 0)) {
            // CGRAM 自定义字符：逐点渲染 5×8 点阵
            ctx.fillStyle = "#182908";
            for (let row = 0; row < 8; row++) {
              const rowBits = glyph[row];
              for (let col = 0; col < 5; col++) {
                if (rowBits & (1 << col)) {
                  ctx.fillRect(cx - 5 + col * 2, cy + 1 + row * 2.5, 1.5, 2);
                }
              }
            }
          } else {
            // 标准 ASCII 字符
            ctx.font = "bold 18px ui-monospace, 'Courier New', monospace";
            const ch = code >= 0x20 && code <= 0x7E ? String.fromCharCode(code) : " ";
            ctx.fillStyle = "#182908";
            ctx.fillText(ch, cx + 0.5, cy + 12);
          }

          // 下划线光标
          if (this.cursorOn && this.addr === rowBases[r] + c && !this.cgramMode) {
            ctx.fillStyle = "#182908";
            ctx.fillRect(cx - 6, cy + 20, 13, 2);
          }
        }
      }
    }
    ctx.restore();
  }
}
