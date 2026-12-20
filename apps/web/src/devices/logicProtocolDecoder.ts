import type { LogicCaptureBuffer } from "./logicCapture";
import type { WaveformChannelSpec } from "./logicWaveformRenderer";

export interface DecodedProtocolItem {
  protocol: "UART" | "I2C" | "SPI";
  startCycle: number;
  endCycle: number;
  label: string;
  detail: string;
  ok: boolean;
}

/** 采集通道边沿（过滤出真正发生 0/1 翻转的时刻） */
function extractPinEdges(
  capture: LogicCaptureBuffer,
  pinId: number,
  fromCycle: number,
  toCycle: number,
): Array<{ cycle: number; level: number }> {
  const byteIdx = pinId >> 3;
  const bit = pinId & 7;
  const samples = capture.getPortSamples(byteIdx);
  const edges: Array<{ cycle: number; level: number }> = [];
  let last = capture.sampleBitAt(byteIdx, bit, fromCycle);
  edges.push({ cycle: fromCycle, level: last });
  for (const s of samples) {
    if (s.cycle <= fromCycle) continue;
    if (s.cycle > toCycle) break;
    const lv = (s.value >> bit) & 1;
    if (lv !== last) {
      edges.push({ cycle: s.cycle, level: lv });
      last = lv;
    }
  }
  return edges;
}

function fmtByte(b: number): string {
  const hex = `0x${b.toString(16).toUpperCase().padStart(2, "0")}`;
  if (b >= 0x20 && b <= 0x7e) return `${hex} '${String.fromCharCode(b)}'`;
  return hex;
}

/** UART 8N1 帧解码（下降沿起始位 → 8 数据位 LSB-first → 高电平停止位） */
export function decodeUartFrames(
  capture: LogicCaptureBuffer,
  pinId: number,
  baudRate: number,
  clockHz: number,
  cyclesPerMachine: number,
  fromCycle: number,
  toCycle: number,
): DecodedProtocolItem[] {
  if (baudRate <= 0 || clockHz <= 0) return [];
  const bitCycles = clockHz / Math.max(1, cyclesPerMachine) / baudRate;
  if (bitCycles < 1) return [];

  const edges = extractPinEdges(capture, pinId, fromCycle, toCycle);
  const items: DecodedProtocolItem[] = [];
  let cursor = fromCycle;

  for (let i = 1; i < edges.length; i++) {
    const prev = edges[i - 1];
    const cur = edges[i];
    if (cur.cycle < cursor) continue;
    // 起始位：1 -> 0 下降沿
    if (prev.level === 1 && cur.level === 0) {
      const start = cur.cycle;
      const stopSample = Math.round(start + bitCycles * 9.5);
      if (stopSample > toCycle) break;
      let byte = 0;
      for (let b = 0; b < 8; b++) {
        const sampleAt = Math.round(start + bitCycles * (1.5 + b));
        if (capture.samplePinAt(pinId, sampleAt)) byte |= 1 << b;
      }
      const stopBit = capture.samplePinAt(pinId, stopSample);
      const end = Math.round(start + bitCycles * 10);
      items.push({
        protocol: "UART",
        startCycle: start,
        endCycle: end,
        label: fmtByte(byte),
        detail: stopBit ? "8N1 OK" : "Frame Error (STOP=0)",
        ok: stopBit === 1,
      });
      cursor = Math.round(start + bitCycles * 9.6);
      if (items.length >= 64) break;
    }
  }
  return items;
}

/** I2C 协议解码（START / 7-bit Addr+RW / Data / ACK|NACK / STOP） */
export function decodeI2cFrames(
  capture: LogicCaptureBuffer,
  sclPinId: number,
  sdaPinId: number,
  fromCycle: number,
  toCycle: number,
): DecodedProtocolItem[] {
  const sclEdges = extractPinEdges(capture, sclPinId, fromCycle, toCycle);
  const sdaEdges = extractPinEdges(capture, sdaPinId, fromCycle, toCycle);

  type Ev = { cycle: number; line: "scl" | "sda"; level: number };
  const merged: Ev[] = [];
  for (let i = 1; i < sclEdges.length; i++) {
    merged.push({ cycle: sclEdges[i].cycle, line: "scl", level: sclEdges[i].level });
  }
  for (let i = 1; i < sdaEdges.length; i++) {
    merged.push({ cycle: sdaEdges[i].cycle, line: "sda", level: sdaEdges[i].level });
  }
  merged.sort((a, b) => a.cycle - b.cycle);

  let scl = sclEdges[0]?.level ?? 1;
  let sda = sdaEdges[0]?.level ?? 1;
  let inFrame = false;
  let expectAddr = false;
  let bitIdx = 0;
  let curByte = 0;
  let byteStart = fromCycle;

  const items: DecodedProtocolItem[] = [];

  for (const ev of merged) {
    if (ev.line === "sda") {
      const prevSda = sda;
      sda = ev.level;
      if (scl === 1 && prevSda === 1 && sda === 0) {
        inFrame = true;
        expectAddr = true;
        bitIdx = 0;
        curByte = 0;
        byteStart = ev.cycle;
        items.push({
          protocol: "I2C",
          startCycle: ev.cycle,
          endCycle: ev.cycle,
          label: "START",
          detail: "I2C Start",
          ok: true,
        });
      } else if (scl === 1 && prevSda === 0 && sda === 1 && inFrame) {
        inFrame = false;
        items.push({
          protocol: "I2C",
          startCycle: ev.cycle,
          endCycle: ev.cycle,
          label: "STOP",
          detail: "I2C Stop",
          ok: true,
        });
      }
    } else {
      const prevScl = scl;
      scl = ev.level;
      if (inFrame && prevScl === 0 && scl === 1) {
        if (bitIdx === 0) byteStart = ev.cycle;
        if (bitIdx < 8) {
          curByte = (curByte << 1) | sda;
          bitIdx++;
        } else {
          const ack = sda === 0;
          if (expectAddr) {
            const addr = curByte >> 1;
            const rw = (curByte & 1) ? "R" : "W";
            items.push({
              protocol: "I2C",
              startCycle: byteStart,
              endCycle: ev.cycle,
              label: `0x${addr.toString(16).toUpperCase().padStart(2, "0")}${rw}`,
              detail: ack ? "ACK" : "NACK",
              ok: ack,
            });
            expectAddr = false;
          } else {
            items.push({
              protocol: "I2C",
              startCycle: byteStart,
              endCycle: ev.cycle,
              label: fmtByte(curByte),
              detail: ack ? "ACK" : "NACK",
              ok: ack,
            });
          }
          bitIdx = 0;
          curByte = 0;
        }
      }
    }
    if (items.length >= 64) break;
  }
  return items;
}

/** SPI Mode 0（CPOL=0, CPHA=0：SCK 上升沿采样 MSB-first）字节解码 */
export function decodeSpiFrames(
  capture: LogicCaptureBuffer,
  sckPinId: number,
  mosiPinId: number,
  csPinId: number | null,
  fromCycle: number,
  toCycle: number,
): DecodedProtocolItem[] {
  const sckEdges = extractPinEdges(capture, sckPinId, fromCycle, toCycle);
  const items: DecodedProtocolItem[] = [];
  let bitIdx = 0;
  let curByte = 0;
  let byteStart = fromCycle;

  for (let i = 1; i < sckEdges.length; i++) {
    const prev = sckEdges[i - 1];
    const cur = sckEdges[i];
    if (prev.level === 0 && cur.level === 1) {
      if (csPinId !== null && capture.samplePinAt(csPinId, cur.cycle) === 1) {
        bitIdx = 0;
        curByte = 0;
        continue;
      }
      if (bitIdx === 0) byteStart = cur.cycle;
      const bit = capture.samplePinAt(mosiPinId, cur.cycle);
      curByte = (curByte << 1) | bit;
      bitIdx++;
      if (bitIdx === 8) {
        items.push({
          protocol: "SPI",
          startCycle: byteStart,
          endCycle: cur.cycle,
          label: fmtByte(curByte),
          detail: "MOSI Mode0",
          ok: true,
        });
        bitIdx = 0;
        curByte = 0;
        if (items.length >= 64) break;
      }
    }
  }
  return items;
}

/** 导出 IEEE 1364 标准 VCD（Value Change Dump）文件，兼容 GTKWave / PulseView */
export function exportLogicVcd(
  capture: LogicCaptureBuffer,
  channels: readonly WaveformChannelSpec[],
  clockHz: number,
  cyclesPerMachine: number,
): string {
  const nsPerCycle = Math.max(
    1,
    Math.round((Math.max(1, cyclesPerMachine) * 1e9) / Math.max(1, clockHz)),
  );
  const lines: string[] = [
    "$date",
    `  ${new Date().toISOString()}`,
    "$end",
    "$version",
    "  Pulse Logic Analyzer",
    "$end",
    `$timescale ${nsPerCycle}ns $end`,
    "$scope module pulse $end",
  ];

  const ids = channels.map((_, idx) => String.fromCharCode(33 + (idx % 90)));
  channels.forEach((ch, idx) => {
    const safeName = ch.id.replace(/[^A-Za-z0-9_.-]/g, "_");
    lines.push(`$var wire 1 ${ids[idx]} ${safeName} $end`);
  });
  lines.push("$upscope $end", "$enddefinitions $end");

  // 汇总所有通道边沿时刻
  const timeSet = new Set<number>();
  for (const ch of channels) {
    for (const s of capture.getPortSamples(ch.byteIdx)) {
      timeSet.add(s.cycle);
    }
  }
  const times = Array.from(timeSet).sort((a, b) => a - b);
  if (times.length === 0) {
    lines.push("#0", "$dumpvars");
    channels.forEach((ch, idx) => {
      lines.push(`${capture.sampleBitAt(ch.byteIdx, ch.bit, 0)}${ids[idx]}`);
    });
    lines.push("$end");
    return `${lines.join("\n")}\n`;
  }

  const prev = new Int8Array(channels.length).fill(-1);
  for (let ti = 0; ti < times.length; ti++) {
    const t = times[ti];
    const changes: string[] = [];
    for (let ci = 0; ci < channels.length; ci++) {
      const ch = channels[ci];
      const lv = capture.sampleBitAt(ch.byteIdx, ch.bit, t);
      if (lv !== prev[ci]) {
        changes.push(`${lv}${ids[ci]}`);
        prev[ci] = lv;
      }
    }
    if (changes.length > 0) {
      lines.push(`#${t}`);
      if (ti === 0) {
        lines.push("$dumpvars", ...changes, "$end");
      } else {
        lines.push(...changes);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}
