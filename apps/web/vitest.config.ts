import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@0xfour/sdk": resolve(__dirname, "../../packages/sdk/src/index.ts"),
    },
  },
});
