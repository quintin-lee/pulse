import * as THREE from "three";
import { createDipChip, makeSilkscreenLabelMaterial, type SharedMaterials } from "./materials";
import { MCU_STRIP_DEPTH, PCB_THICKNESS, boardDimensions } from "./types";

export interface PcbBuildResult {
  group: THREE.Group;
  dispose(): void;
}

/**
 * 构建开发板 PCB 底座、桌面阴影平面、4 颗黄铜铜柱及后方 8051 MCU 主控区：
 * - 绿油阻焊顶层（带板卡标题丝印与微弱铜箔走线纹理）+ FR-4 芯层侧面
 * - 后方条带：DIP-40 插座与激光丝印 MCU 芯片、HC-49S 晶振、USB-C 供电口与电源 PWR LED
 */
export function buildPcbAndMcu(
  boardW: number,
  boardH: number,
  boardName: string,
  mcuLabel: string,
  clockLabel: string,
  mats: SharedMaterials,
): PcbBuildResult {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];

  const { pcbW, pcbD } = boardDimensions(boardW, boardH);

  // 1. 暗色实验室桌面（接收软阴影）
  const deskGeo = new THREE.PlaneGeometry(Math.max(18, pcbW * 3), Math.max(18, pcbD * 3));
  const desk = new THREE.Mesh(deskGeo, mats.deskMatte);
  desk.rotation.x = -Math.PI / 2;
  desk.position.y = -PCB_THICKNESS - 0.14;
  desk.receiveShadow = true;
  group.add(desk);
  disposables.push(deskGeo);

  // 2. FR-4 玻璃纤维边层 + 绿油阻焊主体
  const coreGeo = new THREE.BoxGeometry(pcbW, PCB_THICKNESS * 0.72, pcbD);
  const core = new THREE.Mesh(coreGeo, mats.fr4Core);
  core.position.y = -PCB_THICKNESS * 0.5;
  core.castShadow = true;
  core.receiveShadow = true;
  group.add(core);
  disposables.push(coreGeo);

  const maskGeo = new THREE.BoxGeometry(pcbW - 0.01, PCB_THICKNESS * 0.28, pcbD - 0.01);
  const topMask = new THREE.Mesh(maskGeo, mats.pcbGreen);
  topMask.position.y = -PCB_THICKNESS * 0.14;
  topMask.receiveShadow = true;
  group.add(topMask);
  const botMask = new THREE.Mesh(maskGeo, mats.pcbGreen);
  botMask.position.y = -PCB_THICKNESS * 0.86;
  group.add(botMask);
  disposables.push(maskGeo);

  // 3. 顶面丝印 + 铜箔走线贴图
  const silk = createPcbSilkscreen(pcbW, pcbD, boardName);
  const silkGeo = new THREE.PlaneGeometry(pcbW - 0.04, pcbD - 0.04);
  const silkMat = new THREE.MeshStandardMaterial({
    map: silk,
    transparent: true,
    roughness: 0.45,
    metalness: 0.1,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const silkPlane = new THREE.Mesh(silkGeo, silkMat);
  silkPlane.rotation.x = -Math.PI / 2;
  silkPlane.position.y = 0.002;
  silkPlane.receiveShadow = true;
  group.add(silkPlane);
  disposables.push(silk, silkGeo, silkMat);

  // 4. 四角黄铜安装孔、焊盘与 M3 螺丝头
  const padGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.006, 20);
  const standoffGeo = new THREE.CylinderGeometry(0.065, 0.065, 0.14, 14);
  const screwGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.032, 16);
  disposables.push(padGeo, standoffGeo, screwGeo);

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = sx * (pcbW * 0.5 - 0.16);
      const pz = sz * (pcbD * 0.5 - 0.16);
      const pad = new THREE.Mesh(padGeo, mats.gold);
      pad.position.set(px, 0.003, pz);
      group.add(pad);

      const standoff = new THREE.Mesh(standoffGeo, mats.brass);
      standoff.position.set(px, -PCB_THICKNESS - 0.07, pz);
      standoff.castShadow = true;
      group.add(standoff);

      const screw = new THREE.Mesh(screwGeo, mats.silver);
      screw.position.set(px, 0.018, pz);
      screw.castShadow = true;
      group.add(screw);
    }
  }

  // 5. 后方 MCU 主控区 (-Z 侧条带)
  const mcuZ = -pcbD * 0.5 + MCU_STRIP_DEPTH * 0.55;

  // 按 MCU 架构选择 3D 芯片封装：LQFP（STM32）/ 屏蔽罩模组（ESP32）/ DIP-40（8051）
  const upperLabel = (mcuLabel || "STC89C52RC").toUpperCase();
  if (upperLabel.includes("STM32")) {
    const bodySize = upperLabel.includes("F407") ? 0.72 : 0.56;
    const bodyGeo = new THREE.BoxGeometry(bodySize, 0.08, bodySize);
    const body = new THREE.Mesh(bodyGeo, mats.icBlack);
    body.position.set(-0.35, 0.045, mcuZ);
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);
    disposables.push(bodyGeo);

    const pinsPerSide = upperLabel.includes("F407") ? 18 : 12;
    const leadGeo = new THREE.BoxGeometry(0.018, 0.02, 0.08);
    const pitch = (bodySize * 0.86) / Math.max(1, pinsPerSide - 1);
    for (let i = 0; i < pinsPerSide; i++) {
      const off = -bodySize * 0.43 + i * pitch;
      for (const side of [-1, 1]) {
        const lFB = new THREE.Mesh(leadGeo, mats.silver);
        lFB.position.set(-0.35 + off, 0.012, mcuZ + side * (bodySize * 0.5 + 0.032));
        group.add(lFB);
        const lLR = new THREE.Mesh(leadGeo, mats.silver);
        lLR.rotation.y = Math.PI * 0.5;
        lLR.position.set(-0.35 + side * (bodySize * 0.5 + 0.032), 0.012, mcuZ + off);
        group.add(lLR);
      }
    }
    disposables.push(leadGeo);

    const { material: lblMat, texture: lblTex } = makeSilkscreenLabelMaterial(
      mcuLabel || "STM32",
      180,
      180,
      "#171a21",
      "#cbd5e1",
      20,
    );
    const lblGeo = new THREE.PlaneGeometry(bodySize * 0.86, bodySize * 0.86);
    const lbl = new THREE.Mesh(lblGeo, lblMat);
    lbl.rotation.x = -Math.PI / 2;
    lbl.position.set(-0.35, 0.086, mcuZ);
    group.add(lbl);
    disposables.push(lblGeo, lblMat, lblTex);
  } else if (upperLabel.includes("ESP32")) {
    const carrierGeo = new THREE.BoxGeometry(1.18, 0.04, 0.72);
    const carrier = new THREE.Mesh(carrierGeo, mats.darkHousing);
    carrier.position.set(-0.35, 0.02, mcuZ);
    carrier.castShadow = true;
    carrier.receiveShadow = true;
    group.add(carrier);
    disposables.push(carrierGeo);

    const canGeo = new THREE.BoxGeometry(0.82, 0.11, 0.62);
    const can = new THREE.Mesh(canGeo, mats.brushedAlu);
    can.position.set(-0.5, 0.095, mcuZ);
    can.castShadow = true;
    group.add(can);
    disposables.push(canGeo);

    const antGeo = new THREE.BoxGeometry(0.28, 0.015, 0.54);
    const ant = new THREE.Mesh(antGeo, mats.gold);
    ant.position.set(0.08, 0.046, mcuZ);
    group.add(ant);
    disposables.push(antGeo);

    const { material: lblMat, texture: lblTex } = makeSilkscreenLabelMaterial(
      mcuLabel || "ESP32",
      240,
      96,
      "#9aa5b1",
      "#1e293b",
      24,
    );
    const lblGeo = new THREE.PlaneGeometry(0.72, 0.28);
    const lbl = new THREE.Mesh(lblGeo, lblMat);
    lbl.rotation.x = -Math.PI / 2;
    lbl.position.set(-0.5, 0.152, mcuZ);
    group.add(lbl);
    disposables.push(lblGeo, lblMat, lblTex);
  } else {
    // DIP-40 插座
    const sockGeo = new THREE.BoxGeometry(1.78, 0.045, 0.58);
    const sock = new THREE.Mesh(sockGeo, mats.darkHousing);
    sock.position.set(-0.35, 0.0225, mcuZ);
    sock.castShadow = true;
    sock.receiveShadow = true;
    group.add(sock);
    disposables.push(sockGeo);

    // DIP-40 8051 MCU 芯片
    const chip = createDipChip(40, 1.66, 0.44, 0.11, mcuLabel || "STC89C52RC", mats);
    chip.group.position.set(-0.35, 0.04, mcuZ);
    group.add(chip.group);
    disposables.push(...chip.disposables);
  }

  // HC-49S 银色晶振 + 2 颗瓷片电容
  const xtalX = 0.92;
  const xtalGeo = new THREE.BoxGeometry(0.38, 0.14, 0.16);
  const xtal = new THREE.Mesh(xtalGeo, mats.silver);
  xtal.position.set(xtalX, 0.07, mcuZ - 0.08);
  xtal.castShadow = true;
  group.add(xtal);
  disposables.push(xtalGeo);

  const { material: xtalLblMat, texture: xtalLblTex } = makeSilkscreenLabelMaterial(
    clockLabel || "11.059M",
    160,
    56,
    "#cdd6e0",
    "#1e293b",
    22,
  );
  const xtalLblGeo = new THREE.PlaneGeometry(0.34, 0.12);
  const xtalLbl = new THREE.Mesh(xtalLblGeo, xtalLblMat);
  xtalLbl.rotation.x = -Math.PI / 2;
  xtalLbl.position.set(xtalX, 0.141, mcuZ - 0.08);
  group.add(xtalLbl);
  disposables.push(xtalLblGeo, xtalLblMat, xtalLblTex);

  const capGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.07, 10);
  const capMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.45, metalness: 0.05 });
  disposables.push(capGeo, capMat);
  for (const dx of [-0.08, 0.08]) {
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.set(xtalX + dx, 0.035, mcuZ + 0.14);
    cap.castShadow = true;
    group.add(cap);
  }

  // USB-C 接口（靠近板卡后方右边缘）
  const usbX = Math.min(pcbW * 0.5 - 0.52, xtalX + 0.85);
  const usbGeo = new THREE.BoxGeometry(0.34, 0.12, 0.28);
  const usb = new THREE.Mesh(usbGeo, mats.brushedAlu);
  usb.position.set(usbX, 0.06, -pcbD * 0.5 + 0.15);
  usb.castShadow = true;
  group.add(usb);
  disposables.push(usbGeo);

  const usbHoleGeo = new THREE.BoxGeometry(0.24, 0.055, 0.04);
  const usbHole = new THREE.Mesh(usbHoleGeo, mats.bezelDark);
  usbHole.position.set(usbX, 0.06, -pcbD * 0.5 + 0.015);
  group.add(usbHole);
  disposables.push(usbHoleGeo);

  // 常亮电源 PWR 绿色指示灯
  const pwrGeo = new THREE.CylinderGeometry(0.042, 0.042, 0.055, 12);
  const pwrMat = new THREE.MeshStandardMaterial({
    color: 0x22c55e,
    emissive: 0x22c55e,
    emissiveIntensity: 1.8,
    roughness: 0.25,
  });
  const pwrLed = new THREE.Mesh(pwrGeo, pwrMat);
  pwrLed.position.set(usbX + 0.28, 0.028, mcuZ);
  group.add(pwrLed);
  const pwrHaloMat = new THREE.SpriteMaterial({
    map: mats.glowTexture,
    color: 0x4ade80,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const pwrHalo = new THREE.Sprite(pwrHaloMat);
  pwrHalo.position.set(usbX + 0.28, 0.05, mcuZ);
  pwrHalo.scale.set(0.26, 0.26, 1);
  group.add(pwrHalo);
  disposables.push(pwrGeo, pwrMat, pwrHaloMat);

  return {
    group,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

function createPcbSilkscreen(pcbW: number, pcbD: number, title: string): THREE.CanvasTexture {
  const w = 1024;
  const h = Math.max(512, Math.round((w * pcbD) / pcbW));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);

  // 边框丝印
  ctx.strokeStyle = "rgba(226, 232, 240, 0.36)";
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, w - 36, h - 36);

  // 主控条带分隔丝印线
  const stripY = Math.round((MCU_STRIP_DEPTH / pcbD) * h);
  ctx.strokeStyle = "rgba(226, 232, 240, 0.22)";
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(26, stripY);
  ctx.lineTo(w - 26, stripY);
  ctx.stroke();
  ctx.setLineDash([]);

  // 微微凸起的铜箔走线（增强 PCB 质感）
  ctx.strokeStyle = "rgba(74, 222, 128, 0.14)";
  ctx.lineWidth = 4;
  for (let i = 0; i < 14; i++) {
    const x = 140 + i * 54;
    ctx.beginPath();
    ctx.moveTo(x, stripY - 14);
    ctx.lineTo(x + ((i % 2 === 0 ? 1 : -1) * 18), stripY + 18);
    ctx.lineTo(x + ((i % 2 === 0 ? 1 : -1) * 18), h - 42);
    ctx.stroke();
  }

  // 板卡名与 Pulse51 丝印（置于底部边距空白区，避免被后方 DIP-40 芯片遮挡）
  ctx.fillStyle = "rgba(241, 245, 249, 0.78)";
  ctx.font = "bold 18px ui-monospace, monospace";
  ctx.textAlign = "left";
  ctx.fillText(`PULSE51 · ${title}`, 48, h - 26, w * 0.62);
  ctx.textAlign = "right";
  ctx.font = "15px ui-monospace, monospace";
  ctx.fillStyle = "rgba(241, 245, 249, 0.45)";
  ctx.fillText("8051 VIRTUAL LAB REV 2.0", w - 48, h - 26);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
