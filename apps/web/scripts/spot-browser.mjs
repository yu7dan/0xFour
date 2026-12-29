import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// This isolated browser has no extensions or real keys. Its EIP-1193 bridge only
// accepts the requests used by this flow, bound to the test fork and sender.
export async function testBrowser({ rpc, account, token, localUrl }) {
  process.env.BSC_MARKET_RPC = localUrl;
  const cacheDir = await mkdtemp(join(tmpdir(), "cat-fork-vite-"));
  const server = await createServer({
    cacheDir,
    server: { host: "127.0.0.1", port: 0, open: false, watch: null },
    define: { "import.meta.env.VITE_PRIVY_APP_ID": JSON.stringify("fork-test") },
    resolve: {
      alias: { "@privy-io/react-auth": fileURLToPath(new URL("./privy-fork-fixture.mjs", import.meta.url)) },
    },
  });
  await server.listen();
  let browser;
  try {
    const url = "http://127.0.0.1:" + server.httpServer.address().port;
    const dir = process.env.CAT_FORK_VIDEO_DIR;
    const errors = [];
    let p;
    let sends = 0;
    const allowed = new Set([
      "eth_chainId",
      "eth_getBalance",
      "eth_call",
      "eth_getBlockByNumber",
      "eth_blockNumber",
      "eth_estimateGas",
      "eth_gasPrice",
      "eth_getTransactionReceipt",
      "eth_getTransactionByHash",
      "eth_sendTransaction",
    ]);
    async function start() {
      browser = await chromium.launchPersistentContext(join(cacheDir, "isolated-profile"), {
        headless: true,
        slowMo: dir ? 160 : 0,
        executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
        viewport: { width: 1366, height: 850 },
        recordVideo: dir ? { dir, size: { width: 1366, height: 850 } } : undefined,
      });
      p = browser.pages()[0] ?? (await browser.newPage());
      if (dir)
        await p.addInitScript(() =>
          window.addEventListener("DOMContentLoaded", () => {
            const label = document.createElement("span");
            label.textContent = "0xcat · 本地分叉 / 测试钱包";
            label.style.cssText =
              "position:fixed;bottom:3px;right:4px;font:12px sans-serif;padding:3px;color:white;background:#25105edb;z-index:99999;pointer-events:none";
            document.body.append(label);
          }),
        );
      p.on("pageerror", (e) => console.warn(e.message.slice(0, 120)));
      p.on("requestfailed", (r) => {
        if (r.failure()?.errorText !== "net::ERR_ABORTED")
          console.warn(new URL(r.url()).pathname.slice(0, 90));
      });
      p.on("pageerror", (e) => errors.push(e.name));
      p.setDefaultTimeout(60000);
      await p.exposeFunction("forkRpc", async ({ method, params }) => {
        if (["eth_accounts", "eth_requestAccounts"].includes(method)) return [account];
        assert(allowed.has(method));
        if (method === "eth_sendTransaction") {
          assert.equal(params[0].from, account);
          assert.equal(params[0].chainId, 56);
          sends++;
        }
        return rpc(method, params);
      });
      await p.addInitScript((account) => {
        window.forkAccount = account;
        const listeners = new Map();
        window.forkProvider = {
          request: window.forkRpc,
          on: (event, fn) => listeners.set(event, fn),
          removeListener: (event) => listeners.delete(event),
          notify: (event) => listeners.get(event)?.([]),
        };
      }, account);
    }
    await start();
    async function reopen() {
      await browser.close();
      await start();
      await p.goto(url + "/#/wallet");
      await login("email");
    }
    const click = (name) => p.getByRole("button", { name, exact: true }).click();
    async function login(method = "wallet") {
      const trigger = p.getByRole("button", { name: "登录", exact: true });
      await trigger.waitFor();
      assert.equal(await trigger.count(), 1);
      await trigger.click();
      const modal = p.getByRole("dialog", { name: "登录 0xcat" });
      await modal.getByRole("button", { name: method === "email" ? /^邮箱登录/ : /^钱包登录/ }).click();
      await modal.waitFor({ state: "hidden" });
      await p.locator(".cat-bar a[href='#/wallet']").waitFor();
      assert.equal(await p.evaluate(() => window.forkMethod), method);
    }
    const noOverflow = async () => assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
    await p.goto(url + "/#/bsc/" + token);
    await click("编辑快捷金额");
    await p.getByLabel("快捷金额 1").fill("0.002");
    await click("保存快捷金额");
    await click("0.002");
    assert.equal(await p.getByLabel("支付数量").inputValue(), "0.002");
    await login();
    await p.getByLabel("支付数量").fill("100");
    await p.getByRole("link", { name: "去充值 BNB" }).click();
    await noOverflow();
    await p.getByRole("link", { name: /返回 .* 交易/ }).click();
    assert.equal(await p.getByLabel("支付数量").inputValue(), "100");
    assert.equal(sends, 0);
    await click("0.002");
    await click("2%");
    await p.locator(".cat-bar a[href='#/wallet']").click();
    await p.getByRole("link", { name: /返回 .* 交易/ }).click();
    assert.equal(await p.getByLabel("支付数量").inputValue(), "0.002");
    assert.equal(
      await p.getByRole("button", { name: "2%", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    const trade = async (side) => {
      const button = p.locator(".cat-order button.cat-cta").filter({ hasText: side });
      await button.click();
      assert.equal(await p.locator("dialog[open]").count(), 0);
    };
    await p.locator(".cat-order button.cat-cta").filter({ hasText: "买入" }).waitFor();
    await noOverflow();
    await p.evaluate(() => window.forkProvider.notify("accountsChanged"));
    await p.locator(".cat-order").waitFor({ state: "hidden" });
    assert.equal(sends, 0);
    await p.reload();
    await login("email");
    await click("0.002");
    await trade("买入");
    await p.locator(".cat-receipt").waitFor();
    assert.equal(sends, 1);
    await p.locator(".cat-bar a[href='#/wallet']").click();
    await p.getByText("确认中", { exact: true }).waitFor();
    assert.equal(
      await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("0xcat.history.")).length),
      0,
    );
    await click("记住记录");
    if (dir) await p.screenshot({ path: join(dir, "consent.png"), fullPage: true });
    await click("开启本机保存");
    await p.getByText("交易记录已在本机保存").waitFor();
    await reopen();
    await p.getByText("确认中", { exact: true }).waitFor();
    assert.equal(sends, 1);
    await rpc("anvil_mine", ["0x3"]);
    await p.getByText("已确认", { exact: true }).waitFor();
    await reopen();
    await p.getByText("已确认", { exact: true }).waitFor();
    assert.equal(sends, 1);
    const position = p.locator(".cat-position");
    await position.getByText("持仓成本").waitFor();
    await position.getByText("浮动盈亏").waitFor();
    await p
      .locator(".cat-holding")
      .filter({ hasText: "持仓成本" })
      .getByText(/≈ .+ BNB/)
      .waitFor();
    assert.match(await position.innerText(), /0\.00/);
    if (dir) await p.screenshot({ path: join(dir, "holdings.png"), fullPage: true });
    await p.setViewportSize({ width: 375, height: 812 });
    await noOverflow();
    if (dir) await p.screenshot({ path: join(dir, "mobile.png"), fullPage: true });
    await p.getByRole("link", { name: "卖出", exact: true }).click();
    assert.equal(
      await p.getByRole("button", { name: "卖出", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await click("1,000");
    await p.getByText("预计费用已达到卖出所得，请调整数量。").waitFor();
    assert.equal(sends, 1);
    await click("100%");
    await noOverflow();
    await trade("卖出");
    // Leave immediately, while the approval and swap are in flight.
    await p.locator(".cat-bar a[href='#/wallet']").click();
    const sale = p.locator(".cat-asset-row").filter({ hasText: "卖出 ·" });
    await sale.getByText("确认中", { exact: true }).waitFor();
    assert.equal(sends, 3);
    await rpc("anvil_mine", ["0x3"]);
    await sale.getByText("已确认", { exact: true }).waitFor();
    await position.getByText("已实现盈亏").waitFor();
    assert.match(await position.innerText(), /−/);
    if (dir) await p.screenshot({ path: join(dir, "closed.png"), fullPage: true });
    await noOverflow();
    // Multi-wallet controls must never pick an external login address, move
    // balances, or silently change the spending account on hide / restore.
    const wallets = p.locator(".cat-members section");
    assert.equal(await wallets.count(), 1);
    await click("创建钱包");
    const second = wallets.nth(1);
    await second.getByText("重命名").click();
    await second.getByLabel("本机名称").fill("备用钱包");
    await second.getByText("保存", { exact: true }).click();
    await second.getByText("用于交易").click();
    await second.getByText("当前钱包").waitFor();
    assert.match(await p.locator(".cat-address code").innerText(), /0002$/);
    assert.equal(await sale.count(), 0);
    assert.equal(await position.count(), 0);
    await p.getByText("交易记录仅在本标签页保存").waitFor();
    await noOverflow();
    await second.getByText("隐藏", { exact: true }).click();
    await p.getByText("选择交易钱包", { exact: true }).waitFor();
    await click("查看已隐藏钱包");
    await second.getByText("恢复显示").click();
    await second.getByText("备用钱包", { exact: true }).waitFor();
    assert.equal(await p.locator(".cat-address code").count(), 0);
    await wallets.first().getByText("用于交易").click();
    await sale.getByText("已确认", { exact: true }).waitFor();
    assert.equal((await p.locator(".cat-address code").innerText()).toLowerCase(), account.toLowerCase());
    assert.equal(sends, 3);
    await noOverflow();
    // Export is always explicit and scoped to the requested wallet, even
    // when another account is currently selected for trading.
    await second.getByText("导出私钥").click();
    await second.getByText("仅备份「备用钱包」").waitFor();
    await second.getByText("取消", { exact: true }).click();
    assert.deepEqual(await p.evaluate(() => window.forkExports ?? []), []);
    await second.getByText("导出私钥").click();
    await noOverflow();
    await second.getByText("打开 Privy 导出").click();
    assert.deepEqual(await p.evaluate(() => window.forkExports), [
      "0x0000000000000000000000000000000000000002",
    ]);
    assert.equal((await p.locator(".cat-address code").innerText()).toLowerCase(), account.toLowerCase());
    assert.equal(sends, 3);
    await click("隐私提现");
    await p.getByPlaceholder("0x… · BSC 个人钱包").waitFor();
    await noOverflow();
    await click("取消");
    await p.locator(".cat-bar a[href='#/issue']").click();
    await p.getByPlaceholder("完整名称").fill("0xcat fork check");
    await p.getByPlaceholder("交易代码").fill("CAT");
    await p.locator(".cat-bar a[href='#/wallet']").click();
    await p.getByRole("link", { name: "返回发币" }).click();
    assert.equal(await p.getByPlaceholder("完整名称").inputValue(), "0xcat fork check");
    assert.equal(await p.getByPlaceholder("交易代码").inputValue(), "CAT");
    await noOverflow();
    assert.equal(sends, 3);
    await reopen();
    await p.locator(".cat-position").getByText("已实现盈亏").waitFor();
    await click("清除记录");
    await click("取消");
    assert.equal(await p.locator(".cat-position").count(), 1);
    await click("清除记录");
    if (dir) await p.screenshot({ path: join(dir, "remove.png"), fullPage: true });
    await click("确认清除");
    await p.getByText("暂无记录", { exact: true }).waitFor();
    await reopen();
    await p.getByText("暂无记录", { exact: true }).waitFor();
    if (dir) await p.screenshot({ path: join(dir, "cleared.png"), fullPage: true });
    assert.equal(await p.locator(".cat-position").count(), 0);
    assert.equal(
      await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("0xcat.history.")).length),
      0,
    );
    assert.equal(sends, 3);
    // An imported held token with zero local trade history must still offer a direct Sell link.
    await p.goto(url + "/#/bsc/" + token);
    await click("0.002");
    await trade("买入");
    await p.locator(".cat-receipt").waitFor();
    await rpc("anvil_mine", ["0x3"]);
    await p.locator(".cat-bar a[href='#/wallet']").click();
    await p.getByText("已确认", { exact: true }).waitFor();
    await click("清除记录");
    await click("确认清除");
    await p.getByText("暂无记录", { exact: true }).waitFor();
    await click("添加代币");
    await p.getByPlaceholder("0x…").fill(token);
    await p.locator(".cat-fund-form").getByRole("button", { name: "添加代币", exact: true }).click();
    const importedSell = p.locator(".cat-holding").getByRole("link", { name: "卖出", exact: true });
    await importedSell.waitFor();
    await importedSell.click();
    assert.equal(
      await p.getByRole("button", { name: "卖出", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await noOverflow();
    assert.equal(sends, 4);
    assert.deepEqual(errors, []);
    console.log(
      "Local fork UI PASS: presets, funding return, wallet switch, buy, pending & confirmed restart, opt-in history, scoped removal, imported-token sell link, asset sale, approval, multi-wallet hide/restore, per-wallet export handoff, withdrawal, issuance draft",
    );
  } finally {
    await browser?.close();
    await server.close();
    await rm(cacheDir, { recursive: true });
  }
}
