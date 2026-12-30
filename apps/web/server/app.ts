import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { marketApi } from "./market.ts";
import reviewApi from "./review.ts";
import { applySecurityHeaders } from "./security.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".zkey": "application/octet-stream",
};

export interface AppServerOptions {
  staticDir?: string;
  readOnly?: boolean;
}

async function tryServeFile(res: ServerResponse, filePath: string, immutable: boolean, headOnly: boolean) {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) return false;
  const contentType = MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const body = headOnly ? undefined : await readFile(filePath);
  res.statusCode = 200;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Length", String(info.size));
  applySecurityHeaders(res, extname(filePath).toLowerCase() === ".html");
  res.setHeader(
    "Cache-Control",
    immutable ? "public, max-age=31536000, immutable" : "no-cache",
  );
  res.end(body);
  return true;
}

export function createAppHandler(options: AppServerOptions = {}) {
  const root = options.staticDir ? resolve(options.staticDir) : undefined;
  const rootPrefix = root ? (root.endsWith(sep) ? root : root + sep) : undefined;
  const indexHtml = root ? resolve(root, "index.html") : undefined;

  return async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = req.url ?? "/";
    if (url === "/api/spot" || url.startsWith("/api/spot/") || url.startsWith("/api/spot?")) {
      applySecurityHeaders(res, false);
      if (options.readOnly) {
        await reviewApi(req, res);
        return;
      }
      await marketApi(req, res, () => {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end('{"error":"not_found"}');
      });
      return;
    }

    if (!root || !rootPrefix || !indexHtml) {
      res.statusCode = 404;
      res.end();
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" });
      res.end();
      return;
    }

    const headOnly = req.method === "HEAD";
    let pathname: string;
    try {
      const rawPath = url.split("?")[0] ?? "/";
      pathname = decodeURIComponent(rawPath);
    } catch {
      res.statusCode = 400;
      res.end();
      return;
    }
    if (pathname.includes("\0") || pathname.includes("\\")) {
      res.statusCode = 400;
      res.end();
      return;
    }
    if (pathname.split("/").includes("..")) {
      res.statusCode = 403;
      res.end();
      return;
    }

    const relative = pathname.replace(/^\/+/, "");
    if (relative) {
      const target = resolve(root, relative);
      if (!target.startsWith(rootPrefix)) {
        res.statusCode = 403;
        res.end();
        return;
      }
      const immutable = pathname.startsWith("/assets/") || pathname.startsWith("/circuits/");
      if (await tryServeFile(res, target, immutable, headOnly)) return;
      if (pathname.startsWith("/api/") || pathname.startsWith("/assets/") || pathname.startsWith("/circuits/")) {
        res.statusCode = 404;
        res.end();
        return;
      }
    }

    if (await tryServeFile(res, indexHtml, false, headOnly)) return;
    res.statusCode = 404;
    res.end();
  };
}

export function createAppServer(options: AppServerOptions = {}) {
  const handler = createAppHandler(options);
  return createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end('{"error":"internal_error"}');
      } else {
        res.end();
      }
    });
  });
}
