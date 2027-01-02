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
    const inflight = new Map();
    const failures = new Set();
    const receipts = new Map();
    const recovery = process.argv.includes("--recovery");
    let listing;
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
      if (recovery) {
        // Hold display-only data fixed during fault injection. Reloading history
        // on every route change competes with Anvil mining for archival RPC.
        // Signed prices, balances, allowance and all trades still use the fork.
        await p.route("**/api/spot/token/*", async (route) => {
          if (!listing) {
            const res = await route.fetch();
            if (!res.ok()) return route.fulfill({ response: res });
            const detail = await res.json();
            assert.equal(detail.listing.address.toLowerCase(), token.toLowerCase());
            assert.equal(detail.venue, "Classic");
            listing = detail;
          }
          await route.fulfill({ json: listing });
        });
      }
      await p.exposeFunction("forkRpc", async ({ method, params }) => {
        if (["eth_accounts", "eth_requestAccounts"].includes(method)) return [account];
        assert(allowed.has(method));
        if (method === "eth_getTransactionReceipt" && receipts.has(params[0])) return receipts.get(params[0]);
        if (method === "eth_sendTransaction") {
          assert.equal(params[0].from, account);
          assert.equal(params[0].chainId, 56);
          sends++;
        }
        const request = Symbol();
        inflight.set(request, method);
        try {
          return await rpc(method, params);
        } catch (error) {
          failures.add(method);
          throw error;
        } finally {
          inflight.delete(request);
        }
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
    const walletTab = (name) => p.getByRole("tab", { name, exact: true }).click();
    async function login(method = "wallet") {
      const trigger = p.getByRole("button", { name: await p.locator(".terminal-sheet[open]").count() ? "登录后交易" : "登录", exact: true });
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
    if (recovery) {
      await rpc("anvil_setBalance", [account, "0x0"]);
      await p.setViewportSize({ width: 375, height: 812 });
    }
    await p.goto(url + "/#/bsc/" + token + (recovery ? "/buy" : ""));
    await click("编辑快捷金额");
    await p.getByLabel("快捷金额 1").fill("0.002");
    await click("保存快捷金额");
    await click("0.002");
    assert.equal(await p.getByLabel("支付数量").inputValue(), "0.002");
    await login();
    await p.locator(".cat-order").waitFor();
    assert.notEqual(await p.getByLabel("支付数量").inputValue(), "0.002", "guest draft leaked into a wallet");
    await click("0.002");
    if (recovery) {
      await p.getByRole("link", { name: "去充值 BNB" }).click();
      await p.getByText(/这个内置钱包还没有 BNB/).waitFor();
      await click("普通收款");
      await p.getByAltText("本钱包的 BSC 收款地址二维码").waitFor();
      await noOverflow();
      await p.getByRole("dialog", { name: "普通收款" }).getByRole("button", { name: "关闭" }).click();
      await click("隐私充值");
      await click("签名并获取报价");
      await p.getByText(/装有 BSC 钱包/).waitFor();
      await click("取消");
      await rpc("anvil_setBalance", [account, "0x4563918244f40000"]);
      await click("刷新资产");
      await p.locator(".cat-first-funds").waitFor({ state: "hidden" });
      await p.getByRole("link", { name: /返回 .* 交易/ }).click();
      assert.equal(await p.getByLabel("支付数量").inputValue(), "0.002");
      assert.equal(sends, 0);
      console.log("Zero-balance login, funding paths and return PASS");
    }
    await p.getByLabel("支付数量").fill("100");
    await p.getByRole("link", { name: "去充值 BNB" }).click();
    await noOverflow();
    await p.getByRole("link", { name: /返回 .* 交易/ }).click();
    assert.equal(await p.getByLabel("支付数量").inputValue(), "100");
    assert.equal(sends, 0);
    await click("0.002");
    await click("2%");
    await p.locator(".cat-order > .cat-line:first-child a[href='#/wallet']").click();
    if (recovery) {
      await p.evaluate(() => {
        const original = window.forkProvider.request;
        window.forkProvider.request = (request) => {
          if (request.method !== "eth_getBlockByNumber") return original(request);
          window.forkProvider.request = original;
          return new Promise((_, reject) => {
            window.rejectOldRead = () => reject(Error("late fork read"));
          });
        };
      });
    }
    await p.getByRole("link", { name: /返回 .* 交易/ }).click();
    assert.equal(await p.getByLabel("支付数量").inputValue(), "0.002");
    assert.equal(
      await p.getByRole("button", { name: "2%", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    const trade = async (side) => {
      const button = p.locator(".cat-order button.cat-cta").filter({ hasText: side });
      await button.click();
      assert.equal(await p.locator("dialog[open]:not(.terminal-sheet)").count(), 0);
    };
    if (recovery) {
      await p.getByText(/钱包节点响应较慢/).waitFor();
      assert.equal(sends, 0);
      await click("重新报价");
    }
    try {
      await p.locator(".cat-order button.cat-cta").filter({ hasText: "买入" }).waitFor();
    } catch (error) {
      const panel = await p.locator(".cat-order").allTextContents();
      console.warn("Buy preflight", {
        panel: panel.join(" ").slice(0, 360),
        pending: [...inflight.values()],
        failed: [...failures],
        sends,
      });
      throw error;
    }
    if (recovery) {
      await p.evaluate(async () => {
        window.rejectOldRead();
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      });
      assert(await p.locator(".cat-order button.cat-cta").filter({ hasText: "买入" }).isEnabled());
      console.log("Slow quote retry and ignored stale response PASS");
    }
    await noOverflow();
    await p.evaluate(() => window.forkProvider.notify("accountsChanged"));
    await p.locator(".cat-order").waitFor({ state: "hidden" });
    assert.equal(sends, 0);
    await p.reload();
    await login("email");
    if (recovery) await p.locator(".terminal-actions").getByRole("button", { name: "买入" }).click();
    await click("0.002");
    await trade("买入");
    await p.locator(".cat-receipt").waitFor();
    assert.equal(sends, 1);
    await p.locator(".cat-order > .cat-line:first-child a[href='#/wallet']").click();
    await walletTab("活动");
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
    await p.getByRole("button", { name: /笔交易需关注/ }).click();
    await p.getByText("确认中", { exact: true }).waitFor();
    assert.equal(sends, 1);
    await p.locator(".cat-recovery summary").click();
    await click("我已核对，转入待核对");
    await p.locator(".cat-asset-row").getByText("待核对", { exact: true }).waitFor();
    await noOverflow();
    await click("恢复查询原交易");
    await p.getByText("确认中", { exact: true }).waitFor();
    assert.equal(sends, 1, "resuming a receipt cannot send a new trade");
    await rpc("anvil_mine", ["0x3"]);
    await click("全部");
    await p.getByText("已确认", { exact: true }).waitFor();
    await reopen();
    await walletTab("活动");
    await p.getByText("已确认", { exact: true }).waitFor();
    assert.equal(sends, 1);
    await walletTab("持仓");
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
      await p.locator(".cat-quote").getByRole("button", { name: "卖出", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await click("1,000");
    await p.getByText("预计费用已达到卖出所得，请调整数量。").waitFor();
    assert.equal(sends, 1);
    await click("100%");
    await noOverflow();
    await trade("卖出");
    // Leave immediately, while the approval and swap are in flight.
    await p.locator(".cat-order > .cat-line:first-child a[href='#/wallet']").click();
    await walletTab("活动");
    const sale = p.locator(".cat-asset-row").filter({ hasText: "卖出 ·" });
    try {
      await sale.getByText("确认中", { exact: true }).waitFor();
    } catch (error) {
      console.warn("Sale recovery", {
        activity: await p.locator(".cat-activity-item").allTextContents(),
        warning: await p.locator("[role=alert]:visible").allTextContents(),
        pending: [...inflight.values()],
        failed: [...failures],
        sends,
      });
      throw error;
    }
    assert.equal(sends, 3);
    await rpc("anvil_mine", ["0x3"]);
    await sale.getByText("已确认", { exact: true }).waitFor();
    await walletTab("持仓");
    await position.getByText("已实现盈亏").waitFor();
    assert.match(await position.innerText(), /−/);
    if (dir) await p.screenshot({ path: join(dir, "closed.png"), fullPage: true });
    await noOverflow();
    // Multi-wallet controls must never pick an external login address, move
    // balances, or silently change the spending account on hide / restore.
    await click("管理钱包");
    const wallets = p.locator(".cat-members section");
    assert.equal(await wallets.count(), 1);
    await click("创建钱包");
    const second = wallets.nth(1);
    await second.locator("summary").click();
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
    await second.locator("summary").click();
    await second.getByText("恢复显示").click();
    await second.getByText("备用钱包", { exact: true }).waitFor();
    assert.equal(await p.locator(".cat-address code").count(), 0);
    await wallets.first().getByText("用于交易").click();
    await wallets.first().getByText("当前钱包", { exact: true }).waitFor();
    await click("关闭钱包管理");
    await walletTab("活动");
    await sale.getByText("已确认", { exact: true }).waitFor();
    assert.equal((await p.locator(".cat-address code").innerText()).toLowerCase(), account.toLowerCase());
    assert.equal(sends, 3);
    await noOverflow();
    // Export is always explicit and scoped to the requested wallet, even
    // when another account is currently selected for trading.
    await click("管理钱包");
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
    // Self-linkage guard: ordinary BNB transfer to a sibling embedded wallet must warn and offer Hinkal Private Send.
    const payment = p.locator(".cat-fund-form");
    const nextTransfer = payment.getByRole("button", { name: "核对转账", exact: true });
    await click("转出 BNB");
    await payment.getByPlaceholder("0.00").fill("0.001");
    await payment.getByPlaceholder("0x…").fill("0x5c952063c7fc8610ffdb798152d69f0b9550762b");
    await payment.getByText("目标地址是已知协议合约").waitFor();
    assert(await nextTransfer.isDisabled());
    await p.locator(".cat-fund-form").getByPlaceholder("0x…").fill("0x0000000000000000000000000000000000000002");
    await p.getByText(/同账户钱包直转风险（备用钱包）/).waitFor();
    assert(await nextTransfer.isDisabled());
    await payment.getByRole("checkbox").check();
    assert(await nextTransfer.isEnabled());
    await payment.getByPlaceholder("0x…").fill(account);
    assert(await nextTransfer.isDisabled());
    await payment.getByPlaceholder("0x…").fill("0x0000000000000000000000000000000000000002");
    assert(await nextTransfer.isDisabled());
    await p.getByRole("button", { name: /改用 Hinkal 隐私提现/ }).click();
    const withdrawInput = p.getByPlaceholder("0x… · BSC 个人钱包");
    await withdrawInput.waitFor();
    assert.equal(await withdrawInput.inputValue(), "0x0000000000000000000000000000000000000002");
    await noOverflow();
    await click("取消");
    assert.equal(sends, 3);
    console.log("Sibling-wallet self-linkage guard and Hinkal redirect PASS");
    await click("发行代币");
    await p.getByPlaceholder("完整名称").fill("Wallet A only");
    // Top-bar quick wallet switcher lets users switch embedded wallets without leaving the current page.
    await p.getByRole("button", { name: "切换交易钱包", exact: true }).click();
    await p.getByRole("menuitemradio", { name: /备用钱包/ }).click();
    await p.locator(".cat-bar a[href='#/wallet']").filter({ hasText: /0002/ }).waitFor();
    const creators = p.getByRole("group", { name: "选择发行钱包" });
    await creators.getByRole("button", { name: /钱包 1/, pressed: true }).waitFor();
    assert.equal(await p.getByPlaceholder("完整名称").inputValue(), "Wallet A only");
    await creators.getByRole("button", { name: /备用钱包/ }).click();
    assert.equal(await p.getByPlaceholder("完整名称").inputValue(), "");
    await p.getByPlaceholder("完整名称").fill("Wallet B only");
    await p.getByRole("button", { name: "切换交易钱包", exact: true }).click();
    await p.getByRole("menuitemradio", { name: /钱包 1/ }).click();
    await p
      .locator(".cat-bar a[href='#/wallet']")
      .filter({ hasText: account.slice(0, 6) })
      .waitFor();
    await creators.getByRole("button", { name: /备用钱包/, pressed: true }).waitFor();
    assert.equal(await p.getByPlaceholder("完整名称").inputValue(), "Wallet B only");
    await creators.getByRole("button", { name: /钱包 1/ }).click();
    assert.equal(await p.getByPlaceholder("完整名称").inputValue(), "Wallet A only");
    await noOverflow();
    assert.equal(sends, 3);
    console.log("Top-bar quick wallet switcher PASS");
    await p.getByPlaceholder("完整名称").fill("0xcat fork check");
    await p.getByPlaceholder("交易代码").fill("CAT");
    if (recovery) {
      await click("创作者激励 · OpenFour");
      await click("暂存草稿");
      await p.reload();
      await login("email");
      await click("恢复草稿");
      assert.equal(
        await p.getByRole("button", { name: "创作者激励 · OpenFour", exact: true }).getAttribute("aria-pressed"),
        "true",
      );
      await click("删除暂存");
      await p.getByText(/已删除暂存副本/).waitFor();
      console.log("Wallet-scoped issuance draft restore and deletion PASS");
    }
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
    await walletTab("活动");
    await p.getByText("暂无记录", { exact: true }).waitFor();
    await reopen();
    await walletTab("活动");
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
    await walletTab("活动");
    await p.getByText("已确认", { exact: true }).waitFor();
    await click("清除记录");
    await click("确认清除");
    await p.getByText("暂无记录", { exact: true }).waitFor();
    await walletTab("持仓");
    await click("添加代币");
    await p.getByPlaceholder("0x…").fill(token);
    await p.locator(".cat-fund-form").getByRole("button", { name: "添加代币", exact: true }).click();
    const importedSell = p.locator(".cat-holding").getByRole("link", { name: "卖出", exact: true });
    await importedSell.waitFor();
    await importedSell.click();
    assert.equal(
      await p.locator(".cat-quote").getByRole("button", { name: "卖出", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await noOverflow();
    assert.equal(sends, 4);
    if (recovery) {
      const { testRecovery } = await import("./spot-recovery.mjs");
      await testRecovery({
        p,
        account,
        token,
        rpc,
        click,
        login,
        trade,
        noOverflow,
        sends: () => sends,
        receipts,
      });
    }
    await p.addInitScript(() => { window.forkManyWallets = true; });
    await p.goto(url + "/#/wallet");
    await p.reload();
    await login("email");
    const members = p.locator("dialog.cat-members");
    for (const width of [1440, 320, 390, 430]) {
      await p.setViewportSize({ width, height: 812 });
      if (width < 820) await click("管理钱包");
      await members.locator("section").nth(19).waitFor();
      assert.equal(await members.locator("section").count(), 20);
      assert(await members.evaluate((el) => el.scrollHeight > el.clientHeight && el.clientHeight <= innerHeight));
      await members.locator("section").last().locator("summary").click();
      await noOverflow();
      assert(await members.evaluate((el) => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth));
      if (width < 820) await click("关闭钱包管理");
    }
    console.log("20-wallet scrolling and responsive management PASS");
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
