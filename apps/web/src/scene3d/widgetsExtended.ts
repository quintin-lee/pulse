import * as THREE from "three";
import type { DeviceConfig } from "../board/schema";
import {
  AT24C02_SIZE,
  DS1302_SIZE,
  DS18B20_SIZE,
  type At24c02Device,
  type Ds1302Device,
  type Ds18b20Device,
} from "../devices/busDevices";
import type { AdcPotDevice } from "../devices/adcPot";
import { DC_MOTOR_SIZE, type DcMotorDevice } from "../devices/dcMotor";
import { LED_MATRIX_SIZE, type LedMatrixDevice } from "../devices/ledMatrix";
import type { OledSsd1306Device } from "../devices/oledSsd1306";
import { RGB_LED_SIZE, type RgbLedDevice } from "../devices/rgbLed";
import { ROTARY_ENCODER_SIZE, type RotaryEncoderDevice } from "../devices/rotaryEncoder";
import { SHIFT_595_SIZE, type Shift595Device } from "../devices/shift595";
import { STEPPER_SIZE, type StepperDevice } from "../devices/stepper";
import type { Ws2812StripDevice } from "../devices/ws2812Strip";
import { createDipChip, makeSilkscreenLabelMaterial } from "./materials";
import {
  boardRectToWorld,
  createCanvasScreen,
  type Device3DWidget,
  type Interactable3D,
  type WidgetContext,
} from "./types";

function makeModuleBase(
  ww: number,
  wd: number,
  h: number,
  mat: THREE.Material,
  disposables: Array<{ dispose(): void }>,
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(ww, h, wd);
  disposables.push(geo);
  const m = new THREE.Mesh(geo, mat);
  m.position.y = h * 0.5;
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** 9. 8×8 LED 点阵（1088AS 方形模块 + 64 颗独立白色扩散圆片） */
export function buildLedMatrix3D(
  cfg: Extract<DeviceConfig, { type: "led-matrix-8x8" }>,
  dev: LedMatrixDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    LED_MATRIX_SIZE.w,
    LED_MATRIX_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  const blockH = 0.14;
  const blockGeo = new THREE.BoxGeometry(1.5, blockH, 1.5);
  const block = new THREE.Mesh(blockGeo, ctx.mats.bezelDark);
  block.position.set(0, 0.04 + blockH * 0.5, 0.06);
  block.castShadow = true;
  block.receiveShadow = true;
  group.add(block);
  disposables.push(blockGeo);

  const dotGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.015, 14);
  disposables.push(dotGeo);
  const snapInit = dev.getSnapshot();
  const baseColor = new THREE.Color(snapInit.color);

  const dotMats: THREE.MeshStandardMaterial[] = [];
  const pitch = 0.172;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const m = new THREE.MeshStandardMaterial({
        color: 0x3b404c,
        emissive: baseColor,
        emissiveIntensity: 0,
        roughness: 0.3,
      });
      dotMats.push(m);
      disposables.push(m);
      const dot = new THREE.Mesh(dotGeo, m);
      dot.position.set((c - 3.5) * pitch, 0.04 + blockH + 0.006, 0.06 + (r - 3.5) * pitch);
      group.add(dot);
    }
  }

  return {
    group,
    interactables: [],
    sync() {
      const { brightness } = dev.getSnapshot();
      for (let i = 0; i < 64; i++) {
        const b = brightness[i];
        const m = dotMats[i];
        if (b > 0.03) {
          m.color.copy(baseColor);
          m.emissiveIntensity = 0.45 + b * 2.5;
        } else {
          m.color.setHex(0x3b404c);
          m.emissiveIntensity = 0;
        }
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 10. 74HC595 串转并移位寄存器（DIP-16 芯片 + 8 颗 Q7..Q0 发光 LED + 状态小屏） */
export function buildShift5953D(
  cfg: Extract<DeviceConfig, { type: "shift-595" }>,
  dev: Shift595Device,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    SHIFT_595_SIZE.w,
    SHIFT_595_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  // DIP-16 74HC595
  const dip = createDipChip(16, 0.68, 0.24, 0.09, "74HC595", ctx.mats);
  dip.group.position.set(-ww * 0.34, 0.04, -0.1);
  group.add(dip.group);
  disposables.push(...dip.disposables);

  // 小状态屏显示 SR / Q
  const scr = createCanvasScreen(THREE, 160, 44);
  const scrGeo = new THREE.PlaneGeometry(0.74, 0.2);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.35,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(-ww * 0.34, 0.042, 0.26);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  // 8 颗 Q7..Q0 LED
  const snapInit = dev.getSnapshot();
  const baseColor = new THREE.Color(snapInit.color);
  const cylGeo = new THREE.CylinderGeometry(0.052, 0.052, 0.075, 14);
  const domeGeo = new THREE.SphereGeometry(0.052, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.5);
  disposables.push(cylGeo, domeGeo);

  const ledMats: THREE.MeshStandardMaterial[] = [];
  const haloMats: THREE.SpriteMaterial[] = [];
  for (let i = 0; i < 8; i++) {
    const bit = 7 - i;
    const lx = -0.35 + i * 0.245;
    const m = new THREE.MeshStandardMaterial({
      color: 0x353b45,
      emissive: baseColor,
      emissiveIntensity: 0,
      roughness: 0.24,
    });
    ledMats[bit] = m;
    disposables.push(m);
    const body = new THREE.Mesh(cylGeo, m);
    body.position.set(lx, 0.08, 0.04);
    body.castShadow = true;
    group.add(body);
    const dome = new THREE.Mesh(domeGeo, m);
    dome.position.set(lx, 0.118, 0.04);
    group.add(dome);

    const hMat = new THREE.SpriteMaterial({
      map: ctx.mats.glowTexture,
      color: baseColor,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    haloMats[bit] = hMat;
    disposables.push(hMat);
    const halo = new THREE.Sprite(hMat);
    halo.position.set(lx, 0.13, 0.04);
    halo.scale.set(0.28, 0.28, 1);
    group.add(halo);
  }

  let prevKey = "";
  return {
    group,
    interactables: [],
    sync() {
      const { brightness, shiftReg, latch } = dev.getSnapshot();
      for (let b = 0; b < 8; b++) {
        const v = brightness[b];
        if (v > 0.02) {
          ledMats[b].color.copy(baseColor);
          ledMats[b].emissiveIntensity = 0.4 + v * 2.5;
          haloMats[b].opacity = v * 0.65;
        } else {
          ledMats[b].color.setHex(0x353b45);
          ledMats[b].emissiveIntensity = 0;
          haloMats[b].opacity = 0;
        }
      }
      const key = `${shiftReg}-${latch}`;
      if (key !== prevKey) {
        prevKey = key;
        const { ctx: c, canvas } = scr;
        c.fillStyle = "#0b111a";
        c.fillRect(0, 0, canvas.width, canvas.height);
        c.fillStyle = "#94a3b8";
        c.font = "bold 16px ui-monospace, monospace";
        c.textAlign = "center";
        c.textBaseline = "middle";
        const h2 = (v: number) => v.toString(16).toUpperCase().padStart(2, "0");
        c.fillText(`SR:${h2(shiftReg)}  Q:${h2(latch)}`, canvas.width / 2, canvas.height / 2);
        scr.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 11. 28BYJ-48 步进电机 + ULN2003 驱动板（银色金属电机壳 + 橙色指针臂 + 4 相 A/B/C/D 指示灯） */
export function buildStepper3D(
  cfg: Extract<DeviceConfig, { type: "stepper" }>,
  dev: StepperDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    STEPPER_SIZE.w,
    STEPPER_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  // 28BYJ-48 圆柱金属电机主体 + 蓝色塑料接线盖 + 固定耳
  const motorX = -0.35;
  const motorZ = 0.08;
  const canGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.28, 28);
  const can = new THREE.Mesh(canGeo, ctx.mats.brushedAlu);
  can.position.set(motorX, 0.18, motorZ);
  can.castShadow = true;
  can.receiveShadow = true;
  group.add(can);

  const earGeo = new THREE.BoxGeometry(1.06, 0.03, 0.18);
  const ear = new THREE.Mesh(earGeo, ctx.mats.brushedAlu);
  ear.position.set(motorX, 0.06, motorZ);
  group.add(ear);

  const capGeo = new THREE.BoxGeometry(0.28, 0.22, 0.18);
  const cap = new THREE.Mesh(capGeo, ctx.mats.blueAccent);
  cap.position.set(motorX, 0.15, motorZ - 0.39);
  group.add(cap);

  // 黄铜输出轴 + 鲜橙色 3D 指针臂
  const shaftGeo = new THREE.CylinderGeometry(0.065, 0.065, 0.12, 16);
  const shaft = new THREE.Mesh(shaftGeo, ctx.mats.brass);
  shaft.position.set(motorX, 0.36, motorZ);
  group.add(shaft);

  const rotor = new THREE.Group();
  rotor.position.set(motorX, 0.42, motorZ);
  const ptrMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xd97706,
    emissiveIntensity: 0.35,
    roughness: 0.3,
  });
  const armGeo = new THREE.BoxGeometry(0.06, 0.04, 0.36);
  const arm = new THREE.Mesh(armGeo, ptrMat);
  arm.position.set(0, 0, -0.15);
  arm.castShadow = true;
  rotor.add(arm);
  const hubGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.05, 16);
  const hub = new THREE.Mesh(hubGeo, ctx.mats.whitePlastic);
  rotor.add(hub);
  group.add(rotor);
  disposables.push(canGeo, earGeo, capGeo, shaftGeo, armGeo, hubGeo, ptrMat);

  // ULN2003 小驱动芯片 + 4 颗相序 LED (A/B/C/D)
  const uln = createDipChip(16, 0.46, 0.18, 0.07, "ULN2003", ctx.mats);
  uln.group.position.set(0.55, 0.04, -0.25);
  group.add(uln.group);
  disposables.push(...uln.disposables);

  const ledGeo = new THREE.SphereGeometry(0.042, 12, 8);
  disposables.push(ledGeo);
  const coilMats: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 4; i++) {
    const m = new THREE.MeshStandardMaterial({
      color: 0x2f3540,
      emissive: 0xf59e0b,
      emissiveIntensity: 0,
      roughness: 0.3,
    });
    coilMats.push(m);
    disposables.push(m);
    const led = new THREE.Mesh(ledGeo, m);
    led.position.set(0.32 + i * 0.15, 0.065, 0.04);
    group.add(led);
  }

  // 右下角实时角度 / RPM 小屏
  const scr = createCanvasScreen(THREE, 144, 68);
  const scrGeo = new THREE.PlaneGeometry(0.68, 0.32);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.35,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0.55, 0.042, 0.36);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  let lastScreenSec = -1;
  return {
    group,
    interactables: [],
    sync(nowSec: number) {
      const { angle, coilMask, rpm } = dev.getSnapshot();
      rotor.rotation.y = -angle;
      for (let i = 0; i < 4; i++) {
        const on = ((coilMask >> i) & 1) !== 0;
        coilMats[i].color.setHex(on ? 0xf59e0b : 0x2f3540);
        coilMats[i].emissiveIntensity = on ? 2.1 : 0;
      }
      if (lastScreenSec < 0 || nowSec - lastScreenSec >= 0.08) {
        lastScreenSec = nowSec;
        const { ctx: c, canvas } = scr;
        c.fillStyle = "#0b111a";
        c.fillRect(0, 0, canvas.width, canvas.height);
        const deg = (((angle * 180) / Math.PI) % 360 + 360) % 360;
        c.fillStyle = "#f8fafc";
        c.font = "bold 18px ui-monospace, monospace";
        c.textAlign = "left";
        c.fillText(`${deg.toFixed(1)}°`, 8, 26);
        c.fillStyle = rpm > 0.01 ? "#4ade80" : rpm < -0.01 ? "#60a5fa" : "#94a3b8";
        c.font = "14px ui-monospace, monospace";
        c.fillText(`${rpm.toFixed(1)} rpm`, 8, 52);
        scr.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 12. RGB LED（10mm 磨砂圆顶大 LED + 4 脚 + 动态混色辉光） */
export function buildRgbLed3D(
  cfg: Extract<DeviceConfig, { type: "rgb-led" }>,
  dev: RgbLedDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    RGB_LED_SIZE.w,
    RGB_LED_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  const ledMat = new THREE.MeshStandardMaterial({
    color: 0x353b45,
    emissive: 0x000000,
    emissiveIntensity: 0,
    roughness: 0.32,
  });
  const cylGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.14, 24);
  const domeGeo = new THREE.SphereGeometry(0.16, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const legGeo = new THREE.CylinderGeometry(0.01, 0.01, 0.08, 6);
  disposables.push(ledMat, cylGeo, domeGeo, legGeo);

  const ledX = -0.34;
  const body = new THREE.Mesh(cylGeo, ledMat);
  body.position.set(ledX, 0.15, 0);
  body.castShadow = true;
  group.add(body);
  const dome = new THREE.Mesh(domeGeo, ledMat);
  dome.position.set(ledX, 0.22, 0);
  group.add(dome);
  for (let i = 0; i < 4; i++) {
    const leg = new THREE.Mesh(legGeo, ctx.mats.silver);
    leg.position.set(ledX + (i - 1.5) * 0.055, 0.06, 0);
    group.add(leg);
  }

  const haloMat = new THREE.SpriteMaterial({
    map: ctx.mats.glowTexture,
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const halo = new THREE.Sprite(haloMat);
  halo.position.set(ledX, 0.26, 0);
  halo.scale.set(0.7, 0.7, 1);
  group.add(halo);
  disposables.push(haloMat);

  // 右侧 3 通道 PWM 占空比小屏
  const scr = createCanvasScreen(THREE, 128, 96);
  const scrGeo = new THREE.PlaneGeometry(0.68, 0.52);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.35,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0.32, 0.042, 0);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  const mixed = new THREE.Color();
  let lastDraw = -1;
  return {
    group,
    interactables: [],
    sync(nowSec: number) {
      const { duty } = dev.getSnapshot();
      const r = Math.pow(duty[0], 0.5);
      const g = Math.pow(duty[1], 0.5);
      const b = Math.pow(duty[2], 0.5);
      const intensity = Math.max(r, g, b);
      if (intensity > 0.02) {
        mixed.setRGB(r, g, b);
        ledMat.color.copy(mixed);
        ledMat.emissive.copy(mixed);
        ledMat.emissiveIntensity = 0.6 + intensity * 2.4;
        haloMat.color.copy(mixed);
        haloMat.opacity = intensity * 0.78;
      } else {
        ledMat.color.setHex(0x353b45);
        ledMat.emissiveIntensity = 0;
        haloMat.opacity = 0;
      }

      if (lastDraw < 0 || nowSec - lastDraw >= 0.06) {
        lastDraw = nowSec;
        const { ctx: c, canvas } = scr;
        c.fillStyle = "#0b111a";
        c.fillRect(0, 0, canvas.width, canvas.height);
        const chColors = ["#ef4444", "#22c55e", "#3b82f6"];
        const chNames = ["R", "G", "B"];
        c.font = "bold 14px ui-monospace, monospace";
        for (let i = 0; i < 3; i++) {
          const y = 12 + i * 28;
          c.fillStyle = "#cbd5e1";
          c.fillText(`${chNames[i]} ${Math.round(duty[i] * 100)}%`, 8, y + 12);
          c.fillStyle = "#1e293b";
          c.fillRect(8, y + 17, 110, 6);
          c.fillStyle = chColors[i];
          c.fillRect(8, y + 17, 110 * duty[i], 6);
        }
        scr.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 13. 直流电机（拉丝铝机身 + 3 叶倾斜青色风叶 + 转速/转向小屏） */
export function buildDcMotor3D(
  cfg: Extract<DeviceConfig, { type: "dc-motor" }>,
  dev: DcMotorDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    DC_MOTOR_SIZE.w,
    DC_MOTOR_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  const mx = -0.34;
  const motorGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.34, 24);
  const motorBody = new THREE.Mesh(motorGeo, ctx.mats.brushedAlu);
  motorBody.position.set(mx, 0.21, 0);
  motorBody.castShadow = true;
  group.add(motorBody);

  const shaftGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.14, 12);
  const shaft = new THREE.Mesh(shaftGeo, ctx.mats.silver);
  shaft.position.set(mx, 0.42, 0);
  group.add(shaft);

  // 三叶倾斜风扇转子
  const fan = new THREE.Group();
  fan.position.set(mx, 0.49, 0);
  const hubGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.05, 16);
  const hub = new THREE.Mesh(hubGeo, ctx.mats.whitePlastic);
  fan.add(hub);
  const bladeMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    roughness: 0.32,
    metalness: 0.12,
  });
  const bladeGeo = new THREE.BoxGeometry(0.11, 0.014, 0.36);
  for (let i = 0; i < 3; i++) {
    const holder = new THREE.Group();
    holder.rotation.y = (i * Math.PI * 2) / 3;
    const blade = new THREE.Mesh(bladeGeo, bladeMat);
    blade.position.set(0, 0, 0.22);
    blade.rotation.z = 0.28;
    blade.castShadow = true;
    holder.add(blade);
    fan.add(holder);
  }
  group.add(fan);
  disposables.push(motorGeo, shaftGeo, hubGeo, bladeGeo, bladeMat);

  // 转速 / 占空比小屏
  const scr = createCanvasScreen(THREE, 128, 96);
  const scrGeo = new THREE.PlaneGeometry(0.68, 0.56);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.35,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0.42, 0.042, 0);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  let lastDraw = -1;
  return {
    group,
    interactables: [],
    sync(nowSec: number) {
      const { angle, rpm, duty, forward } = dev.getSnapshot();
      fan.rotation.y = -angle;
      if (lastDraw < 0 || nowSec - lastDraw >= 0.06) {
        lastDraw = nowSec;
        const { ctx: c, canvas } = scr;
        c.fillStyle = "#0b111a";
        c.fillRect(0, 0, canvas.width, canvas.height);
        c.fillStyle = "#e2e8f0";
        c.font = "bold 17px ui-monospace, monospace";
        c.fillText(`${Math.round(Math.abs(rpm))} rpm`, 8, 28);
        c.fillStyle = "#94a3b8";
        c.font = "14px ui-monospace, monospace";
        c.fillText(`PWM ${Math.round(duty * 100)}%`, 8, 52);
        c.fillStyle = forward ? "#4ade80" : "#60a5fa";
        c.fillText(forward ? "↻ 正转" : "↺ 反转", 8, 76);
        scr.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 14. EC11 旋转编码器（金属底座 + 黄铜螺母 + 滚花铝旋钮 + ↺/↻ 3D 按钮，支持滚轮与按下） */
export function buildRotaryEncoder3D(
  cfg: Extract<DeviceConfig, { type: "rotary-encoder" }>,
  dev: RotaryEncoderDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    ROTARY_ENCODER_SIZE.w,
    ROTARY_ENCODER_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  const kx = -0.32;
  const baseGeo = new THREE.BoxGeometry(0.46, 0.12, 0.46);
  const base = new THREE.Mesh(baseGeo, ctx.mats.brushedAlu);
  base.position.set(kx, 0.1, 0.02);
  base.castShadow = true;
  group.add(base);

  const nutGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.06, 6);
  const nut = new THREE.Mesh(nutGeo, ctx.mats.brass);
  nut.position.set(kx, 0.19, 0.02);
  group.add(nut);

  const knobGroup = new THREE.Group();
  knobGroup.position.set(kx, 0.25, 0.02);
  const knobGeo = new THREE.CylinderGeometry(0.24, 0.25, 0.18, 24);
  const knob = new THREE.Mesh(knobGeo, ctx.mats.bezelDark);
  knob.position.y = 0.09;
  knob.castShadow = true;
  knobGroup.add(knob);
  const stripeGeo = new THREE.BoxGeometry(0.04, 0.02, 0.18);
  const stripe = new THREE.Mesh(stripeGeo, ctx.mats.whitePlastic);
  stripe.position.set(0, 0.185, -0.1);
  knobGroup.add(stripe);
  group.add(knobGroup);
  disposables.push(baseGeo, nutGeo, knobGeo, stripeGeo);

  // ↺ / ↻ 立体旋步按键（便于无滚轮触摸板操作）
  const btnGeo = new THREE.BoxGeometry(0.24, 0.07, 0.22);
  const lblGeo = new THREE.PlaneGeometry(0.22, 0.2);
  disposables.push(btnGeo, lblGeo);
  const interactables: Interactable3D[] = [
    {
      object: knobGroup,
      onDown: () => dev.setSwPressed(true),
      onUp: () => dev.setSwPressed(false),
      onWheel: (deltaY) => dev.rotate(deltaY < 0 ? 1 : -1),
    },
  ];
  for (const [bx, step, txt] of [
    [0.34, -1, "↺"],
    [0.62, 1, "↻"],
  ] as const) {
    const bg = new THREE.Group();
    bg.position.set(bx, 0.04, -0.14);
    const bm = new THREE.Mesh(btnGeo, ctx.mats.blueAccent);
    bm.position.y = 0.035;
    bm.castShadow = true;
    bg.add(bm);
    const { material: lMat, texture: lTex } = makeSilkscreenLabelMaterial(
      txt,
      64,
      64,
      "#1d4ed8",
      "#ffffff",
      36,
    );
    const lm = new THREE.Mesh(lblGeo, lMat);
    lm.rotation.x = -Math.PI / 2;
    lm.position.y = 0.072;
    bg.add(lm);
    disposables.push(lMat, lTex);
    group.add(bg);
    interactables.push({
      object: bg,
      onDown: () => dev.rotate(step),
      onWheel: (deltaY) => dev.rotate(deltaY < 0 ? 1 : -1),
    });
  }

  // A/B/SW 电平小屏
  const scr = createCanvasScreen(THREE, 128, 52);
  const scrGeo = new THREE.PlaneGeometry(0.64, 0.26);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.35,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0.46, 0.042, 0.22);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  let prevSig = "";
  return {
    group,
    interactables,
    sync() {
      const { detents, swPressed, a, b } = dev.getSnapshot();
      knobGroup.rotation.y = -(detents / 20) * Math.PI * 2;
      knobGroup.position.y = swPressed ? 0.22 : 0.25;
      const sig = `${a}${b}${swPressed ? 0 : 1}`;
      if (sig !== prevSig) {
        prevSig = sig;
        const { ctx: c, canvas } = scr;
        c.fillStyle = "#0b111a";
        c.fillRect(0, 0, canvas.width, canvas.height);
        c.font = "bold 16px ui-monospace, monospace";
        c.textAlign = "center";
        c.textBaseline = "middle";
        const items: Array<[string, boolean, number]> = [
          ["A", a === 1, 24],
          ["B", b === 1, 62],
          ["SW", !swPressed, 102],
        ];
        for (const [n, hi, px] of items) {
          c.fillStyle = hi ? "#4ade80" : "#f87171";
          c.fillText(`${n}${hi ? "1" : "0"}`, px, 26);
        }
        scr.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 15. DS18B20 单总线温度传感器（真实 TO-92 半圆柱黑塑封装 + 3 银脚 + 实时温度 OLED + ±0.5°C 按钮） */
export function buildDs18b203D(
  cfg: Extract<DeviceConfig, { type: "ds18b20" }>,
  dev: Ds18b20Device,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    DS18B20_SIZE.w,
    DS18B20_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  // TO-92 封装：半圆柱 (thetaLength = Math.PI) + 平切正面贴标签
  const tx = -0.58;
  const legGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.14, 6);
  for (const dx of [-0.06, 0, 0.06]) {
    const leg = new THREE.Mesh(legGeo, ctx.mats.silver);
    leg.position.set(tx + dx, 0.11, 0);
    group.add(leg);
  }
  const to92Geo = new THREE.CylinderGeometry(0.11, 0.11, 0.22, 16, 1, false, -Math.PI * 0.5, Math.PI);
  const to92 = new THREE.Mesh(to92Geo, ctx.mats.icBlack);
  to92.position.set(tx, 0.26, 0.01);
  to92.castShadow = true;
  group.add(to92);
  const flatGeo = new THREE.PlaneGeometry(0.22, 0.22);
  const { material: fMat, texture: fTex } = makeSilkscreenLabelMaterial("18B20", 96, 96, "#16191f", "#cbd5e1", 22);
  const flat = new THREE.Mesh(flatGeo, fMat);
  flat.position.set(tx, 0.26, 0.012);
  group.add(flat);
  disposables.push(legGeo, to92Geo, flatGeo, fMat, fTex);

  // 实时温度 OLED
  const scr = createCanvasScreen(THREE, 144, 80);
  const scrGeo = new THREE.PlaneGeometry(0.84, 0.48);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.4,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0.08, 0.042, 0);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  // − / + 调温立体按键 + 滚轮调温
  const btnGeo = new THREE.BoxGeometry(0.22, 0.07, 0.22);
  const lblGeo = new THREE.PlaneGeometry(0.2, 0.2);
  disposables.push(btnGeo, lblGeo);

  const interactables: Interactable3D[] = [
    {
      object: group,
      onWheel: (deltaY) => {
        dev.adjustTemp(deltaY < 0 ? 500 : -500);
        ctx.pollBusNow();
      },
    },
  ];
  for (const [bz, delta, txt] of [
    [-0.16, 500, "+"],
    [0.16, -500, "−"],
  ] as const) {
    const bg = new THREE.Group();
    bg.position.set(0.68, 0.04, bz);
    const bm = new THREE.Mesh(btnGeo, ctx.mats.blueAccent);
    bm.position.y = 0.035;
    bm.castShadow = true;
    bg.add(bm);
    const { material: lMat, texture: lTex } = makeSilkscreenLabelMaterial(
      txt,
      64,
      64,
      "#1d4ed8",
      "#ffffff",
      40,
    );
    const lm = new THREE.Mesh(lblGeo, lMat);
    lm.rotation.x = -Math.PI / 2;
    lm.position.y = 0.072;
    bg.add(lm);
    disposables.push(lMat, lTex);
    group.add(bg);
    interactables.push({
      object: bg,
      onDown: () => {
        dev.adjustTemp(delta);
        ctx.pollBusNow();
      },
    });
  }

  let prevKey = "";
  return {
    group,
    interactables,
    sync() {
      const { tempMc, res, converting, dq } = dev.getSnapshot();
      const key = `${tempMc}|${res}|${converting}`;
      if (key !== prevKey) {
        prevKey = key;
        const { ctx: c, canvas } = scr;
        c.fillStyle = "#0b111a";
        c.fillRect(0, 0, canvas.width, canvas.height);
        c.fillStyle = tempMc >= 40000 ? "#f87171" : tempMc <= 0 ? "#60a5fa" : "#fbbf24";
        c.font = "bold 26px ui-monospace, monospace";
        c.fillText(`${(tempMc / 1000).toFixed(1)}°C`, 8, 34);
        c.fillStyle = "#94a3b8";
        c.font = "13px ui-monospace, monospace";
        c.fillText(`DQ ${dq} · ${res}-bit`, 8, 56);
        if (converting) {
          c.fillStyle = "#38bdf8";
          c.fillText("转换中…", 8, 73);
        }
        scr.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 16. AT24C02 I2C EEPROM（DIP-8 芯片 + 实时十六进制内存小屏 + 3D 清空按钮） */
export function buildAt24c023D(
  cfg: Extract<DeviceConfig, { type: "at24c02" }>,
  dev: At24c02Device,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    AT24C02_SIZE.w,
    AT24C02_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  const dip = createDipChip(8, 0.42, 0.24, 0.09, "AT24C02", ctx.mats);
  dip.group.position.set(-ww * 0.36, 0.04, -0.14);
  group.add(dip.group);
  disposables.push(...dip.disposables);

  // 清空按钮
  const clrGroup = new THREE.Group();
  clrGroup.position.set(-ww * 0.36, 0.04, 0.3);
  const clrGeo = new THREE.BoxGeometry(0.48, 0.06, 0.22);
  const clrMesh = new THREE.Mesh(clrGeo, ctx.mats.redDip);
  clrMesh.position.y = 0.03;
  clrMesh.castShadow = true;
  clrGroup.add(clrMesh);
  const { material: cMat, texture: cTex } = makeSilkscreenLabelMaterial(
    "清空 FF",
    128,
    56,
    "#b91c1c",
    "#ffffff",
    24,
  );
  const cLblGeo = new THREE.PlaneGeometry(0.44, 0.18);
  const cLbl = new THREE.Mesh(cLblGeo, cMat);
  cLbl.rotation.x = -Math.PI / 2;
  cLbl.position.y = 0.062;
  clrGroup.add(cLbl);
  group.add(clrGroup);
  disposables.push(clrGeo, cMat, cTex, cLblGeo);

  // Hex dump 屏幕
  const scr = createCanvasScreen(THREE, 224, 108);
  const scrGeo = new THREE.PlaneGeometry(1.78, 0.96);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.35,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0.38, 0.042, 0);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  let prevKey = "";
  return {
    group,
    interactables: [
      {
        object: clrGroup,
        onDown: () => {
          dev.clearMem();
          ctx.pollBusNow();
        },
      },
    ],
    sync() {
      const { addr, ptr, mem } = dev.getSnapshot();
      const key = `${addr}|${ptr}|${mem.slice(0, 64)}`;
      if (key !== prevKey) {
        prevKey = key;
        const { ctx: c, canvas } = scr;
        c.fillStyle = "#0b111a";
        c.fillRect(0, 0, canvas.width, canvas.height);
        c.fillStyle = "#94a3b8";
        c.font = "bold 11px ui-monospace, monospace";
        c.fillText(
          `AT24C02 @0x${(0x50 | addr).toString(16).toUpperCase()}  PTR:${ptr >= 0 ? `0x${ptr.toString(16).toUpperCase().padStart(2, "0")}` : "--"}`,
          6,
          14,
        );
        c.font = "11px ui-monospace, monospace";
        for (let row = 0; row < 4; row++) {
          const base = row * 8;
          const y = 34 + row * 19;
          c.fillStyle = "#64748b";
          c.fillText(base.toString(16).toUpperCase().padStart(2, "0"), 6, y);
          for (let col = 0; col < 8; col++) {
            const a = base + col;
            const byte = mem.slice(a * 2, a * 2 + 2) || "--";
            const px = 28 + col * 24;
            if (a === ptr) {
              c.fillStyle = "rgba(59,130,246,0.4)";
              c.fillRect(px - 2, y - 11, 20, 14);
            }
            c.fillStyle = byte === "FF" ? "#475569" : "#e2e8f0";
            c.fillText(byte, px, y);
          }
        }
        scr.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 17. DS1302 实时时钟（DIP-8 芯片 + 32.768kHz 圆柱表晶 + CR2032 金属纽扣电池座 + 绿色 LED 时钟屏） */
export function buildDs13023D(
  cfg: Extract<DeviceConfig, { type: "ds1302" }>,
  dev: Ds1302Device,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    DS1302_SIZE.w,
    DS1302_SIZE.h,
  );
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  // DIP-8 DS1302
  const dip = createDipChip(8, 0.42, 0.24, 0.09, "DS1302", ctx.mats);
  dip.group.position.set(-0.62, 0.04, -0.14);
  group.add(dip.group);
  disposables.push(...dip.disposables);

  // 32.768kHz 圆柱表晶
  const xtGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.16, 12);
  const xt = new THREE.Mesh(xtGeo, ctx.mats.silver);
  xt.rotation.z = Math.PI / 2;
  xt.position.set(-0.62, 0.07, 0.2);
  group.add(xt);
  disposables.push(xtGeo);

  // CR2032 金属纽扣电池座与银色电池
  const holdGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.07, 24);
  const hold = new THREE.Mesh(holdGeo, ctx.mats.bezelDark);
  hold.position.set(0.64, 0.075, -0.12);
  hold.castShadow = true;
  group.add(hold);
  const cellGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.04, 24);
  const cell = new THREE.Mesh(cellGeo, ctx.mats.silver);
  cell.position.set(0.64, 0.105, -0.12);
  group.add(cell);
  disposables.push(holdGeo, cellGeo);

  // 同步时间按钮
  const syncGroup = new THREE.Group();
  syncGroup.position.set(0.64, 0.04, 0.26);
  const sBtnGeo = new THREE.BoxGeometry(0.56, 0.06, 0.22);
  const sBtn = new THREE.Mesh(sBtnGeo, ctx.mats.blueAccent);
  sBtn.position.y = 0.03;
  sBtn.castShadow = true;
  syncGroup.add(sBtn);
  const { material: sMat, texture: sTex } = makeSilkscreenLabelMaterial(
    "同步时间",
    144,
    56,
    "#1d4ed8",
    "#ffffff",
    24,
  );
  const sLblGeo = new THREE.PlaneGeometry(0.52, 0.18);
  const sLbl = new THREE.Mesh(sLblGeo, sMat);
  sLbl.rotation.x = -Math.PI / 2;
  sLbl.position.y = 0.062;
  syncGroup.add(sLbl);
  group.add(syncGroup);
  disposables.push(sBtnGeo, sMat, sTex, sLblGeo);

  // 中央绿色 LED 时钟屏
  const scr = createCanvasScreen(THREE, 144, 80);
  const scrGeo = new THREE.PlaneGeometry(0.84, 0.48);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0x4ade80),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.42,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0.04, 0.042, 0.04);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  let prevKey = "";
  return {
    group,
    interactables: [
      {
        object: syncGroup,
        onDown: () => {
          dev.syncNow();
          ctx.pollBusNow();
        },
      },
    ],
    sync() {
      const { time, halt, wp } = dev.getSnapshot();
      const key = `${time}|${halt}|${wp}`;
      if (key !== prevKey) {
        prevKey = key;
        const [date = "----", clk = "--:--:--"] = time.split(" ");
        const { ctx: c, canvas } = scr;
        c.fillStyle = "#08140d";
        c.fillRect(0, 0, canvas.width, canvas.height);
        c.fillStyle = "#4ade80";
        c.font = "bold 24px ui-monospace, monospace";
        c.fillText(clk, 8, 34);
        c.fillStyle = "#94a3b8";
        c.font = "13px ui-monospace, monospace";
        c.fillText(date, 8, 56);
        c.fillStyle = halt ? "#f87171" : wp ? "#fbbf24" : "#4ade80";
        c.fillText(halt ? "CH 停振" : wp ? "写保护" : "运行中", 8, 74);
        scr.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 18. SSD1306 128×64 I2C OLED 模块（暗蓝 PCB + 4 脚排针 + 动态 CanvasTexture 屏幕） */
export function buildOledSsd13063D(
  cfg: Extract<DeviceConfig, { type: "oled-ssd1306" }>,
  dev: OledSsd1306Device,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, 276, 158);
  group.position.set(cx, 0, cz);

  const pcbMat = new THREE.MeshStandardMaterial({ color: 0x0f2544, roughness: 0.65, metalness: 0.08 });
  disposables.push(pcbMat);
  group.add(makeModuleBase(ww, wd, 0.045, pcbMat, disposables));

  // 顶部 4 脚 I2C 排针（GND/VCC/SCL/SDA）
  const pinGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.08, 8);
  disposables.push(pinGeo);
  for (let i = 0; i < 4; i++) {
    const pin = new THREE.Mesh(pinGeo, ctx.mats.gold);
    pin.position.set(-0.27 + i * 0.18, 0.08, -wd * 0.42);
    group.add(pin);
  }

  // 黑色玻璃边框与 OLED 点阵屏幕
  const bezelGeo = new THREE.BoxGeometry(ww * 0.92, 0.025, wd * 0.78);
  const bezel = new THREE.Mesh(bezelGeo, ctx.mats.bezelDark);
  bezel.position.set(0, 0.056, wd * 0.06);
  bezel.castShadow = true;
  group.add(bezel);
  disposables.push(bezelGeo);

  const scr = createCanvasScreen(THREE, 256, 128);
  const scrGeo = new THREE.PlaneGeometry(ww * 0.86, wd * 0.68);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.85,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0, 0.071, wd * 0.06);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  let prevHash = -1;
  return {
    group,
    interactables: [],
    sync() {
      const { gddram, displayOn, inverted, color } = dev.getSnapshot();
      let hash = (displayOn ? 1 : 0) | (inverted ? 2 : 0);
      for (let i = 0; i < gddram.length; i++) {
        hash = (hash * 31 + gddram[i]) | 0;
      }
      if (hash === prevHash) return;
      prevHash = hash;
      const { ctx: c, canvas } = scr;
      c.fillStyle = "#020617";
      c.fillRect(0, 0, canvas.width, canvas.height);
      if (displayOn) {
        c.fillStyle = color;
        for (let page = 0; page < 8; page++) {
          for (let col = 0; col < 128; col++) {
            const byte = gddram[page * 128 + col];
            const bits = inverted ? ~byte & 0xff : byte;
            if (bits === 0) continue;
            for (let bit = 0; bit < 8; bit++) {
              if ((bits & (1 << bit)) !== 0) {
                c.fillRect(col * 2, (page * 8 + bit) * 2, 2, 2);
              }
            }
          }
        }
      }
      scr.update();
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 19. WS2812 RGB 灯带（黑色 PCB + 5050 SMD 发光珠） */
export function buildWs2812Strip3D(
  cfg: Extract<DeviceConfig, { type: "ws2812-strip" }>,
  dev: Ws2812StripDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const init = dev.getSnapshot();
  const pitch = 28;
  const wPx = init.count * pitch + 20;
  const hPx = 58;
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, wPx, hPx);
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.032, ctx.mats.darkHousing, disposables));

  const pkgGeo = new THREE.BoxGeometry(0.16, 0.036, 0.16);
  const lensGeo = new THREE.CylinderGeometry(0.056, 0.056, 0.022, 16);
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35, metalness: 0.05 });
  disposables.push(pkgGeo, lensGeo, whiteMat);

  const ledMats: THREE.MeshStandardMaterial[] = [];
  const span = ww * 0.86;
  const stepX = init.count > 1 ? span / (init.count - 1) : 0;
  for (let i = 0; i < init.count; i++) {
    const lx = init.count > 1 ? -span * 0.5 + i * stepX : 0;
    const pkg = new THREE.Mesh(pkgGeo, whiteMat);
    pkg.position.set(lx, 0.048, 0);
    pkg.castShadow = true;
    group.add(pkg);

    const mat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: 0x000000,
      emissiveIntensity: 1.1,
      roughness: 0.2,
    });
    const lens = new THREE.Mesh(lensGeo, mat);
    lens.position.set(lx, 0.068, 0);
    group.add(lens);
    ledMats.push(mat);
    disposables.push(mat);
  }

  return {
    group,
    interactables: [],
    sync() {
      const { pixels } = dev.getSnapshot();
      for (let i = 0; i < ledMats.length; i++) {
        const [r, g, b] = pixels[i] ?? [16, 24, 38];
        const m = ledMats[i];
        m.color.setRGB(r / 255, g / 255, b / 255);
        m.emissive.setRGB(r / 255, g / 255, b / 255);
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 20. 交互式 ADC 电位器（蓝色基座 + 可旋转旋钮 + 数值显示，支持点击/滚轮步进调节） */
export function buildAdcPot3D(
  cfg: Extract<DeviceConfig, { type: "adc-pot" }>,
  dev: AdcPotDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, 200, 58);
  group.position.set(cx, 0, cz);

  group.add(makeModuleBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  // 蓝色电位器基座
  const potGeo = new THREE.BoxGeometry(0.32, 0.14, 0.32);
  const potMat = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.45, metalness: 0.08 });
  const pot = new THREE.Mesh(potGeo, potMat);
  pot.position.set(-ww * 0.34, 0.11, 0);
  pot.castShadow = true;
  group.add(pot);
  disposables.push(potGeo, potMat);

  // 可旋转旋钮与指针
  const knobPivot = new THREE.Group();
  knobPivot.position.set(-ww * 0.34, 0.19, 0);
  const knobGeo = new THREE.CylinderGeometry(0.11, 0.12, 0.08, 20);
  const knob = new THREE.Mesh(knobGeo, ctx.mats.brushedAlu);
  knob.castShadow = true;
  knobPivot.add(knob);
  const ptrGeo = new THREE.BoxGeometry(0.024, 0.018, 0.095);
  const ptrMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.35, metalness: 0.05 });
  const ptr = new THREE.Mesh(ptrGeo, ptrMat);
  ptr.position.set(0, 0.045, -0.04);
  knobPivot.add(ptr);
  group.add(knobPivot);
  disposables.push(knobGeo, ptrGeo, ptrMat);

  // 电压读数屏幕
  const scr = createCanvasScreen(THREE, 192, 56);
  const scrGeo = new THREE.PlaneGeometry(ww * 0.56, wd * 0.72);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.45,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(ww * 0.16, 0.042, 0);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  let prevMv = -1;
  const interactables: Interactable3D[] = [
    {
      object: group,
      onDown: () => {
        const next = dev.getMillivolts() + 330;
        dev.setMillivolts(next > 3300 ? 0 : next);
      },
      onWheel: (deltaY) => {
        dev.setMillivolts(dev.getMillivolts() + (deltaY < 0 ? 150 : -150));
      },
    },
  ];

  return {
    group,
    interactables,
    sync() {
      const mv = dev.getMillivolts();
      if (mv === prevMv) return;
      prevMv = mv;
      const ratio = mv / 3300;
      // -135° .. +135°
      knobPivot.rotation.y = (0.75 - ratio * 1.5) * Math.PI;
      const { ctx: c, canvas } = scr;
      c.fillStyle = "#0b1220";
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.fillStyle = "#94a3b8";
      c.font = "12px ui-monospace, monospace";
      c.fillText(dev.getLabel(), 8, 18);
      c.fillStyle = "#fbbf24";
      c.font = "bold 20px ui-monospace, monospace";
      c.fillText(`${(mv / 1000).toFixed(2)}V (${mv}mV)`, 8, 44);
      scr.update();
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
