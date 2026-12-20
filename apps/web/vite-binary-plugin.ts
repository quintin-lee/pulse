import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

const SUFFIX = "?uint8array";
const VIRTUAL_PREFIX = "\0pulse-bin:";

/**
 * Vite / Vitest 共享插件：拦截 `*.bin?uint8array` 导入，直接读取仓库单一真源二进制文件
 * 并通过虚拟模块输出为 base64 解码的 `Uint8Array`，避免维护冗余的 `.bin.hex` 副本。
 */
export function binaryAssetPlugin(): Plugin {
  return {
    name: "pulse-binary-asset",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!source.endsWith(SUFFIX)) return null;
      const bare = source.slice(0, -SUFFIX.length);
      const resolved = await this.resolve(bare, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      return `${VIRTUAL_PREFIX}${resolved.id}`;
    },
    load(id) {
      let filePath: string | null = null;
      if (id.startsWith(VIRTUAL_PREFIX)) {
        filePath = id.slice(VIRTUAL_PREFIX.length);
      } else if (id.endsWith(SUFFIX)) {
        filePath = id.slice(0, -SUFFIX.length).replace(/^\/@fs/, "");
      }
      if (!filePath) return null;
      const b64 = readFileSync(filePath).toString("base64");
      return [
        `const B64 = ${JSON.stringify(b64)};`,
        `const raw = typeof atob === "function"`,
        `  ? atob(B64)`,
        `  : Buffer.from(B64, "base64").toString("binary");`,
        `const bytes = new Uint8Array(raw.length);`,
        `for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);`,
        `export default bytes;`,
      ].join("\n");
    },
  };
}
