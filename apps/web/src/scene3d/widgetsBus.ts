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
import { createDipChip, makeSilkscreenLabelMaterial } from "./materials";
import { makeEmissiveScreenPlane, makePcbBase } from "./primitives";
import {
  boardRectToWorld,
  createCanvasScreen,
  type Device3DWidget,
  type Interactable3D,
  type WidgetContext,
} from "./types";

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

  group.add(makePcbBase(ww, wd, 0.04, ctx.mats.darkHousing, disposables));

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

