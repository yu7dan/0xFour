// Optional Chromium test of the production build. Serve the generated files
// in Playwright and intercept every request, including RPC and wallet calls.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const { markets, ts, height } = require("../docs/markets/fork.json");
const build = process.argv[2];
const origin = "http://127.0.0.1:3000";
const address = (n) => "0x" + String(n).padStart(40, "0");
const health = {
  ok: true,
  chainId: 31337,
  network: "local-bsc-fork",
  rpcUrl: "http://127.0.0.1:8545",
  presetId: "900040001",
  blockTimestamp: ts,
  blockNumber: height,
  deployBlock: height - 10,
  relayerAddress: address(1),
  pcsRouter: address(2),
  addresses: Object.fromEntries(
    "core router registry tools feeRouter zkVerifier wrappedNative"
      .split(" ")
      .map((name, i) => [name, address(i + 3)]),
  ),
};

async function exercise(browser, width) {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => localStorage.setItem("four-lang", "zh"));
  let fault = "";
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    if (request.method() !== "GET") return route.abort();
    if (url.origin === origin) {
      if (p === "/")
        return route.fulfill({
          path: path.join(build, ".next/server/app/index.html"),
        });
      if (p.startsWith("/_next/static/"))
        return route.fulfill({ path: path.join(build, ".next", p.slice(7)) });
      if (/^\/[\w.-]+\.(png|svg|ico|woff2)$/.test(p))
        return route.fulfill({ path: path.join(build, "public", p) });
      return route.abort();
    }
    if (url.origin !== "http://127.0.0.1:4000" || fault === "offline")
      return route.abort("internetdisconnected");
    const send = (json) =>
      route.fulfill({
        json,
        headers: { "access-control-allow-origin": origin },
      });
    if (p === "/api/health") return send(health);
    if (p === "/api/tokens")
      return send({
        tokens: fault === "empty" ? [] : markets.map((m) => m.token),
        blockTimestamp: ts,
      });
    const market = markets.find(
      (m) => p.toLowerCase() === "/api/tokens/" + m.token.address.toLowerCase(),
    );
    if (!market || fault === "detail") return route.abort();
    return send({
      ...market,
      blockTimestamp: ts,
      token: fault === "wrong" ? markets[0].token : market.token,
      activity: fault === "partial" ? undefined : [],
      refunds: [],
      commits: [],
      stealthExits: [],
      stealthAnnouncements: [],
    });
  });
  const poll = () =>
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const checkWidth = async () =>
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
  const project = (i) =>
    origin + "/#/token/" + markets[i].token.address.toLowerCase();
  const input = page.getByPlaceholder("0.00", { exact: true });
  const notice = page.getByRole("status").filter({ hasText: "行情更新中断" });
  const retry = page.getByRole("button", { name: "重试", exact: true });
  await page.goto(origin);
  await page.locator("tbody tr").first().waitFor();
  await checkWidth();
  fault = "offline";
  await poll();
  await notice.waitFor();
  assert((await page.locator("tbody tr").count()) > 0);
  fault = "empty";
  await retry.click();
  await page.getByText("当前还没有发行项目。").waitFor();
  await page
    .getByRole("button", { name: "创建项目", exact: true })
    .last()
    .click();
  await page.waitForURL("**/#/create");
  const name = page.getByPlaceholder("代币名称", { exact: true });
  const symbol = page.getByPlaceholder("代号", { exact: true });
  const warns = () =>
    page.evaluate(
      () =>
        !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
  const clear = page.getByRole("button", { name: "清空草稿", exact: true });
  assert.equal(await warns(), false);
  await name.fill("OrbitDraftQA");
  await symbol.fill("QA9");
  await clear.waitFor();
  await checkWidth();
  assert.equal(await warns(), true);
  await page.goto(origin + "/#/markets");
  await page.getByText("当前还没有发行项目。").waitFor();
  assert.equal(await name.count(), 0);
  assert.equal(await warns(), true);
  await page.goto(origin + "/#/create");
  assert.equal(await name.inputValue(), "OrbitDraftQA");
  assert.equal(await symbol.inputValue(), "QA9");
  const stored = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  assert(!stored.includes("OrbitDraftQA"));
  await clear.click();
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  assert.equal(await name.inputValue(), "OrbitDraftQA");
  await clear.click();
  await page.getByRole("button", { name: "确认清空", exact: true }).click();
  await clear.waitFor({ state: "hidden" });
  assert.equal(await name.inputValue(), "");
  assert.equal(await symbol.inputValue(), "");
  assert.equal(await warns(), false);
  fault = "";
  await page.goto(project(2));
  await input.fill("0.042");
  for (const failure of ["detail", "offline", "wrong", "partial"]) {
    fault = failure;
    await poll();
    await notice.waitFor();
    await checkWidth();
    assert(await input.isDisabled());
    assert(await page.getByRole("button", { name: "暂停交易" }).isDisabled());
    fault = "";
    await retry.click();
    await notice.waitFor({ state: "hidden" });
    assert(await input.isEnabled());
    assert.equal(await input.inputValue(), "0.042");
  }
  for (const i of [3, 0, 1]) {
    await page.goto(project(i));
    await page
      .getByText(markets[i].token.name, { exact: true })
      .first()
      .waitFor();
    if (i === 3) assert.equal(await input.inputValue(), "");
    await checkWidth();
  }
  await page.goto(project(2));
  await input.fill("0.023");
  fault = "detail";
  await poll();
  await notice.waitFor();
  fault = "";
  await notice.waitFor({ state: "hidden" });
  assert.equal(await input.inputValue(), "0.023");
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Browser recovery passed at width", width);
}

async function main() {
  const browser = await chromium.launch();
  try {
    await Promise.all([375, 1280].map((width) => exercise(browser, width)));
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
