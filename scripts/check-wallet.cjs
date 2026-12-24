const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  checkedAccount,
  walletRejected,
  guardedWallet,
  connectAccount,
  networkNumber,
  selectedAccount,
} = require("../web/src/lib/wallet.ts");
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

const second = "0x" + "22".repeat(20);
test("connection checks the live selection and ignores dismissed prompts", async () => {
  for (const value of [
    null,
    ["0x"],
    [account.replaceAll("1", "0")],
    { 0: account },
  ])
    assert.equal(selectedAccount(value), "");
  for (const value of ["0", "0x0", "97", "0x20000000000000", null])
    assert.throws(() => networkNumber(value));
  let active = true,
    selected = account;
  const methods = [];
  const p = {
    async request({ method }) {
      methods.push(method);
      if (method === "eth_requestAccounts") return [account];
      if (method === "eth_accounts") return [selected];
      if (method === "eth_chainId") return "0x61";
      throw Error(method);
    },
  };
  assert.deepEqual(await connectAccount(p, () => active), {
    account,
    network: 97,
  });
  selected = second;
  await assert.rejects(
    connectAccount(p, () => active),
    /changed/,
  );
  methods.length = 0;
  const late = connectAccount(p, () => active);
  active = false;
  await assert.rejects(late, /changed/);
  assert.deepEqual(methods, ["eth_requestAccounts"]);
});
const send = {
  method: "eth_sendTransaction",
  params: [{ from: account, chainId: "0x61" }],
};
const sign = { method: "personal_sign", params: ["0x00", account] };
test("signers cannot silently reconnect, switch networks or authorize another account", async () => {
  const p = injected("0x61");
  const w = guardedWallet(p, 97, account, () => true);
  for (const request of [
    { method: "eth_requestAccounts" },
    { method: "wallet_switchEthereumChain" },
    { ...send, params: [{ from: second }] },
    { ...send, params: [{ from: account, chainId: "0x1" }] },
    { ...sign, params: ["0x00", second] },
    { method: "eth_signTypedData_v4", params: [second, "{}"] },
  ]) {
    await assert.rejects(w.request(request), /changed/);
  }
  assert.deepEqual(p.methods, []);
  for (const other of [injected("0x61", null, second), injected("0x1")]) {
    await assert.rejects(
      guardedWallet(other, 97, account, () => true).request(send),
      /changed/,
    );
    assert(!other.methods.includes(send.method));
  }
});
test("disconnect during verification blocks approval, late signatures are discarded but a sent hash survives", async () => {
  let active = true,
    stopAt = "eth_accounts";
  const hash = "0x" + "ac".repeat(32),
    methods = [];
  const w = guardedWallet(
    {
      async request({ method }) {
        methods.push(method);
        if (method === stopAt) active = false;
        if (method === "eth_accounts") return [account];
        if (method === "eth_chainId") return "0x61";
        return method === send.method ? hash : "signature";
      },
    },
    97,
    account,
    () => active,
  );
  await assert.rejects(w.request(send), /changed/);
  assert.deepEqual(methods, ["eth_accounts"]);
  active = true;
  stopAt = "";
  assert.equal(await w.request(sign), "signature");
  stopAt = sign.method;
  await assert.rejects(w.request(sign), /changed/);
  active = true;
  stopAt = send.method;
  assert.equal(await w.request(send), hash);
  await assert.rejects(w.request(send), /changed/);
  assert.equal(methods.filter((m) => m === send.method).length, 1);
});

test("adding the local fork network only accepts the loopback RPC and rechecks", async () => {
  const { addLocalFork } = require("../web/src/lib/wallet.ts");
  const calls = [];
  let chain = "0x1";
  const provider = {
    async request({ method, params }) {
      calls.push(method);
      if (method === "wallet_addEthereumChain") {
        assert.equal(params[0].chainId, "0x7a69");
        assert.equal(params[0].nativeCurrency.decimals, 18);
        chain = "0x7a69";
        return null;
      }
      if (method === "eth_chainId") return chain;
      if (method === "eth_accounts") return [account];
      throw Error("unexpected " + method);
    },
  };
  assert.equal(
    await addLocalFork(provider, "http://127.0.0.1:18545", account),
    account,
  );
  assert.deepEqual(calls, [
    "wallet_addEthereumChain",
    "eth_chainId",
    "eth_accounts",
    "eth_chainId",
  ]);
  for (const bad of [
    "https://rpc.example.org",
    "http://10.0.0.5:8545",
    "http://127.0.0.1",
    "ws://127.0.0.1:8545",
  ])
    await assert.rejects(
      addLocalFork(
        { request: async () => null },
        bad,
        account,
      ),
      /Invalid local fork/,
    );
  // A wallet that refuses to add, or lands on another chain, fails closed.
  await assert.rejects(
    addLocalFork(
      {
        request: async ({ method }) => {
          if (method === "wallet_addEthereumChain") return null;
          if (method === "eth_chainId") return "0x1";
          return [account];
        },
      },
      "http://127.0.0.1:18545",
      account,
    ),
    /mismatch/i,
  );
});
