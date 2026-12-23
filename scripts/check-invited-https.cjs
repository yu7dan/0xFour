// Rehearsal of the invited HTTPS service on loopback, without Caddy.
//
// Creates a throwaway certificate and starts the Node gateway
// (scripts/https-gateway.cjs) in front of the web app and the API. With E2E_WEB
// and E2E_API it fronts the isolated fork stack; otherwise it uses two tiny
// local upstreams that echo what they received.
//
//   openssl is required. Nothing is installed and system trust is untouched.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { createGateway, sha256, MAX_BODY } = require("./https-gateway.cjs");

const WEB = process.env.E2E_WEB;
const API = process.env.E2E_API;
const USER = "reviewer";
const PASSWORD = crypto.randomUUID();
const log = (...a) => console.log("•", ...a);

function certificate(dir) {
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  const ext = path.join(dir, "ext.cnf");
  fs.writeFileSync(
    ext,
    "subjectAltName=DNS:four.localhost.test,IP:127.0.0.1\nbasicConstraints=CA:FALSE\n",
  );
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", key, "-out", cert, "-days", "1",
    "-subj", "/CN=four.localhost.test",
    "-addext", "subjectAltName=DNS:four.localhost.test,IP:127.0.0.1",
  ], { stdio: "ignore" });
  return { key, cert };
}

function echoServer(tag, state) {
  const server = http.createServer((req, res) => {
    let count = 0;
    req.on("data", (c) => (count += c.length));
    req.on("end", () => {
      state.push({ tag, path: req.url, method: req.method, headers: req.headers, count });
      res.writeHead(200, { "content-type": "application/json", server: "upstream" });
      res.end(JSON.stringify({ tag, path: req.url, count }));
    });
  });
  return server;
}

async function request(port, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.auth) headers.authorization = options.auth;
  const body = options.body;
  if (body) headers["content-type"] = "application/json";
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: options.method || "GET",
        headers,
        rejectUnauthorized: false,
        ca: options.ca,
      },
      (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            json: (() => {
              try {
                return JSON.parse(text);
              } catch {
                return null;
              }
            })(),
          }),
        );
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "four-invited-"));
  const received = [];
  let webServer, apiServer;
  let webAddr = WEB, apiAddr = API;
  if (!webAddr || !apiAddr) {
    webServer = echoServer("web", received).listen(0, "127.0.0.1");
    apiServer = echoServer("api", received).listen(0, "127.0.0.1");
    await Promise.all([once(webServer, "listening"), once(apiServer, "listening")]);
    webAddr = "127.0.0.1:" + webServer.address().port;
    apiAddr = "127.0.0.1:" + apiServer.address().port;
  }
  const { key, cert } = certificate(dir);
  const gateway = createGateway({
    web: webAddr,
    api: apiAddr,
    user: USER,
    hash: sha256(PASSWORD),
    cert,
    key,
  });
  try {
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    const port = gateway.address().port;
    const ca = fs.readFileSync(cert);
    const auth = "Basic " + Buffer.from(`${USER}:${PASSWORD}`).toString("base64");
    const wrong = "Basic " + Buffer.from(`${USER}:wrong`).toString("base64");

    if (process.env.DEBUG_INVITED) console.log("step 1");
    // 1. No credentials: 401 with a challenge, nothing reaches an upstream.
    const anon = await request(port, "/api/health", { ca });
    assert.equal(anon.status, 401);
    assert.match(anon.headers["www-authenticate"], /Basic/);
    assert.equal(received.length, 0);

    // 2. Wrong password and wrong user are rejected the same way.
    for (const bad of [wrong, "Basic " + Buffer.from(`other:${PASSWORD}`).toString("base64"), "Bearer x"]) {
      const r = await request(port, "/api/health", { ca, auth: bad });
      assert.equal(r.status, 401, "bad credentials rejected");
    }

    // 3. Correct credentials: web and API routes reach their own upstream.
    const home = await request(port, "/", { ca, auth });
    const api = await request(port, "/api/health", { ca, auth });
    const zk = await request(port, "/zk/eligibility.wasm", { ca, auth });
    const upload = await request(port, "/uploads/a.png", { ca, auth });
    assert.equal(home.status, 200, home.text.slice(0, 120));
    assert.equal(api.status, 200, api.text.slice(0, 120));
    if (!received.length) {
      // Real isolated stack: the API answers health, and the static gateway
      // routes reach the backend (files may legitimately be absent).
      assert.equal(api.json?.chainId, 31337);
      assert.match(home.headers["content-type"] || "", /text\/html/);
      assert([200, 404].includes(zk.status), "/zk routed to the backend");
      assert([200, 404].includes(upload.status), "/uploads routed to the backend");
    }
    if (received.length) {
      for (const r of [home, api, zk, upload]) assert.equal(r.status, 200, r.text.slice(0, 120));
      const byPath = Object.fromEntries(received.map((r) => [r.path, r]));
      assert.equal(byPath["/"].tag, "web");
      assert.equal(byPath["/api/health"].tag, "api");
      assert.equal(byPath["/zk/eligibility.wasm"].tag, "api");
      assert.equal(byPath["/uploads/a.png"].tag, "api");
      // Authorization and Cookie never reach an upstream.
      for (const entry of received) {
        assert.equal(entry.headers.authorization, undefined);
        assert.equal(entry.headers.cookie, undefined);
        assert.equal(entry.headers["x-forwarded-proto"], "https");
      }
    }

    // 4. Security headers on every response, and no upstream Server header.
    for (const r of [anon, home, api]) {
      assert.equal(r.headers["referrer-policy"], "no-referrer");
      assert.equal(r.headers["x-content-type-options"], "nosniff");
      assert.equal(r.headers["x-frame-options"], "DENY");
      assert.equal(r.headers["cache-control"], "private, no-store");
      assert.match(r.headers["permissions-policy"], /camera=\(\)/);
      assert.equal(r.headers.server, undefined);
    }

    // 5. The local fork time-travel route is refused even when authenticated.
    for (const devPath of ["/api/dev", "/api/dev/advance-time"]) {
      const r = await request(port, devPath, {
        ca,
        auth,
        method: devPath.endsWith("advance-time") ? "POST" : "GET",
        body: devPath.endsWith("advance-time") ? JSON.stringify({ seconds: 9999 }) : undefined,
      });
      assert.equal(r.status, 403, devPath + " refused");
    }

    if (process.env.DEBUG_INVITED) console.log("step 6");
    // 6. Oversized body is refused before it reaches an upstream.
    const big = JSON.stringify({ blob: "a".repeat(MAX_BODY + 1024) });
    const tooLarge = await request(port, "/api/upload", { ca, auth, method: "POST", body: big }).catch(
      (e) => ({ status: 0, error: e }),
    );
    assert(
      tooLarge.status === 413 || tooLarge.status === 0 || tooLarge.status === 502,
      "oversized body was not accepted",
    );
    if (received.length)
      assert.equal(
        received.some((r) => r.path === "/api/upload" && r.count > MAX_BODY),
        false,
        "no oversized body reached the upstream",
      );

    if (process.env.DEBUG_INVITED) console.log("step 7");
    // 7. Credentials in the URL are never accepted as HTTP basic auth.
    const query = await request(port, "/api/health?user=reviewer", { ca });
    assert.equal(query.status, 401);

    log("invited HTTPS checks passed", {
      fronted: received.length ? "echo upstreams" : { web: WEB, api: API },
      port: "ephemeral",
    });
  } finally {
    gateway.closeAllConnections?.();
    gateway.close();
    for (const server of [webServer, apiServer]) {
      if (!server) continue;
      server.closeAllConnections?.();
      server.close();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
