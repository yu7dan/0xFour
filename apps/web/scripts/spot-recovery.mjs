import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics, parseEther, toHex, zeroAddress } from "viem";
import { classicEvents, core, manager, openEvents, wbnb } from "../src/lib/bsc.ts";
import { creatorPreset, creatorTags } from "../src/lib/openIssue.ts";
import { historyKey } from "../src/lib/history.ts";
import { historyKey as privateKeyForHistory } from "../src/lib/privateHistory.ts";

// Only the disposable browser profile and the loopback Anvil wallet are used here.
export async function testRecovery({
  p,
  account,
  token,
  rpc,
  click,
  login,
  trade,
  noOverflow,
  sends,
  receipts,
}) {
  assert.match(await rpc("web3_clientVersion"), /^anvil/i);
  assert.equal(new URL(p.url()).hostname, "127.0.0.1");
  await p.setViewportSize({ width: 375, height: 812 });
  const walletTab = (name) => p.getByRole("tab", { name, exact: true }).click();
  await click("100%");
  // Let the approval mine on the fork, but interrupt this tab before it can see that receipt.
  await p.evaluate(() => {
    const request = window.forkProvider.request;
    window.forkProvider.request = (r) =>
      r.method === "eth_getTransactionReceipt" ? Promise.resolve(null) : request(r);
  });
  await trade("卖出");
  await p.locator(".cat-receipt").filter({ hasText: "授权" }).waitFor();
  await p.reload();
  await p.locator(".terminal-sheet[open]").waitFor();
  await login("email");
  await click("关闭交易");
  await p.locator(".cat-bar a[href='#/wallet']").click();
  await walletTab("授权");
  await rpc("anvil_mine", ["0x3"]);
  await p.getByText(/目前只查到授权/).waitFor();
  await click("核对剩余额度");
  await p.getByText(/Classic · 剩余授权 [1-9]/).waitFor();
  await noOverflow();
  console.log("Interrupted approval persisted and remaining allowance verified");
  assert.equal(sends(), 5, "reload must never resume the sale");
  // Fail-closed on-chain allowance revocation (approve(manager, 0)) on the fork.
  await click("撤销授权（归零）");
  await p.getByText(/将 Classic 授权额度设为 0/).waitFor();
  await click("确认撤销授权");
  const revokeRow = p.locator(".cat-asset-row").filter({ hasText: "撤销授权 ·" });
  await revokeRow.getByText("确认中", { exact: true }).waitFor();
  await rpc("anvil_mine", ["0x3"]);
  await revokeRow.getByText("已确认", { exact: true }).waitFor();
  await click("核对剩余额度");
  await p.getByText(/Classic · 剩余授权 0 枚/).waitFor();
  assert.equal(sends(), 6, "revoke should broadcast exactly one approve(spender, 0) tx");
  console.log("Fork on-chain allowance revoke and zero-allowance re-check PASS");
  await walletTab("持仓");
  await p.locator(".cat-holding").getByRole("link", { name: "卖出", exact: true }).click();
  await click("100%");
  await trade("卖出");
  await p.locator(".cat-receipt").filter({ hasText: "卖出" }).waitFor();
  await p.locator(".cat-order > .cat-line:first-child a[href='#/wallet']").click();
  await walletTab("活动");
  await rpc("anvil_mine", ["0x3"]);
  await p.locator(".cat-asset-row").filter({ hasText: "卖出 ·" }).getByText("已确认").waitFor();
  await p.locator(".cat-allowance").first().getByRole("button", { name: "核对剩余额度", exact: true }).click();
  await p.locator(".cat-allowance").first().getByText(/Classic · 剩余授权 0 枚/).waitFor();
  assert.equal(sends(), 8, "sale after revoke should re-approve exact amount and sell cleanly");
  console.log("Fork approval interruption, revoke, manual re-approve/sale and zero allowance PASS");

  // Simulate delayed creation receipts. No issuance API, signing or broadcasting is involved.
  const blockNumber = toHex(BigInt(await rpc("eth_blockNumber")) - 3n);
  const key = historyKey(account);
  for (const mode of ["Classic", "OpenFour", "missing"]) {
    const open = mode !== "Classic";
    const hash = toHex(mode === "Classic" ? 11 : mode === "OpenFour" ? 12 : 13, { size: 32 });
    const pending = {
      hash,
      action: "create",
      time: Date.now(),
      requestId: "7",
      token: "",
      status: "pending",
      ...(open && { source: "OpenFour" }),
    };
    receipts.set(hash, null);
    await p.evaluate(
      ({ key, pending }) => {
        localStorage.setItem(key, JSON.stringify({ rows: [pending], tokens: [] }));
        location.hash = "#/issue";
      },
      { key, pending },
    );
    await p.reload();
    await login("email");
    const preview = p.locator(".launch-page aside");
    await preview.getByText(/发行交易已广播/).waitFor();
    assert.equal(await preview.getByText("查看交易").getAttribute("href"), "https://bscscan.com/tx/" + hash);
    assert.equal(await p.locator(".launch-form:disabled").count(), 1);
    if (mode === "Classic") {
      await p.locator(".cat-bar a[href='#/wallet']").click();
      await p.getByRole("button", { name: /笔交易需关注/ }).click();
      await p.getByRole("tabpanel", { name: "活动" }).locator(".cat-recovery summary").click();
      await click("我已核对，转入待核对");
      await click("发行代币");
      await p.locator(".launch-form:enabled").waitFor();
      await p.locator(".cat-bar a[href='#/wallet']").click();
      await walletTab("活动");
      await click("恢复查询原交易");
      await click("发行代币");
      await preview.getByText(/发行交易已广播/).waitFor();
    }
    const event = (open ? openEvents : classicEvents)[0];
    const data = encodeAbiParameters(
      event.inputs.filter((i) => !i.indexed),
      open
        ? [
            7n,
            "Fork",
            "QA",
            parseEther("1000000000"),
            parseEther("800000000"),
            parseEther("17"),
            1n,
            wbnb,
            token,
            token,
            token,
            token,
            zeroAddress,
            zeroAddress,
            "",
            0n,
            creatorTags,
          ]
        : [account, token, 7n, "Fork", "QA", parseEther("1000000000"), 1n, 0n],
    );
    const topics = encodeEventTopics({
      abi: [event],
      args: open ? { creator: account, presetId: BigInt(creatorPreset), token } : {},
    });
    const to = open ? core : manager;
    receipts.set(hash, {
      transactionHash: hash,
      status: "0x1",
      from: account,
      to,
      blockNumber,
      logs: mode === "missing" ? [] : [{ address: to, data, topics }],
    });
    if (mode === "missing") {
      await preview.getByText(/未匹配到发行事件/).waitFor();
      await p.reload();
      await login("email");
      await preview.getByText(/未匹配到发行事件/).waitFor();
      await click("我已核对，返回编辑");
      await p.locator(".launch-form:enabled").waitFor();
    } else {
      const link = preview.getByText("进入交易页");
      await link.waitFor();
      assert.equal((await link.getAttribute("href")).toLowerCase(), "#/bsc/" + token.toLowerCase() + "/buy");
      await p.locator(".cat-bar a[href='#/wallet']").click();
      await walletTab("发行");
      const local = p.locator(".cat-launches .launch-local details");
      await local.locator("summary").click();
      assert.equal((await local.locator("code").innerText()).toLowerCase(), token.toLowerCase());
      const receipt = local.getByRole("link", { name: "核对发行回执" });
      assert.equal(await receipt.getAttribute("href"), "https://bscscan.com/tx/" + hash);
      await noOverflow();
    }
    assert.equal(sends(), 8);
    console.log("Fixture creation recovery PASS", mode);
  }

  const history = privateKeyForHistory(account);
  const order = {
    id: "aaaaaaaa-0000-4000-a000-000000000000",
    direction: "in",
    time: Date.now(),
    stage: "scheduled",
  };
  await p.evaluate(
    ({ key, history, order }) => {
      localStorage.removeItem(key);
      localStorage.setItem(history, JSON.stringify([order]));
      location.hash = "#/wallet";
    },
    { key, history, order },
  );
  await p.reload();
  await login("email");
  await p.getByText(/已安排出款，尚未到账/).waitFor();
  await p.getByText(/原外部付款钱包/).waitFor();
  assert.equal(await p.getByText(order.id).isVisible(), false);
  await click("验证并查询");
  await p.getByText(/装有 BSC 钱包/).waitFor();
  await noOverflow();
  assert.equal(sends(), 8);
  console.log("Fixture pending Hinkal payout and read-only recovery after restart PASS");
}
