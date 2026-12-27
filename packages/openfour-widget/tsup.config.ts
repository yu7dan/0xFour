import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    copy: "src/copy.ts",
  },
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
  splitting: false,
  target: "es2022",
  external: ["react", "react-dom", "react/jsx-runtime", "@0xfour/sdk"],
});
