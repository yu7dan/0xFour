const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const {
  binding,
  inventory,
  descriptor,
  loadRelease,
  serveStatic,
} = require("./beta-web.cjs");
function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "four-web-test-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "public");
  fs.mkdirSync(path.join(dir, "_next/static"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), "launch");
  fs.writeFileSync(path.join(dir, "_next/static/app.js"), "test");
  const settings = binding("https://test.example.org", {
    core: "0x" + "2".repeat(40),
    router: "0x" + "3".repeat(40),
  });
  const record = descriptor(settings, inventory(dir));
  const sha = createHash("sha256").update(record).digest("hex");
  fs.writeFileSync(path.join(root, "release.json"), record);
  return { root, dir, settings, sha };
}
test("release must match an independent digest, origin, chain and both contracts", (t) => {
  const { root, settings, sha } = fixture(t);
  assert.equal(loadRelease(root, sha, settings).size, 2);
  for (const patch of [
    { origin: "https://other.example.org" },
    { chainId: 56 },
    { core: settings.router },
    { router: settings.core },
  ])
    assert.throws(() => loadRelease(root, sha, { ...settings, ...patch }));
  for (const bad of [undefined, "", "0".repeat(64)])
    assert.throws(() => loadRelease(root, bad, settings));
  fs.appendFileSync(path.join(root, "release.json"), " ");
  assert.throws(() => loadRelease(root, sha, settings));
});
test("changed, unexpected, linked and missing assets fail before startup", (t) => {
  const { root, dir, settings, sha } = fixture(t);
  const index = path.join(dir, "index.html");
  const load = () => loadRelease(root, sha, settings);
  for (const file of ["injected.js", ".env", "secret.key", "app.js.map"]) {
    const name = path.join(dir, file);
    fs.writeFileSync(name, "forbidden");
    assert.throws(load);
    fs.unlinkSync(name);
  }
  fs.appendFileSync(index, "!");
  assert.throws(load);
  fs.unlinkSync(index);
  assert.throws(load);
  fs.symlinkSync(path.join(root, "release.json"), index);
  assert.throws(load);
  fs.unlinkSync(index);
  fs.linkSync(path.join(root, "release.json"), index);
  assert.throws(load);
});
test("serve only immutable release bytes on the frontend port", async (t) => {
  const { root, dir, settings, sha } = fixture(t);
  const server = serveStatic(loadRelease(root, sha, settings)).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  t.after(() => server.close());
  fs.writeFileSync(path.join(dir, "index.html"), "altered");
  const get = (url, method = "GET") =>
    fetch("http://127.0.0.1:" + server.address().port + url, { method });
  assert.equal(await (await get("/")).text(), "launch");
  assert.equal(
    (await get("/_next/static/app.js?v=1")).headers.get("content-type"),
    "text/javascript",
  );
  assert.equal(await (await get("/index.html", "HEAD")).text(), "");
  for (const route of [
    "/release.json",
    "/.env",
    "/api/health",
    "/%2e%2e%2frelease.json",
  ])
    assert.equal((await get(route)).status, 404);
  assert.equal((await get("/", "POST")).status, 405);
});
