// Exercise the same proxy directives on loopback only. Creates a throwaway
// certificate for the test client, with no changes to the system trust store.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const http = require("node:http"),
  https = require("node:https");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { spawn, execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const caddy = process.env.CADDY_BIN || "caddy";
const ip = "127.0.0.1";
async function fixture(t, tag) {
  const server = http.createServer((req, res) => {
    let count = 0;
    req.on("data", (c) => (count += c.length));
    req.on("error", () => res.destroy());
    req.on("end", () =>
      res.end(
        JSON.stringify({
          tag,
          path: req.url,
          hasAuth: !!req.headers.authorization,
          hasCookie: !!req.headers.cookie,
          count,
        }),
      ),
    );
  });
  server.listen(0, ip);
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return server;
}
test(
  "private HTTPS beta routes, challenge and credential isolation",
  { timeout: 30000 },
  async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "four-tls-"));
    const env = {
      PATH: process.env.PATH,
      HOME: tmp,
      XDG_CONFIG_HOME: tmp,
      XDG_DATA_HOME: tmp,
    };
    const password = randomUUID();
    let child;
    t.after(async () => {
      if (child && child.exitCode == null && child.signalCode == null) {
        const end = once(child, "exit");
        child.kill("SIGTERM");
        await end;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const shell = (exe, args, input) =>
      execFileSync(exe, args, {
        input,
        encoding: "utf8",
        stdio: "pipe",
        env,
        cwd: tmp,
        timeout: 8000,
      });
    const cert = path.join(tmp, "qa.crt"),
      key = path.join(tmp, "qa.key");
    fs.writeFileSync(
      path.join(tmp, "config"),
      "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n",
    );
    shell("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-config",
      "config",
      "-keyout",
      key,
      "-out",
      cert,
    ]);
    const hash = shell(caddy, ["hash-password"], password + "\n").trim();
    const api = await fixture(t, "api"),
      web = await fixture(t, "web"),
      free = await fixture(t, "free");
    const port = free.address().port;
    await new Promise((r) => free.close(r));
    const original = fs.readFileSync(
      path.resolve(__dirname, "../ops/Caddyfile"),
      "utf8",
    );
    fs.writeFileSync(path.join(tmp, "Caddyfile"), original);
    const adapt = () => shell(caddy, ["adapt", "--config", "Caddyfile"]);
    env.ZEROXFOUR_WEB_ORIGIN = "https://beta.example.org";
    assert.throws(adapt, "missing credentials must fail");
    env.ZEROXFOUR_ACCESS_HASH = hash;
    assert.ok(adapt());
    delete env.ZEROXFOUR_WEB_ORIGIN;
    assert.throws(adapt, "missing origin must fail");
    const config = original
      .replace("admin off", "admin off\n auto_https off\n skip_install_trust")
      .replace(
        "{$ZEROXFOUR_WEB_ORIGIN} {",
        "https://" +
          ip +
          ":" +
          port +
          " {\n bind " +
          ip +
          '\n tls "' +
          cert +
          '" "' +
          key +
          '"',
      )
      .replace("127.0.0.1:3100", ip + ":" + web.address().port)
      .replace("127.0.0.1:4100", ip + ":" + api.address().port);
    assert.ok(
      config.includes("auto_https off") && config.includes("bind " + ip),
    );
    fs.writeFileSync(path.join(tmp, "Caddyfile"), config);
    env.ZEROXFOUR_ACCESS_HASH = hash;
    shell(caddy, ["validate", "--config", "Caddyfile"]);
    child = spawn(caddy, ["run", "--config", "Caddyfile"], {
      cwd: tmp,
      env,
      stdio: "ignore",
    });
    const ca = fs.readFileSync(cert);
    const get = (url, auth, body) =>
      new Promise((resolve, reject) => {
        const req = https.request(
          {
            hostname: ip,
            port,
            path: url,
            ca,
            agent: false,
            method: body ? "POST" : "GET",
            headers: {
              ...(auth
                ? {
                    Authorization:
                      "Basic " +
                      Buffer.from("reviewer:" + auth).toString("base64"),
                  }
                : {}),
              Cookie: "private=qa",
            },
          },
          (res) => {
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (d) => (data += d));
            res.on("end", () =>
              resolve({ code: res.statusCode, headers: res.headers, data }),
            );
          },
        );
        req.on("error", reject);
        req.setTimeout(3500, () => req.destroy(new Error("Timeout")));
        req.end(body);
      });
    let noAuth;
    for (let i = 0; i < 50; i++) {
      try {
        noAuth = await get("/api/health");
        break;
      } catch (e) {
        if (e.code !== "ECONNREFUSED") throw e;
        await new Promise((r) => setTimeout(r, 80));
      }
    }
    assert.equal(noAuth?.code, 401);
    for (const [url, tag] of [
      ["/", "web"],
      ["/_next/static/app.js", "web"],
      ["/api/health", "api"],
      ["/api/relay/reveal", "api"],
      ["/uploads/cat.png", "api"],
      ["/zk/eligibility.wasm", "api"],
    ]) {
      assert.equal((await get(url, "incorrect")).code, 401);
      const body = url.includes("relay") ? "{}" : undefined;
      const ok = await get(url, password, body);
      assert.equal(ok.code, 200);
      assert.equal(ok.headers["referrer-policy"], "no-referrer");
      assert.equal(ok.headers["x-frame-options"], "DENY");
      assert.deepEqual(JSON.parse(ok.data), {
        tag,
        path: url,
        count: body?.length || 0,
        hasCookie: false,
        hasAuth: false,
      });
    }
  },
);
