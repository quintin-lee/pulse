import { BoardRenderer } from "../devices/boardRenderer";
import type { TftAttachParams, TftDirtyFrame } from "../backend";
import { BuzzerDevice } from "../devices/buzzer";
import {
  At24c02Device,
  Ds1302Device,
  Ds18b20Device,
  localNaiveEpoch,
  type BusDeviceBase,
} from "../devices/busDevices";
import { DcMotorDevice } from "../devices/dcMotor";
import { DipSwitchDevice } from "../devices/dipSwitch";
import { Lcd1602Device } from "../devices/lcd1602";
import { LedArrayDevice } from "../devices/ledArray";
import { LedMatrixDevice } from "../devices/ledMatrix";
import { MatrixKeypadDevice } from "../devices/matrixKeypad";
import { PushButtonsDevice } from "../devices/pushButtons";
import { RgbLedDevice } from "../devices/rgbLed";
import { RotaryEncoderDevice } from "../devices/rotaryEncoder";
import { SevenSeg4Device } from "../devices/sevenSeg4";
import { Shift595Device } from "../devices/shift595";
import { StepperDevice } from "../devices/stepper";
import { OledSsd1306Device } from "../devices/oledSsd1306";
import { TftLcdDevice } from "../devices/tftLcd";
import { Ws2812StripDevice } from "../devices/ws2812Strip";
import { AdcPotDevice } from "../devices/adcPot";
import { EnvSensorDevice } from "../devices/envSensor";
import { ServoSg90Device } from "../devices/servoSg90";
import { TrafficLightDevice } from "../devices/trafficLight";
import {
  getPeripheralPlugin,
  isPluginDeviceType,
  makePlaceholderPluginDevice,
  readPinFromSnapshot,
  type PluginHostContext,
  type PluginVirtualDevice,
} from "./pluginSystem";
import {
  busDeviceSpecLine,
  isBusDevice,
  parsePin,
  parsePinRange,
  parsePort,
  validateBoardConfig,
  type BoardConfig,
  type DeviceConfig,
} from "./schema";
import type { VirtualDevice } from "../devices/types";

export interface BoardBackendHooks {
  clockHz: number;
  cyclesPerMachine?: number;
  setPortKeypadMask(port: number, mask: number): void;
  /** 将外部引脚电平写回 MCU（按位与合并后全量同步） */
  setPortIn(port: number, value: number): void;
  /** 通用单引脚外部输入（32-bit STM32/ESP32） */
  setPinInput?(pinId: number, level: number, analogMv?: number): void;
  /** 核心总线器件（DS18B20 / AT24C02 / DS1302）：替换全部器件，行顺序即索引 */
  setBusDevices?(spec: string): void;
  setBusDeviceParam?(index: number, key: string, value: number): void;
  getBusDeviceState?(index: number): Promise<string>;
  /** 运行时加载声明式核心外设插件（供板卡中携带 corePlugin 的外设自动注入） */
  loadDeclarativePlugin?(manifestJson: string): Promise<string>;
  clearPlugins?(): void;
  attachTft?(params: TftAttachParams): void;
  detachTft?(): void;
  takeTftDirtyFrame?(): Promise<TftDirtyFrame | null>;
}

/** 可交互输入外设：对所拥有端口的 external_in 按位合并（AND） */
interface PortInputSource {
  ownedPorts(): number[];
  portContribution(port: number): number;
  universalPinLevels(): Array<{ pinId: number; high: boolean }>;
}

interface ClockAware {
  setClockConfig(hz: number, cpm: number): void;
}

interface Pausable {
  pause(): void;
}

interface Disposable {
  dispose(): void;
}

function hasFn<K extends string>(obj: unknown, key: K): obj is Record<K, (...args: never[]) => unknown> {
  return typeof obj === "object" && obj !== null && typeof (obj as Record<string, unknown>)[key] === "function";
}

/** 总线器件状态轮询间隔（ms） */
const BUS_POLL_MS = 250;

export interface LoadedDeviceEntry {
  config: DeviceConfig;
  device: VirtualDevice;
}

export interface LoadedBoard {
  renderer: BoardRenderer;
  devices: LoadedDeviceEntry[];
  warnings: string[];
  syncInputs: () => void;
  pollBusNow: () => void;
  pause: () => void;
  hasMutedBuzzer: () => boolean;
  unmuteAllBuzzers: () => void;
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
    config.mcu.clockMode === "1T"
      ? 1
      : config.mcu.clockMode === "6T"
        ? 6
        : config.mcu.clockMode === "12T"
          ? 12
          : (backend.cyclesPerMachine ?? 12);
  backend.clockHz = config.mcu.clockHz;
  backend.cyclesPerMachine = cyclesPerMachine;

  const renderer = new BoardRenderer(canvas, config.canvas.width, config.canvas.height);
  const devices: LoadedDeviceEntry[] = [];
  const inputSources: PortInputSource[] = [];
  const clockAware: ClockAware[] = [];
  const pausables: Pausable[] = [];
  const disposables: Disposable[] = [];
  const keypads: MatrixKeypadDevice[] = [];
  const pushButtons: PushButtonsDevice[] = [];
  const dipSwitches: DipSwitchDevice[] = [];
  const buzzers: BuzzerDevice[] = [];
  const encoders: RotaryEncoderDevice[] = [];
  const adcPots: AdcPotDevice[] = [];
  const envSensors: EnvSensorDevice[] = [];
  const pluginDevices: PluginVirtualDevice[] = [];
  const loadedCorePluginIds = new Set<string>();
  const busDevices: Array<{ index: number; dev: BusDeviceBase }> = [];
  const register = (cfg: DeviceConfig, device: VirtualDevice) => {
    devices.push({ config: cfg, device });
    renderer.addDevice(device);
    if (hasFn(device, "ownedPorts") && hasFn(device, "portContribution") && hasFn(device, "universalPinLevels")) {
      inputSources.push(device as unknown as PortInputSource);
    }
    if (hasFn(device, "setClockConfig")) {
      clockAware.push(device as unknown as ClockAware);
    }
    if (hasFn(device, "pause")) {
      pausables.push(device as unknown as Pausable);
    }
    if (hasFn(device, "dispose")) {
      disposables.push(device as unknown as Disposable);
    }
  };
  // syncPortInputs 在下方定义（函数声明提升），编码器等输入外设通过它回写端口
  const requestSync = () => syncPortInputs();

  // 总线器件必须先在核心中挂载，再创建前端显示对象（构造时会下发初始参数）
  const busConfigs = config.devices.filter(isBusDevice);
  backend.setBusDevices?.(busConfigs.map(busDeviceSpecLine).join("\n"));
  let attachedTft: TftLcdDevice | null = null;
  const busHooks = (index: number) => ({
    setParam: (key: string, value: number) => backend.setBusDeviceParam?.(index, key, value),
  });

  for (const dev of config.devices) {
    switch (dev.type) {
      case "led-array":
        register(
          dev,
          new LedArrayDevice({
            id: dev.id,
            port: parsePort(dev.pins.port),
            portLabel: dev.pins.port,
            x: dev.x,
            y: dev.y,
            activeLow: dev.props?.activeLow,
            color: dev.props?.color,
          }),
        );
        break;

      case "seven-seg-4": {
        const dig = parsePinRange(dev.pins.digits);
        register(
          dev,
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
          rsPinId: rs.pinId,
          rwPort: rw.port,
          rwBit: rw.bit,
          rwPinId: rw.pinId,
          ePort: e.port,
          eBit: e.bit,
          ePinId: e.pinId,
          bitMode: dev.props?.bitMode,
          cgram: dev.props?.cgram,
          x: dev.x,
          y: dev.y,
        });
        register(dev, lcd);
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
        register(dev, kp);
        break;
      }

      case "logic-analyzer":
        // 已退役：波形采集与触发由底部 LogicAnalyzerDrawer 统一承担，保留 case 兼容旧 board.json
        break;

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
        register(dev, pb);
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
        register(dev, ds);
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
        register(dev, buzz);
        break;
      }

      case "led-matrix-8x8":
        register(
          dev,
          new LedMatrixDevice({
            id: dev.id,
            rowPort: parsePort(dev.pins.rows),
            colPort: parsePort(dev.pins.cols),
            rowActiveHigh: dev.props?.rowActiveHigh,
            colActiveLow: dev.props?.colActiveLow,
            color: dev.props?.color,
            x: dev.x,
            y: dev.y,
          }),
        );
        break;

      case "shift-595":
        register(
          dev,
          new Shift595Device({
            id: dev.id,
            ...dev.pins,
            activeLow: dev.props?.activeLow,
            color: dev.props?.color,
            x: dev.x,
            y: dev.y,
          }),
        );
        break;

      case "stepper": {
        const st = new StepperDevice({
          id: dev.id,
          pins: [dev.pins.a, dev.pins.b, dev.pins.c, dev.pins.d],
          activeHigh: dev.props?.activeHigh,
          stepsPerRev: dev.props?.stepsPerRev,
          clockHz: config.mcu.clockHz,
          cyclesPerMachine,
          x: dev.x,
          y: dev.y,
        });
        register(dev, st);
        break;
      }

      case "rgb-led":
        register(
          dev,
          new RgbLedDevice({ id: dev.id, ...dev.pins, commonAnode: dev.props?.commonAnode, x: dev.x, y: dev.y }),
        );
        break;

      case "dc-motor": {
        const motor = new DcMotorDevice({
          id: dev.id,
          pwm: dev.pins.pwm,
          dir: dev.pins.dir,
          activeHigh: dev.props?.activeHigh,
          maxRpm: dev.props?.maxRpm,
          clockHz: config.mcu.clockHz,
          cyclesPerMachine,
          x: dev.x,
          y: dev.y,
        });
        register(dev, motor);
        break;
      }

      case "rotary-encoder": {
        const enc = new RotaryEncoderDevice({ id: dev.id, ...dev.pins, x: dev.x, y: dev.y, requestSync });
        encoders.push(enc);
        register(dev, enc);
        break;
      }

      case "ds18b20":
      case "at24c02":
      case "ds1302": {
        const index = busConfigs.indexOf(dev);
        const hooks = busHooks(index);
        let bus: BusDeviceBase;
        if (dev.type === "ds18b20") {
          const tempMc = Math.round((dev.props?.tempC ?? 25) * 1000);
          bus = new Ds18b20Device(dev.id, dev.x, dev.y, dev.pins.dq, hooks, tempMc);
        } else if (dev.type === "at24c02") {
          bus = new At24c02Device(dev.id, dev.x, dev.y, dev.pins.scl, dev.pins.sda, dev.props?.addr ?? 0, hooks);
        } else {
          bus = new Ds1302Device(dev.id, dev.x, dev.y, dev.pins.rst, dev.pins.sclk, dev.pins.io, hooks);
          if (dev.props?.syncHostTime ?? true) hooks.setParam("epoch", localNaiveEpoch());
        }
        busDevices.push({ index, dev: bus });
        register(dev, bus);
        break;
      }

      case "oled-ssd1306": {
        register(
          dev,
          new OledSsd1306Device({
            id: dev.id,
            x: dev.x,
            y: dev.y,
            i2cAddr: dev.props?.i2cAddr,
            color: dev.props?.color,
          }),
        );
        break;
      }

      case "tft-lcd": {
        const pinLabel = `SCK:${dev.pins.sck} MOSI:${dev.pins.mosi} DC:${dev.pins.dc}${dev.pins.cs ? ` CS:${dev.pins.cs}` : ""}`;
        const tft = new TftLcdDevice({
          id: dev.id,
          x: dev.x,
          y: dev.y,
          controller: dev.props?.controller,
          width: dev.props?.width,
          height: dev.props?.height,
          round: dev.props?.round,
          pinLabel,
          onTouch: (pressed, tx, ty) => {
            const packed = ((pressed ? 1 : 0) << 24) | ((tx & 0xfff) << 12) | (ty & 0xfff);
            backend.setBusDeviceParam?.(0, "touch_packed", packed);
          },
        });
        if (!attachedTft && backend.attachTft) {
          attachedTft = tft;
          const dcPin = parsePin(dev.pins.dc).pinId;
          const csPin = dev.pins.cs ? parsePin(dev.pins.cs).pinId : -1;
          const rstPin = dev.pins.rst ? parsePin(dev.pins.rst).pinId : -1;
          const blPin = dev.pins.bl ? parsePin(dev.pins.bl).pinId : -1;
          backend.attachTft({
            controller: tft.controller,
            width: tft.pixelWidth,
            height: tft.pixelHeight,
            xOffset: dev.props?.xOffset ?? 0,
            yOffset: dev.props?.yOffset ?? 0,
            round: tft.round,
            spiChannel: dev.props?.spiChannel ?? (config.mcu.model.toLowerCase().startsWith("esp32") ? 2 : 1),
            dcPin,
            csPin,
            rstPin,
            blPin,
          });
        }
        register(dev, tft);
        break;
      }

      case "ws2812-strip": {
        register(
          dev,
          new Ws2812StripDevice({
            id: dev.id,
            x: dev.x,
            y: dev.y,
            count: dev.props?.count,
            channel: dev.props?.channel,
          }),
        );
        break;
      }

      case "adc-pot": {
        const pot = new AdcPotDevice({
          id: dev.id,
          pin: dev.pins.pin,
          x: dev.x,
          y: dev.y,
          label: dev.props?.label,
          initialMv: dev.props?.initialMv,
          onChange: (pinId, mv) => backend.setPinInput?.(pinId, 3, mv),
        });
        adcPots.push(pot);
        register(dev, pot);
        break;
      }

      case "traffic-light": {
        register(
          dev,
          new TrafficLightDevice({
            id: dev.id,
            ...dev.pins,
            activeLow: dev.props?.activeLow,
            x: dev.x,
            y: dev.y,
          }),
        );
        break;
      }

      case "servo-sg90": {
        register(
          dev,
          new ServoSg90Device({
            id: dev.id,
            pwm: dev.pins.pwm,
            initialAngle: dev.props?.initialAngle,
            clockHz: config.mcu.clockHz,
            cyclesPerMachine,
            x: dev.x,
            y: dev.y,
          }),
        );
        break;
      }

      case "env-sensor": {
        const sensor = new EnvSensorDevice({
          id: dev.id,
          pin: dev.pins.pin,
          kind: dev.props?.kind,
          label: dev.props?.label,
          initialValue: dev.props?.initialValue,
          threshold: dev.props?.threshold,
          activeLow: dev.props?.activeLow,
          x: dev.x,
          y: dev.y,
          onChange: (pinId, mv) => {
            syncPortInputs();
            backend.setPinInput?.(pinId, 3, mv);
          },
        });
        envSensors.push(sensor);
        register(dev, sensor);
        break;
      }

      default: {
        if (isPluginDeviceType(dev.type)) {
          const entry = getPeripheralPlugin(dev.type);
          if (!entry) {
            warnings.push(`外设插件 ${dev.type} 尚未加载（画布将以占位方式显示）`);
            register(dev, makePlaceholderPluginDevice(dev, { w: 180, h: 64 }));
          } else {
            if (entry.corePlugin && backend.loadDeclarativePlugin && !loadedCorePluginIds.has(entry.corePlugin.name)) {
              loadedCorePluginIds.add(entry.corePlugin.name);
              void backend.loadDeclarativePlugin(JSON.stringify(entry.corePlugin)).catch(() => {});
            }
            const host: PluginHostContext = {
              parsePin,
              parsePort,
              readPinLevel: readPinFromSnapshot,
              setPinInput: (pinId, level, analogMv) => backend.setPinInput?.(pinId, level, analogMv),
              setBusDeviceParam: (index, key, value) => backend.setBusDeviceParam?.(index, key, value),
              requestSync,
              requestRender: () => renderer.renderOnly(),
            };
            const pDev = entry.createDevice(dev, host);
            pluginDevices.push(pDev);
            register(dev, pDev);
          }
        }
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
    for (const enc of encoders) {
      if (enc.onPointerDown(px, py)) { dirty = true; break; }
    }
    for (const pot of adcPots) {
      if (pot.onPointerDown(px, py)) { dirty = true; break; }
    }
    for (const sen of envSensors) {
      if (sen.onPointerDown(px, py)) {
        syncPortInputs();
        dirty = true;
        break;
      }
    }
    for (const { dev } of busDevices) {
      if (dev.onPointerDown(px, py)) {
        dirty = true;
        // 参数写入后立即拉取一次状态，避免等待下一个轮询周期
        void pollBusDevices();
        break;
      }
    }
    for (const pDev of pluginDevices) {
      if (pDev.onPointerDown?.(px, py)) {
        dirty = true;
        break;
      }
    }
    if (attachedTft?.onPointerDown(px, py)) {
      dirty = true;
    }
    if (dirty) renderer.renderOnly();
  };
  const onPointerMove = (e: PointerEvent) => {
    if (adcPots.length === 0 && envSensors.length === 0 && pluginDevices.length === 0 && !attachedTft) return;
    const { px, py } = toCanvasCoords(e);
    let dirty = false;
    for (const pot of adcPots) {
      if (pot.onPointerMove(px)) dirty = true;
    }
    for (const sen of envSensors) {
      if (sen.onPointerMove(px)) dirty = true;
    }
    for (const pDev of pluginDevices) {
      if (pDev.onPointerMove?.(px, py)) dirty = true;
    }
    if (attachedTft?.onPointerMove(px, py)) dirty = true;
    if (dirty) renderer.renderOnly();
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
    for (const enc of encoders) {
      if (enc.onPointerUp()) dirty = true;
    }
    for (const pot of adcPots) {
      if (pot.onPointerUp()) dirty = true;
    }
    for (const sen of envSensors) {
      if (sen.onPointerUp()) dirty = true;
    }
    for (const pDev of pluginDevices) {
      if (pDev.onPointerUp?.()) dirty = true;
    }
    if (attachedTft?.onPointerUp()) dirty = true;
    if (dirty) renderer.renderOnly();
  };
  const onWheel = (e: WheelEvent) => {
    const rect = canvas.getBoundingClientRect();
    const px = (e.clientX - rect.left) * (config.canvas.width / (rect.width || 1));
    const py = (e.clientY - rect.top) * (config.canvas.height / (rect.height || 1));
    // 编码器 / 温度传感器优先响应悬停在其上的滚轮，其余留给逻辑分析仪缩放
    for (const enc of encoders) {
      if (enc.onWheel(px, py, e.deltaY)) {
        e.preventDefault();
        renderer.renderOnly();
        return;
      }
    }
    for (const { dev } of busDevices) {
      if (dev.onWheel(px, py, e.deltaY)) {
        e.preventDefault();
        renderer.renderOnly();
        return;
      }
    }
    for (const pDev of pluginDevices) {
      if (pDev.onWheel?.(px, py, e.deltaY)) {
        e.preventDefault();
        renderer.renderOnly();
        return;
      }
    }
  };

  /** 轮询核心内总线器件状态（暂停态也刷新，便于查看 EEPROM / RTC 内容） */
  let disposed = false;
  let polling = false;
  async function pollBusDevices(): Promise<void> {
    if (polling || disposed || !backend.getBusDeviceState) return;
    polling = true;
    try {
      let changed = false;
      for (const { index, dev } of busDevices) {
        const text = await backend.getBusDeviceState(index);
        if (disposed) return;
        if (dev.applyState(text)) changed = true;
      }
      if (loadedCorePluginIds.size > 0 && backend.getBusDeviceState) {
        const pText = await backend.getBusDeviceState(0);
        if (disposed) return;
        for (const pDev of pluginDevices) {
          if (pDev.applyCoreState?.(pText)) changed = true;
        }
      }
      if (changed) renderer.renderOnly();
    } catch {
      // 后端切换或未实现时忽略
    } finally {
      polling = false;
    }
  }
  const hasCorePlugins = loadedCorePluginIds.size > 0;
  const busTimer =
    busDevices.length > 0 || hasCorePlugins
      ? window.setInterval(() => void pollBusDevices(), BUS_POLL_MS)
      : null;
  if (busDevices.length > 0 || hasCorePlugins) void pollBusDevices();

  /**
   * 按键组 / 拨码开关对所拥有端口的 external_in 按位合并（AND），
   * 松开按键或拨回开关后也必须显式回写 0xFF，恢复高电平。
   */
  const ownedPorts = new Set<number>();
  const ownedPinIds = new Set<number>();
  for (const src of inputSources) {
    for (const port of src.ownedPorts()) ownedPorts.add(port);
    for (const { pinId } of src.universalPinLevels()) ownedPinIds.add(pinId);
  }
  for (const pot of adcPots) ownedPinIds.add(pot.pinId);
  for (const sen of envSensors) ownedPinIds.add(sen.pinId);

  function syncPortInputs(): void {
    for (const port of ownedPorts) {
      let merged = 0xFF;
      for (const src of inputSources) merged &= src.portContribution(port);
      backend.setPortIn(port, merged);
    }
    if (backend.setPinInput) {
      const mergedPins = new Map<number, boolean>();
      for (const src of inputSources) {
        for (const { pinId, high } of src.universalPinLevels()) {
          const prev = mergedPins.get(pinId) ?? true;
          mergedPins.set(pinId, prev && high);
        }
      }
      for (const [pinId, high] of mergedPins) {
        backend.setPinInput(pinId, high ? 1 : 0);
      }
      for (const pot of adcPots) {
        backend.setPinInput(pot.pinId, 3, pot.getMillivolts());
      }
      for (const sen of envSensors) {
        if (sen.ownedPorts().length === 0) {
          backend.setPinInput(sen.pinId, 3, sen.getMillivolts());
        }
      }
      for (const pDev of pluginDevices) {
        const analogs = pDev.getAnalogInputs?.();
        if (analogs) {
          for (const a of analogs) {
            backend.setPinInput(a.pinId, 3, a.mv);
          }
        }
      }
    }
  }

  syncPortInputs();

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  // 加载完成后主动清屏并渲染一帧初始空状态，避免残留上一块板卡的画布内容
  renderer.reset();

  let tftTimer: number | null = null;
  let tftPolling = false;
  if (attachedTft && backend.takeTftDirtyFrame) {
    const target = attachedTft;
    const takeFrame = backend.takeTftDirtyFrame.bind(backend);
    tftTimer = window.setInterval(() => {
      if (disposed || tftPolling) return;
      tftPolling = true;
      void takeFrame()
        .then((frame) => {
          if (disposed || !frame) return;
          target.applyDirtyRect(frame, frame.rgba);
          renderer.renderOnly();
        })
        .catch(() => {})
        .finally(() => {
          tftPolling = false;
        });
    }, 33);
  }

  return {
    renderer,
    devices,
    warnings,
    syncInputs: syncPortInputs,
    pollBusNow: () => {
      void pollBusDevices();
    },
    pause: () => {
      for (const p of pausables) p.pause();
    },
    hasMutedBuzzer: () => buzzers.some((b) => b.isMuted()),
    unmuteAllBuzzers: () => {
      for (const b of buzzers) b.setMuted(false);
      renderer.renderOnly();
    },
    setClockConfig: (clockHz: number, cpm: number) => {
      for (const dev of clockAware) dev.setClockConfig(clockHz, cpm);
      renderer.renderOnly();
    },
    dispose: () => {
      disposed = true;
      if (busTimer !== null) window.clearInterval(busTimer);
      if (tftTimer !== null) window.clearInterval(tftTimer);
      if (attachedTft) backend.detachTft?.();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      for (const d of disposables) d.dispose();
      for (const entry of devices) {
        if (!hasFn(entry.device, "dispose")) entry.device.reset();
      }
      // 切离当前板卡前释放由按键/拨码/电位器驱动的外部引脚，避免新板卡遗留旧电平
      for (const port of ownedPorts) backend.setPortIn(port, 0xFF);
      for (const pinId of ownedPinIds) backend.setPinInput?.(pinId, 2, 0);
      if (busDevices.length > 0) backend.setBusDevices?.("");
      if (hasCorePlugins) backend.clearPlugins?.();
    },
  };
}
