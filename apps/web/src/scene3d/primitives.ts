import * as THREE from "three";
import { makeSilkscreenLabelMaterial } from "./materials";
import type { CanvasScreen } from "./types";

export interface Disposable {
  dispose(): void;
}

/** 创建带阴影的公共 3D 模块底座（统一原 widgetsBasic.makeBaseBoard 与 widgetsExtended.makeModuleBase） */
export function makePcbBase(
  ww: number,
  wd: number,
  h: number,
  mat: THREE.Material,
  disposables: Disposable[],
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(ww, h, wd);
  disposables.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = h * 0.5;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** 创建水平贴合在模块表面的丝印文字标签平面并自动登记资源释放 */
export function makeSilkscreenPlane(
  text: string,
  planeW: number,
  planeD: number,
  canvasW: number,
  canvasH: number,
  bg: string,
  fg: string,
  fontPx: number,
  disposables: Disposable[],
): THREE.Mesh {
  const { material, texture } = makeSilkscreenLabelMaterial(
    text,
    canvasW,
    canvasH,
    bg,
    fg,
    fontPx,
  );
  const geo = new THREE.PlaneGeometry(planeW, planeD);
  disposables.push(geo, material, texture);
  const mesh = new THREE.Mesh(geo, material);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/** 创建水平自发光 Canvas 屏幕平面并自动登记 screen / geo / mat 释放 */
export function makeEmissiveScreenPlane(
  screen: CanvasScreen,
  planeW: number,
  planeD: number,
  opts: {
    emissiveColor?: number;
    emissiveIntensity?: number;
    roughness?: number;
  },
  disposables: Disposable[],
): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(planeW, planeD);
  const mat = new THREE.MeshStandardMaterial({
    map: screen.texture,
    emissive: new THREE.Color(opts.emissiveColor ?? 0xffffff),
    emissiveMap: screen.texture,
    emissiveIntensity: opts.emissiveIntensity ?? 0.35,
    ...(opts.roughness !== undefined ? { roughness: opts.roughness } : {}),
  });
  disposables.push(screen, geo, mat);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/** 创建一排等间距的金属排针（用于外设模块引脚接口） */
export function makePinHeaderRow(
  count: number,
  pitch: number,
  pinHeight: number,
  mat: THREE.Material,
  disposables: Disposable[],
): THREE.Group {
  const row = new THREE.Group();
  const geo = new THREE.BoxGeometry(0.025, pinHeight, 0.025);
  disposables.push(geo);
  const startX = -((count - 1) * pitch) / 2;
  for (let i = 0; i < count; i++) {
    const pin = new THREE.Mesh(geo, mat);
    pin.position.set(startX + i * pitch, pinHeight * 0.5, 0);
    row.add(pin);
  }
  return row;
}
