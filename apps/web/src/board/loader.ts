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
  cyclesPerMachine?: number;
  setPortKeypadMask(port: number, mask: number): void;
  /** 将外部引脚电平写回 MCU（按位与合并后全量同步） */
  setPortIn(port: number, value: number): void;
}

export interface LoadedBoard {
  renderer: BoardRenderer;
  warnings: string[];
  syncInputs: () => void;
  pause: () => void;
  setClockConfig: (clockHz: number, cyclesPerMachine: number) => void;
  dispose: () => void;
}

export function loadBoardFromConfig(
  canvas: HTMLCanvasElement,
  config: BoardConfig,
  backend: BoardBackendHooks,
): LoadedBoard {
  const { warnings } = validateBoardConfig(config);

  const cyclesPerMachine =
    backend.cyclesPerMachine ??
    (config.mcu.clockMode === "1T" ? 1 : config.mcu.clockMode === "6T" ? 6 : 12);
  backend.clockHz = config.mcu.clockHz;
  backend.cyclesPerMachine = cyclesPerMachine;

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
          rsPort: rs.port,
          rsBit: rs.bit,
          rwPort: rw.port,
          rwBit: rw.bit,
          ePort: e.port,
          eBit: e.bit,
          bitMode: dev.props?.bitMode,
          cgram: dev.props?.cgram,
          x: dev.x,
          y: dev.y,
        });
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
          clockHz: config.mcu.clockHz,
          cyclesPerMachine,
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
          cyclesPerMachine,
        });
        buzzers.push(buzz);
        renderer.addDevice(buzz);
        break;
      }
    }
  }

  // 统一绑定画布指针与滚轮事件，切换板卡时自动清理旧监听
  // Canvas 已调用 ctx.scale(dpr, dpr)，外设绘制与 hitTest 均基于 CSS 逻辑坐标
  const toCanvasCoords = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = config.canvas.width / (rect.width || 1);
    const scaleY = config.canvas.height / (rect.height || 1);
    return {
      px: (e.clientX - rect.left) * scaleX,
      py: (e.clientY - rect.top) * scaleY,
    };
  };
  const onPointerDown = (e: PointerEvent) => {
    const { px, py } = toCanvasCoords(e);
    let dirty = false;
    for (const la of analyzers) {
      if (la.handlePointerDown(px, py)) { dirty = true; break; }
    }
    for (const kp of keypads) {
      if (kp.onPointerDown(px, py)) { dirty = true; break; }
    }
    for (const pb of pushButtons) {
      if (pb.onPointerDown(px, py)) {
        syncPortInputs();
        dirty = true;
        break;
      }
    }
    for (const ds of dipSwitches) {
      if (ds.onPointerDown(px, py)) {
        syncPortInputs();
        dirty = true;
        break;
      }
    }
    for (const bz of buzzers) {
      if (bz.handlePointerDown(px, py)) { dirty = true; break; }
    }
    if (dirty) renderer.renderOnly();
  };
  const onPointerMove = (e: PointerEvent) => {
    if (analyzers.length === 0) return;
    const { px, py } = toCanvasCoords(e);
    for (const la of analyzers) {
      la.setHover(px, py);
    }
    renderer.renderOnly();
  };
  const onPointerLeave = () => {
    if (analyzers.length === 0) return;
    for (const la of analyzers) la.setHover(-1, -1);
    renderer.renderOnly();
  };
  const onPointerUp = () => {
    let dirty = false;
    for (const kp of keypads) {
      if (kp.onPointerUp()) dirty = true;
    }
    for (const pb of pushButtons) {
      if (pb.onPointerUp()) {
        syncPortInputs();
        dirty = true;
      }
    }
    if (dirty) renderer.renderOnly();
  };
  const onWheel = (e: WheelEvent) => {
    if (analyzers.length === 0) return;
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    for (const la of analyzers) la.zoom(factor);
    renderer.renderOnly();
  };

  /**
   * 按键组 / 拨码开关对所拥有端口的 external_in 按位合并（AND），
   * 松开按键或拨回开关后也必须显式回写 0xFF，恢复高电平。
   */
  const ownedPorts = new Set<number>();
  for (const pb of pushButtons) {
    for (const port of pb.ownedPorts()) ownedPorts.add(port);
  }
  for (const ds of dipSwitches) {
    for (const port of ds.ownedPorts()) ownedPorts.add(port);
  }

  function syncPortInputs(): void {
    for (const port of ownedPorts) {
      let merged = 0xFF;
      for (const pb of pushButtons) merged &= pb.portContribution(port);
      for (const ds of dipSwitches) merged &= ds.portContribution(port);
      backend.setPortIn(port, merged);
    }
  }

  syncPortInputs();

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
    syncInputs: syncPortInputs,
    pause: () => {
      for (const bz of buzzers) bz.pause();
    },
    setClockConfig: (clockHz: number, cpm: number) => {
      for (const la of analyzers) la.setClockConfig(clockHz, cpm);
      for (const bz of buzzers) bz.setClockConfig(clockHz, cpm);
      renderer.renderOnly();
    },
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
      for (const bz of buzzers) bz.dispose();
      // 切离当前板卡前释放由按键/拨码拉低的外部引脚，避免新板卡遗留低电平
      for (const port of ownedPorts) backend.setPortIn(port, 0xFF);
    },
  };
}
