const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checkedAccount, walletRejected } = require("../web/src/lib/wallet.ts");
const account = "0x" + "11".repeat(20);
function injected(chain, switchTo, selected = account) {
  const methods = [];
  return {
    methods,
    async request({ method, params }) {
      methods.push(method);
      if (method === "eth_accounts") return selected ? [selected] : [];
      if (method === "eth_chainId") return chain;
      if (method === "wallet_switchEthereumChain") {
        assert.deepEqual(params, [{ chainId: "0x7a69" }]);
        if (typeof switchTo === "object") throw switchTo;
        chain = switchTo;
        return null;
      }
      throw Error("Unexpected method");
    },
  };
}
test("correct network uses no switch or signing prompt", async () => {
  const p = injected("0x7a69");
  assert.equal(await checkedAccount(p, 31337, account), account);
  assert.deepEqual(p.methods, ["eth_chainId", "eth_accounts", "eth_chainId"]);
});
test("switch to expected network and recheck both account and network", async () => {
  assert.equal(
    await checkedAccount(injected("0x61", "0x7a69"), 31337, account),
    account,
  );
  await assert.rejects(
    checkedAccount(injected("0x61", "0x61"), 31337, account),
    /mismatch/,
  );
  for (const next of ["0x" + "22".repeat(20), null])
    await assert.rejects(
      checkedAccount(injected("0x61", "0x7a69", next), 31337, account),
      /changed/,
    );
});
test("unconfigured chains are never silently added", async () => {
  const p = injected("0x61", { code: 4902 });
  await assert.rejects(
    checkedAccount(p, 31337, account),
    /Network unavailable/,
  );
  assert.deepEqual(p.methods, ["eth_chainId", "wallet_switchEthereumChain"]);
});
test("wallet refusal stops requests and nested provider error codes are recognized", async () => {
  const p = injected("0x61", { code: 4001 });
  await assert.rejects(checkedAccount(p, 31337, account), walletRejected);
  assert.equal(p.methods.length, 2);
  for (const e of [
    { code: "ACTION_REJECTED" },
    { info: { error: { code: 4001 } } },
    { error: { code: "4001" } },
  ])
    assert(walletRejected(e));
  assert.equal(walletRejected({ code: 4902 }), false);
});
