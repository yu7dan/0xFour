import { resolve } from "node:path";
import { createAppServer } from "./app.ts";
import { telemetry } from "./telemetry.ts";
import { boardSnapshot } from "./market.ts";
import { tmpdir } from "node:os";

const port = Number(process.env.PORT ?? process.env.MARKET_PORT ?? 8790);
const host = process.env.HOST ?? (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
const serveStatic = process.env.SERVE_STATIC === "1" || Boolean(process.env.STATIC_DIR);
const staticDir = serveStatic ? resolve(process.env.STATIC_DIR ?? "dist") : undefined;
const readOnly = process.env.REVIEW_ONLY === "1";
process.env.CAT_MARKET_DB ||= resolve(process.env.RAILWAY_VOLUME_MOUNT_PATH || tmpdir(), "0xcat-bsc-market.sqlite");

const server = createAppServer({ staticDir, readOnly });
let running = false;
async function refresh() {
  if (running) return;
  running = true;
  try { await boardSnapshot(); }
  catch { telemetry.recordRequest("markets", 503, 0); }
  finally { running = false; }
}
const timer = setInterval(refresh, 15000);
timer.unref();
server.on("close", () => clearInterval(timer));
server.listen(port, host, () => {
  void refresh();
  console.log(
    `0xcat server listening on http://${host}:${port}` +
      (telemetry.revision ? ` [revision ${telemetry.revision}]` : "") +
      (staticDir ? ` (static: ${staticDir})` : " (api-only)") +
      (readOnly ? " [read-only]" : ""),
  );
});
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => server.close());
}
