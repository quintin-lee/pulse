import { WebBlockRunner, type BlockRunnerHost } from "../blocks/webRunner";
import type { BlockProgram, TftTouchField } from "../blocks/types";

export interface RecordedRgb {
  r: boolean;
  g: boolean;
  b: boolean;
}

export interface RecordedNote {
  freqHz: number;
  durationMs: number;
}

export interface RecordedWs2812 {
  kind: "all" | "pixel" | "show";
  index?: number;
  r?: number;
  g?: number;
  b?: number;
}

/** 用于课程自动判题的确定性记录宿主（无 DOM / 无硬件依赖） */
export class RecordingRunnerHost implements BlockRunnerHost {
  public ledMask = 0;
  public ledMasks: number[] = [];
  public rgbHistory: RecordedRgb[] = [];
  public buzzerNotes: RecordedNote[] = [];
  public trafficLights: Array<{ red: boolean; yellow: boolean; green: boolean }> = [];
  public servoAngles: number[] = [];
  public matrixBitmaps: number[][] = [];
  public matrixRows: Array<{ row: number; pattern: number }> = [];
  public sevenSegValues: number[] = [];
  public lcdTexts: string[] = [];
  public uartLines: string[] = [];
  public delayCount = 0;
  public ws2812Updates: RecordedWs2812[] = [];

  private buttons = new Map<number, boolean>();
  private tempC = 25;
  private adcVal = 2048;
  private envVal = 40;

  public setButton(index: number, pressed: boolean): void {
    this.buttons.set(index, pressed);
  }

  public setTempC(tempC: number): void {
    this.tempC = tempC;
  }

  public setAdc(val: number): void {
    this.adcVal = val;
  }

  public setEnvValue(val: number): void {
    this.envVal = val;
  }

  public tftClear(_deviceId: string, _rgb565: number): void {}
  public tftFillRect(
    _deviceId: string,
    _x: number,
    _y: number,
    _w: number,
    _h: number,
    _rgb565: number,
  ): void {}
  public tftPrint(
    _deviceId: string,
    _x: number,
    _y: number,
    _text: string,
    _color565: number,
    _bg565: number,
    _scale: 1 | 2,
  ): void {}
  public tftReadTouch(_deviceId: string, _field: TftTouchField): number {
    return 0;
  }
  public oledClear(_deviceId: string): void {}
  public oledPrint(_deviceId: string, _page: number, _col: number, _text: string): void {}
  public ws2812SetAll(_deviceId: string, r: number, g: number, b: number): void {
    this.ws2812Updates.push({ kind: "all", r, g, b });
  }
  public ws2812SetPixel(_deviceId: string, index: number, r: number, g: number, b: number): void {
    this.ws2812Updates.push({ kind: "pixel", index, r, g, b });
  }
  public ws2812Show(_deviceId: string): void {
    this.ws2812Updates.push({ kind: "show" });
  }
  public adcRead(_deviceId: string): number {
    return this.adcVal;
  }
  public buttonPressed(_deviceId: string, index: number): boolean {
    return Boolean(this.buttons.get(index));
  }
  public ledArrayWrite(_deviceId: string, mask: number): void {
    this.ledMask = mask & 0xff;
    this.ledMasks.push(this.ledMask);
  }
  public ledArrayBit(_deviceId: string, index: number, on: boolean): void {
    const bit = 1 << (index & 7);
    this.ledMask = on ? this.ledMask | bit : this.ledMask & ~bit;
    this.ledMasks.push(this.ledMask);
  }
  public rgbLedSet(_deviceId: string, r: boolean, g: boolean, b: boolean): void {
    this.rgbHistory.push({ r, g, b });
  }
  public buzzerBeep(_deviceId: string, freqHz: number, durationMs: number): void {
    this.buzzerNotes.push({ freqHz: Math.round(freqHz), durationMs: Math.round(durationMs) });
  }
  public trafficLightSet(_deviceId: string, red: boolean, yellow: boolean, green: boolean): void {
    this.trafficLights.push({ red, yellow, green });
  }
  public servoSetAngle(_deviceId: string, angle: number): void {
    this.servoAngles.push(Math.max(0, Math.min(180, Math.round(angle))));
  }
  public envSensorRead(_deviceId: string): number {
    return this.envVal;
  }
  public sevenSegShow(_deviceId: string, value: number): void {
    this.sevenSegValues.push(Math.trunc(value));
  }
  public lcdClear(_deviceId: string): void {
    this.lcdTexts.push("[CLEAR]");
  }
  public lcdPrint(_deviceId: string, _row: number, _col: number, text: string): void {
    this.lcdTexts.push(text);
  }
  public ledMatrixRow(_deviceId: string, row: number, pattern: number): void {
    this.matrixRows.push({ row, pattern });
  }
  public ledMatrixBitmap(_deviceId: string, rows: number[], _holdMs: number): void {
    this.matrixBitmaps.push(rows.map((v) => v & 0xff));
  }
  public ds18b20ReadC(_deviceId: string): number {
    return this.tempC;
  }
  public uartPrint(text: string): void {
    this.uartLines.push(text);
  }
  public render(): void {}
}

export interface ScenarioResult {
  host: RecordingRunnerHost;
  vars: Map<string, number>;
  stepsExecuted: number;
}

/** 同步执行积木程序并返回外设记录、变量终值和延时步数统计 */
export function runProgramScenario(
  program: BlockProgram,
  steps: number,
  configureHost?: (host: RecordingRunnerHost) => void,
): ScenarioResult {
  const host = new RecordingRunnerHost();
  configureHost?.(host);
  const runner = new WebBlockRunner(program, host);
  let executed = 0;
  for (let i = 0; i < steps; i++) {
    const delayMs = runner.stepOnce();
    if (delayMs > 0) host.delayCount++;
    executed++;
  }
  const vars = new Map<string, number>();
  for (const v of runner.getVars()) {
    vars.set(v.name, v.val);
  }
  return { host, vars, stepsExecuted: executed };
}
