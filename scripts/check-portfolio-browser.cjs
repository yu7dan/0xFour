// Optional Chromium check of the production build. Serves the built files and
// intercepts API, RPC and wallet calls, so no chain, backend or funds are used.
// Run through: node scripts/check-web.cjs --portfolio-browser
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
// Load the app's TypeScript vault module through the backend's locked tsx.
require("node:module").createRequire(
  require.resolve("../backend/package.json"),
)("tsx/cjs");
const { DeviceVault } = require("../web/src/lib/deviceVault.ts");
const { ethers } = require("../web/node_modules/ethers");
const { markets, ts, height } = require("../docs/markets/fork.json");
const build = process.argv[2];
if (!build) throw Error("Missing build directory");
const origin = "http://127.0.0.1:3000";
const rpcUrl = "http://127.0.0.1:8545";
const password = "portfolio-check-passphrase";
const accountA = "0x1111111111111111111111111111111111111111";
const accountB = "0x2222222222222222222222222222222222222222";
const address = (n) => "0x" + String(n).padStart(40, "0");
const health = {
  ok: true,
  network: "local-bsc-fork",
  chainId: 31337,
  rpcUrl,
  presetId: "900040001",
  blockTimestamp: ts,
  blockNumber: height,
  deployBlock: height - 10,
  deployedAt: "2026-01-01T00:00:00.000Z",
  relayerAddress: address(1),
  pcsRouter: address(2),
  addresses: Object.fromEntries(
    "core router registry tools feeRouter zkVerifier wrappedNative"
      .split(" ")
      .map((name, i) => [name, address(i + 3)]),
  ),
};
const token0 = markets[0].token.address.toLowerCase();
const token1 = markets[1].token.address.toLowerCase();
const trading = markets[2];
const ether = (n) => ethers.parseEther(n);
const key = (token, owner) => token.toLowerCase() + ":" + owner.toLowerCase();

const iface = {
  erc20: new ethers.Interface(["function balanceOf(address) view returns (uint256)"]),
  router: new ethers.Interface([
    "function timeoutPenaltyBps() view returns (uint16)",
    "function stealthBalances(address,address) view returns (uint256)",
    "function estimateBuyByBudget(address,address,uint256,uint256,bytes) view returns (tuple(uint256,uint256,uint256,uint256,uint256,uint256))",
  ]),
};
const selector = {
  balanceOf: iface.erc20.getFunction("balanceOf").selector,
  penalty: iface.router.getFunction("timeoutPenaltyBps").selector,
  stealth: iface.router.getFunction("stealthBalances").selector,
  estimate: iface.router.getFunction("estimateBuyByBudget").selector,
};

function createChain() {
  return {
    block: height,
    hash: "0x" + "ef".repeat(32),
    failBnb: new Set(),
    failCalls: new Set(),
    failAllCalls: false,
    delay: new Map(),
    bnb: {
      [accountA.toLowerCase()]: ether("1.5"),
      [accountB.toLowerCase()]: ether("2.5"),
    },
    tokens: {
      [key(token0, accountA)]: ether("5"),
      [key(token0, accountB)]: 0n,
      [key(token1, accountA)]: 0n,
      [key(token1, accountB)]: ether("7"),
    },
    positions: {},
    calls: [],
  };
}

function blockReply(hash, number = "latest") {
  return {
    baseFeePerGas: "0x0",
    difficulty: "0x0",
    extraData: "0x",
    gasLimit: "0x1c9c380",
    gasUsed: "0x0",
    hash,
    logsBloom: "0x" + "00".repeat(256),
    miner: "0x" + "00".repeat(20),
    mixHash: "0x" + "00".repeat(32),
    nonce: "0x0000000000000000",
    number: number === "latest" ? "0x" + height.toString(16) : number,
    parentHash: "0x" + "ab".repeat(32),
    receiptsRoot: "0x" + "00".repeat(32),
    sha3Uncles: "0x" + "00".repeat(32),
    size: "0x0",
    stateRoot: "0x" + "00".repeat(32),
    timestamp: "0x" + ts.toString(16),
    totalDifficulty: "0x0",
    transactions: [],
    transactionsRoot: "0x" + "00".repeat(32),
    uncles: [],
  };
}

async function rpcAnswer(chain, call) {
  const id = call.id;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (message) => ({
    jsonrpc: "2.0",
    id,
    error: { code: -32000, message },
  });
  const params = call.params || [];
  chain.calls.push(call.method);
  if (call.method === "eth_chainId") return ok("0x7a69");
  if (call.method === "eth_blockNumber")
    return ok("0x" + chain.block.toString(16));
  if (call.method === "eth_getBlockByNumber")
    return ok(blockReply(chain.hash, params[0]));
  if (call.method === "eth_getBlockByHash") return ok(blockReply(chain.hash));
  if (call.method === "eth_getLogs") return ok([]);
  if (call.method === "eth_getBalance") {
    const owner = String(params[0]).toLowerCase();
    const wait = chain.delay.get("bnb:" + owner);
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    if (chain.failBnb.has(owner)) return fail("balance unavailable");
    return ok(ethers.toQuantity(chain.bnb[owner] ?? 0n));
  }
  if (call.method === "eth_call") {
    const data = params[0].data;
    const to = String(params[0].to).toLowerCase();
    const sel = data.slice(0, 10);
    if (sel === selector.penalty)
      return ok(ethers.AbiCoder.defaultAbiCoder().encode(["uint16"], [200]));
    if (sel === selector.estimate) {
      const amounts = [
        ether("0.1"),
        0n,
        ether("0.1"),
        100000n,
        100000n,
        1000000000n,
      ];
      return ok(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["tuple(uint256,uint256,uint256,uint256,uint256,uint256)"],
          [amounts],
        ),
      );
    }
    if (sel === selector.balanceOf) {
      const owner = ("0x" + data.slice(34, 74)).toLowerCase();
      const k = key(to, owner);
      const wait = chain.delay.get("token:" + k);
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      if (chain.failAllCalls || chain.failCalls.has("token:" + k))
        return fail("token balance unavailable");
      return ok(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["uint256"],
          [chain.tokens[k] ?? 0n],
        ),
      );
    }
    if (sel === selector.stealth) {
      const token = ("0x" + data.slice(34, 74)).toLowerCase();
      const owner = ("0x" + data.slice(98, 138)).toLowerCase();
      const k = "pos:" + key(token, owner);
      if (chain.failAllCalls || chain.failCalls.has(k))
        return fail("position unavailable");
      return ok(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["uint256"],
          [chain.positions[k] ?? 0n],
        ),
      );
    }
    return fail("unexpected call " + sel);
  }
  return fail("unexpected method " + call.method);
}

async function serveBuild(route) {
  const url = new URL(route.request().url());
  const p = url.pathname;
  if (route.request().method() !== "GET") return route.abort();
  if (p === "/")
    return route.fulfill({
      path: path.join(build, ".next/server/app/index.html"),
      headers: { "content-type": "text/html" },
    });
  if (p.startsWith("/_next/static/"))
    return route.fulfill({ path: path.join(build, ".next", p.slice(7)) });
  if (/^\/[\w.-]+\.(png|svg|ico|woff2)$/.test(p))
    return route.fulfill({ path: path.join(build, "public", p) });
  return route.abort();
}

function detailFor(address) {
  const market = markets.find(
    (m) => m.token.address.toLowerCase() === address.toLowerCase(),
  );
  if (!market) return null;
  return {
    ...market,
    blockTimestamp: ts,
    activity: [],
    refunds: [],
    commits: [],
    stealthExits: [],
    stealthAnnouncements: [],
  };
}

// Build an encrypted device vault in node, holding one one-time account for the
// project under test, then seed the exact storage bytes into a browser context.
async function seededVault() {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    get length() {
      return store.size;
    },
  };
  const vault = await DeviceVault.open(storage, "create", password, async () => ({
    label: "check",
    createdAt: Date.now(),
    secretDec: "123456789",
    commitmentDec: "987654321",
  }));
  const oneTime = ethers.Wallet.createRandom();
  await vault.savePosition({
    owner: accountA,
    id: [trading.token.address, oneTime.address].join("-").toLowerCase(),
    tokenAddress: trading.token.address,
    tokenSymbol: trading.token.symbol,
    stealthAddress: oneTime.address,
    stealthPrivateKey: oneTime.privateKey,
    ephemeralPubKey: ethers.Wallet.createRandom().signingKey.compressedPublicKey,
    viewTag: "0x31",
    source: "reveal",
    createdAt: Date.now(),
  });
  vault.lock();
  return { entries: Object.fromEntries(store), stealthAddress: oneTime.address };
}

async function exerciseOneTime(browser, width, seeded) {
  const { context, page, chain, errors } = await openPage(
    browser,
    width,
    seeded.entries,
  );
  const positionKey = "pos:" + key(trading.token.address, seeded.stealthAddress);
  chain.positions[positionKey] = ether("3");
  const text = (value) => page.getByText(value, { exact: false }).first();
  try {
    await page.goto(
      origin + "/#/token/" + trading.token.address.toLowerCase(),
    );
    await page.getByText(trading.token.name, { exact: true }).first().waitFor();
    await connectWallet(page);
    await unlockVault(page);
    // The one-time tab is visible from the stored account, not its balance.
    await page.getByRole("button", { name: "One-time", exact: true }).first().click();
    await text("3 SHDW").waitFor();
    const sell = page.getByRole("button", { name: "Sell all" }).first();
    assert(await sell.isDisabled(), "minimum exit is still empty");
    await page
      .locator("label", { hasText: "Minimum BNB before relay fee" })
      .locator("input")
      .fill("0.01");
    assert(await sell.isEnabled(), "confirmed one-time balance enables exit");

    // One-time balance read fails: the account stays listed as unreadable and
    // its exit buttons are disabled instead of being hidden as zero.
    chain.failCalls.add(positionKey);
    await page.reload();
    await page.getByText(trading.token.name, { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Connect wallet" }).first().click();
    await page.getByRole("button", { name: /Browser wallet/ }).click();
    await unlockVault(page);
    await page.getByRole("button", { name: "One-time", exact: true }).first().click();
    await text("One-time balances could not all be read").waitFor();
    await text("balance unreadable").waitFor();
    await page
      .locator("label", { hasText: "Minimum BNB before relay fee" })
      .locator("input")
      .fill("0.01");
    assert(await sell.isDisabled(), "unreadable balance must block the exit");
    const withdraw = page
      .getByRole("button", { name: "Withdraw tokens" })
      .first();
    assert(await withdraw.isDisabled());
    await checkWidth(page);

    // Recovery restores the amount and re-enables the exit.
    chain.failCalls.delete(positionKey);
    await page
      .getByRole("button", { name: /Retry balances/ })
      .first()
      .click();
    await text("One-time balances could not all be read").waitFor({
      state: "detached",
    });
    await text("3 SHDW").waitFor();
    assert(await sell.isEnabled());
    assert.deepEqual(errors, []);
    console.log("One-time account browser check passed at width", width);
  } catch (error) {
    console.error("One-time check failed at width", width);
    console.error("Page errors:", errors);
    console.error(
      "Page text:",
      (await page.locator("body").innerText().catch(() => "")).slice(0, 2000),
    );
    throw error;
  } finally {
    await context.close();
  }
}

async function openPage(browser, width, entries) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    locale: "en-US",
    serviceWorkers: "block",
  });
  await context.addInitScript(
    ({ account, entries }) => {
      localStorage.setItem("four-lang", "en");
      if (entries)
        for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
      const listeners = {};
      window.__wallet = {
        account,
        emit(name, value) {
          (listeners[name] || []).slice().forEach((fn) => fn(value));
        },
      };
      window.ethereum = {
        isMetaMask: true,
        async request({ method }) {
          const current = window.__wallet.account;
          if (method === "eth_accounts" || method === "eth_requestAccounts")
            return [current];
          if (method === "eth_chainId") return "0x7a69";
          if (method === "wallet_switchEthereumChain") return null;
          throw Object.assign(new Error("unsupported " + method), {
            code: 4200,
          });
        },
        on(name, fn) {
          (listeners[name] ||= []).push(fn);
        },
        removeListener(name, fn) {
          listeners[name] = (listeners[name] || []).filter((f) => f !== fn);
        },
      };
    },
    { account: accountA, entries: entries || null },
  );
  const chain = createChain();
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push("console: " + m.text());
  });
  page.setDefaultTimeout(8000);
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS")
      return route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type",
        },
      });
    if (url.origin === origin) return serveBuild(route);
    if (url.origin === rpcUrl) {
      let responds;
      try {
        const body = request.postDataJSON();
        responds = Array.isArray(body)
          ? await Promise.all(body.map((call) => rpcAnswer(chain, call)))
          : await rpcAnswer(chain, body);
      } catch (e) {
        responds = {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32000, message: String(e) },
        };
      }
      try {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "access-control-allow-origin": origin },
          body: JSON.stringify(responds),
        });
      } catch {}
      return;
    }
    if (url.origin !== "http://127.0.0.1:4000") return route.abort();
    const send = (json) =>
      route.fulfill({
        json,
        headers: { "access-control-allow-origin": origin },
      });
    const p = url.pathname;
    if (p === "/api/health") return send(health);
    if (p === "/api/tokens")
      return send({ tokens: markets.map((m) => m.token), blockTimestamp: ts });
    if (p.startsWith("/api/tokens/")) {
      const detail = detailFor(decodeURIComponent(p.slice("/api/tokens/".length)));
      if (detail) return send(detail);
    }
    if (p.startsWith("/api/allowlist/")) return send({ leaves: [] });
    return route.abort();
  });
  return { context, page, chain, errors };
}

async function connectWallet(page) {
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByRole("button", { name: /Browser wallet/ }).click();
}

async function createVault(page) {
  await page.getByRole("button", { name: "Open vault" }).first().click();
  const dialog = page.locator("dialog[open]");
  await dialog.locator('input[type="password"]').nth(0).fill(password);
  await dialog.locator('input[type="password"]').nth(1).fill(password);
  await dialog.getByRole("button", { name: "Create encrypted vault" }).click();
  await dialog.waitFor({ state: "detached" });
}

async function unlockVault(page) {
  await page.getByRole("button", { name: "Open vault" }).first().click();
  const dialog = page.locator("dialog[open]");
  await dialog.locator('input[type="password"]').fill(password);
  await dialog.getByRole("button", { name: "Unlock", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
}

async function checkWidth(page) {
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
}

async function exercise(browser, width) {
  const { context, page, chain, errors } = await openPage(browser, width);
  try {
    await runExercise(page, chain, errors, width);
  } catch (error) {
    console.error("Failed at width", width);
    console.error("RPC calls:", chain.calls.slice(-20));
    console.error("Page errors:", errors);
    console.error(
      "Page text:",
      (await page.locator("body").innerText().catch(() => "")).slice(0, 2500),
    );
    await context.close();
    throw error;
  }
  await context.close();
}

async function runExercise(page, chain, errors, width) {
  const text = (value) => page.getByText(value, { exact: false }).first();
  const retry = () =>
    page.getByRole("button", { name: /Retry balances/ }).first();
  const row = (symbol) =>
    page.locator(".between.section").filter({ hasText: symbol });
  const switchAccount = async (next) => {
    await page.evaluate((account) => {
      window.__wallet.account = account;
      window.__wallet.emit("accountsChanged", [account]);
    }, next);
  };
  const reopenPortfolio = async () => {
    await page.evaluate(() => (location.hash = "#/markets"));
    await page.locator("tbody tr").first().waitFor();
    await page.evaluate(() => (location.hash = "#/portfolio"));
    await text("Available balance").waitFor();
  };

  // A full token-balance outage while BNB is still readable.
  chain.failAllCalls = true;
  await page.goto(origin + "/#/portfolio");
  await connectWallet(page);
  await createVault(page);
  await text("Some balances could not be read").waitFor();
  assert.equal(await text("No tokens here yet").count(), 0);
  assert((await text("balance unreadable").count()) > 0);
  await retry().waitFor();
  await checkWidth(page);
  // The readable wallet balance remains available during the partial outage.
  await text("1.5").waitFor();

  // Recovery: the known token appears, a confirmed zero token stays hidden.
  chain.failAllCalls = false;
  await retry().click();
  await text("Some balances could not be read").waitFor({ state: "detached" });
  await row("Orbit Cat").waitFor();
  assert.match(await row("Orbit Cat").innerText(), /5/);
  assert.equal(await row("VEIL").count(), 0);
  assert.equal(await text("No tokens here yet").count(), 0);

  // One failing token: the other balance stays usable and the failed one is
  // marked unreadable rather than disappearing like a confirmed zero.
  chain.failCalls.add("token:" + key(token1, accountA));
  await reopenPortfolio();
  await text("Some balances could not be read").waitFor();
  await row("VEIL").waitFor();
  assert.match(await row("VEIL").innerText(), /balance unreadable/);
  assert.match(await row("Orbit Cat").innerText(), /5/);
  chain.failCalls.delete("token:" + key(token1, accountA));
  await retry().click();
  await text("Some balances could not be read").waitFor({ state: "detached" });
  assert.equal(await row("VEIL").count(), 0);
  await checkWidth(page);

  // Whole wallet outage: BNB is also unknown; nothing claims an empty wallet.
  chain.failBnb.add(accountA.toLowerCase());
  chain.failAllCalls = true;
  await reopenPortfolio();
  await text("could not be read from the network").waitFor();
  await text("Balance unreadable").waitFor();
  assert.equal(await text("No tokens here yet").count(), 0);
  await checkWidth(page);
  chain.failBnb.delete(accountA.toLowerCase());
  chain.failAllCalls = false;
  await retry().click();
  await text("could not be read from the network").waitFor({
    state: "detached",
  });
  await text("1.5").waitFor();

  // Switching wallet while the previous account's request is still slow:
  // the old account's values never appear or overwrite the new account.
  chain.delay.set("token:" + key(token0, accountA), 1500);
  chain.delay.set("bnb:" + accountA.toLowerCase(), 1500);
  await reopenPortfolio();
  await text("Loading balances…").waitFor();
  await switchAccount(accountB);
  await text("Private portfolio").waitFor();
  await unlockVault(page);
  await text("2.5").waitFor();
  assert.equal(await text("1.5").count(), 0);
  await row("VEIL").waitFor();
  assert.match(await row("VEIL").innerText(), /7/);
  await page.waitForTimeout(1800);
  assert.equal(await text("1.5").count(), 0);
  assert.equal(await row("Orbit Cat").count(), 0);
  // Switching back only shows account A's scope again.
  chain.delay.clear();
  await switchAccount(accountA);
  await text("Private portfolio").waitFor();
  await unlockVault(page);
  await text("1.5").waitFor();
  assert.equal(await text("2.5").count(), 0);

  // Locking removes the balance view immediately.
  await page.getByRole("button", { name: /^Lock$/ }).first().click();
  await text("Private portfolio").waitFor();
  assert.equal(await text("Available balance").count(), 0);
  await unlockVault(page);
  await text("1.5").waitFor();

  // Switching the wallet's chain locks and removes the old account's view.
  await switchAccount(accountA);
  await page.evaluate(() => window.__wallet.emit("chainChanged", "0x38"));
  await text("Private portfolio").waitFor();
  assert.equal(await text("Available balance").count(), 0);
  // Restore the expected chain for the steps that follow.
  await page.evaluate(() => {
    window.__wallet.emit("chainChanged", "0x7a69");
  });
  await unlockVault(page);
  await text("1.5").waitFor();

  // Project detail: an unreadable wallet balance blocks the trade and retry
  // restores the normal flow.
  await page.evaluate(
    (hash) => (location.hash = hash),
    "#/token/" + trading.token.address.toLowerCase(),
  );
  await page.getByText(trading.token.name, { exact: true }).first().waitFor();
  chain.failBnb.add(accountA.toLowerCase());
  await page.locator('input[placeholder="0.00"]').first().fill("0.1");
  await text("Wallet balance could not be read. Retry before trading.").waitFor();
  await text("Balance —").waitFor();
  const reviewSwap = page.getByRole("button", { name: "Review swap" });
  await reviewSwap.waitFor();
  assert(await reviewSwap.isDisabled());
  chain.failBnb.delete(accountA.toLowerCase());
  await page.getByRole("button", { name: "Retry", exact: true }).first().click();
  await text(
    "Wallet balance could not be read. Retry before trading.",
  ).waitFor({ state: "detached" });
  await text("Balance 1.5").waitFor();
  await page.waitForFunction(
    () => {
      const button = [...document.querySelectorAll("button")].find((x) =>
        x.textContent?.includes("Review swap"),
      );
      return button && !button.disabled;
    },
    null,
    { timeout: 8000 },
  );

  assert.deepEqual(errors, []);
  console.log("Portfolio browser check passed at width", width);
}

async function main() {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch(
    executablePath ? { executablePath } : {},
  );
  try {
    const seeded = await seededVault();
    for (const width of [375, 1280]) await exercise(browser, width);
    for (const width of [375, 1280])
      await exerciseOneTime(browser, width, seeded);
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
