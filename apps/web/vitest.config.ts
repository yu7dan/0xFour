import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@0xfour\/openfour-widget\/copy$/, replacement: resolve(__dirname, "../../packages/openfour-widget/src/copy.ts") },
      { find: /^@0xfour\/sdk\/trading$/, replacement: resolve(__dirname, "../../packages/sdk/src/trading.ts") },
      { find: /^@0xfour\/sdk\/worker$/, replacement: resolve(__dirname, "../../packages/sdk/src/worker.ts") },
      { find: /^@0xfour\/sdk$/, replacement: resolve(__dirname, "../../packages/sdk/src/index.ts") },
    ],
  },
});
