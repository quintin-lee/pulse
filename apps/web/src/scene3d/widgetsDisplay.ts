import * as THREE from "three";
import type { DeviceConfig } from "../board/schema";
import { LED_MATRIX_SIZE, type LedMatrixDevice } from "../devices/ledMatrix";
import type { OledSsd1306Device } from "../devices/oledSsd1306";
import { RGB_LED_SIZE, type RgbLedDevice } from "../devices/rgbLed";
import { SHIFT_595_SIZE, type Shift595Device } from "../devices/shift595";
import { TFT_PRESETS, type TftLcdDevice } from "../devices/tftLcd";
import { TRAFFIC_LIGHT_SIZE, type TrafficLightDevice } from "../devices/trafficLight";
import type { Ws2812StripDevice } from "../devices/ws2812Strip";
import { createDipChip } from "./materials";
import { makePcbBase } from "./primitives";
import {
  boardRectToWorld,
  createCanvasScreen,
  type Device3DWidget,
  type WidgetContext,
} from "./types";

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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
  group.add(makePcbBase(ww, wd, 0.045, pcbMat, disposables));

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

  group.add(makePcbBase(ww, wd, 0.032, ctx.mats.darkHousing, disposables));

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

/** 20. MIPI-DCS 彩色 TFT LCD（ST7789 / ILI9341 / ST7735 / GC9A01 圆形，动态 CanvasTexture） */
export function buildTftLcd3D(
  cfg: Extract<DeviceConfig, { type: "tft-lcd" }>,
  dev: TftLcdDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(ctx.boardW, ctx.boardH, cfg.x, cfg.y, dev.cardW, dev.cardH);
  group.position.set(cx, 0, cz);

  const pcbMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.62, metalness: 0.14 });
  disposables.push(pcbMat);
  group.add(makePcbBase(ww, wd, 0.048, pcbMat, disposables));

  // 顶部 SPI 排针
  const pinGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.08, 8);
  disposables.push(pinGeo);
  const pinCount = 6;
  for (let i = 0; i < pinCount; i++) {
    const pin = new THREE.Mesh(pinGeo, ctx.mats.gold);
    const px = -ww * 0.34 + (i / (pinCount - 1)) * (ww * 0.68);
    pin.position.set(px, 0.08, -wd * 0.43);
    group.add(pin);
  }

  // 屏框与屏幕贴图
  const sw = ww * 0.86;
  const sd = wd * 0.78;
  const bezelGeo = dev.round
    ? new THREE.CylinderGeometry(Math.min(sw, sd) * 0.54, Math.min(sw, sd) * 0.54, 0.025, 36)
    : new THREE.BoxGeometry(sw * 1.06, 0.025, sd * 1.06);
  const bezel = new THREE.Mesh(bezelGeo, ctx.mats.bezelDark);
  bezel.position.set(0, 0.058, wd * 0.05);
  bezel.castShadow = true;
  group.add(bezel);
  disposables.push(bezelGeo);

  const scr = createCanvasScreen(THREE, dev.pixelWidth, dev.pixelHeight);
  const scrGeo = dev.round
    ? new THREE.CircleGeometry(Math.min(sw, sd) * 0.5, 36)
    : new THREE.PlaneGeometry(sw, sd);
  const scrMat = new THREE.MeshStandardMaterial({
    map: scr.texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: scr.texture,
    emissiveIntensity: 0.9,
  });
  const scrMesh = new THREE.Mesh(scrGeo, scrMat);
  scrMesh.rotation.x = -Math.PI / 2;
  scrMesh.position.set(0, 0.072, wd * 0.05);
  group.add(scrMesh);
  disposables.push(scr, scrGeo, scrMat);

  const preset = TFT_PRESETS[dev.controller];
  const drawPlaceholder = () => {
    const c = scr.ctx;
    c.fillStyle = "#0a0e14";
    c.fillRect(0, 0, dev.pixelWidth, dev.pixelHeight);
    c.fillStyle = "#64748b";
    c.font = `600 ${Math.max(12, Math.round(dev.pixelWidth / 12))}px ui-monospace, monospace`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(`${preset.label} ${dev.pixelWidth}×${dev.pixelHeight}`, dev.pixelWidth / 2, dev.pixelHeight / 2);
    scr.texture.needsUpdate = true;
  };
  drawPlaceholder();

  let hadFrame = false;
  let lastVersion = -1;
  let lastTouchPx = 0;
  let lastTouchPy = 0;
  const emitUvTouch = (pressed: boolean, uv?: THREE.Vector2) => {
    if (uv) {
      lastTouchPx = Math.min(dev.pixelWidth - 1, Math.max(0, Math.floor(uv.x * dev.pixelWidth)));
      lastTouchPy = Math.min(dev.pixelHeight - 1, Math.max(0, Math.floor((1 - uv.y) * dev.pixelHeight)));
    }
    dev.dispatchTouch(pressed, lastTouchPx, lastTouchPy);
  };
  return {
    group,
    interactables: [
      {
        object: scrMesh,
        onDown: (uv) => emitUvTouch(true, uv),
        onMove: (uv) => emitUvTouch(true, uv),
        onUp: () => emitUvTouch(false),
      },
    ],
    sync() {
      const ver = dev.getFrameVersion();
      if (ver === lastVersion) return;
      lastVersion = ver;
      const src = dev.getCanvas();
      if (src && dev.hasRenderedFrame()) {
        scr.ctx.clearRect(0, 0, dev.pixelWidth, dev.pixelHeight);
        scr.ctx.drawImage(src, 0, 0, dev.pixelWidth, dev.pixelHeight);
        scr.texture.needsUpdate = true;
        hadFrame = true;
      } else if (hadFrame) {
        hadFrame = false;
        drawPlaceholder();
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** 21. 少儿编程交通灯（红/黄/绿三色立体灯箱） */
export function buildTrafficLight3D(
  cfg: Extract<DeviceConfig, { type: "traffic-light" }>,
  dev: TrafficLightDevice,
  ctx: WidgetContext,
): Device3DWidget {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const { cx, cz, ww, wd } = boardRectToWorld(
    ctx.boardW,
    ctx.boardH,
    cfg.x,
    cfg.y,
    TRAFFIC_LIGHT_SIZE.w,
    TRAFFIC_LIGHT_SIZE.h,
  );
  group.position.set(cx, 0, cz);
  group.add(makePcbBase(ww, wd, 0.05, ctx.mats.darkHousing, disposables));

  const bodyGeo = new THREE.BoxGeometry(ww * 0.6, 0.24, wd * 0.8);
  const body = new THREE.Mesh(bodyGeo, ctx.mats.icBlack);
  body.position.set(0, 0.14, 0);
  body.castShadow = true;
  group.add(body);
  disposables.push(bodyGeo);

  const colors = [0xef4444, 0xfacc15, 0x22c55e];
  const offColors = [0x3b1518, 0x3b3211, 0x123221];
  const lensGeo = new THREE.SphereGeometry(0.11, 16, 12);
  disposables.push(lensGeo);
  const mats: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 3; i++) {
    const mat = new THREE.MeshStandardMaterial({
      color: offColors[i],
      emissive: colors[i],
      emissiveIntensity: 0,
      roughness: 0.25,
    });
    mats.push(mat);
    disposables.push(mat);
    const lens = new THREE.Mesh(lensGeo, mat);
    lens.position.set(0, 0.25, (i - 1) * (wd * 0.24));
    group.add(lens);
  }

  return {
    group,
    interactables: [],
    sync() {
      const snap = dev.getSnapshot();
      const duties = [snap.red, snap.yellow, snap.green];
      for (let i = 0; i < 3; i++) {
        const d = duties[i];
        mats[i].color.setHex(d > 0.05 ? colors[i] : offColors[i]);
        mats[i].emissiveIntensity = d > 0.05 ? 1.8 * Math.min(1, d + 0.25) : 0;
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

