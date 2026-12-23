// Loopback HTTPS gateway for the invited-test rehearsal, without Caddy.
//
// Mirrors ops/Caddyfile: basic auth on every path, the same security headers,
// a 3 MiB request body limit, API/zk/uploads forwarded to the backend and
// everything else to the web app, and credentials stripped before forwarding.
// On top of the Caddyfile it refuses the local fork time-travel route, so an
// invited tester never reaches /api/dev/*.
//
// Run only on loopback with a throwaway certificate:
//   node scripts/https-gateway.cjs --port 1443 --cert <pem> --key <pem> \
//     --web 127.0.0.1:13000 --api 127.0.0.1:14000 \
//     --user reviewer --hash <sha256 hex of the password>
const https = require("node:https");
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");

const MAX_BODY = 3145728;
const API_PREFIXES = ["/api/", "/zk/", "/uploads/"];

function parse(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[++i];
  }
  return out;
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function equal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function safeEqual(a, b) {
  // Hash both sides so the comparison length never depends on the input.
  return equal(sha256(a), sha256(b));
}

function credentials(req) {
  const header = String(req.headers.authorization || "");
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header);
  if (!m) return null;
  const decoded = Buffer.from(m[1], "base64").toString("utf8");
  const i = decoded.indexOf(":");
  if (i < 0) return null;
  return { user: decoded.slice(0, i), password: decoded.slice(i + 1) };
}

function headersFor(extra = {}) {
  return {
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "cache-control": "private, no-store",
    ...extra,
  };
}

function createGateway({ web, api, user, hash, cert, key }) {
  const [webHost, webPort] = web.split(":");
  const [apiHost, apiPort] = api.split(":");
  const server = https.createServer(
    { cert: fs.readFileSync(cert), key: fs.readFileSync(key) },
    (req, res) => {
      const send = (status, body, extra = {}) => {
        if (res.headersSent) return;
        res.writeHead(status, headersFor({ "content-type": "application/json", ...extra }));
        res.end(JSON.stringify(body));
      };
      const cred = credentials(req);
      if (
        !cred ||
        cred.user !== user ||
        !safeEqual(sha256(cred.password), String(hash).toLowerCase())
      )
        return send(
          401,
          { error: "Unauthorized" },
          { "www-authenticate": 'Basic realm="0xFour invited test"' },
        );
      const url = req.url || "/";
      if (url === "/api/dev" || url.startsWith("/api/dev/") || url.startsWith("/api/dev?"))
        return send(403, { error: "Not available" });

      let declared = 0;
      req.on("data", (chunk) => {
        declared += chunk.length;
        if (declared > MAX_BODY) {
          req.destroy();
          if (!res.headersSent) send(413, { error: "Payload too large" });
        }
      });

      const target = API_PREFIXES.some((p) => url.startsWith(p))
        ? { host: apiHost, port: apiPort }
        : { host: webHost, port: webPort };
      const headers = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (["authorization", "cookie", "host", "connection", "transfer-encoding"].includes(name))
          continue;
        headers[name] = value;
      }
      const upstream = http.request(
        {
          host: target.host,
          port: Number(target.port),
          method: req.method,
          path: url,
          headers: { ...headers, "x-forwarded-proto": "https" },
        },
        (response) => {
          if (res.headersSent) {
            response.resume();
            return;
          }
          const outHeaders = { ...response.headers };
          delete outHeaders.server;
          delete outHeaders["x-powered-by"];
          for (const [k, v] of Object.entries(headersFor())) outHeaders[k] = v;
          res.writeHead(response.statusCode || 502, outHeaders);
          response.pipe(res);
        },
      );
      upstream.on("error", () => {
        if (!res.headersSent) send(502, { error: "Service unavailable" });
        else res.destroy();
      });
      req.pipe(upstream);
    },
  );
  return server;
}

if (require.main === module) {
  const args = parse(process.argv.slice(2));
  const missing = ["port", "cert", "key", "web", "api", "user", "hash"].filter(
    (k) => !args[k],
  );
  if (missing.length) {
    console.error("Missing arguments: " + missing.join(", "));
    process.exit(2);
  }
  const server = createGateway({
    web: args.web,
    api: args.api,
    user: args.user,
    hash: args.hash,
    cert: args.cert,
    key: args.key,
  });
  server.listen(Number(args.port), "127.0.0.1", () =>
    console.log("Invited HTTPS gateway on 127.0.0.1:" + args.port),
  );
}

module.exports = { createGateway, sha256, MAX_BODY };
