import type { McuProfileInfo } from "../backend/index";
import type { BlockNode, BlockProgram } from "../blocks/types";
import { getDeviceDescriptor, getDeviceSize } from "../board/deviceRegistry";
import { buildMultiArchPins } from "../board/pinCatalog";
import { extractBoardPinMap } from "../board/pinMap";
import type { BoardConfig, DeviceConfig } from "../board/schema";
import { extractBlockDeviceId } from "../hooks/interactionUtils";

export type BoardPinTarget =
  | { pinName: string; kind: "mcs51"; port: number; bit: number }
  | { pinName: string; kind: "multi"; pinId: number };

export interface DeviceContextInfo {
  deviceId: string;
  label: string;
  color: string;
  inspectTab: "regs" | "stm32-io";
  pinNames: string[];
  pinTargets: BoardPinTarget[];
}

/**
 * Hit-test the topmost painted board device at logical canvas coordinates.
 */
export function hitTestBoardDevice(
  config: BoardConfig | null,
  logicalX: number,
  logicalY: number,
): DeviceConfig | null {
  if (!config) return null;
  for (let i = config.devices.length - 1; i >= 0; i--) {
    const dev = config.devices[i];
    if (dev.type === "logic-analyzer") continue;
    const size = getDeviceSize(dev);
    if (
      logicalX >= dev.x &&
      logicalX <= dev.x + size.w &&
      logicalY >= dev.y &&
      logicalY <= dev.y + size.h
    ) {
      return dev;
    }
  }
  return null;
}

/**
 * Resolve pin targets and recommended inspection tab for a board device.
 */
export function resolveDeviceContextInfo(
  config: BoardConfig,
  mcuProfile: McuProfileInfo | null,
  device: DeviceConfig,
  maxPinTargets = 4,
): DeviceContextInfo {
  const desc = getDeviceDescriptor(device.type);
  const pinMap = extractBoardPinMap(config);
  const summary = pinMap.devices.find((d) => d.deviceId === device.id);
  const pinNames = summary?.pins ?? [];
  const pinTargets: BoardPinTarget[] = [];

  if (!mcuProfile || mcuProfile.arch === "mcs51") {
    for (const pinName of pinNames) {
      if (pinTargets.length >= maxPinTargets) break;
      const m = /^P([0-3])\.([0-7])$/.exec(pinName);
      if (m) {
        pinTargets.push({
          pinName,
          kind: "mcs51",
          port: Number(m[1]),
          bit: Number(m[2]),
        });
      }
    }
  } else {
    const multi = buildMultiArchPins(mcuProfile);
    const byName = new Map(multi.pins.map((p) => [p.name, p.pinId]));
    for (const pinName of pinNames) {
      if (pinTargets.length >= maxPinTargets) break;
      const pinId = byName.get(pinName);
      if (pinId !== undefined) {
        pinTargets.push({ pinName, kind: "multi", pinId });
      }
    }
  }

  return {
    deviceId: device.id,
    label: desc?.label ?? device.type,
    color: desc?.color ?? "#38bdf8",
    inspectTab: mcuProfile?.arch === "arm-cm" ? "stm32-io" : "regs",
    pinNames,
    pinTargets,
  };
}

function listHasDevice(nodes: readonly BlockNode[], deviceId: string): boolean {
  for (const node of nodes) {
    if (extractBlockDeviceId(node) === deviceId) return true;
    if (node.type === "repeat" || node.type === "for_range" || node.type === "while_cond") {
      if (listHasDevice(node.body, deviceId)) return true;
    } else if (node.type === "if_else") {
      if (listHasDevice(node.thenBody, deviceId) || listHasDevice(node.elseBody, deviceId)) {
        return true;
      }
    }
  }
  return false;
}

export function programReferencesDevice(program: BlockProgram, deviceId: string): boolean {
  if (listHasDevice(program.setup, deviceId) || listHasDevice(program.loop, deviceId)) {
    return true;
  }
  for (const fn of program.functions ?? []) {
    if (listHasDevice(fn.body, deviceId)) return true;
  }
  return false;
}

export function clampContextMenuPos(
  x: number,
  y: number,
  menuW: number,
  menuH: number,
  vw: number,
  vh: number,
  margin = 8,
): { x: number; y: number } {
  const maxX = Math.max(margin, vw - menuW - margin);
  const maxY = Math.max(margin, vh - menuH - margin);
  return {
    x: Math.min(maxX, Math.max(margin, Math.round(x))),
    y: Math.min(maxY, Math.max(margin, Math.round(y))),
  };
}
