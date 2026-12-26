import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { resolve } from "node:path";
import { binaryAssetPlugin } from "../web/vite-binary-plugin";

// 桌面端与 Web 端共用同一套前端源码（apps/web），运行时自动选择 Tauri 后端。
// 桌面端不加载 WASM 后端：将 wasm-pack 产物别名到占位模块，构建无需先编译 WASM。
export default defineConfig({
  plugins: [preact(), binaryAssetPlugin()],
  root: resolve(__dirname, "../web"),
  publicDir: false,
  resolve: {
    alias: [
      {
        // 匹配 sim.worker.ts 中 `import ... from "../wasm/pulse_wasm"` 的裸路径，
        // 以及 ESM 补全扩展名后的 `.../pulse_wasm.js` / `.ts` 写法，统一指向占位模块，
        // 避免任一写法下 alias 静默失效、回落到真实 wasm-pack 产物。
        find: /^\.\.\/wasm\/pulse_wasm(\.[jt]s)?$/,
        replacement: resolve(__dirname, "wasm-stub/pulse_wasm.ts"),
      },
    ],
  },
  build: {
    outDir: resolve(__dirname, "dist"), // 对应 tauri.conf.json 的 frontendDist: "../dist"
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/three") || id.includes("node_modules\\three")) {
            return "vendor-three";
          }
          return undefined;
        },
      },
    },
  },
  clearScreen: false,
  server: {
    // 此端口与 tauri.conf.json 的 devUrl(http://localhost:5173) 有意耦合：
    // tauri dev 仅启动本 Vite dev server 供窗口加载，二者必须保持一致，
    // 改这里须同步改 devUrl（详见 docs/desktop.md §6），否则开发窗口白屏/404。
    port: 5173,
    strictPort: true,
    fs: {
      allow: [resolve(__dirname, "../..")],
    },
  },
});
