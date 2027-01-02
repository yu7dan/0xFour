import type { IncomingMessage, ServerResponse } from "node:http";
import { marketApi } from "./market.ts";

// Keep the deployment read-only even for clients outside the web UI.
export default async function reviewApi(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "GET") {
    res.writeHead(405, { Allow: "GET" });
    return res.end('{"error":"read_only"}');
  }
  req.url = reviewPath(req.url ?? "/");
  // Read only the two validated public templates. Never forward browser headers or query data.
  if (req.url === "/api/spot/issue" || req.url === "/api/spot/issue/openfour") {
    try {
      const response = await fetch("https://0xfour-production.up.railway.app" + req.url, {
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      const terms = await response.json();
      res.writeHead(response.status);
      return res.end(JSON.stringify(terms));
    } catch {
      res.writeHead(503);
      return res.end(JSON.stringify({ error: "暂时无法读取公开发行模板，请稍后重试。" }));
    }
  }
  return marketApi(req, res, () => {
    res.writeHead(404);
    res.end('{"error":"not_found"}');
  });
}

// Vercel can pass either the original path with an extra route parameter or
// the rewritten function path. The original path takes precedence if present.
export function reviewPath(raw: string) {
  const url = new URL(raw, "http://localhost");
  const route = url.searchParams.get("route") ?? "";
  url.searchParams.delete("route");
  if (url.pathname === "/api/spot" && /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)?$/i.test(route)) {
    url.pathname += "/" + route;
  }
  return url.pathname + url.search;
}
