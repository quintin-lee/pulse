import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { LoadedBoard, LoadedDeviceEntry } from "../board/loader";
import type { BoardConfig } from "../board/schema";
import type { AdcPotDevice } from "../devices/adcPot";
import type { BuzzerDevice } from "../devices/buzzer";
import type { At24c02Device, Ds1302Device, Ds18b20Device } from "../devices/busDevices";
import type { DcMotorDevice } from "../devices/dcMotor";
import type { DipSwitchDevice } from "../devices/dipSwitch";
import type { Lcd1602Device } from "../devices/lcd1602";
import type { LedArrayDevice } from "../devices/ledArray";
import type { LedMatrixDevice } from "../devices/ledMatrix";
import type { MatrixKeypadDevice } from "../devices/matrixKeypad";
import type { OledSsd1306Device } from "../devices/oledSsd1306";
import type { PushButtonsDevice } from "../devices/pushButtons";
import type { RgbLedDevice } from "../devices/rgbLed";
import type { RotaryEncoderDevice } from "../devices/rotaryEncoder";
import type { SevenSeg4Device } from "../devices/sevenSeg4";
import type { Shift595Device } from "../devices/shift595";
import type { TftLcdDevice } from "../devices/tftLcd";
import type { StepperDevice } from "../devices/stepper";
import type { EnvSensorDevice } from "../devices/envSensor";
import type { ServoSg90Device } from "../devices/servoSg90";
import type { TrafficLightDevice } from "../devices/trafficLight";
import type { Ws2812StripDevice } from "../devices/ws2812Strip";
import { SharedMaterials } from "./materials";
import { buildPcbAndMcu } from "./pcbBuilder";
import { getDeviceDescriptor, getDeviceSize } from "../board/deviceRegistry";
import {
  boardDimensions,
  boardRectToWorld,
  type Device3DWidget,
  type Interactable3D,
  type WidgetContext,
} from "./types";
import {
  buildBuzzer3D,
  buildDipSwitch3D,
  buildLcd16023D,
  buildLedArray3D,
  buildMatrixKeypad3D,
  buildPushButtons3D,
  buildSevenSeg43D,
} from "./widgetsBasic";
import {
  buildLedMatrix3D,
  buildOledSsd13063D,
  buildRgbLed3D,
  buildShift5953D,
  buildTftLcd3D,
  buildTrafficLight3D,
  buildWs2812Strip3D,
} from "./widgetsDisplay";
import {
  buildAdcPot3D,
  buildDcMotor3D,
  buildEnvSensor3D,
  buildRotaryEncoder3D,
  buildServoSg903D,
  buildStepper3D,
} from "./widgetsActuators";
import { buildAt24c023D, buildDs13023D, buildDs18b203D } from "./widgetsBus";

export type CameraPreset = "iso" | "top";

type Widget3DFactory = (
  config: LoadedDeviceEntry["config"],
  device: LoadedDeviceEntry["device"],
  ctx: WidgetContext,
) => Device3DWidget | null;

const WIDGET_3D_FACTORIES: Partial<Record<LoadedDeviceEntry["config"]["type"], Widget3DFactory>> = {
  "led-array": (c, d, ctx) => buildLedArray3D(c as Extract<typeof c, { type: "led-array" }>, d as LedArrayDevice, ctx),
  "seven-seg-4": (c, d, ctx) => buildSevenSeg43D(c as Extract<typeof c, { type: "seven-seg-4" }>, d as SevenSeg4Device, ctx),
  lcd1602: (c, d, ctx) => buildLcd16023D(c as Extract<typeof c, { type: "lcd1602" }>, d as Lcd1602Device, ctx),
  "matrix-keypad": (c, d, ctx) => buildMatrixKeypad3D(c as Extract<typeof c, { type: "matrix-keypad" }>, d as MatrixKeypadDevice, ctx),
  "push-buttons": (c, d, ctx) => buildPushButtons3D(c as Extract<typeof c, { type: "push-buttons" }>, d as PushButtonsDevice, ctx),
  "dip-switch": (c, d, ctx) => buildDipSwitch3D(c as Extract<typeof c, { type: "dip-switch" }>, d as DipSwitchDevice, ctx),
  buzzer: (c, d, ctx) => buildBuzzer3D(c as Extract<typeof c, { type: "buzzer" }>, d as BuzzerDevice, ctx),
  "led-matrix-8x8": (c, d, ctx) => buildLedMatrix3D(c as Extract<typeof c, { type: "led-matrix-8x8" }>, d as LedMatrixDevice, ctx),
  "shift-595": (c, d, ctx) => buildShift5953D(c as Extract<typeof c, { type: "shift-595" }>, d as Shift595Device, ctx),
  stepper: (c, d, ctx) => buildStepper3D(c as Extract<typeof c, { type: "stepper" }>, d as StepperDevice, ctx),
  "rgb-led": (c, d, ctx) => buildRgbLed3D(c as Extract<typeof c, { type: "rgb-led" }>, d as RgbLedDevice, ctx),
  "dc-motor": (c, d, ctx) => buildDcMotor3D(c as Extract<typeof c, { type: "dc-motor" }>, d as DcMotorDevice, ctx),
  "rotary-encoder": (c, d, ctx) => buildRotaryEncoder3D(c as Extract<typeof c, { type: "rotary-encoder" }>, d as RotaryEncoderDevice, ctx),
  ds18b20: (c, d, ctx) => buildDs18b203D(c as Extract<typeof c, { type: "ds18b20" }>, d as Ds18b20Device, ctx),
  at24c02: (c, d, ctx) => buildAt24c023D(c as Extract<typeof c, { type: "at24c02" }>, d as At24c02Device, ctx),
  ds1302: (c, d, ctx) => buildDs13023D(c as Extract<typeof c, { type: "ds1302" }>, d as Ds1302Device, ctx),
  "oled-ssd1306": (c, d, ctx) => buildOledSsd13063D(c as Extract<typeof c, { type: "oled-ssd1306" }>, d as OledSsd1306Device, ctx),
  "tft-lcd": (c, d, ctx) => buildTftLcd3D(c as Extract<typeof c, { type: "tft-lcd" }>, d as TftLcdDevice, ctx),
  "ws2812-strip": (c, d, ctx) => buildWs2812Strip3D(c as Extract<typeof c, { type: "ws2812-strip" }>, d as Ws2812StripDevice, ctx),
  "adc-pot": (c, d, ctx) => buildAdcPot3D(c as Extract<typeof c, { type: "adc-pot" }>, d as AdcPotDevice, ctx),
  "traffic-light": (c, d, ctx) => buildTrafficLight3D(c as Extract<typeof c, { type: "traffic-light" }>, d as TrafficLightDevice, ctx),
  "servo-sg90": (c, d, ctx) => buildServoSg903D(c as Extract<typeof c, { type: "servo-sg90" }>, d as ServoSg90Device, ctx),
  "env-sensor": (c, d, ctx) => buildEnvSensor3D(c as Extract<typeof c, { type: "env-sensor" }>, d as EnvSensorDevice, ctx),
};

/** 通用 3D 占位封装：未来新增 2D 外设无需强制编写 Three.js 专属模型 */
function buildGenericModule3D(config: LoadedDeviceEntry["config"], ctx: WidgetContext): Device3DWidget {
  const desc = getDeviceDescriptor(config.type);
  const { w, h } = getDeviceSize(config);
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, config.x, config.y, w, h);
  const wh = 0.22;
  const group = new THREE.Group();
  group.position.set(cx, wh / 2, cz);

  const geo = new THREE.BoxGeometry(Math.max(0.4, ww), wh, Math.max(0.3, wd));
  const body = new THREE.Mesh(geo, ctx.mats.icBlack);
  group.add(body);

  const stripeGeo = new THREE.BoxGeometry(Math.max(0.3, ww * 0.92), 0.02, Math.max(0.05, wd * 0.16));
  const stripeMat = new THREE.MeshStandardMaterial({ color: desc?.color ?? "#64748b", roughness: 0.4 });
  const stripe = new THREE.Mesh(stripeGeo, stripeMat);
  stripe.position.set(0, wh / 2 + 0.01, -Math.max(0.3, wd) * 0.34);
  group.add(stripe);

  return {
    group,
    interactables: [],
    sync() {},
    dispose() {
      geo.dispose();
      stripeGeo.dispose();
      stripeMat.dispose();
    },
  };
}

function createWidget(entry: LoadedDeviceEntry, ctx: WidgetContext): Device3DWidget | null {
  const factory = WIDGET_3D_FACTORIES[entry.config.type];
  if (factory) return factory(entry.config, entry.device, ctx);
  return buildGenericModule3D(entry.config, ctx);
}

export class Board3DScene {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private mats = new SharedMaterials();
  private envRT: THREE.WebGLRenderTarget;
  private boardGroup = new THREE.Group();
  private widgets: Device3DWidget[] = [];
  private interactables: Interactable3D[] = [];
  private interactObjects: THREE.Object3D[] = [];
  private objToInteractable = new Map<THREE.Object3D, Interactable3D>();
  private pcbCleanup: (() => void) | null = null;
  private currentBoardSize = { pcbW: 6, pcbD: 5 };

  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private activeDown: Interactable3D | null = null;
  private rafId = 0;
  private resizeObserver: ResizeObserver;
  private disposed = false;
  private simRunning = false;
  private needsRender = true;
  private lastInteractionMs = 0;
  private onControlsChange = () => {
    this.needsRender = true;
    this.lastInteractionMs = performance.now();
  };

  constructor(private container: HTMLElement) {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0e14);

    // 离线程序化室内反射环境（不依赖外部 HDR 网络请求）
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRT = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRT.texture;
    roomEnv.dispose();
    pmrem.dispose();

    // 灯光布置：半球环境光 + 主暖色投影光 + 冷色轮廓背光
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.6);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff7ed, 1.55);
    key.position.set(4.5, 7.5, 5.2);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 24;
    key.shadow.camera.left = -6;
    key.shadow.camera.right = 6;
    key.shadow.camera.top = 6;
    key.shadow.camera.bottom = -6;
    key.shadow.bias = -0.0006;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x60a5fa, 0.55);
    rim.position.set(-5, 4, -5);
    this.scene.add(rim);

    this.scene.add(this.boardGroup);

    this.camera = new THREE.PerspectiveCamera(38, w / h, 0.1, 60);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 20;
    this.controls.addEventListener("change", this.onControlsChange);

    this.setCameraPreset("iso");

    // 绑定交互事件（capture 拦截滚轮以便在编码器/温度计/分析仪上操作而不缩放相机）
    const dom = this.renderer.domElement;
    dom.addEventListener("pointerdown", this.onPointerDown);
    dom.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    dom.addEventListener("wheel", this.onWheel, { passive: false, capture: true });

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.animate(0);
  }

  public setBoard(
    board: LoadedBoard,
    config: BoardConfig,
    mcuLabel: string,
    clockLabel: string,
    resetCamera = true,
  ) {
    this.clearBoard();

    const { pcbW, pcbD } = boardDimensions(config.canvas.width, config.canvas.height);
    this.currentBoardSize = { pcbW, pcbD };

    const pcb = buildPcbAndMcu(
      config.canvas.width,
      config.canvas.height,
      config.name,
      mcuLabel,
      clockLabel,
      this.mats,
    );
    this.boardGroup.add(pcb.group);
    this.pcbCleanup = () => pcb.dispose();

    const wctx: WidgetContext = {
      boardW: config.canvas.width,
      boardH: config.canvas.height,
      syncInputs: board.syncInputs,
      pollBusNow: board.pollBusNow,
      mats: this.mats,
    };

    for (const entry of board.devices) {
      const widget = createWidget(entry, wctx);
      if (!widget) continue;
      this.widgets.push(widget);
      this.boardGroup.add(widget.group);
      for (const inter of widget.interactables) {
        this.interactables.push(inter);
        this.interactObjects.push(inter.object);
        inter.object.traverse((child) => {
          this.objToInteractable.set(child, inter);
        });
      }
    }

    if (resetCamera) {
      this.setCameraPreset("iso");
    }
    this.needsRender = true;
  }

  public setRunning(running: boolean) {
    this.simRunning = running;
    this.needsRender = true;
  }

  public requestRender() {
    this.needsRender = true;
  }

  public setCameraPreset(preset: CameraPreset) {
    const { pcbW, pcbD } = this.currentBoardSize;
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const aspect = Math.max(0.5, this.camera.aspect || 1.4);
    const hFov = 2 * Math.atan(Math.tan(vFov * 0.5) * aspect);

    // 根据舞台宽高比计算能完整包住整个 PCB 矩形的相机距离（含底栏提示留白）
    const fitD = (pcbD * 0.5) / Math.tan(vFov * 0.5);
    const fitW = (pcbW * 0.5) / Math.tan(hFov * 0.5);
    const dist = Math.max(5.2, Math.max(fitD, fitW) * 1.18);

    this.controls.target.set(0, 0, 0.04);
    if (preset === "top") {
      this.camera.position.set(0, dist * 1.05, 0.08);
    } else {
      // 3/4 斜视视角：稍微抬高俯仰并留出前方余量，确保 PCB 前后边沿均不被裁切
      this.camera.position.set(0, dist * 0.78, dist * 0.74);
    }
    this.controls.update();
    this.needsRender = true;
  }

  private clearBoard() {
    this.activeDown = null;
    this.controls.enabled = true;
    for (const w of this.widgets) {
      this.boardGroup.remove(w.group);
      w.dispose();
    }
    this.widgets = [];
    this.interactables = [];
    this.interactObjects = [];
    this.objToInteractable.clear();
    if (this.pcbCleanup) {
      this.pcbCleanup();
      this.pcbCleanup = null;
    }
    while (this.boardGroup.children.length > 0) {
      this.boardGroup.remove(this.boardGroup.children[0]);
    }
  }

  private raycastHit(clientX: number, clientY: number): {
    inter: Interactable3D;
    uv?: THREE.Vector2;
  } | null {
    if (this.interactObjects.length === 0) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.interactObjects, true);
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur) {
        const inter = this.objToInteractable.get(cur);
        if (inter) return { inter, uv: hit.uv };
        cur = cur.parent;
      }
    }
    return null;
  }

  private onPointerDown = (e: PointerEvent) => {
    this.needsRender = true;
    this.lastInteractionMs = performance.now();
    if (e.button !== 0) return;
    const hit = this.raycastHit(e.clientX, e.clientY);
    if (!hit) return;
    this.controls.enabled = false;
    this.activeDown = hit.inter;
    hit.inter.onDown?.(hit.uv);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (this.activeDown) {
      this.needsRender = true;
      if (this.activeDown.onMove) {
        const hit = this.raycastHit(e.clientX, e.clientY);
        if (hit && hit.inter === this.activeDown) {
          this.activeDown.onMove(hit.uv);
        }
      }
      return;
    }
    const hit = this.raycastHit(e.clientX, e.clientY);
    this.renderer.domElement.style.cursor = hit ? "pointer" : "grab";
  };

  private onPointerUp = () => {
    if (this.activeDown) {
      this.needsRender = true;
      this.activeDown.onUp?.();
      this.activeDown = null;
    }
    this.controls.enabled = true;
  };

  private onWheel = (e: WheelEvent) => {
    const hit = this.raycastHit(e.clientX, e.clientY);
    if (hit?.inter.onWheel) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.needsRender = true;
      hit.inter.onWheel(e.deltaY);
    }
  };

  private handleResize() {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.needsRender = true;
  }

  private animate = (timeMs: number) => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);
    const moved = this.controls.update();
    if (
      !this.simRunning &&
      !moved &&
      !this.needsRender &&
      timeMs - this.lastInteractionMs >= 600
    ) {
      return;
    }
    this.needsRender = false;
    const nowSec = timeMs * 0.001;
    for (const w of this.widgets) {
      w.sync(nowSec);
    }
    this.renderer.render(this.scene, this.camera);
  };

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener("change", this.onControlsChange);
    const dom = this.renderer.domElement;
    dom.removeEventListener("pointerdown", this.onPointerDown);
    dom.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    dom.removeEventListener("wheel", this.onWheel, { capture: true });
    this.clearBoard();
    this.controls.dispose();
    this.envRT.dispose();
    this.mats.dispose();
    this.renderer.dispose();
    dom.remove();
  }
}
