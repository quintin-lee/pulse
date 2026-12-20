import type * as THREE from "three";
import type { SharedMaterials } from "./materials";

export const PX_TO_WORLD = 0.01;
export const PCB_THICKNESS = 0.12;
export const MCU_STRIP_DEPTH = 0.92;
export const PCB_MARGIN = 0.2;

/**
 * 将 2D 板卡坐标 (x, y, w, h) 映射到 3D 世界 XZ 平面（PCB 顶面为 y=0）。
 * 整体板卡后方（-Z 侧）预留 `MCU_STRIP_DEPTH` 放置 DIP-40 8051 主控区，
 * 因此外设区域在 Z 轴方向整体正偏移 `MCU_STRIP_DEPTH / 2`，保证不与任意预设/自定义外设重叠。
 */
export function boardDimensions(boardW: number, boardH: number): {
  pcbW: number;
  pcbD: number;
  zOffset: number;
} {
  const pcbW = boardW * PX_TO_WORLD + PCB_MARGIN * 2;
  const pcbD = boardH * PX_TO_WORLD + PCB_MARGIN * 2 + MCU_STRIP_DEPTH;
  const zOffset = MCU_STRIP_DEPTH * 0.5;
  return { pcbW, pcbD, zOffset };
}

export function boardRectToWorld(
  boardW: number,
  boardH: number,
  x: number,
  y: number,
  w: number,
  h: number,
): { cx: number; cz: number; ww: number; wd: number } {
  const { zOffset } = boardDimensions(boardW, boardH);
  const ww = w * PX_TO_WORLD;
  const wd = h * PX_TO_WORLD;
  const cx = (x + w * 0.5 - boardW * 0.5) * PX_TO_WORLD;
  const cz = (y + h * 0.5 - boardH * 0.5) * PX_TO_WORLD + zOffset;
  return { cx, cz, ww, wd };
}

export interface Interactable3D {
  object: THREE.Object3D;
  onDown?: (uv?: THREE.Vector2) => void;
  onMove?: (uv?: THREE.Vector2) => void;
  onUp?: () => void;
  onWheel?: (deltaY: number) => void;
}

export interface Device3DWidget {
  group: THREE.Group;
  interactables: Interactable3D[];
  sync(nowSec: number): void;
  dispose(): void;
}

export interface WidgetContext {
  boardW: number;
  boardH: number;
  syncInputs: () => void;
  pollBusNow: () => void;
  mats: SharedMaterials;
}

export interface CanvasScreen {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  update(): void;
  dispose(): void;
}

/** 创建可实时刷新的离屏 CanvasTexture（用于 LCD1602、逻辑分析仪、OLED 读数牌、丝印标签） */
export function createCanvasScreen(
  THREE_MOD: typeof THREE,
  w: number,
  h: number,
  pixelated = false,
): CanvasScreen {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE_MOD.CanvasTexture(canvas);
  texture.colorSpace = THREE_MOD.SRGBColorSpace;
  texture.anisotropy = 4;
  if (pixelated) {
    texture.magFilter = THREE_MOD.NearestFilter;
    texture.minFilter = THREE_MOD.LinearFilter;
  }
  return {
    canvas,
    ctx,
    texture,
    update() {
      texture.needsUpdate = true;
    },
    dispose() {
      texture.dispose();
    },
  };
}
