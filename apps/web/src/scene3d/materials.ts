import * as THREE from "three";

/**
 * 场景共享 PBR 材质库与程序化发光贴图，统一创建并随场景销毁。
 */
export class SharedMaterials {
  public readonly pcbGreen: THREE.MeshStandardMaterial;
  public readonly fr4Core: THREE.MeshStandardMaterial;
  public readonly brass: THREE.MeshStandardMaterial;
  public readonly gold: THREE.MeshStandardMaterial;
  public readonly silver: THREE.MeshStandardMaterial;
  public readonly brushedAlu: THREE.MeshStandardMaterial;
  public readonly icBlack: THREE.MeshStandardMaterial;
  public readonly darkHousing: THREE.MeshStandardMaterial;
  public readonly bezelDark: THREE.MeshStandardMaterial;
  public readonly redDip: THREE.MeshStandardMaterial;
  public readonly whitePlastic: THREE.MeshStandardMaterial;
  public readonly blueAccent: THREE.MeshStandardMaterial;
  public readonly copper: THREE.MeshStandardMaterial;
  public readonly ledOff: THREE.MeshStandardMaterial;
  public readonly deskMatte: THREE.MeshStandardMaterial;
  public readonly glowTexture: THREE.CanvasTexture;

  private ownedDisposables: Array<{ dispose(): void }> = [];

  constructor() {
    this.pcbGreen = new THREE.MeshStandardMaterial({
      color: 0x0f4c2a,
      roughness: 0.42,
      metalness: 0.08,
    });
    this.fr4Core = new THREE.MeshStandardMaterial({
      color: 0x8f8249,
      roughness: 0.72,
      metalness: 0.05,
    });
    this.brass = new THREE.MeshStandardMaterial({
      color: 0xd4a44a,
      roughness: 0.28,
      metalness: 0.88,
    });
    this.gold = new THREE.MeshStandardMaterial({
      color: 0xf4c44e,
      roughness: 0.22,
      metalness: 0.92,
    });
    this.silver = new THREE.MeshStandardMaterial({
      color: 0xd5dce6,
      roughness: 0.25,
      metalness: 0.88,
    });
    this.brushedAlu = new THREE.MeshStandardMaterial({
      color: 0xbac4d0,
      roughness: 0.34,
      metalness: 0.82,
    });
    this.icBlack = new THREE.MeshStandardMaterial({
      color: 0x16191f,
      roughness: 0.58,
      metalness: 0.08,
    });
    this.darkHousing = new THREE.MeshStandardMaterial({
      color: 0x1e2430,
      roughness: 0.55,
      metalness: 0.12,
    });
    this.bezelDark = new THREE.MeshStandardMaterial({
      color: 0x12151b,
      roughness: 0.45,
      metalness: 0.18,
    });
    this.redDip = new THREE.MeshStandardMaterial({
      color: 0xb91c1c,
      roughness: 0.42,
      metalness: 0.06,
    });
    this.whitePlastic = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.4,
      metalness: 0.04,
    });
    this.blueAccent = new THREE.MeshStandardMaterial({
      color: 0x1d4ed8,
      roughness: 0.42,
      metalness: 0.08,
    });
    this.copper = new THREE.MeshStandardMaterial({
      color: 0xb87333,
      roughness: 0.35,
      metalness: 0.85,
    });
    this.ledOff = new THREE.MeshStandardMaterial({
      color: 0x2f3540,
      roughness: 0.35,
      metalness: 0.05,
    });
    this.deskMatte = new THREE.MeshStandardMaterial({
      color: 0x090c12,
      roughness: 0.92,
      metalness: 0.04,
    });

    this.glowTexture = createGlowSpriteTexture();

    this.ownedDisposables.push(
      this.pcbGreen,
      this.fr4Core,
      this.brass,
      this.gold,
      this.silver,
      this.brushedAlu,
      this.icBlack,
      this.darkHousing,
      this.bezelDark,
      this.redDip,
      this.whitePlastic,
      this.blueAccent,
      this.copper,
      this.ledOff,
      this.deskMatte,
      this.glowTexture,
    );
  }

  public track<T extends { dispose(): void }>(item: T): T {
    this.ownedDisposables.push(item);
    return item;
  }

  public dispose() {
    for (const d of this.ownedDisposables) {
      d.dispose();
    }
    this.ownedDisposables.length = 0;
  }
}

function createGlowSpriteTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.32, "rgba(255,255,255,0.55)");
  g.addColorStop(0.7, "rgba(255,255,255,0.12)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 创建带顶部丝印标签纹理 */
export function makeSilkscreenLabelMaterial(
  text: string,
  w = 256,
  h = 96,
  bg = "#16191f",
  fg = "#cbd5e1",
  fontSize = 28,
): { material: THREE.MeshStandardMaterial; texture: THREE.CanvasTexture } {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = fg;
  ctx.font = `bold ${fontSize}px ui-monospace, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w / 2, h / 2);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.56,
    metalness: 0.08,
  });
  return { material, texture };
}

/**
 * 构建逼真的直插 DIP 芯片（含 1 脚半圆凹口、两侧金属引脚、顶部激光丝印标识），
 * 复用于 DIP-40 8051 MCU、74HC595 DIP-16、AT24C02 DIP-8 与 DS1302 DIP-8。
 */
export function createDipChip(
  pinCount: number,
  bodyW: number,
  bodyD: number,
  bodyH: number,
  label: string,
  mats: SharedMaterials,
): { group: THREE.Group; disposables: Array<{ dispose(): void }> } {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];

  const bodyGeo = new THREE.BoxGeometry(bodyW, bodyH, bodyD);
  const body = new THREE.Mesh(bodyGeo, mats.icBlack);
  body.position.y = bodyH * 0.5 + 0.025;
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);
  disposables.push(bodyGeo);

  // 顶部丝印贴片
  const { material: lblMat, texture: lblTex } = makeSilkscreenLabelMaterial(
    label,
    256,
    96,
    "#16191f",
    "#cbd5e1",
    label.length > 10 ? 22 : 28,
  );
  const lblGeo = new THREE.PlaneGeometry(bodyW * 0.86, bodyD * 0.72);
  const lblMesh = new THREE.Mesh(lblGeo, lblMat);
  lblMesh.rotation.x = -Math.PI / 2;
  lblMesh.position.y = bodyH + 0.026;
  group.add(lblMesh);
  disposables.push(lblGeo, lblMat, lblTex);

  // Pin 1 半圆定位凹口
  const notchGeo = new THREE.CylinderGeometry(bodyD * 0.14, bodyD * 0.14, 0.008, 12);
  const notch = new THREE.Mesh(notchGeo, mats.darkHousing);
  notch.position.set(-bodyW * 0.5 + bodyD * 0.1, bodyH + 0.024, 0);
  group.add(notch);
  disposables.push(notchGeo);

  // 两侧金属引脚（单排 pinCount / 2）
  const perSide = Math.max(2, Math.floor(pinCount / 2));
  const pinGeo = new THREE.BoxGeometry(
    Math.min(0.026, (bodyW * 0.78) / perSide),
    0.042,
    0.022,
  );
  disposables.push(pinGeo);
  for (let i = 0; i < perSide; i++) {
    const t = perSide === 1 ? 0 : i / (perSide - 1) - 0.5;
    const px = t * (bodyW * 0.84);
    for (const side of [-1, 1]) {
      const pin = new THREE.Mesh(pinGeo, mats.silver);
      pin.position.set(px, 0.022, side * (bodyD * 0.5 + 0.012));
      pin.castShadow = true;
      group.add(pin);
    }
  }

  return { group, disposables };
}
