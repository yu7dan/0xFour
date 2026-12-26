import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { DurableJobStore } from "./store.js";
import type { RelayerService } from "./relayer.js";
import type { CreationSignerService, IssueRequestBody } from "./issuer.js";

const MAX_HTTP_BODY_BYTES = 65_536;

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_HTTP_BODY_BYTES) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    ...(extraHeaders ?? {}),
  });
  res.end(JSON.stringify(body));
}

export function createServiceHttpServer(deps: {
  store: DurableJobStore;
  relayer: RelayerService;
  issuer: CreationSignerService;
}): http.Server {
  return http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const url = req.url?.split("?")[0] ?? "/";

    if (req.method === "GET" && url === "/health") {
      sendJson(res, 200, {
        ok: true,
        queues: {
          relayer: deps.store.getQueueCounts("relayer"),
          keeper: deps.store.getQueueCounts("keeper"),
        },
        issuerEnabled: deps.issuer.isEnabled(),
      });
      return;
    }

    if (req.method === "POST" && url === "/api/relay") {
      try {
        const raw = await readRequestBody(req);
        // Client IP is read transiently for in-memory sliding-window rate limiting ONLY (never persisted/logged).
        const forwarded = req.headers["x-forwarded-for"];
        const ip =
          (typeof forwarded === "string" ? forwarded.split(",")[0]?.trim() : undefined) ||
          req.socket.remoteAddress ||
          "unknown";
        const result = await deps.relayer.handleSubmission(raw, ip);
        sendJson(
          res,
          result.status,
          result.body,
          "retryAfterSeconds" in result && result.retryAfterSeconds
            ? { "Retry-After": String(result.retryAfterSeconds) }
            : undefined
        );
      } catch (err) {
        const msg = err instanceof Error && err.message === "payload_too_large"
          ? "payload_too_large"
          : "internal_error";
        sendJson(res, msg === "payload_too_large" ? 400 : 500, { error: msg });
      }
      return;
    }

    if (req.method === "POST" && url === "/api/issue") {
      try {
        const raw = await readRequestBody(req);
        const parsed = JSON.parse(raw) as IssueRequestBody;
        const result = await deps.issuer.issue(parsed);
        sendJson(res, result.status, result.body);
      } catch {
        sendJson(res, 400, { error: "malformed_json" });
      }
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  });
}
