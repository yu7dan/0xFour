// Offline tests only. No wallet extension, RPC, real keys or deployment required.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const backend = require("node:module").createRequire(
  require.resolve("../backend/package.json"),
);
backend("tsx/cjs");
const { ethers } = backend("ethers");
const {
  testnetKeys,
  configuration,
  budget,
  imageExt,
} = require("../backend/src/runtime.ts");
const {
  proofFiles,
  verifyProofFiles,
} = require("../backend/src/deployment.ts");
const { verifyMarket, explorerLink } = require("../web/src/lib/network.ts");
const { checkedAccount, addTestnet } = require("../web/src/lib/wallet.ts");
const {
  assertRegistration,
  publicRpc,
} = require("../protocol/scripts/lib/registration-guard.js");
const addr = (n) => ethers.getAddress("0x" + String(n).repeat(40));
const signer = addr(1);
const addresses = {
  core: addr(2),
  registry: addr(3),
  feeRouter: addr(4),
  tools: addr(5),
  router: addr(6),
};
const fork = { addresses, chainId: 97, deployer: signer };
const request = {
  chain: 97,
  name: "bsctestnet",
  rpcUrl: publicRpc,
  fork,
  signer,
  treasury: addr(7),
  expected: signer,
  apply: "97",
  source: { registry: addr(8) },
};
const env = {
  ZEROXFOUR_PROFILE: "testnet",
  ZEROXFOUR_WEB_ORIGIN: "https://market.example.org",
  PUBLIC_BASE_URL: "https://api.example.org",
};
const health = {
  ok: true,
  network: "bsc-testnet",
  chainId: 97,
  presetId: "900040001",
  rpcUrl: publicRpc,
  addresses,
  pcsRouter: "0xD99D1c33F9fC3444f8101754aBC46c52416550D1",
};
test("registration only on the matching developer fork with explicit operator", () => {
  assertRegistration(ethers, request);
  for (const patch of [
    { chain: 56 },
    { chain: 4663 },
    { chain: 31337 },
    { rpcUrl: "http://localhost" },
    { expected: addr(9) },
    { apply: undefined },
    { treasury: ethers.ZeroAddress },
    { fork: { ...fork, deployer: addr(9) } },
    { fork: { ...fork, chainId: 31337 } },
    { source: { registry: addresses.registry } },
    { source: { core: addresses.tools } },
  ]) {
    assert.throws(() => assertRegistration(ethers, { ...request, ...patch }));
  }
});
test("local registration cannot use the testnet endpoint or a testnet fork", () => {
  const local = {
    ...request,
    chain: 31337,
    name: "localhost",
    rpcUrl: "http://127.0.0.1:8545",
    fork: { ...fork, chainId: 31337 },
    expected: undefined,
    apply: undefined,
  };
  assertRegistration(ethers, local);
  assert.throws(() => assertRegistration(ethers, { ...local, fork }));
  assert.throws(() =>
    assertRegistration(ethers, { ...local, rpcUrl: publicRpc }),
  );
});
test("testnet needs HTTPS origins, dedicated settings and loopback binding", () => {
  const local = configuration({});
  assert.equal(local.chainId, 31337);
  const live = configuration(env);
  assert.equal(live.chainId, 97);
  assert.notEqual(live.manifest, local.manifest);
  for (const patch of [
    { HOST: "0.0.0.0" },
    { ZEROXFOUR_PROFILE: "mainnet" },
    { CORE_SIGNER_PRIVATE_KEY: "dummy" },
    { ZEROXFOUR_TESTNET_OWNER_KEY: "dummy" },
    { ZEROXFOUR_ACCESS_HASH: "dummy" },
    { PUBLIC_BASE_URL: undefined },
    { ZEROXFOUR_WEB_ORIGIN: "http://localhost:3000" },
    { PUBLIC_BASE_URL: "https://api.example.org/?token=example" },
  ])
    assert.throws(() => configuration({ ...env, ...patch }));
});
test("hosted signing keeps owner, treasury and deployment keys offline", () => {
  const a = ethers.Wallet.createRandom(),
    b = ethers.Wallet.createRandom();
  const keys = {
    ...env,
    ZEROXFOUR_TESTNET_SIGNER_KEY: a.privateKey,
    ZEROXFOUR_TESTNET_RELAYER_KEY: b.privateKey,
  };
  const m = { signerAddress: a.address, ownerAddress: addr(9) };
  testnetKeys(keys, m);
  assert.throws(() => testnetKeys({}, m));
  assert.throws(() => testnetKeys(keys, { ...m, signerAddress: b.address }));
  assert.throws(() =>
    testnetKeys({ ...keys, ZEROXFOUR_TESTNET_RELAYER_KEY: a.privateKey }, m),
  );
  for (const role of ["ownerAddress", "treasury", "deployer"]) {
    for (const account of [a, b])
      assert.throws(() => testnetKeys(keys, { ...m, [role]: account.address }));
  }
  const shared = { signerAddress: a.address };
  assert.throws(() => testnetKeys(keys, shared));
  const isolated = { ...keys, ZEROXFOUR_WEB_ORIGIN: "https://four.localhost.test:4443" };
  assert.throws(() => testnetKeys(isolated, shared));
  testnetKeys({ ...isolated, PUBLIC_BASE_URL: isolated.ZEROXFOUR_WEB_ORIGIN }, shared);
  assert.throws(() => testnetKeys({
    ...keys, ZEROXFOUR_WEB_ORIGIN: "https://four.test.example.org", PUBLIC_BASE_URL: undefined,
  }, shared));
});
test("mismatched proof files stop startup", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "four-fixture-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "eligibility_js"));
  fs.writeFileSync(path.join(dir, "eligibility_js/eligibility.wasm"), "a");
  fs.writeFileSync(path.join(dir, "eligibility_final.zkey"), "b");
  const { hashes } = proofFiles(dir);
  verifyProofFiles(dir, hashes);
  fs.writeFileSync(path.join(dir, "eligibility_final.zkey"), "c");
  assert.throws(() => verifyProofFiles(dir, hashes), /differ/);
});
test("global request ceiling resets on window boundary", () => {
  const accept = budget(2, 100);
  assert.deepEqual([100, 132, 199, 200].map(accept), [true, true, false, true]);
});
test("only supported raster headers are served as images", () => {
  assert.equal(imageExt(Buffer.from("<svg>unsupported</svg>")), null);
  assert.equal(
    imageExt(Buffer.from("89504e470d0a1a0a0000000000", "hex")),
    ".png",
  );
  assert.equal(imageExt(Buffer.from("RIFF0000WEBPVP8 ")), ".webp");
});
test("wrong market, unpinned contracts or wrong DEX stop client activation", () => {
  const verify = (m) =>
    verifyMarket(m, "testnet", addresses.core, addresses.router);
  verify(health);
  for (const patch of [
    { chainId: 31337 },
    { chainId: 56 },
    { network: "mainnet" },
    { presetId: "1" },
    { rpcUrl: "https://example.org" },
    { pcsRouter: addr(8) },
    { addresses: { ...addresses, router: addr(8) } },
  ])
    assert.throws(() => verify({ ...health, ...patch }));
  assert.throws(() => verifyMarket(health, "testnet"));
  assert.throws(() => verifyMarket(health, "local"));
});
test("explorer links are restricted to testnet addresses and hashes", () => {
  assert.equal(explorerLink(31337, signer), undefined);
  assert.equal(explorerLink(97, "https://example.org"), undefined);
  assert.ok(explorerLink(97, signer).includes("/address/"));
  assert.ok(explorerLink(97, ethers.ZeroHash).includes("/tx/"));
});
test("wallet approval to add 97 still requires a network and account recheck", async () => {
  const calls = [];
  let network = "0x38";
  const wallet = {
    async request({ method, params }) {
      calls.push(method);
      if (method === "wallet_addEthereumChain")
        assert.equal(params[0].nativeCurrency.symbol, "tBNB");
      else if (method === "eth_chainId") return network;
      else if (method === "wallet_switchEthereumChain")
        network = params[0].chainId;
      else if (method === "eth_accounts") return [signer];
      else throw Error("Unexpected method");
    },
  };
  await assert.rejects(checkedAccount(wallet, 56, signer), /Unsupported/);
  assert.equal(calls.length, 0);
  assert.equal(await addTestnet(wallet, signer), signer);
  assert.equal(network, "0x61");
  assert.deepEqual(calls, [
    "wallet_addEthereumChain",
    "eth_chainId",
    "wallet_switchEthereumChain",
    "eth_accounts",
    "eth_chainId",
  ]);
  await assert.rejects(addTestnet(wallet, addr(2)), /changed/);
});

test("deployment journal reserves each nonce before broadcast and fails closed on ambiguity", async (t) => {
  const {
    deploymentWallet,
  } = require("../protocol/scripts/lib/deployment-wallet");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "four-journal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const account = ethers.Wallet.createRandom();
  const operator = account.address;
  const env = { ZEROXFOUR_OPERATOR: operator, ZEROXFOUR_JOURNAL: dir };
  fs.writeFileSync(
    path.join(dir, "start.json"),
    JSON.stringify({ startNonce: 1, operator }),
  );
  let nonce = 1,
    sends = 0,
    chain = "0x61",
    price = "0x5f5e100";
  const provider = {
    _getConnection: () => ({ url: publicRpc }),
    getTransactionCount: async () => nonce,
    send: async (name) => (name === "eth_chainId" ? chain : price),
    estimateGas: async () => 100000n,
    getTransaction: async () => null,
    broadcastTransaction: async (raw) => {
      sends++;
      const tx = ethers.Transaction.from(raw);
      const record = fs.readFileSync(path.join(dir, nonce + ".json"), "utf8");
      assert.equal(tx.from, operator);
      assert.equal(tx.chainId, 97n);
      assert.equal(tx.gasPrice, 100000000n);
      assert.equal(tx.gasLimit, 120000n);
      assert.equal(tx.hash, JSON.parse(record).hash);
      assert.ok(!record.includes(raw));
      if (nonce === 2) throw Error("timeout");
      return {
        hash: tx.hash,
        wait: async () => ({
          status: 1,
          hash: tx.hash,
          from: operator,
          gasUsed: 92000n,
          blockNumber: 1,
        }),
      };
    },
  };
  const wallet = deploymentWallet(ethers, provider, account.privateKey, env);
  const send = () =>
    wallet.sendTransaction({ data: "0x60808060", gasPrice: 50000000n });
  chain = "0x38";
  await assert.rejects(send);
  chain = "0x61";
  price = "0xffffffff";
  await assert.rejects(send);
  price = "0x5f5e100";
  await send();
  await assert.rejects(send);
  nonce = 2;
  await assert.rejects(send, /Broadcast unconfirmed/);
  await assert.rejects(send);
  nonce = 3;
  await assert.rejects(send, /prior nonce/);
  assert.equal(sends, 2);
});

const word = (address) => ethers.zeroPadValue(address, 32);
const primaryRpc = "https://bsc-testnet-dataseed.bnbchain.org";
const secondaryRpc = "https://data-seed-prebsc-1-s1.bnbchain.org:8545";
const verifyModule = import("../docs/verify-testnet.mjs");
const zeroPreset = "0x" + "00".repeat(768);
const receiptOf = (r) => ({
  transactionHash: r.tx,
  to: r.registry,
  blockHash: r.blockHash,
  blockNumber: ethers.toQuantity(r.block),
  status: "0x1",
});
const fetchAnswers = (r, receipt) => (calls) =>
  calls[0].method === "eth_chainId"
    ? ["0x61", receipt, ethers.toQuantity(r.block + 10)]
    : [word(r.registry), word(r.core), zeroPreset];

test("public verification checks receipt and preset, retrying only RPC failures", async () => {
  const { registration: r, checkRegistration } = await verifyModule;
  const receipt = receiptOf(r);
  const presetCall = new ethers.Interface(["function getPreset(uint256)"]).encodeFunctionData("getPreset", [r.preset]);
  const run = (chain, rc, link = r.registry) => checkRegistration(async (calls) => {
    if (calls[0][0] === "eth_chainId") return [chain, rc, ethers.toQuantity(r.block + 10)];
    assert.equal(calls[2][1][0].data, presetCall);
    return [word(link), word(r.core), zeroPreset];
  });
  for (const [chain, rc, link] of [["0x38", receipt], ["0x61", { ...receipt, status: "0x0" }], ["0x61", receipt, r.core], ["0x61", receipt]])
    assert.equal(await run(chain, rc, link), false);
  const calls = [], signals = new Map();
  const read = async (batch, endpoint, signal) => {
    assert.ok(signal instanceof AbortSignal);
    calls.push([endpoint, batch[0][0]]);
    if (signals.has(endpoint)) assert.equal(signal, signals.get(endpoint));
    else signals.set(endpoint, signal);
    if (batch[0][0] === "eth_chainId") return ["0x61", receipt, ethers.toQuantity(r.block + 10)];
    if (endpoint === primaryRpc) throw Error("primary second batch failed");
    return [word(r.registry), word(r.core), zeroPreset];
  };
  assert.equal(await checkRegistration(read), false);
  assert.deepEqual(calls, [[primaryRpc, "eth_chainId"], [primaryRpc, "eth_call"], [secondaryRpc, "eth_chainId"], [secondaryRpc, "eth_call"]]);
  assert.notEqual(signals.get(primaryRpc), signals.get(secondaryRpc));
  for (const mismatch of ["chain", "registry"]) {
    const seen = [];
    const read = async (batch, endpoint) => {
      seen.push([endpoint, batch[0][0]]);
      return batch[0][0] === "eth_chainId"
        ? [mismatch === "chain" ? "0x38" : "0x61", receipt, ethers.toQuantity(r.block + 10)]
        : [word(mismatch === "registry" ? r.core : r.registry), word(r.core), zeroPreset];
    };
    assert.equal(await checkRegistration(read), false);
    assert.deepEqual(seen, mismatch === "chain" ? [[primaryRpc, "eth_chainId"]] : [[primaryRpc, "eth_chainId"], [primaryRpc, "eth_call"]]);
  }
});

test("public RPC accepts unordered replies but rejects malformed replies and unreachable endpoints", async (t) => {
  const { registration: r, checkRegistration } = await verifyModule;
  const originalFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = originalFetch));
  const answers = fetchAnswers(r, receiptOf(r));
  const response = (calls, transform = (items) => items) => new Response(JSON.stringify(
    transform(calls.map((_, id) => ({ jsonrpc: "2.0", id, result: answers(calls)[id] })))
  ), { status: 200 });
  const cases = [
    [() => new Response("{not json", { status: 200 }), [primaryRpc, secondaryRpc, secondaryRpc]],
    [(calls) => response(calls, (replies) => replies.map((reply, id) => ({ ...reply, id: id === 1 ? 0 : id }))), [primaryRpc, secondaryRpc, secondaryRpc]],
    [(calls) => response(calls, (replies) => replies.reverse()), [primaryRpc, primaryRpc]],
    [() => { throw Error("offline"); }, [primaryRpc, secondaryRpc], true],
  ];
  for (const [bad, expected, rejects] of cases) {
    const seen = [];
    globalThis.fetch = async (url, init) => {
      seen.push(url);
      const calls = init && JSON.parse(init.body);
      if (url !== primaryRpc && !rejects) return response(calls);
      return bad(calls);
    };
    if (rejects) await assert.rejects(checkRegistration(), /offline/);
    else assert.equal(await checkRegistration(), false);
    assert.deepEqual(seen, expected);
  }
});

test("launch signing checks both owners and the signer on the deadline block", async () => {
  const { checkLaunchRoles } = require("../backend/src/deployment.ts");
  const m = { ownerAddress: addr(8), signerAddress: addr(7), addresses };
  const roles = { registry: addr(8), core: addr(8), signer: addr(7) };
  const provider = {
    async call({ to, data, blockTag }) {
      assert.equal(blockTag, 123);
      const key = ethers.id("signer()").slice(0, 10) === data
        ? "signer"
        : to === addresses.core ? "core" : "registry";
      return ethers.AbiCoder.defaultAbiCoder().encode(["address"], [roles[key]]);
    },
  };
  await checkLaunchRoles(m, provider, 123);
  for (const role of Object.keys(roles)) {
    const saved = roles[role];
    roles[role] = addr(9);
    await assert.rejects(checkLaunchRoles(m, provider, 123), /Owner or signer/);
    roles[role] = saved;
  }
  roles.signer = m.ownerAddress;
  await assert.rejects(checkLaunchRoles(m, provider, 123), /Owner or signer/);
  await checkLaunchRoles({ signerAddress: m.ownerAddress, addresses }, provider, 123);
  await assert.rejects(checkLaunchRoles(m, { call: async () => { throw Error("offline"); } }, 123), /offline/);
});
