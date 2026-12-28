import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";

// This isolated browser has no extensions or real keys. Its EIP-1193 bridge only
// accepts the requests used by this flow, bound to the test fork and sender.
export async function testBrowser({ rpc, account, token, localUrl }) {
  process.env.BSC_MARKET_RPC = localUrl;
  const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
  let browser;
  try {
    const url = "http://127.0.0.1:" + server.httpServer.address().port;
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
    });
    const p = await browser.newPage({ viewport: { width: 1366, height: 850 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.name));
    p.setDefaultTimeout(60000);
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
      "eth_sendTransaction",
    ]);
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
    await p.addInitScript(() => {
      const listeners = new Map();
      window.ethereum = {
        request: window.forkRpc,
        on: (event, fn) => listeners.set(event, fn),
        removeListener: (event) => listeners.delete(event),
        notify: (event) => listeners.get(event)?.([]),
      };
    });
    const click = (name) => p.getByRole("button", { name, exact: true }).click();
    async function login() {
      const trigger = p.getByRole("button", { name: "登录", exact: true });
      await trigger.waitFor();
      assert.equal(await trigger.count(), 1);
      await trigger.click();
      const modal = p.getByRole("dialog", { name: "登录 0xcat" });
      await modal.getByRole("button", { name: /^连接钱包/ }).click();
      await modal.waitFor({ state: "hidden" });
    }
    const noOverflow = async () => assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
    const confirmed = async (action) => {
      await p
        .locator(".cat-receipt")
        .filter({ hasText: action + " · 确认中" })
        .waitFor();
      await rpc("anvil_mine", ["0x3"]);
      await p
        .locator(".cat-receipt")
        .filter({ hasText: action + " · 已确认" })
        .waitFor();
    };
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
    await click("核对买单");
    await p.locator(".cat-review").waitFor();
    await noOverflow();
    await p.evaluate(() => window.ethereum.notify("accountsChanged"));
    await p.locator(".cat-review").waitFor({ state: "hidden" });
    assert.equal(sends, 0);
    await login();
    await click("核对买单");
    await click("确认并在钱包签名");
    await p.locator(".cat-receipt").waitFor();
    assert.equal(sends, 1);
    await p.locator(".cat-bar a[href='#/wallet']").click();
    await p.getByText("确认中", { exact: true }).waitFor();
    await rpc("anvil_mine", ["0x3"]);
    await p.getByText("已确认", { exact: true }).waitFor();
    await p.reload();
    await login();
    await p.getByText("已确认", { exact: true }).waitFor();
    await p.setViewportSize({ width: 375, height: 812 });
    await noOverflow();
    await p.getByRole("link", { name: "卖出", exact: true }).click();
    assert.equal(
      await p.getByRole("button", { name: "卖出", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await click("10,000");
    await click("核对卖单");
    await p.locator(".cat-review").waitFor();
    await noOverflow();
    await click("确认授权");
    await confirmed("授权");
    assert.equal(sends, 2);
    await click("核对卖单");
    await p.locator(".cat-review").waitFor();
    await noOverflow();
    await click("确认并在钱包签名");
    await confirmed("卖出");
    assert.equal(sends, 3);
    await p.getByRole("link", { name: "查看余额与提现" }).click();
    await click("隐私转出");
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
    assert.deepEqual(errors, []);
    console.log(
      "Local fork UI PASS: presets, funding return, wallet switch, buy, reload, asset sale, approval, withdrawal, issuance draft",
    );
  } finally {
    await browser?.close();
    await server.close();
  }
}
