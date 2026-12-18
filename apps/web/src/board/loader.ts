import { BoardRenderer } from "../devices/boardRenderer";
import { BuzzerDevice } from "../devices/buzzer";
import { DipSwitchDevice } from "../devices/dipSwitch";
import { Lcd1602Device } from "../devices/lcd1602";
import { LedArrayDevice } from "../devices/ledArray";
import { LogicAnalyzerDevice } from "../devices/logicAnalyzer";
import { MatrixKeypadDevice } from "../devices/matrixKeypad";
import { PushButtonsDevice } from "../devices/pushButtons";
import { SevenSeg4Device } from "../devices/sevenSeg4";
import {
  parsePin,
  parsePinRange,
  parsePort,
  validateBoardConfig,
  type BoardConfig,
} from "./schema";

export interface BoardBackendHooks {
  clockHz: number;
  setPortKeypadMask(port: number, mask: number): void;
  /** 将外部引脚电平写回 MCU（LCD 忙标志回写使用） */
  setPortIn(port: number, value: number): void;
}

export interface LoadedBoard {
  renderer: BoardRenderer;
  warnings: string[];
  dispose: () => void;
}

export function loadBoardFromConfig(
  canvas: HTMLCanvasElement,
  config: BoardConfig,
  backend: BoardBackendHooks,
): LoadedBoard {
  const { warnings } = validateBoardConfig(config);

  // 同步晶振主频（12T / 6T / 1T 可在此同步给后端）
  backend.clockHz = config.mcu.clockHz;

  const renderer = new BoardRenderer(canvas, config.canvas.width, config.canvas.height);
  const keypads: MatrixKeypadDevice[] = [];
  const analyzers: LogicAnalyzerDevice[] = [];
  const pushButtons: PushButtonsDevice[] = [];
  const dipSwitches: DipSwitchDevice[] = [];
  const buzzers: BuzzerDevice[] = [];

  for (const dev of config.devices) {
    switch (dev.type) {
      case "led-array":
        renderer.addDevice(
          new LedArrayDevice({
            id: dev.id,
            port: parsePort(dev.pins.port),
            x: dev.x,
            y: dev.y,
            activeLow: dev.props?.activeLow,
            color: dev.props?.color,
          }),
        );
        break;

      case "seven-seg-4": {
        const dig = parsePinRange(dev.pins.digits);
        renderer.addDevice(
          new SevenSeg4Device({
            id: dev.id,
            segPort: parsePort(dev.pins.segments),
            digPort: dig.port,
            digBitShift: dig.startBit,
            segActiveHigh: dev.props?.segActiveHigh,
            digActiveLow: dev.props?.digActiveLow,
            x: dev.x,
            y: dev.y,
          }),
        );
        break;
      }

      case "lcd1602": {
        const rs = parsePin(dev.pins.rs);
        const rw = parsePin(dev.pins.rw);
        const e = parsePin(dev.pins.e);
        const lcd = new Lcd1602Device({
          id: dev.id,
          dataPort: parsePort(dev.pins.data),
          ctrlPort: rs.port,
          rsBit: rs.bit,
          rwBit: rw.bit,
          eBit: e.bit,
          bitMode: dev.props?.bitMode,
          cgram: dev.props?.cgram,
          x: dev.x,
          y: dev.y,
        });
        // 连接忙标志回写：LCD 读周期时通过 setPortIn 将 BF=0+addr 写回数据端口
        lcd.onLcdRead = (port, value) => {
          backend.setPortIn(port, value);
        };
        renderer.addDevice(lcd);
        break;
      }

      case "matrix-keypad": {
        const kp = new MatrixKeypadDevice({
          id: dev.id,
          port: parsePort(dev.pins.port),
          x: dev.x,
          y: dev.y,
          labels: dev.props?.labels,
          onKeyMaskChange: (port, mask) => backend.setPortKeypadMask(port, mask),
        });
        keypads.push(kp);
        renderer.addDevice(kp);
        break;
      }

      case "logic-analyzer": {
        const la = new LogicAnalyzerDevice({
          id: dev.id,
          port: parsePort(dev.pins.port),
          x: dev.x,
          y: dev.y,
          width: dev.props?.width,
          height: dev.props?.height,
          windowCycles: dev.props?.windowCycles,
        });
        analyzers.push(la);
        renderer.addDevice(la);
        break;
      }

      case "push-buttons": {
        const pb = new PushButtonsDevice({
          id: dev.id,
          pins: dev.pins.buttons,
          x: dev.x,
          y: dev.y,
          labels: dev.props?.labels,
          activeLow: dev.props?.activeLow,
        });
        pushButtons.push(pb);
        renderer.addDevice(pb);
        break;
      }

      case "dip-switch": {
        const ds = new DipSwitchDevice({
          id: dev.id,
          pins: dev.pins.switches,
          x: dev.x,
          y: dev.y,
          initialState: dev.props?.initialState,
        });
        dipSwitches.push(ds);
        renderer.addDevice(ds);
        break;
      }

      case "buzzer": {
        const buzz = new BuzzerDevice({
          id: dev.id,
          pin: dev.pins.pin,
          x: dev.x,
          y: dev.y,
          type: dev.props?.type,
          muted: dev.props?.muted,
          maxFreq: dev.props?.maxFreq,
          clockHz: config.mcu.clockHz,
        });
        buzzers.push(buzz);
        renderer.addDevice(buzz);
        break;
      }
    }
  }

  // 统一绑定画布指针与滚轮事件，切换板卡时自动清理旧监听
  // 将 CSS 像素坐标转换为 Canvas 内部像素坐标（乘 DPR 缩放比）
  const toCanvasCoords = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      px: (e.clientX - rect.left) * scaleX,
      py: (e.clientY - rect.top) * scaleY,
    };
  };
  const onPointerDown = (e: PointerEvent) => {
    const { px, py } = toCanvasCoords(e);
    // 逻辑分析仪控制条按钮优先
    for (const la of analyzers) {
      if (la.handlePointerDown(px, py)) break;
    }
    for (const kp of keypads) {
      if (kp.onPointerDown(px, py)) break;
    }
    // 独立按键组：按下后立即写入 external_in（低电平有效）
    for (const pb of pushButtons) {
      if (pb.onPointerDown(px, py)) {
        syncPortInputs();
        break;
      }
    }
    // 拨码开关：点击切换位置并写入 external_in
    for (const ds of dipSwitches) {
      if (ds.onPointerDown(px, py)) {
        syncPortInputs();
        break;
      }
    }
    // 蜂鸣器静音按钮
    for (const bz of buzzers) {
      if (bz.handlePointerDown(px, py)) break;
    }
  };
  const onPointerMove = (e: PointerEvent) => {
    const { px, py } = toCanvasCoords(e);
    for (const la of analyzers) {
      la.setHover(px, py);
    }
  };
  const onPointerLeave = () => {
    for (const la of analyzers) la.setHover(-1, -1);
  };
  const onPointerUp = () => {
    for (const kp of keypads) kp.onPointerUp();
    // 按键松开：全部释放并同步 external_in（引脚回拉高）
    for (const pb of pushButtons) {
      if (pb.onPointerUp()) syncPortInputs();
    }
  };
  const onWheel = (e: WheelEvent) => {
    if (analyzers.length === 0) return;
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    for (const la of analyzers) la.zoom(factor);
  };

  /**
   * 按键组 / 拨码开关对同一端口的 external_in 按位合并（AND），避免互相覆盖。
   * 仅对声明了输入设备贡献的端口写回 MCU，不干扰 LCD 忙标志回写等其他 external_in 来源。
   * 每个输入源贡献一个 8 位掩码值：未声明控制的位保持 1（拉高，上拉默认）。
   */
  function syncPortInputs(): void {
    // 收集 P0..P3 的 external_in 贡献（仅包含有输入设备的端口）
    const contributions = new Map<number, number>();
    for (const pb of pushButtons) {
      for (let port = 0; port <= 3; port++) {
        const contrib = pb.portContribution(port);
        if (contrib !== 0xFF) {
          contributions.set(port, (contributions.get(port) ?? 0xFF) & contrib);
        }
      }
    }
    for (const ds of dipSwitches) {
      for (let port = 0; port <= 3; port++) {
        const contrib = ds.portContribution(port);
        if (contrib !== 0xFF) {
          contributions.set(port, (contributions.get(port) ?? 0xFF) & contrib);
        }
      }
    }
    for (const [port, merged] of contributions) {
      backend.setPortIn(port, merged);
    }
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerleave", onPointerLeave);
  window.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  // 加载完成后主动清屏并渲染一帧初始空状态，避免残留上一块板卡的画布内容
  renderer.reset();

  return {
    renderer,
    warnings,
    dispose: () => {
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      for (const kp of keypads) kp.reset();
      for (const la of analyzers) la.reset();
      for (const pb of pushButtons) pb.reset();
      for (const ds of dipSwitches) ds.reset();
      for (const bz of buzzers) bz.reset();
    },
  };
}
