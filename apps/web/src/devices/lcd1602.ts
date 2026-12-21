import { ArchId, EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import { applyPinChangeToBitmap, MAX_GPIO_BYTES, pinLevelById } from "./pinTimeline";
import type { VirtualDevice } from "./types";

export interface Lcd1602Config {
  id?: string;
  dataPort?: number; // 默认 P0
  ctrlPort?: number; // 向后兼容：RS/RW/E 同端口默认 P2
  rsPort?: number;
  rsBit?: number;    // 默认 P2.6
  rsPinId?: number;
  rwPort?: number;
  rwBit?: number;    // 默认 P2.5
  rwPinId?: number;
  ePort?: number;
  eBit?: number;     // 默认 P2.7
  ePinId?: number;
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
  private cfg: Required<Omit<Lcd1602Config, "rsPinId" | "rwPinId" | "ePinId">> &
    Pick<Lcd1602Config, "rsPinId" | "rwPinId" | "ePinId">;

  // DDRAM / CGRAM
  private ddram = new Uint8Array(DDRAM_SIZE).fill(0x20);
  private cgram = new Uint8Array(CGRAM_SIZE);

  // 控制器状态
  private addr = 0;
  private cgramMode = false;
  private increment = true;
  private autoShift = false;
  private displayShift = 0;
  private displayOn = true;
  private cursorOn = false;
  private cursorBlink = false;

  // 4-bit 模式：先上 nibble 后下 nibble
  private nibbleHi = 0;
  private nibblePhase = 0; // 0 = 等待上 nibble, 1 = 等待下 nibble

  /** 读忙标志回写回调（loader.ts 连接 setPortIn） */
  public onLcdRead?: (port: number, value: number) => void;

  constructor(config: Lcd1602Config) {
    const defaultCtrl = config.ctrlPort ?? 2;
    this.cfg = {
      ...config,
      id: config.id ?? "lcd1602",
      dataPort: config.dataPort ?? 0,
      ctrlPort: defaultCtrl,
      rsPort: config.rsPort ?? defaultCtrl,
      rsBit: config.rsBit ?? 6,
      rwPort: config.rwPort ?? defaultCtrl,
      rwBit: config.rwBit ?? 5,
      ePort: config.ePort ?? defaultCtrl,
      eBit: config.eBit ?? 7,
      bitMode: config.bitMode ?? 8,
      cgram: config.cgram ?? true,
    };
    this.id = this.cfg.id;
  }

  public reset() {
    this.ddram.fill(0x20);
    this.cgram.fill(0);
    this.addr = 0;
    this.cgramMode = false;
    this.increment = true;
    this.autoShift = false;
    this.displayShift = 0;
    this.displayOn = true;
    this.cursorOn = false;
    this.cursorBlink = false;
    this.nibbleHi = 0;
    this.nibblePhase = 0;
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot?: CpuSnapshot,
  ) {
    const { dataPort, rsPort, rsBit, rwPort, rwBit, ePort, eBit, bitMode } = this.cfg;
    const archId = snapshot?.archId ?? ArchId.Mcs51;
    const len = Math.max(4, prevPins.length, archId === ArchId.Mcs51 ? 4 : MAX_GPIO_BYTES);
    const curPins = new Uint8Array(len);
    curPins.set(prevPins.subarray(0, len));

    const bitsPerPort = archId === ArchId.ArmCm ? 16 : 8;
    const rsId = this.cfg.rsPinId ?? (rsPort * bitsPerPort + rsBit);
    const rwId = this.cfg.rwPinId ?? (rwPort * bitsPerPort + rwBit);
    const eId = this.cfg.ePinId ?? (ePort * bitsPerPort + eBit);
    const dataByteIdx = archId === ArchId.ArmCm ? dataPort * 2 : dataPort;

    for (const ev of events) {
      if (ev.kind !== EventKind.PinChange) continue;
      const prevE = pinLevelById(curPins, eId);
      const diff = applyPinChangeToBitmap(curPins, ev, archId);
      if (!diff) continue;
      const nextE = pinLevelById(curPins, eId);

      // E 下降沿：HD44780 写周期锁存（读忙判状态仅回调可选监听器，不主动覆盖端口）
      if (prevE === 1 && nextE === 0) {
        const rs = pinLevelById(curPins, rsId);
        const rw = pinLevelById(curPins, rwId);
        if (rw === 0) {
          const curData = curPins[dataByteIdx] ?? 0;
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
        } else if (rs === 0 && this.onLcdRead) {
          const status = this.addr & 0x7F;
          this.onLcdRead(dataPort, status);
        }
      }
    }
  }

  private onWrite(isData: boolean, val: number) {
    if (!isData) {
      this.handleCommand(val & 0xFF);
    } else if (this.cgramMode) {
      const row = this.addr & (CGRAM_SIZE - 1);
      this.cgram[row] = val;
      this.addr = (this.addr + 1) & (CGRAM_SIZE - 1);
    } else {
      this.ddram[this.addr & 0x7F] = val;
      this.addr = (this.addr + (this.increment ? 1 : -1)) & 0x7F;
      if (this.autoShift) {
        this.displayShift = (this.displayShift + (this.increment ? 1 : 39)) % 40;
      }
    }
  }

  private handleCommand(cmd: number) {
    if ((cmd & 0x80) !== 0) {
      // Set DDRAM address: 0x80..0xFF -> 0x00..0x7F
      this.addr = cmd & 0x7F;
      this.cgramMode = false;
      return;
    }
    if ((cmd & 0x40) !== 0) {
      // Set CGRAM address: 0x40..0x7F -> 0x00..0x3F
      this.addr = cmd & 0x3F;
      this.cgramMode = true;
      return;
    }
    if ((cmd & 0x20) !== 0) {
      // Function Set: bit 4 = DL (1=8-bit, 0=4-bit)
      this.cfg.bitMode = (cmd & 0x10) !== 0 ? 8 : 4;
      this.nibblePhase = 0;
      return;
    }
    if ((cmd & 0x10) !== 0) {
      // Cursor / Display Shift: bit3=SC (1=Display shift, 0=Cursor move), bit2=RL (1=Right, 0=Left)
      if ((cmd & 0x08) !== 0) {
        this.displayShift = (this.displayShift + ((cmd & 0x04) !== 0 ? 39 : 1)) % 40;
      } else {
        this.addr = (this.addr + ((cmd & 0x04) !== 0 ? 1 : -1)) & 0x7F;
      }
      return;
    }
    if ((cmd & 0x08) !== 0) {
      // Display ON/OFF Control: bit2=D, bit1=C, bit0=B
      this.displayOn = (cmd & 0x04) !== 0;
      this.cursorOn = (cmd & 0x02) !== 0;
      this.cursorBlink = (cmd & 0x01) !== 0;
      return;
    }
    if ((cmd & 0x04) !== 0) {
      // Entry Mode Set: bit1=I/D (1=增, 0=减), bit0=S (1=随写入整屏滚屏)
      this.increment = (cmd & 0x02) !== 0;
      this.autoShift = (cmd & 0x01) !== 0;
      return;
    }
    if ((cmd & 0x02) !== 0) {
      // Return Home
      this.addr = 0;
      this.cgramMode = false;
      this.displayShift = 0;
      return;
    }
    if (cmd === 0x01) {
      // Clear Display
      this.ddram.fill(0x20);
      this.addr = 0;
      this.cgramMode = false;
      this.increment = true;
      this.autoShift = false;
      this.displayShift = 0;
    }
  }

  private getGlyph(code: number): Uint8Array | null {
    if (this.cfg.cgram && code <= 0x07) {
      const base = code * 8;
      return this.cgram.subarray(base, base + 8);
    }
    return null;
  }

  /** 返回当前两行 16 列可视 ASCII 文本（用于调试与单元测试） */
  public getLines(): [string, string] {
    const rowBases = [0x00, 0x40];
    const readRow = (base: number): string => {
      let line = "";
      for (let c = 0; c < 16; c++) {
        const code = this.ddram[base + ((c + this.displayShift) % 40)];
        line += code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : " ";
      }
      return line;
    };
    return [readRow(rowBases[0]), readRow(rowBases[1])];
  }

  /** 将 288×68 的 LCD 显示屏（含 CGRAM 与闪烁光标）绘制到离屏 Canvas 供 3D 纹理使用 */
  public renderScreenTo(ctx: CanvasRenderingContext2D) {
    ctx.save();
    ctx.translate(-(this.cfg.x + 12), -(this.cfg.y + 12));
    this.render(ctx);
    ctx.restore();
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
          const ddramAddr = rowBases[r] + ((c + this.displayShift) % 40);
          const code = this.ddram[ddramAddr];
          const glyph = this.getGlyph(code);

          if (glyph && glyph.some((b) => b !== 0)) {
            // CGRAM 自定义字符：逐点渲染 5×8 点阵
            ctx.fillStyle = "#182908";
            for (let row = 0; row < 8; row++) {
              const rowBits = glyph[row];
              for (let col = 0; col < 5; col++) {
                if (rowBits & (1 << (4 - col))) {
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

          if (this.addr === ddramAddr && !this.cgramMode) {
            if (this.cursorBlink && Math.floor(performance.now() / 500) % 2 === 0) {
              // 经典 5×8 实心闪烁块光标
              ctx.fillStyle = "rgba(24, 41, 8, 0.36)";
              ctx.fillRect(cx - 6, cy, 13, 22);
            } else if (this.cursorOn) {
              // 下划线光标
              ctx.fillStyle = "#182908";
              ctx.fillRect(cx - 6, cy + 20, 13, 2);
            }
          }
        }
      }
    }
    ctx.restore();
  }
}
