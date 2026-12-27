import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { DurableJobStore } from "./store.js";
import type { RelayerService } from "./relayer.js";
import type { CreationSignerService, IssueRequestBody } from "./issuer.js";
import { extractMultipartFile, MAX_IMAGE_BYTES, type MediaStore } from "./media.js";
import type { MarketIndexer } from "./indexer.js";

const MAX_JSON_BODY_BYTES = 65_536;
const MAX_UPLOAD_BODY_BYTES = MAX_IMAGE_BYTES + 262_144; // 2MB image + multipart overhead

function readRequestBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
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

export interface ServiceHealthContext {
  chainId?: number;
  network?: string;
  deployBlock?: string;
  presetId?: string;
  relayerAddress?: string;
  keeperAddress?: string;
  issuerAddress?: string;
  addresses?: Record<string, string>;
}

export function createServiceHttpServer(deps: {
  store: DurableJobStore;
  relayer: RelayerService;
  issuer: CreationSignerService;
  media?: MediaStore;
  indexer?: MarketIndexer;
  healthContext?: ServiceHealthContext;
}): http.Server {
  return http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const url = req.url?.split("?")[0] ?? "/";

    if (req.method === "GET" && (url === "/health" || url === "/api/health")) {
      sendJson(res, 200, {
        ok: true,
        ...(deps.healthContext ?? {}),
        ...(deps.media ? { publicBase: deps.media.publicBase } : {}),
        ...(deps.indexer ? { indexedBlock: Number(deps.indexer.getIndexedBlock()) } : {}),
        queues: {
          relayer: deps.store.getQueueCounts("relayer"),
          keeper: deps.store.getQueueCounts("keeper"),
        },
        issuerEnabled: deps.issuer.isEnabled(),
      });
      return;
    }

    // Serve content-addressed sanitized Logo uploads
    if (req.method === "GET" && url.startsWith("/uploads/") && deps.media) {
      const fname = url.slice("/uploads/".length);
      const found = deps.media.readUpload(fname);
      if (!found) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": found.mime,
        "Content-Length": found.bytes.length,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(found.bytes);
      return;
    }

    // Serve immutable Token Metadata JSON
    if (req.method === "GET" && url.startsWith("/api/metadata/") && deps.media) {
      const fname = url.slice("/api/metadata/".length);
      const meta = deps.media.readMetadata(fname);
      if (!meta) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      sendJson(res, 200, meta, { "Cache-Control": "public, max-age=31536000, immutable" });
      return;
    }

    // Upload Logo image (multipart/form-data OR JSON { dataUrl })
    if (req.method === "POST" && url === "/api/upload" && deps.media) {
      try {
        const ct = String(req.headers["content-type"] ?? "");
        const buf = await readRequestBuffer(req, MAX_UPLOAD_BODY_BYTES);
        let rawImage: Buffer | null = null;

        if (ct.includes("multipart/form-data")) {
          rawImage = extractMultipartFile(buf, ct);
        } else {
          const parsed = JSON.parse(buf.toString("utf8")) as { dataUrl?: string };
          const m = String(parsed.dataUrl ?? "").match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
          if (m) rawImage = Buffer.from(m[2]!, "base64");
        }

        if (!rawImage) {
          sendJson(res, 400, { error: "missing_or_invalid_image" });
          return;
        }
        const saved = deps.media.saveImage(rawImage);
        sendJson(res, 200, saved);
      } catch (err) {
        const code = err instanceof Error ? err.message : "upload_failed";
        const status =
          code === "payload_too_large" ||
          code === "image_too_large" ||
          code.startsWith("invalid_") ||
          code.startsWith("unsupported_") ||
          code.startsWith("truncated_") ||
          code.startsWith("incomplete_") ||
          code === "empty_image"
            ? 400
            : 500;
        sendJson(res, status, { error: code });
      }
      return;
    }

    // Publish immutable Token Metadata JSON -> returns tokenUri
    if (req.method === "POST" && url === "/api/metadata" && deps.media) {
      try {
        const raw = (await readRequestBuffer(req, MAX_JSON_BODY_BYTES)).toString("utf8");
        const parsed = JSON.parse(raw) as Parameters<MediaStore["saveMetadata"]>[0];
        const result = deps.media.saveMetadata(parsed);
        sendJson(res, result.status, result.body);
      } catch (err) {
        const code = err instanceof Error && err.message === "payload_too_large" ? "payload_too_large" : "malformed_json";
        sendJson(res, 400, { error: code });
      }
      return;
    }

    // Real indexed Market tokens list
    if (req.method === "GET" && url === "/api/tokens" && deps.indexer) {
      try {
        const data = await deps.indexer.listTokens();
        sendJson(res, 200, data);
      } catch {
        sendJson(res, 503, { error: "indexer_unavailable" });
      }
      return;
    }

    // Real indexed single Token detail + candles + trades
    if (req.method === "GET" && url.startsWith("/api/tokens/") && deps.indexer) {
      const addr = url.slice("/api/tokens/".length);
      try {
        let detail = await deps.indexer.getTokenDetail(addr);
        if (!detail) {
          // On-demand indexing: a token that the background scan has not reached yet
          // (cold start, pruned history, or a direct "jump by address" from the UI)
          // is indexed once here so the launch room is always reachable by address.
          const indexed = await deps.indexer.ensureTokenIndexed(addr).catch(() => false);
          if (indexed) detail = await deps.indexer.getTokenDetail(addr);
        }
        if (!detail) {
          sendJson(res, 404, { error: "token_not_found" });
          return;
        }
        sendJson(res, 200, detail);
      } catch {
        sendJson(res, 503, { error: "indexer_unavailable" });
      }
      return;
    }

    if (req.method === "GET" && url.startsWith("/api/relay/")) {
      const jobId = url.slice("/api/relay/".length);
      if (!/^[0-9a-f]{32}$/.test(jobId)) {
        sendJson(res, 400, { error: "invalid_job_id" }, { "Cache-Control": "no-store" });
        return;
      }
      const statusRes = deps.relayer.getJobStatus(jobId);
      sendJson(res, statusRes.status, statusRes.body, { "Cache-Control": "no-store" });
      return;
    }

    if (req.method === "POST" && url === "/api/relay") {
      try {
        const raw = (await readRequestBuffer(req, MAX_JSON_BODY_BYTES)).toString("utf8");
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
        const raw = (await readRequestBuffer(req, MAX_JSON_BODY_BYTES)).toString("utf8");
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
