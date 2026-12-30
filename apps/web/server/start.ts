import { resolve } from "node:path";
import { createAppServer } from "./app.ts";
import { telemetry } from "./telemetry.ts";

const port = Number(process.env.PORT ?? process.env.MARKET_PORT ?? 8790);
const host = process.env.HOST ?? (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
const serveStatic = process.env.SERVE_STATIC === "1" || Boolean(process.env.STATIC_DIR);
const staticDir = serveStatic ? resolve(process.env.STATIC_DIR ?? "dist") : undefined;
const readOnly = process.env.REVIEW_ONLY === "1";

const server = createAppServer({ staticDir, readOnly });
server.listen(port, host, () => {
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
