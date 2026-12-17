import { BoardRenderer } from "../devices/boardRenderer";
import { Lcd1602Device } from "../devices/lcd1602";
import { LedArrayDevice } from "../devices/ledArray";
import { LogicAnalyzerDevice } from "../devices/logicAnalyzer";
import { MatrixKeypadDevice } from "../devices/matrixKeypad";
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
        renderer.addDevice(
          new Lcd1602Device({
            id: dev.id,
            dataPort: parsePort(dev.pins.data),
            ctrlPort: rs.port,
            rsBit: rs.bit,
            rwBit: rw.bit,
            eBit: e.bit,
            x: dev.x,
            y: dev.y,
          }),
        );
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
    for (const kp of keypads) {
      if (kp.onPointerDown(px, py)) break;
    }
  };
  const onPointerUp = () => {
    for (const kp of keypads) kp.onPointerUp();
  };
  const onWheel = (e: WheelEvent) => {
    if (analyzers.length === 0) return;
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    for (const la of analyzers) la.zoom(factor);
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  // 加载完成后主动清屏并渲染一帧初始空状态，避免残留上一块板卡的画布内容
  renderer.reset();

  return {
    renderer,
    warnings,
    dispose: () => {
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      for (const kp of keypads) kp.reset();
    },
  };
}
