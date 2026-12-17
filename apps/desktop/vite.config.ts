import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

export default defineConfig({
  plugins: [preact()],
  root: __dirname,
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rollupOptions: {
      // 桌面端 Tauri 环境不使用 WASM 后端，构建时无需解析 wasm 模块
      external: (id: string) => id.startsWith("../wasm/"),
    },
  },
  server: {
    port: 5173,
  },
});
