import * as THREE from "three";
import type { DeviceConfig } from "../board/schema";
import type { BuzzerDevice } from "../devices/buzzer";
import type { DipSwitchDevice } from "../devices/dipSwitch";
import type { Lcd1602Device } from "../devices/lcd1602";
import type { LedArrayDevice } from "../devices/ledArray";
import type { LogicAnalyzerDevice } from "../devices/logicAnalyzer";
import type { MatrixKeypadDevice } from "../devices/matrixKeypad";
import type { PushButtonsDevice } from "../devices/pushButtons";
import type { SevenSeg4Device } from "../devices/sevenSeg4";
import { makeSilkscreenLabelMaterial } from "./materials";
import {
  boardRectToWorld,
  createCanvasScreen,
  PX_TO_WORLD,
  type Device3DWidget,
  type Interactable3D,
  type WidgetContext,
} from "./types";

function makeBaseBoard(
  ww: number,
  wd: number,
  h: number,
  mat: THREE.Material,
  disposables: Array<{ dispose(): void }>,
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(ww, h, wd);
  disposables.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = h * 0.5;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** 1. LED 阵列 (8 位穹顶 T-5mm LED + 限流电阻 + 辉光精灵) */
export function buildLedArray3D(
  cfg: Extract<DeviceConfig, { type: "led-array" }>,
  dev: LedArrayDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, 272, 56);
  group.position.set(cx, 0, cz);

  group.add(makeBaseBoard(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  // 标签牌
  const snapInit = dev.getSnapshot();
  const baseColor = new THREE.Color(snapInit.color);
  const labelTxt = /^P[A-I]$/.test(cfg.pins.port)
    ? `LED ${cfg.pins.port}7 .. ${cfg.pins.port}0`
    : `LED P${snapInit.port}.7 .. P${snapInit.port}.0`;
  const { material: lblMat, texture: lblTex } = makeSilkscreenLabelMaterial(
    labelTxt,
    320,
    40,
    "#181d26",
    "#94a3b8",
    19,
  );
  const lblGeo = new THREE.PlaneGeometry(ww * 0.9, wd * 0.24);
  const lbl = new THREE.Mesh(lblGeo, lblMat);
  lbl.rotation.x = -Math.PI / 2;
  lbl.position.set(0, 0.042, wd * 0.34);
  group.add(lbl);
  disposables.push(lblGeo, lblMat, lblTex);

  const cylGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.085, 16);
  const domeGeo = new THREE.SphereGeometry(0.055, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const legGeo = new THREE.CylinderGeometry(0.009, 0.009, 0.045, 6);
  const resGeo = new THREE.BoxGeometry(0.055, 0.02, 0.028);
  disposables.push(cylGeo, domeGeo, legGeo, resGeo);

  const mats: THREE.MeshStandardMaterial[] = [];
  const halos: THREE.Sprite[] = [];
  const haloMats: THREE.SpriteMaterial[] = [];

  // D7 (左) .. D0 (右) 与 2D 对齐
  for (let i = 0; i < 8; i++) {
    const bit = 7 - i;
    const lx = (24 + i * 32 - 136) * PX_TO_WORLD;
    const lz = -0.05;

    const ledMat = new THREE.MeshStandardMaterial({
      color: 0x353b45,
      emissive: baseColor,
      emissiveIntensity: 0,
      roughness: 0.22,
      metalness: 0.05,
    });
    mats[bit] = ledMat;
    disposables.push(ledMat);

    const body = new THREE.Mesh(cylGeo, ledMat);
    body.position.set(lx, 0.09, lz);
    body.castShadow = true;
    group.add(body);

    const dome = new THREE.Mesh(domeGeo, ledMat);
    dome.position.set(lx, 0.132, lz);
    group.add(dome);

    for (const dx of [-0.018, 0.018]) {
      const leg = new THREE.Mesh(legGeo, ctx.mats.silver);
      leg.position.set(lx + dx, 0.05, lz);
      group.add(leg);
    }

    const res = new THREE.Mesh(resGeo, ctx.mats.bezelDark);
    res.position.set(lx, 0.045, lz + 0.09);
    group.add(res);

    const hMat = new THREE.SpriteMaterial({
      map: ctx.mats.glowTexture,
      color: baseColor,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const halo = new THREE.Sprite(hMat);
    halo.position.set(lx, 0.145, lz);
    halo.scale.set(0.32, 0.32, 1);
    group.add(halo);
    halos[bit] = halo;
    haloMats[bit] = hMat;
    disposables.push(hMat);
  }

  return {
    group,
    interactables: [],
    sync() {
      const { brightness } = dev.getSnapshot();
      for (let b = 0; b < 8; b++) {
        const v = brightness[b];
        const m = mats[b];
        if (v > 0.02) {
          m.color.copy(baseColor);
          m.emissiveIntensity = 0.4 + v * 2.6;
          haloMats[b].opacity = v * 0.72;
          const sc = 0.24 + v * 0.22;
          halos[b].scale.set(sc, sc, 1);
        } else {
          m.color.setHex(0x353b45);
          m.emissiveIntensity = 0;
          haloMats[b].opacity = 0;
        }
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 2. 4 位 7 段数码管（黑色立体外壳 + 4×8 独立凸起发光段柱） */
export function buildSevenSeg43D(
  cfg: Extract<DeviceConfig, { type: "seven-seg-4" }>,
  dev: SevenSeg4Device,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, 224, 82);
  group.position.set(cx, 0, cz);

  const bodyH = 0.14;
  group.add(makeBaseBoard(ww, wd, bodyH, ctx.mats.bezelDark, disposables));

  // 微凹面板衬底
  const faceGeo = new THREE.BoxGeometry(ww - 0.08, 0.008, wd - 0.08);
  const face = new THREE.Mesh(faceGeo, ctx.mats.darkHousing);
  face.position.y = bodyH + 0.004;
  face.receiveShadow = true;
  group.add(face);
  disposables.push(faceGeo);

  const hBarGeo = new THREE.BoxGeometry(0.22, 0.024, 0.052);
  const vBarGeo = new THREE.BoxGeometry(0.052, 0.024, 0.2);
  const dpGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.024, 12);
  disposables.push(hBarGeo, vBarGeo, dpGeo);

  // [dx, dz, isVert] 对应 a, b, c, d, e, f, g
  const segLayout: Array<[number, number, boolean]> = [
    [0, -0.25, false],   // a
    [0.11, -0.125, true], // b
    [0.11, 0.125, true],  // c
    [0, 0.25, false],    // d
    [-0.11, 0.125, true], // e
    [-0.11, -0.125, true], // f
    [0, 0, false],       // g
  ];

  const segMats: THREE.MeshStandardMaterial[][] = [];
  const litColor = new THREE.Color(0xff4438);
  for (let d = 0; d < 4; d++) {
    const ox = (16 + d * 50 + 16 - 112) * PX_TO_WORLD;
    const row: THREE.MeshStandardMaterial[] = [];
    for (let s = 0; s < 7; s++) {
      const [dx, dz, vert] = segLayout[s];
      const mat = new THREE.MeshStandardMaterial({
        color: 0x262930,
        emissive: litColor,
        emissiveIntensity: 0,
        roughness: 0.35,
      });
      row.push(mat);
      disposables.push(mat);
      const mesh = new THREE.Mesh(vert ? vBarGeo : hBarGeo, mat);
      mesh.position.set(ox + dx, bodyH + 0.012, dz);
      group.add(mesh);
    }
    const dpMat = new THREE.MeshStandardMaterial({
      color: 0x262930,
      emissive: litColor,
      emissiveIntensity: 0,
      roughness: 0.35,
    });
    row.push(dpMat);
    disposables.push(dpMat);
    const dp = new THREE.Mesh(dpGeo, dpMat);
    dp.position.set(ox + 0.19, bodyH + 0.012, 0.25);
    group.add(dp);
    segMats.push(row);
  }

  return {
    group,
    interactables: [],
    sync() {
      const { segBright } = dev.getSnapshot();
      for (let d = 0; d < 4; d++) {
        for (let s = 0; s < 8; s++) {
          const b = segBright[d][s];
          const m = segMats[d][s];
          if (b > 0.04) {
            m.color.copy(litColor);
            m.emissiveIntensity = 0.5 + b * 2.4;
          } else {
            m.color.setHex(0x262930);
            m.emissiveIntensity = 0;
          }
        }
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 3. LCD1602（绿色子板 + 16 针排针 + 蓝白电位器 + 实时 HD44780 背光屏） */
export function buildLcd16023D(
  cfg: Extract<DeviceConfig, { type: "lcd1602" }>,
  dev: Lcd1602Device,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, 312, 92);
  group.position.set(cx, 0, cz);

  // 支撑柱 + 子 PCB
  group.add(makeBaseBoard(ww, wd, 0.055, ctx.mats.pcbGreen, disposables));

  // 顶部 16-pin 金色排针
  const pinGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.09, 8);
  const hdrGeo = new THREE.BoxGeometry(1.72, 0.032, 0.07);
  disposables.push(pinGeo, hdrGeo);
  const hdr = new THREE.Mesh(hdrGeo, ctx.mats.darkHousing);
  hdr.position.set(-0.5, 0.07, -wd * 0.5 + 0.08);
  group.add(hdr);
  for (let i = 0; i < 16; i++) {
    const p = new THREE.Mesh(pinGeo, ctx.mats.gold);
    p.position.set(-1.3 + i * 0.106, 0.1, -wd * 0.5 + 0.08);
    group.add(p);
  }

  // 右上角蓝色对比度电位器
  const potGeo = new THREE.BoxGeometry(0.16, 0.08, 0.16);
  const pot = new THREE.Mesh(potGeo, ctx.mats.blueAccent);
  pot.position.set(ww * 0.5 - 0.22, 0.09, -wd * 0.5 + 0.11);
  group.add(pot);
  const knobGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.02, 12);
  const knob = new THREE.Mesh(knobGeo, ctx.mats.brass);
  knob.position.set(ww * 0.5 - 0.22, 0.138, -wd * 0.5 + 0.11);
  group.add(knob);
  disposables.push(potGeo, knobGeo);

  // 黑色金属铁框 + 黄绿背光屏幕
  const bezelW = 2.94;
  const bezelD = 0.72;
  const bezelGeo = new THREE.BoxGeometry(bezelW, 0.12, bezelD);
  const bezel = new THREE.Mesh(bezelGeo, ctx.mats.bezelDark);
  bezel.position.set(0, 0.11, 0.05);
  bezel.castShadow = true;
  bezel.receiveShadow = true;
  group.add(bezel);
  disposables.push(bezelGeo);

  const screen = createCanvasScreen(THREE, 288, 68, false);
  const scrGeo = new THREE.PlaneGeometry(2.76, 0.61);
  const scrMat = new THREE.MeshStandardMaterial({
    map: screen.texture,
    emissive: new THREE.Color(0x6da330),
    emissiveMap: screen.texture,
    emissiveIntensity: 0.48,
    roughness: 0.28,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0, 0.172, 0.05);
  group.add(scrMesh);
  disposables.push(screen, scrGeo, scrMat);

  let lastDraw = -1;
  return {
    group,
    interactables: [],
    sync(nowSec: number) {
      if (lastDraw < 0 || nowSec - lastDraw >= 0.032) {
        lastDraw = nowSec;
        dev.renderScreenTo(screen.ctx);
        screen.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 4. 4×4 矩阵键盘（16 颗带斜坡键帽与丝印字符的机械键，点击物理下沉） */
export function buildMatrixKeypad3D(
  cfg: Extract<DeviceConfig, { type: "matrix-keypad" }>,
  dev: MatrixKeypadDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const boxPx = 10 * 2 + 4 * 36 + 3 * 6; // 182px
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, boxPx, boxPx);
  group.position.set(cx, 0, cz);

  group.add(makeBaseBoard(ww, wd, 0.08, ctx.mats.darkHousing, disposables));

  const { labels } = dev.getSnapshot();
  const step = (36 + 6) * PX_TO_WORLD;
  const capGeo = new THREE.BoxGeometry(0.32, 0.08, 0.32);
  const topGeo = new THREE.PlaneGeometry(0.28, 0.28);
  disposables.push(capGeo, topGeo);

  const keyGroups: THREE.Group[] = [];
  const keyMats: THREE.MeshStandardMaterial[] = [];
  const interactables: Interactable3D[] = [];

  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const idx = r * 4 + c;
      const kx = (c - 1.5) * step;
      const kz = (r - 1.5) * step;

      const kg = new THREE.Group();
      kg.position.set(kx, 0.08, kz);
      const isBlue = c === 3 || idx === 12 || idx === 14;
      const capMat = new THREE.MeshStandardMaterial({
        color: isBlue ? 0x263859 : 0x2c3340,
        roughness: 0.44,
        metalness: 0.08,
      });
      keyMats.push(capMat);
      disposables.push(capMat);

      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.y = 0.04;
      cap.castShadow = true;
      kg.add(cap);

      const { material: lblMat, texture: lblTex } = makeSilkscreenLabelMaterial(
        labels[idx] ?? "",
        96,
        96,
        isBlue ? "#263859" : "#2c3340",
        "#e2e8f0",
        46,
      );
      const top = new THREE.Mesh(topGeo, lblMat);
      top.rotation.x = -Math.PI / 2;
      top.position.y = 0.081;
      kg.add(top);
      disposables.push(lblMat, lblTex);

      group.add(kg);
      keyGroups.push(kg);

      interactables.push({
        object: kg,
        onDown: () => dev.pressKey(idx),
        onUp: () => dev.releaseKey(),
      });
    }
  }

  return {
    group,
    interactables,
    sync() {
      const { keyMask } = dev.getSnapshot();
      for (let i = 0; i < 16; i++) {
        const down = ((keyMask >> i) & 1) !== 0;
        keyGroups[i].position.y = down ? 0.045 : 0.08;
        keyMats[i].emissive.setHex(down ? 0x2563eb : 0x000000);
        keyMats[i].emissiveIntensity = down ? 0.5 : 0;
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 5. 独立按键组（6×6mm 金属微动开关 + 彩色圆帽 + 丝印标签，点击按下弹起） */
export function buildPushButtons3D(
  cfg: Extract<DeviceConfig, { type: "push-buttons" }>,
  dev: PushButtonsDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const snapInit = dev.getSnapshot();
  const n = snapInit.pins.length;
  const totalW = n * 50 + Math.max(0, n - 1) * 6 + 12;
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x - 6, cfg.y - 6, totalW, 48);
  group.position.set(cx, 0, cz);

  group.add(makeBaseBoard(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

  const metalGeo = new THREE.BoxGeometry(0.28, 0.055, 0.28);
  const capGeo = new THREE.CylinderGeometry(0.082, 0.086, 0.07, 18);
  const lblGeo = new THREE.PlaneGeometry(0.46, 0.14);
  disposables.push(metalGeo, capGeo, lblGeo);

  const caps: THREE.Mesh[] = [];
  const capMats: THREE.MeshStandardMaterial[] = [];
  const interactables: Interactable3D[] = [];

  for (let i = 0; i < n; i++) {
    const bx = (i * 56 - ((n - 1) * 56) * 0.5) * PX_TO_WORLD;

    const base = new THREE.Mesh(metalGeo, ctx.mats.brushedAlu);
    base.position.set(bx, 0.068, -0.04);
    base.castShadow = true;
    group.add(base);

    const capMat = new THREE.MeshStandardMaterial({
      color: 0x3b82f6,
      roughness: 0.35,
      metalness: 0.06,
    });
    capMats.push(capMat);
    disposables.push(capMat);

    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.set(bx, 0.115, -0.04);
    cap.castShadow = true;
    group.add(cap);
    caps.push(cap);

    const labelText = `${snapInit.labels[i] ?? `K${i + 1}`} ${snapInit.pins[i]}`;
    const { material: lblMat, texture: lblTex } = makeSilkscreenLabelMaterial(
      labelText,
      192,
      48,
      "#1e2430",
      "#cbd5e1",
      22,
    );
    const lbl = new THREE.Mesh(lblGeo, lblMat);
    lbl.rotation.x = -Math.PI / 2;
    lbl.position.set(bx, 0.042, 0.16);
    group.add(lbl);
    disposables.push(lblMat, lblTex);

    interactables.push({
      object: cap,
      onDown: () => {
        if (dev.setPressed(i, true)) ctx.syncInputs();
      },
      onUp: () => {
        if (dev.setPressed(i, false)) ctx.syncInputs();
      },
    });
  }

  return {
    group,
    interactables,
    sync() {
      const { pressed } = dev.getSnapshot();
      for (let i = 0; i < n; i++) {
        const down = pressed[i];
        caps[i].position.y = down ? 0.092 : 0.115;
        capMats[i].color.setHex(down ? 0x60a5fa : 0x2563eb);
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 6. 拨码开关（经典红壳 + 白色拨块，点击切换锁定 ON/OFF 位） */
export function buildDipSwitch3D(
  cfg: Extract<DeviceConfig, { type: "dip-switch" }>,
  dev: DipSwitchDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const snapInit = dev.getSnapshot();
  const n = snapInit.pins.length;
  const totalW = n * 30 + 8;
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x - 4, cfg.y - 4, totalW, 48);
  group.position.set(cx, 0, cz);

  const housing = makeBaseBoard(ww, wd, 0.1, ctx.mats.redDip, disposables);
  group.add(housing);

  const slotGeo = new THREE.BoxGeometry(0.14, 0.025, 0.24);
  const sliderGeo = new THREE.BoxGeometry(0.11, 0.06, 0.1);
  const lblGeo = new THREE.PlaneGeometry(0.24, 0.1);
  disposables.push(slotGeo, sliderGeo, lblGeo);

  const sliders: THREE.Mesh[] = [];
  const interactables: Interactable3D[] = [];

  for (let i = 0; i < n; i++) {
    const sx = (i * 30 - ((n - 1) * 30) * 0.5) * PX_TO_WORLD;

    const slot = new THREE.Mesh(slotGeo, ctx.mats.bezelDark);
    slot.position.set(sx, 0.095, -0.04);
    group.add(slot);

    const slider = new THREE.Mesh(sliderGeo, ctx.mats.whitePlastic);
    slider.position.set(sx, 0.115, -0.04);
    slider.castShadow = true;
    group.add(slider);
    sliders.push(slider);

    const { material: lblMat, texture: lblTex } = makeSilkscreenLabelMaterial(
      snapInit.pins[i],
      96,
      36,
      "#b91c1c",
      "#f8fafc",
      20,
    );
    const lbl = new THREE.Mesh(lblGeo, lblMat);
    lbl.rotation.x = -Math.PI / 2;
    lbl.position.set(sx, 0.102, 0.15);
    group.add(lbl);
    disposables.push(lblMat, lblTex);

    interactables.push({
      object: slider,
      onDown: () => {
        dev.toggle(i);
        ctx.syncInputs();
      },
    });
  }

  return {
    group,
    interactables,
    sync() {
      const { state } = dev.getSnapshot();
      for (let i = 0; i < n; i++) {
        sliders[i].position.z = state[i] ? -0.1 : 0.02;
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 7. 蜂鸣器（黑色圆柱压电壳 + 发声孔 + 脉冲声波环 + 静音切换开关） */
export function buildBuzzer3D(
  cfg: Extract<DeviceConfig, { type: "buzzer" }>,
  dev: BuzzerDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, 64, 48);
  group.position.set(cx, 0, cz);

  group.add(makeBaseBoard(ww, wd, 0.03, ctx.mats.darkHousing, disposables));

  const bodyGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.22, 24);
  const body = new THREE.Mesh(bodyGeo, ctx.mats.bezelDark);
  body.position.set(0, 0.14, 0);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);
  disposables.push(bodyGeo);

  const holeGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.02, 16);
  const hole = new THREE.Mesh(holeGeo, ctx.mats.silver);
  hole.position.set(0, 0.245, 0);
  group.add(hole);
  disposables.push(holeGeo);

  // 状态 LED
  const ledGeo = new THREE.SphereGeometry(0.032, 10, 8);
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0xef4444,
    emissiveIntensity: 0.8,
  });
  const led = new THREE.Mesh(ledGeo, ledMat);
  led.position.set(0.2, 0.04, 0.15);
  group.add(led);
  disposables.push(ledGeo, ledMat);

  // 声波环（发声时脉动）
  const ringGeo = new THREE.RingGeometry(0.22, 0.255, 28);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xfbbf24,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(0, 0.255, 0);
  group.add(ring);
  disposables.push(ringGeo, ringMat);

  return {
    group,
    interactables: [
      {
        object: body,
        onDown: () => dev.toggleMute(),
      },
    ],
    sync(nowSec: number) {
      const { muted, activeTone } = dev.getSnapshot();
      const c = muted ? 0xef4444 : 0x22c55e;
      ledMat.color.setHex(c);
      ledMat.emissive.setHex(c);
      ledMat.emissiveIntensity = !muted && activeTone ? 2.2 : 0.7;
      if (!muted && activeTone) {
        const pulse = (nowSec * 3) % 1;
        const sc = 1 + pulse * 0.7;
        ring.scale.set(sc, sc, 1);
        ringMat.opacity = (1 - pulse) * 0.75;
      } else {
        ringMat.opacity = 0;
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 8. 板载逻辑分析仪（桌面示波仪造型 + 实时贴图 + UV 点击与滚轮缩放） */
export function buildLogicAnalyzer3D(
  _cfg: Extract<DeviceConfig, { type: "logic-analyzer" }>,
  dev: LogicAnalyzerDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const bounds = dev.getBounds();
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
  );
  group.position.set(cx, 0, cz);

  const housingH = 0.14;
  group.add(makeBaseBoard(ww, wd, housingH, ctx.mats.bezelDark, disposables));

  // 金属装饰侧条
  const trimGeo = new THREE.BoxGeometry(ww + 0.02, 0.04, 0.04);
  const trim = new THREE.Mesh(trimGeo, ctx.mats.brushedAlu);
  trim.position.set(0, 0.04, wd * 0.5);
  group.add(trim);
  disposables.push(trimGeo);

  const screen = createCanvasScreen(THREE, bounds.width, bounds.height, false);
  const scrGeo = new THREE.PlaneGeometry(ww - 0.12, wd - 0.12);
  const scrMat = new THREE.MeshStandardMaterial({
    map: screen.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: screen.texture,
    emissiveIntensity: 0.38,
    roughness: 0.25,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.y = housingH + 0.002;
  group.add(scrMesh);
  disposables.push(screen, scrGeo, scrMat);

  let lastDraw = -1;
  return {
    group,
    interactables: [
      {
        object: scrMesh,
        onDown: (uv) => {
          if (!uv) return;
          const px = bounds.x + uv.x * bounds.width;
          const py = bounds.y + (1 - uv.y) * bounds.height;
          if (dev.handlePointerDown(px, py)) lastDraw = -1;
        },
        onWheel: (deltaY) => {
          dev.zoom(deltaY > 0 ? 1.25 : 0.8);
          lastDraw = -1;
        },
      },
    ],
    sync(nowSec: number) {
      if (lastDraw < 0 || nowSec - lastDraw >= 0.032) {
        lastDraw = nowSec;
        dev.renderToOffscreen(screen.ctx);
        screen.update();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
