const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { ethers } = require("../web/node_modules/ethers");
const { buildPoseidon } = require("../web/node_modules/circomlibjs");
const {
  encryptVault,
  decryptVault,
  validateVault,
  restoreVault,
  vaultKeys,
} = require("../web/src/lib/vaultBackup.ts");
const random = () => ethers.hexlify(ethers.randomBytes(32));
const address = () => ethers.Wallet.createRandom().address;
const password = random();
const wallet = address();
const scope = {
  chain: 31337,
  deployment: new Date(Date.now() - 1000).toISOString(),
  router: address(),
  wallet,
};
const destination = ethers.Wallet.createRandom();
const position = {
  tokenAddress: address(),
  tokenSymbol: "ORBT",
  stealthAddress: destination.address,
  stealthPrivateKey: destination.privateKey,
  ephemeralPubKey: ethers.Wallet.createRandom().signingKey.compressedPublicKey,
  viewTag: "0x31",
  createdAt: Date.now(),
};
const order = {
  ...position,
  committer: wallet,
  commitId: random(),
  salt: random(),
  actualSpendBnb: "0.03",
  bucketBnb: "0.05",
  minTokensOutWei: "2000",
  revealed: false,
};
order.commitHash = ethers.keccak256(
  ethers.AbiCoder.defaultAbiCoder().encode(
    ["address", "address", "uint256", "uint256", "bytes32"],
    [
      order.tokenAddress,
      order.stealthAddress,
      ethers.parseEther(order.actualSpendBnb),
      order.minTokensOutWei,
      order.salt,
    ],
  ),
);
const account = {
  ...position,
  owner: wallet,
  source: "reveal",
  id: [position.tokenAddress, position.stealthAddress].join("-").toLowerCase(),
};
let data, file, commit;
before(async () => {
  const p = await buildPoseidon();
  commit = async (secret) => p.F.toObject(p([secret])).toString();
  const secret = BigInt(ethers.hexlify(ethers.randomBytes(31)));
  data = {
    scope,
    orders: [order],
    positions: [account],
    identity: {
      label: "test",
      createdAt: Date.now(),
      secretDec: secret.toString(),
      commitmentDec: await commit(secret),
    },
  };
  file = await encryptVault(data, password);
});
test("encrypted file recovers ZK identity, receipt and one-time signing key", async () => {
  assert.deepEqual(await decryptVault(file, password, scope, commit), data);
  for (const s of [
    order.salt,
    order.commitHash,
    position.stealthPrivateKey,
    data.identity.secretDec,
    wallet,
    password,
  ])
    assert.equal(file.includes(s), false);
  assert.notEqual(await encryptVault(data, password), file);
});
test("wrong password, corrupt ciphertext and plaintext input fail closed", async () => {
  await assert.rejects(decryptVault(file, random(), scope, commit));
  const envelope = JSON.parse(file);
  envelope.data =
    (envelope.data[0] === "A" ? "B" : "A") + envelope.data.slice(1);
  await assert.rejects(
    decryptVault(JSON.stringify(envelope), password, scope, commit),
  );
  await assert.rejects(
    decryptVault(JSON.stringify(data), password, scope, commit),
  );
  await assert.rejects(encryptVault(data, "short"));
});
test("reject switching wallet, chain, router or local deployment", async () => {
  for (const patch of [
    { wallet: address() },
    { chain: 97 },
    { router: address() },
    { deployment: new Date().toISOString() },
  ])
    await assert.rejects(
      validateVault(data, { ...scope, ...patch }, commit),
      /Scope mismatch/,
    );
});
test("reject bad order preimage, recipient key, owner or identity", async () => {
  for (const patch of [
    { orders: [{ ...order, actualSpendBnb: "0.02" }] },
    { positions: [{ ...account, stealthPrivateKey: random() }] },
    { positions: [{ ...account, owner: address() }] },
    { identity: { ...data.identity, secretDec: "1" } },
  ])
    await assert.rejects(validateVault({ ...data, ...patch }, scope, commit));
});
class Store extends Map {
  getItem(k) {
    return this.get(k) ?? null;
  }
  setItem(k, v) {
    this.set(k, v);
  }
  removeItem(k) {
    this.delete(k);
  }
}
test("merge twice, preserve other wallets, newer receipts and original identity unless explicitly replaced", () => {
  const store = new Store();
  const other = {
    ...order,
    committer: address(),
    commitId: random(),
    commitHash: random(),
  };
  const prior = { ...data.identity, commitmentDec: "23" };
  store.set(vaultKeys.orders, JSON.stringify([other]));
  store.set(vaultKeys.identity, JSON.stringify(prior));
  assert.deepEqual(restoreVault(store, data, "23", false), prior);
  assert.deepEqual(JSON.parse(store.get(vaultKeys.orders)), [order, other]);
  assert.deepEqual(JSON.parse(store.get(vaultKeys.positions)), [account]);
  const local = [{ ...order, revealed: true }, other];
  store.set(vaultKeys.orders, JSON.stringify(local));
  assert.deepEqual(restoreVault(store, data, "23", true), data.identity);
  assert.deepEqual(JSON.parse(store.get(vaultKeys.orders)), local);
  assert.deepEqual(JSON.parse(store.get(vaultKeys.positions)), [account]);
  assert.throws(() => restoreVault(store, data, "23", true));
});
test("partial writes roll back on storage quota failure", () => {
  const store = new Store([[vaultKeys.orders, "[]"]]);
  store.setItem = (k, v) => {
    if (k === vaultKeys.identity) throw Error("Quota");
    store.set(k, v);
  };
  assert.throws(() => restoreVault(store, data, undefined, true), /Quota/);
  assert.deepEqual([...store], [[vaultKeys.orders, "[]"]]);
});
