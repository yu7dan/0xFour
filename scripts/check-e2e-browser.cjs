// End-to-end browser check against a dedicated local fork stack.
//
// Requirements (never the shared 3000/4000/8545 stack):
//   E2E_WEB  http://127.0.0.1:13000   production build with the isolated RPC/API
//   E2E_API  http://127.0.0.1:14000   backend on that fork
//   E2E_RPC  http://127.0.0.1:18545   the hardhat fork itself
// The app's "local test wallet" signs with a public hardhat development key, so
// only throwaway test assets are involved. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE
// when Chromium is not on the default Playwright path.
//
// Runs: public launch -> sealed order to a one-time account -> relayer reveal
// -> curve buy -> curve sell -> one-time sale -> expired order refund, then a
// ZK allowlist launch with its own order and browser-generated proof.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { ethers } = require("../web/node_modules/ethers");
require("node:module").createRequire(
  require.resolve("../backend/package.json"),
)("tsx/cjs");

const WEB = process.env.E2E_WEB || "http://127.0.0.1:13000";
const API = process.env.E2E_API || "http://127.0.0.1:14000";
const RPC = process.env.E2E_RPC || "http://127.0.0.1:18545";
const PASS = "four-e2e-passphrase";
const log = (...a) => console.log("•", ...a);

const ROUTER_ABI = [
  "function stealthBalances(address token, address owner) view returns (uint256)",
  "function commitments(bytes32) view returns (address committer, address token, bytes32 commitHash, uint256 bucketAmount, uint64 committedAt, uint8 status)",
  "function timeoutPenaltyBps() view returns (uint16)",
  "event SealedCommitted(address indexed token, bytes32 indexed commitId, bytes32 commitHash, uint256 bucketAmount)",
  "event SealedRevealed(address indexed token, bytes32 indexed commitId, address indexed stealthRecipient, uint256 quoteSpent, uint256 tokensBought, uint256 quoteRefunded)",
  "event ExpiredCommitmentRefunded(address indexed token, bytes32 indexed commitId, address indexed committer, uint256 refundedAmount, uint256 penaltyAmount)",
  "event StealthAnnouncement(address indexed token, address indexed stealthRecipient, bytes ephemeralPubKey, bytes1 indexed viewTag, uint256 tokenAmount)",
  "event StealthExited(address indexed token, address indexed stealthOwner, address indexed payoutRecipient, uint256 tokenAmount, uint256 bnbOut, uint256 relayerFee, bool withdrewRawTokens)",
];
const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
];

const json = async (p, init) => {
  const res = await fetch(API + p, init);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
};
const get = async (p) => (await json(p)).body;
const post = (p, body) =>
  json(p, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const chain = new ethers.JsonRpcProvider(RPC, 31337, { cacheTimeout: -1 });
const now = async () => (await get("/api/tokens")).blockTimestamp;
const advance = async (seconds) => {
  const r = await post("/api/dev/advance-time", { seconds });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.blockTimestamp;
};
const detailOf = async (address) => get("/api/tokens/" + address);
const refresh = (page) =>
  page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const logs = (contract, event, fromBlock) =>
  contract.queryFilter(contract.filters[event](), fromBlock, "latest");

let health;
let router;
let deployBlock;

async function connect(page) {
  await page.getByRole("button", { name: "连接", exact: true }).first().click();
  await page.getByRole("button", { name: /本地测试钱包/ }).click();
  await page.waitForTimeout(1200);
}
async function openVault(page) {
  await page.goto(WEB + "/#/portfolio");
  await page.getByRole("button", { name: /打开保险库/ }).first().click();
  const dialog = page.locator("dialog[open]");
  const inputs = dialog.locator("input[type=password]");
  if ((await dialog.getByText("加密已有资料").count()) > 0) {
    await inputs.nth(0).fill(PASS);
    await dialog.getByRole("button", { name: /加密并校验/ }).click();
  } else {
    const creating = (await dialog.getByText("设置本地保险库").count()) > 0;
    await inputs.nth(0).fill(PASS);
    if (creating) {
      await inputs.nth(1).fill(PASS);
      await dialog.getByRole("button", { name: /创建加密保险库/ }).click();
    } else await dialog.getByRole("button", { name: /^解锁$/ }).click();
  }
  await dialog.waitFor({ state: "detached" });
}
async function ready(page) {
  if (!(await page.getByRole("button", { name: "连接", exact: true }).count())) return;
  await connect(page);
  await openVault(page);
}

async function launch(page, { name, symbol, zk }) {
  await page.goto(WEB + "/#/create");
  await page.getByPlaceholder("代币名称", { exact: true }).fill(name);
  await page.getByPlaceholder("代号", { exact: true }).fill(symbol);
  if (zk) {
    await page.getByRole("button", { name: /ZK 白名单/ }).click();
    await page.getByRole("button", { name: /添加我的身份/ }).click();
    await page.getByRole("button", { name: "生成名单" }).click();
    await page.waitForTimeout(2000);
  }
  await page.getByRole("button", { name: "核对发射" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "签名发射" }).click();
  await page.waitForURL(/#\/token\/0x[0-9a-fA-F]{40}/, { timeout: 90000 });
  const address = page.url().split("/token/")[1].toLowerCase();
  await page.getByText(name, { exact: false }).first().waitFor();
  log("launched", symbol, address);
  return address;
}

async function commit(page, token, budget, minimum, oneTime) {
  await page.locator('input[placeholder="0.00"]').first().fill(budget);
  await page.locator('input[type="number"]').first().fill(String(minimum));
  if (oneTime)
    await page.getByRole("button", { name: "一次性", exact: true }).first().click();
  await page.getByRole("button", { name: "核对认购" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor();
  const review = (await dialog.innerText()).replace(/\s+/g, " ");
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await page.getByText("押金已确认").first().waitFor({ timeout: 90000 });
  // The receipt dialog truncates the hash, so read the confirmed event instead.
  const events = (await logs(router, "SealedCommitted", deployBlock)).filter(
    (e) => e.args.token.toLowerCase() === token,
  );
  assert(events.length, "SealedCommitted event missing");
  const last = events[events.length - 1];
  await page.locator("dialog[open]").getByRole("button", { name: "Close" }).click();
  log("order confirmed", budget, last.transactionHash.slice(0, 12) + "…");
  return { hash: last.transactionHash, commitId: last.args.commitId, review };
}

async function clickUntil(page, name, predicate, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if (await predicate()) return;
    await page
      .getByRole("button", { name, exact: true })
      .first()
      .click()
      .catch(() => {});
    await page.waitForTimeout(500);
  }
  assert(await predicate(), name + " selected");
}

async function waitTradeResult(page, label) {
  const dialog = page.locator("dialog[open]");
  await dialog.getByText(label).first().waitFor({ timeout: 120000 });
  const text = (await dialog.innerText()).replace(/\s+/g, " ");
  await dialog.getByRole("button", { name: "完成" }).click();
  await dialog.waitFor({ state: "detached" });
  log("trade dialog", text.slice(0, 90));
  return text;
}

async function main() {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(25000);
  await page.addInitScript(() => localStorage.setItem("four-lang", "zh"));
  try {
    await page.goto(WEB + "/#/portfolio");
    await connect(page);
    await openVault(page);
    health = await get("/api/health");
    assert.equal(health.chainId, 31337);
    assert.equal(health.rpcUrl, RPC);
    assert.equal(health.relayStatus, "ready");
    router = new ethers.Contract(health.addresses.router, ROUTER_ABI, chain);
    deployBlock = (await chain.getBlockNumber()) - 5;
    // hardhat account #1, the app's public "local test wallet"
    const wallet = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    const erc20 = (address) => new ethers.Contract(address, ERC20_ABI, chain);
    const penaltyBps = BigInt(await router.timeoutPenaltyBps());
    log("fork ready", { rpc: RPC, penaltyBps: String(penaltyBps) });

    // ---------- 1. public launch + sealed order + reveal ----------
    const token1 = await launch(page, { name: "E2E Orbit", symbol: "E2E1", zk: false });
    let d = await detailOf(token1);
    assert.equal(d.token.privacy.lifecyclePhase, 0);
    assert.equal(d.token.privacy.zkEnabled, false);
    const commitEnd = d.token.privacy.commitEnd;
    const order = await commit(page, token1, "0.05", "100", true);
    assert.match(order.review, /0\.05/);
    const committed = (await logs(router, "SealedCommitted", deployBlock)).filter(
      (e) => e.args.token.toLowerCase() === token1,
    );
    assert.equal(committed.length, 1);
    const commitId = order.commitId;
    assert.equal(committed[0].args.commitId, commitId);
    assert.equal(committed[0].args.bucketAmount, ethers.parseEther("0.05"));
    assert.equal((await router.commitments(commitId)).status, 1n);
    log("commit verified on chain", commitId.slice(0, 12) + "…");

    // reveal through the relayer after the order window closes
    await advance(Math.max(1, commitEnd - (await now()) + 5));
    await refresh(page);
    await page.getByRole("button", { name: "揭晓并购买" }).first().waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "揭晓并购买" }).first().click();
    await page.getByText("已核实揭晓成交").first().waitFor({ timeout: 120000 });
    const result = page.locator("dialog[open]");
    const revealText = (await result.innerText()).replace(/\s+/g, " ");
    await result.getByRole("button", { name: "完成" }).click();
    const revealed = (
      await logs(router, "SealedRevealed", deployBlock)
    ).filter((e) => e.args.token.toLowerCase() === token1);
    assert.equal(revealed.length, 1);
    const { stealthRecipient, tokensBought } = revealed[0].args;
    assert(tokensBought > ethers.parseEther("100"), "tokens bought above the minimum");
    assert.equal(await router.stealthBalances(token1, stealthRecipient), tokensBought);
    log("reveal verified", {
      tokens: ethers.formatEther(tokensBought),
      oneTime: stealthRecipient.slice(0, 10),
      dialog: revealText.slice(0, 80),
    });

    // portfolio shows the one-time position with its confirmed balance
    await page.goto(WEB + "/#/portfolio");
    const shortOneTime = stealthRecipient.slice(0, 6) + "..." + stealthRecipient.slice(-4);
    await page.getByText(shortOneTime).first().waitFor({ timeout: 20000 });
    const portfolioText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    assert(portfolioText.includes("一次性"), "portfolio lists the one-time position");
    assert(!portfolioText.includes("余额未确认"), "confirmed balance shows a value, not unreadable");
    log("portfolio shows one-time position", shortOneTime);

    // ---------- 2. curve trading (phase 2) and one-time exit ----------
    await advance(Math.max(1, d.token.privacy.revealEnd - (await now()) + 5));
    await page.goto(WEB + "/#/token/" + token1);
    await detailOf(token1);
    await page.getByRole("button", { name: "买入", exact: true }).first().waitFor({ timeout: 30000 });
    d = await detailOf(token1);
    assert.equal(d.token.privacy.lifecyclePhase, 2);

    // buy on the curve
    const beforeBuy = {
      bnb: await chain.getBalance(wallet),
      tokens: await erc20(token1).balanceOf(wallet),
    };
    await page.locator('input[placeholder="0.00"]').first().fill("0.1");
    await page.getByText("等待有效报价").or(page.getByText("核对交易")).first().waitFor();
    await page.waitForFunction(
      () => {
        const b = [...document.querySelectorAll("button")].find((x) =>
          x.textContent?.includes("核对交易"),
        );
        return b && !b.disabled;
      },
      null,
      { timeout: 20000 },
    );
    await page.getByRole("button", { name: "核对交易" }).click();
    const swapDialog = page.locator("dialog[open]");
    await swapDialog.waitFor();
    await swapDialog.getByRole("button", { name: "确认", exact: true }).click();
    await waitTradeResult(page, "买入已确认");
    const afterBuy = {
      bnb: await chain.getBalance(wallet),
      tokens: await erc20(token1).balanceOf(wallet),
    };
    assert(afterBuy.tokens > beforeBuy.tokens, "curve buy increased the token balance");
    assert(afterBuy.bnb < beforeBuy.bnb, "curve buy spent test BNB");
    log("curve buy", {
      tokens: ethers.formatEther(afterBuy.tokens - beforeBuy.tokens),
      bnb: ethers.formatEther(beforeBuy.bnb - afterBuy.bnb),
    });

    // sell part of the wallet balance back on the curve
    // The switch ignores clicks while the previous trade is still settling.
    const inSellMode = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("button")].some(
          (b) => b.textContent?.trim() === "25%",
        ),
      );
    await clickUntil(page, "卖出", inSellMode);
    const sellAmount = ethers.formatEther((afterBuy.tokens - beforeBuy.tokens) / 2n);
    await page.locator('input[placeholder="0.00"]').first().fill(sellAmount);
    try {
      await page.waitForFunction(
        () => {
          const b = [...document.querySelectorAll("button")].find((x) =>
            x.textContent?.includes("核对交易"),
          );
          return b && !b.disabled;
        },
        null,
        { timeout: 20000 },
      );
    } catch (e) {
      console.error("SELL DEBUG", (await page.locator("body").innerText()).slice(-1200).replace(/\s+/g, " "));
      throw e;
    }
    await page.getByRole("button", { name: "核对交易" }).click();
    await page.locator("dialog[open]").getByRole("button", { name: "确认", exact: true }).click();
    // The wallet approves, then the swap confirms; wait for both receipts.
    await waitTradeResult(page, "卖出已确认");
    const afterSell = { bnb: await chain.getBalance(wallet), tokens: await erc20(token1).balanceOf(wallet) };
    assert(afterSell.tokens < afterBuy.tokens, "curve sell reduced the token balance");
    log("curve sell", {
      bnb: ethers.formatEther(afterSell.bnb - afterBuy.bnb),
      tokens: ethers.formatEther(afterBuy.tokens - afterSell.tokens),
    });

    // one-time exit through the relayer
    const exitFields = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("label")].some((l) =>
          l.textContent?.includes("扣除中继费前最低 BNB"),
        ),
      );
    await clickUntil(page, "一次性", exitFields);
    await page
      .locator("label", { hasText: "扣除中继费前最低 BNB" })
      .locator("input")
      .fill("0.001");
    const sellAll = page.getByRole("button", { name: "全部卖出" }).first();
    await sellAll.waitFor();
    await sellAll.click();
    const exitDialog = page.locator("dialog[open]");
    await exitDialog.waitFor();
    await exitDialog.getByRole("button", { name: "签名卖出" }).click();
    await page.getByText("卖出成功").first().waitFor({ timeout: 90000 });
    const exited = (
      await logs(router, "StealthExited", deployBlock)
    ).filter((e) => e.args.token.toLowerCase() === token1);
    assert.equal(exited.length, 1);
    assert.equal(exited[0].args.stealthOwner, stealthRecipient);
    assert(exited[0].args.tokenAmount > 0n);
    assert.equal(await router.stealthBalances(token1, stealthRecipient), 0n);
    log("one-time exit", {
      bnbOut: ethers.formatEther(exited[0].args.bnbOut),
      fee: ethers.formatEther(exited[0].args.relayerFee),
    });

    // ---------- 3. expired order refund on a second project ----------
    const token2 = await launch(page, { name: "E2E Refund", symbol: "E2E2", zk: false });
    const d2 = await detailOf(token2);
    const refundOrder = await commit(page, token2, "0.01", "100", false);
    await advance(Math.max(1, d2.token.privacy.revealEnd - (await now()) + 5));
    await page.goto(WEB + "/#/portfolio");
    await page.getByRole("button", { name: /^订单/ }).first().click();
    const refundButton = page.getByRole("button", { name: "申请退款" }).first();
    try {
      await refundButton.waitFor({ timeout: 30000 });
    } catch (e) {
      console.error("REFUND DEBUG url", page.url());
      console.error("REFUND DEBUG", (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(-1500));
      throw e;
    }
    await refundButton.click();
    const refundDialog = page.locator("dialog[open]");
    await refundDialog.waitFor();
    const refundText = (await refundDialog.innerText()).replace(/\s+/g, " ");
    await refundDialog.getByRole("button", { name: "确认退款" }).click();
    await page.getByText("退款已确认").first().waitFor({ timeout: 90000 });
    const refunded = (
      await logs(router, "ExpiredCommitmentRefunded", deployBlock)
    ).filter((e) => e.args.token.toLowerCase() === token2);
    assert.equal(refunded.length, 1);
    const deposit = ethers.parseEther("0.01");
    const expectedPenalty = (deposit * penaltyBps) / 10000n;
    assert.equal(refunded[0].args.penaltyAmount, expectedPenalty);
    assert.equal(refunded[0].args.refundedAmount, deposit - expectedPenalty);
    assert.equal(refunded[0].args.commitId, refundOrder.commitId);
    log("refund verified", {
      refunded: ethers.formatEther(refunded[0].args.refundedAmount),
      penalty: ethers.formatEther(refunded[0].args.penaltyAmount),
      dialog: refundText.slice(0, 80),
    });
    await page.locator("dialog[open]").getByRole("button", { name: "关闭" }).click();

    console.log("E2E public paths passed");

    // ---------- 4. ZK allowlist launch, order and browser-generated proof ----------
    const token3 = await launch(page, { name: "E2E ZK", symbol: "EZK1", zk: true });
    let d3 = await detailOf(token3);
    assert.equal(d3.token.privacy.zkEnabled, true);
    assert.notEqual(d3.token.privacy.zkMerkleRoot, ethers.ZeroHash);
    await page.goto(WEB + "/#/token/" + token3);
    await page.locator('input[placeholder="0.00"]').first().waitFor();
    await page.locator('input[placeholder="0.00"]').first().fill("0.05");
    await page.locator('input[type="number"]').first().fill("100");
    await page.getByRole("button", { name: "一次性", exact: true }).first().click();
    // The allowlist path is fetched and proven locally before the order is enabled.
    await page.getByText("本地身份在白名单内").first().waitFor({ timeout: 30000 });
    const zkOrder = await commit(page, token3, "0.05", "100", true);
    await advance(Math.max(1, d3.token.privacy.commitEnd - (await now()) + 5));
    await page.goto(WEB + "/#/token/" + token3);
    await page.getByRole("button", { name: "揭晓并购买" }).first().waitFor({ timeout: 30000 });
    const startedProving = Date.now();
    await page.getByRole("button", { name: "揭晓并购买" }).first().click();
    await page.getByText("已核实揭晓成交").first().waitFor({ timeout: 240000 });
    const zkSeconds = Math.round((Date.now() - startedProving) / 1000);
    await page.locator("dialog[open]").getByRole("button", { name: "完成" }).click();
    const zkRevealed = (
      await logs(router, "SealedRevealed", deployBlock)
    ).filter((e) => e.args.token.toLowerCase() === token3);
    assert.equal(zkRevealed.length, 1);
    assert.equal(zkRevealed[0].args.commitId, zkOrder.commitId);
    assert(zkRevealed[0].args.tokensBought > ethers.parseEther("100"));
    assert.equal(
      await router.stealthBalances(token3, zkRevealed[0].args.stealthRecipient),
      zkRevealed[0].args.tokensBought,
    );
    log("zk order revealed with a browser proof", {
      seconds: zkSeconds,
      tokens: ethers.formatEther(zkRevealed[0].args.tokensBought),
    });

    // ---------- 5. recovery: offline read, duplicate confirm, two-tab lock ----------
    await page.goto(WEB + "/#/portfolio");
    await page.getByText("可用余额").first().waitFor();
    await context.setOffline(true);
    await refresh(page);
    await page.getByText("钱包和代币余额").or(page.getByText("无法读取")).first().waitFor({ timeout: 20000 }).catch(() => {});
    const offlineText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    await context.setOffline(false);
    await refresh(page);
    await page.waitForTimeout(1500);
    const backText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    log("offline portfolio", {
      offlineShowsProblem: /无法读取|读取失败|未确认|离线/.test(offlineText),
      recovered: /可用余额/.test(backText),
    });
    assert(/无法读取|读取失败|未确认|离线/.test(offlineText), "offline state is visible");
    assert(!offlineText.includes("暂无代币"), "offline is not shown as an empty portfolio");

    // A second tab starts locked and unlocking it gives that tab its own view.
    const second = await context.newPage();
    second.setDefaultTimeout(25000);
    await second.goto(WEB + "/#/portfolio");
    await connect(second);
    await openVault(second);
    await second.getByText("可用余额").first().waitFor({ timeout: 20000 });
    // Locking in one tab locks the other tab on this browser too.
    await second.getByRole("button", { name: /^锁定$/ }).first().click();
    await second.getByText("私密资产").first().waitFor();
    await page.getByText("私密资产").first().waitFor({ timeout: 15000 });
    assert.equal(await page.getByText("可用余额").count(), 0);
    // Unlock the first tab while the locked second tab keeps polling its idle
    // timer. A locked tab must stay silent, so 12 s of ticks (2+ intervals)
    // must not re-lock the page that was just unlocked.
    await openVault(page);
    await page.getByText("可用余额").first().waitFor();
    await page.waitForTimeout(12000);
    assert(
      (await page.getByText("可用余额").count()) > 0,
      "a locked idle tab must not re-lock another tab",
    );
    await second.close();
    // Closing a tab does not lock the remaining tab; an explicit lock does.
    await page.waitForTimeout(6000);
    assert((await page.getByText("可用余额").count()) > 0, "closing a tab kept the other unlocked");
    await page.getByRole("button", { name: /^锁定$/ }).first().click();
    await page.getByText("私密资产").first().waitFor();
    assert.equal(await page.getByText("可用余额").count(), 0);
    await openVault(page);
    await page.getByText("可用余额").first().waitFor();
    log("cross-tab lock broadcast, idle silence and unlock verified");

  } finally {
    console.log("page errors:", errors.length ? errors : "none");
    assert.deepEqual(errors, [], "page errors: " + errors.join(" | "));
    await context.close();
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
