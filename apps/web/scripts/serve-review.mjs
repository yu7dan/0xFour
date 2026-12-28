import { preview } from "vite";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const out = resolve("node_modules/.cache/0xcat-review");
const { default: api } = await import(pathToFileURL(resolve(out, "functions/api/spot.func/index.mjs")).href);
const server = await preview({
  configFile: false,
  build: { outDir: resolve(out, "static") },
  preview: { port: 3101, host: "127.0.0.1", strictPort: true, cors: false },
  plugins: [
    {
      name: "0xcat-preview-reads",
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          if (!req.url?.startsWith("/api/")) return next();
          api(req, res).catch(() => {
            if (!res.headersSent) res.writeHead(503);
            res.end();
          });
        });
      },
    },
  ],
});
server.printUrls();
