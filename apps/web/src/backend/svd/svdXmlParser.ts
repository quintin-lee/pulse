import type { SvdFieldDesc, SvdPeripheralGroup, SvdRegisterDesc } from "./types";

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

export interface ParsedSvdResult {
  deviceName: string;
  groups: SvdPeripheralGroup[];
  warnings: string[];
}

function unescapeXml(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

/** 轻量递归下降 XML 解析器（浏览器与 Node/Vitest 零依赖通用） */
function parseXmlTree(xml: string): XmlNode {
  const root: XmlNode = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let pos = 0;
  const len = xml.length;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      const tail = xml.slice(pos).trim();
      if (tail && stack.length > 1) {
        stack[stack.length - 1].text += unescapeXml(tail);
      }
      break;
    }
    if (lt > pos) {
      const text = xml.slice(pos, lt);
      if (stack.length > 1) {
        stack[stack.length - 1].text += unescapeXml(text);
      }
    }

    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new Error("Unclosed XML comment");
      pos = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new Error("Unclosed CDATA section");
      if (stack.length > 1) {
        stack[stack.length - 1].text += xml.slice(lt + 9, end);
      }
      pos = end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new Error("Unclosed XML declaration");
      pos = end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) throw new Error("Unclosed XML directive");
      pos = end + 1;
      continue;
    }

    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) throw new Error("Unclosed XML tag");
    const inner = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (!inner) continue;
    if (inner.startsWith("/")) {
      const closeTag = inner.slice(1).trim();
      if (stack.length <= 1) throw new Error(`Unexpected closing tag </${closeTag}>`);
      const top = stack.pop()!;
      if (top.tag !== closeTag) {
        throw new Error(`Mismatched XML closing tag: expected </${top.tag}>, got </${closeTag}>`);
      }
      top.text = top.text.trim();
      continue;
    }

    const selfClosing = inner.endsWith("/");
    const content = selfClosing ? inner.slice(0, -1).trim() : inner;
    const sp = content.search(/\s/);
    const tag = sp < 0 ? content : content.slice(0, sp);
    const attrStr = sp < 0 ? "" : content.slice(sp + 1);
    const node: XmlNode = {
      tag,
      attrs: parseAttributes(attrStr),
      children: [],
      text: "",
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length !== 1) {
    throw new Error(`Unclosed XML tag <${stack[stack.length - 1].tag}>`);
  }
  return root;
}

function child(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

function childText(node: XmlNode, tag: string): string {
  return child(node, tag)?.text.trim() ?? "";
}

function parseSvdInt(raw: string): number | null {
  const s = raw.trim().replace(/_/g, "");
  if (!s) return null;
  if (/^0[xX][0-9a-fA-F]+$/.test(s)) return Number.parseInt(s.slice(2), 16) >>> 0;
  if (/^0[bB][01]+$/.test(s)) return Number.parseInt(s.slice(2), 2) >>> 0;
  if (/^#[01]+$/.test(s)) return Number.parseInt(s.slice(1), 2) >>> 0;
  if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10) >>> 0;
  return null;
}

function expandDimIndices(dim: number, dimIndexRaw: string): string[] {
  const raw = dimIndexRaw.trim();
  if (!raw) {
    return Array.from({ length: dim }, (_, i) => String(i));
  }
  const rangeM = /^(\d+)\s*-\s*(\d+)$/.exec(raw);
  if (rangeM) {
    const start = Number.parseInt(rangeM[1], 10);
    const end = Number.parseInt(rangeM[2], 10);
    const out: string[] = [];
    for (let i = start; i <= end && out.length < dim; i++) {
      out.push(String(i));
    }
    return out;
  }
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length > 0) return parts.slice(0, dim);
  return Array.from({ length: dim }, (_, i) => String(i));
}

function parseFields(regNode: XmlNode): SvdFieldDesc[] {
  const fieldsNode = child(regNode, "fields");
  if (!fieldsNode) return [];
  const out: SvdFieldDesc[] = [];
  for (const fn of fieldsNode.children) {
    if (fn.tag !== "field") continue;
    const name = childText(fn, "name");
    if (!name) continue;
    const desc = childText(fn, "description").replace(/\s+/g, " ");

    let lsb: number | null = null;
    let width: number | null = null;

    const bitOff = parseSvdInt(childText(fn, "bitOffset"));
    const bitW = parseSvdInt(childText(fn, "bitWidth"));
    if (bitOff !== null && bitW !== null) {
      lsb = bitOff;
      width = bitW;
    } else {
      const l = parseSvdInt(childText(fn, "lsb"));
      const m = parseSvdInt(childText(fn, "msb"));
      if (l !== null && m !== null && m >= l) {
        lsb = l;
        width = m - l + 1;
      } else {
        const range = childText(fn, "bitRange");
        const rm = /^\[\s*(\d+)\s*:\s*(\d+)\s*\]$/.exec(range);
        if (rm) {
          const msb = Number.parseInt(rm[1], 10);
          const lsbV = Number.parseInt(rm[2], 10);
          if (msb >= lsbV) {
            lsb = lsbV;
            width = msb - lsbV + 1;
          }
        }
      }
    }

    if (lsb !== null && width !== null && lsb >= 0 && lsb < 32 && width > 0) {
      out.push({ name, lsb, width: Math.min(width, 32 - lsb), desc });
    }
  }
  out.sort((a, b) => a.lsb - b.lsb);
  return out;
}

function parseRegisters(periphNode: XmlNode, baseAddr: number): SvdRegisterDesc[] {
  const regsNode = child(periphNode, "registers");
  if (!regsNode) return [];
  const out: SvdRegisterDesc[] = [];
  for (const rn of regsNode.children) {
    if (rn.tag !== "register") continue;
    const rawName = childText(rn, "name");
    const off = parseSvdInt(childText(rn, "addressOffset"));
    if (!rawName || off === null) continue;
    const rawDesc = childText(rn, "description").replace(/\s+/g, " ");
    const fields = parseFields(rn);

    const dim = parseSvdInt(childText(rn, "dim"));
    const dimInc = parseSvdInt(childText(rn, "dimIncrement")) ?? 4;
    if (dim !== null && dim > 0 && dim <= 64) {
      const indices = expandDimIndices(dim, childText(rn, "dimIndex"));
      for (let i = 0; i < indices.length; i++) {
        const token = indices[i];
        out.push({
          name: rawName.replace(/%s/g, token),
          addr: (baseAddr + off + i * dimInc) >>> 0,
          desc: rawDesc.replace(/%s/g, token),
          fields,
        });
      }
    } else {
      out.push({
        name: rawName,
        addr: (baseAddr + off) >>> 0,
        desc: rawDesc,
        fields,
      });
    }
  }
  return out;
}

/**
 * 解析标准 CMSIS-SVD 1.3 XML 文件为 Pulse 外设寄存器组。
 */
export function parseCmsisSvdXml(xmlText: string): ParsedSvdResult {
  const root = parseXmlTree(xmlText);
  const deviceNode = child(root, "device");
  if (!deviceNode) {
    throw new Error("Invalid CMSIS-SVD XML: missing <device> root element");
  }
  const deviceName = childText(deviceNode, "name") || "CustomDevice";
  const periphsNode = child(deviceNode, "peripherals");
  if (!periphsNode) {
    throw new Error("Invalid CMSIS-SVD XML: missing <peripherals> element");
  }

  const warnings: string[] = [];
  const byName = new Map<string, SvdPeripheralGroup>();
  const groups: SvdPeripheralGroup[] = [];

  for (const pn of periphsNode.children) {
    if (pn.tag !== "peripheral") continue;
    const name = childText(pn, "name");
    const baseAddr = parseSvdInt(childText(pn, "baseAddress"));
    if (!name || baseAddr === null) {
      warnings.push(`跳过无效外设节点: ${name || "(unnamed)"}`);
      continue;
    }

    let registers = parseRegisters(pn, baseAddr);
    const derivedFrom = pn.attrs.derivedFrom?.trim();
    if (derivedFrom) {
      const parent = byName.get(derivedFrom);
      if (parent) {
        const inherited = parent.registers.map((r) => ({
          ...r,
          addr: (baseAddr + (r.addr - parent.baseAddr)) >>> 0,
        }));
        if (registers.length === 0) {
          registers = inherited;
        } else {
          const overrideNames = new Set(registers.map((r) => r.name));
          registers = [...inherited.filter((r) => !overrideNames.has(r.name)), ...registers];
        }
      } else {
        warnings.push(`外设 ${name} 的 derivedFrom='${derivedFrom}' 未找到父外设`);
      }
    }

    const group: SvdPeripheralGroup = {
      id: name.toLowerCase(),
      name,
      baseAddr,
      registers,
    };
    byName.set(name, group);
    groups.push(group);
  }

  return { deviceName, groups, warnings };
}
