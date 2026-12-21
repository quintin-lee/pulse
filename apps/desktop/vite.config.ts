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
        find: /^\.\.\/wasm\/pulse_wasm$/,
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
    port: 5173,
    strictPort: true,
    fs: {
      allow: [resolve(__dirname, "../..")],
    },
  },
});
