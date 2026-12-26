import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@0xfour/sdk": resolve(__dirname, "../../packages/sdk/src/index.ts"),
      "@0xfour/openfour-widget": resolve(__dirname, "../../packages/openfour-widget/src/index.ts"),
    },
  },
});
