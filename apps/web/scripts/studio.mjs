// Run from apps/web. Only GET requests for public spot data leave this preview.
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
const server = await createServer({
  configFile: false,
  mode: "review",
  cacheDir: "node_modules/.vite-studio",
  plugins: [
    react(),
    {
      name: "studio-read-only",
      configureServer(vite) {
        vite.middlewares.use("/api", (req, res, next) => {
          if (req.method === "GET" && req.url.startsWith("/spot/")) return next();
          res.writeHead(405, { Allow: "GET" }).end();
        });
      },
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 3286,
    strictPort: true,
    proxy: { "/api/spot/": { target: "https://0xfour-production.up.railway.app", changeOrigin: true } },
  },
});
await server.listen();
console.log("0xcat studio http://127.0.0.1:3286/studio/");
