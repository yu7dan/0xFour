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
    { PUBLIC_BASE_URL: undefined },
    { ZEROXFOUR_WEB_ORIGIN: "http://localhost:3000" },
    { PUBLIC_BASE_URL: "https://api.example.org/?token=example" },
  ])
    assert.throws(() => configuration({ ...env, ...patch }));
});
test("testnet cannot fall back to demo credentials or use the same account twice", () => {
  const a = ethers.Wallet.createRandom(),
    b = ethers.Wallet.createRandom();
  const keys = {
    ZEROXFOUR_TESTNET_SIGNER_KEY: a.privateKey,
    ZEROXFOUR_TESTNET_RELAYER_KEY: b.privateKey,
  };
  testnetKeys(keys, a.address);
  assert.throws(() => testnetKeys({}, a.address));
  assert.throws(() => testnetKeys(keys, b.address));
  assert.throws(() =>
    testnetKeys(
      { ...keys, ZEROXFOUR_TESTNET_RELAYER_KEY: a.privateKey },
      a.address,
    ),
  );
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
