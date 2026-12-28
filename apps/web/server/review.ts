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
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/api/spot") {
    const route = url.searchParams.get("route") ?? "";
    url.searchParams.delete("route");
    if (/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)?$/i.test(route)) {
      req.url = "/api/spot/" + route + url.search;
    }
  }
  return marketApi(req, res, () => {
    res.writeHead(404);
    res.end('{"error":"not_found"}');
  });
}
