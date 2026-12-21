import * as THREE from "three";
import type { DeviceConfig } from "../board/schema";
import type { AdcPotDevice } from "../devices/adcPot";
import { ENV_SENSOR_SIZE, type EnvSensorDevice } from "../devices/envSensor";
import { SERVO_SG90_SIZE, type ServoSg90Device } from "../devices/servoSg90";
import { DC_MOTOR_SIZE, type DcMotorDevice } from "../devices/dcMotor";
import { ROTARY_ENCODER_SIZE, type RotaryEncoderDevice } from "../devices/rotaryEncoder";
import { STEPPER_SIZE, type StepperDevice } from "../devices/stepper";
import { createDipChip, makeSilkscreenLabelMaterial } from "./materials";
import { makePcbBase } from "./primitives";
import {
  boardRectToWorld,
  createCanvasScreen,
  type Device3DWidget,
  type Interactable3D,
  type WidgetContext,
} from "./types";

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

/** 22. SG90 蓝壳微型舵机（旋转白色舵臂） */
export function buildServoSg903D(
  cfg: Extract<DeviceConfig, { type: "servo-sg90" }>,
  dev: ServoSg90Device,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    SERVO_SG90_SIZE.w,
    SERVO_SG90_SIZE.h,
  );
  group.position.set(cx, 0, cz);
  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  const bodyGeo = new THREE.BoxGeometry(0.68, 0.34, 0.36);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.35, metalness: 0.1 });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.set(-0.18, 0.21, 0);
  body.castShadow = true;
  group.add(body);

  const earGeo = new THREE.BoxGeometry(0.92, 0.04, 0.34);
  const ear = new THREE.Mesh(earGeo, bodyMat);
  ear.position.set(-0.18, 0.31, 0);
  group.add(ear);

  const pivot = new THREE.Group();
  pivot.position.set(-0.32, 0.4, 0);
  const hubGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.06, 16);
  const hub = new THREE.Mesh(hubGeo, ctx.mats.whitePlastic);
  pivot.add(hub);
  const hornGeo = new THREE.BoxGeometry(0.42, 0.04, 0.09);
  const horn = new THREE.Mesh(hornGeo, ctx.mats.whitePlastic);
  horn.position.set(-0.18, 0.03, 0);
  horn.castShadow = true;
  pivot.add(horn);
  group.add(pivot);
  disposables.push(bodyGeo, bodyMat, earGeo, hubGeo, hornGeo);

  return {
    group,
    interactables: [],
    sync() {
      const { angle } = dev.getSnapshot();
      pivot.rotation.y = -(angle * Math.PI) / 180;
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 23. 少儿环境传感器模块（光敏 / 声音 / 测距） */
export function buildEnvSensor3D(
  cfg: Extract<DeviceConfig, { type: "env-sensor" }>,
  dev: EnvSensorDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    ENV_SENSOR_SIZE.w,
    ENV_SENSOR_SIZE.h,
  );
  group.position.set(cx, 0, cz);
  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  const scr = createCanvasScreen(THREE, 200, 64);
  const scrGeo = new THREE.PlaneGeometry(ww * 0.9, wd * 0.8);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.4,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0, 0.042, 0);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  let prevKey = "";
  const interactables: Interactable3D[] = [
    {
      object: group,
      onDown: () => {
        const next = dev.getValue() + 15;
        dev.setValue(next > 100 ? 0 : next);
      },
      onWheel: (deltaY) => {
        dev.setValue(dev.getValue() + (deltaY < 0 ? 5 : -5));
      },
    },
  ];

  return {
    group,
    interactables,
    sync() {
      const s = dev.getSnapshot();
      const key = `${s.kind}:${s.value}:${s.triggered}`;
      if (key === prevKey) return;
      prevKey = key;
      const { ctx: c, canvas } = scr;
      c.fillStyle = "#0b1220";
      c.fillRect(0, 0, canvas.width, canvas.height);
      const color = s.kind === "light" ? "#facc15" : s.kind === "sound" ? "#38bdf8" : "#14b8a6";
      const unit = s.kind === "light" ? "%" : s.kind === "sound" ? "dB" : "cm";
      c.fillStyle = "#e2e8f0";
      c.font = "bold 16px ui-monospace, monospace";
      c.fillText(`${s.label}: ${s.value}${unit}`, 10, 24);
      c.fillStyle = "#1e293b";
      c.fillRect(10, 38, canvas.width - 20, 12);
      c.fillStyle = s.triggered ? color : "#64748b";
      c.fillRect(10, 38, ((canvas.width - 20) * s.value) / 100, 12);
      scr.update();
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
