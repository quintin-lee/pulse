import { defineConfig } from "vitest/config";
import { binaryAssetPlugin } from "./vite-binary-plugin";

export default defineConfig({
  plugins: [binaryAssetPlugin()],
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
