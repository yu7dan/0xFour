// Load TypeScript through the backend's locked development dependency.
require("node:module").createRequire(
  require.resolve("../backend/package.json"),
)("tsx/cjs");
const {
  DeviceVault,
  deviceMode,
  deviceKey,
} = require("../web/src/lib/deviceVault.ts");
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { ethers } = require("../web/node_modules/ethers");
const { buildPoseidon } = require("../web/node_modules/circomlibjs");
const {
  encryptVault,
  decryptVault,
  validateVault,
  mergeVault,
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
  commit = async (...values) => p.F.toObject(p(values)).toString();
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
  const other = {
    ...order,
    committer: address(),
    commitId: random(),
    commitHash: random(),
  };
  const prior = { ...data.identity, commitmentDec: "23" };
  const merged = mergeVault(
    { identity: prior, orders: [other], positions: [] },
    data,
    "23",
    false,
  );
  assert.deepEqual(merged, {
    identity: prior,
    orders: [order, other],
    positions: [account],
  });
  const local = [{ ...order, revealed: true }, other];
  const replaced = mergeVault({ ...merged, orders: local }, data, "23", true);
  assert.deepEqual(replaced, {
    identity: data.identity,
    orders: local,
    positions: [account],
  });
  assert.throws(() => mergeVault(replaced, data, "23", true));
});
const legacy = () =>
  new Store(
    Object.entries(vaultKeys).map(([k, v]) => [v, JSON.stringify(data[k])]),
  );
const open = (store, pw = password) =>
  DeviceVault.open(store, deviceMode(store), pw, async () => data.identity);
test("legacy migration preserves every record, removes plaintext and relocks", async () => {
  const store = legacy();
  assert.equal(deviceMode(store), "migrate");
  const v = await open(store);
  assert.deepEqual([...store.keys()], [deviceKey]);
  const text = store.get(deviceKey);
  for (const secret of [
    password,
    data.identity.secretDec,
    account.stealthPrivateKey,
    order.salt,
    order.commitHash,
  ])
    assert(!text.includes(secret));
  v.lock();
  assert.equal(v.snapshot(), null);
  await assert.rejects(v.saveReceipt(order), /locked/);
  await assert.rejects(open(store, random()));
  assert.equal(store.get(deviceKey), text);
  const again = await open(store);
  assert.deepEqual(again.snapshot(), {
    identity: data.identity,
    orders: data.orders,
    positions: data.positions,
  });
});
test("low storage blocks migration and preserves every original entry", async () => {
  const store = legacy(),
    before = [...store];
  store.setItem = () => {
    throw Error("Quota");
  };
  await assert.rejects(open(store), /Quota/);
  assert.deepEqual([...store], before);
});
test("interrupted cleanup resumes only after password verification", async () => {
  const store = legacy();
  const remove = store.removeItem.bind(store);
  store.removeItem = (k) => {
    if (k === vaultKeys.positions) throw Error("Interrupted");
    remove(k);
  };
  await assert.rejects(open(store), /Interrupted/);
  store.removeItem = remove;
  assert(store.has(deviceKey) && store.has(vaultKeys.positions));
  await assert.rejects(open(store, random()));
  assert(store.has(vaultKeys.positions));
  const v = await open(store);
  assert.deepEqual(v.snapshot().positions, [account]);
  assert.deepEqual([...store.keys()], [deviceKey]);
});
test("corrupt or conflicting legacy data never gets silently overwritten", async () => {
  const bad = legacy();
  bad.set(vaultKeys.orders, "invalid");
  await assert.rejects(open(bad));
  assert.equal(bad.get(vaultKeys.orders), "invalid");
  assert(!bad.has(deviceKey));
  const store = legacy();
  await open(store);
  store.set(vaultKeys.orders, "[]");
  await assert.rejects(open(store), /conflict/);
  assert.equal(store.get(vaultKeys.orders), "[]");
});
test("a corrupt ciphertext cannot create a replacement identity", async () => {
  const store = new Store();
  await open(store);
  const row = JSON.parse(store.get(deviceKey));
  row.ciphertext =
    (row.ciphertext[0] === "A" ? "B" : "A") + row.ciphertext.slice(1);
  store.set(deviceKey, JSON.stringify(row));
  await assert.rejects(open(store));
  assert.equal(store.get(deviceKey), JSON.stringify(row));
});
test("draft and one-time key are persisted together, each write uses a new IV", async () => {
  const store = new Store();
  const v = await open(store);
  const iv = () => JSON.parse(store.get(deviceKey)).iv;
  const first = iv();
  const draft = { ...order, commitId: order.commitHash };
  await v.saveReceipt(draft, account);
  const second = iv();
  assert.notEqual(second, first);
  assert.deepEqual((await open(store)).snapshot().positions, [account]);
  await v.saveReceipt(order);
  assert.notEqual(iv(), second);
  assert.equal(v.snapshot().orders.length, 1);
  assert.equal(v.snapshot().orders[0].commitId, order.commitId);
  const before = store.get(deviceKey);
  store.setItem = () => {
    throw Error("Quota");
  };
  await assert.rejects(v.saveReceipt({ ...order, revealed: true }), /Quota/);
  assert.equal(v.snapshot().orders[0].revealed, false);
  assert.equal(store.get(deviceKey), before);
});
test("writes serialize and stale tabs cannot overwrite newer orders", async () => {
  const store = new Store(),
    a = await open(store),
    b = await open(store);
  await Promise.all([a.saveReceipt(order), a.savePosition(account)]);
  await assert.rejects(b.setIdentity(data.identity), /changed/);
  assert.equal(b.snapshot(), null);
  const saved = (await open(store)).snapshot();
  assert.deepEqual(saved.orders, [order]);
  assert.deepEqual(saved.positions, [account]);
});
test("locking cancels queued saves and cancelled setup does not install a vault", async () => {
  const store = new Store();
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    DeviceVault.open(
      store,
      "create",
      password,
      async () => data.identity,
      aborted.signal,
    ),
  );
  assert.equal(store.size, 0);
  const v = await open(store);
  const saving = v.saveReceipt(order);
  v.lock();
  await assert.rejects(saving, /locked/);
  assert.deepEqual((await open(store)).snapshot().orders, []);
});

const { validateWitness } = require("../web/src/lib/vaultBackup.ts");
const {
  createMerkleTree,
  WASM_PATH,
  ZKEY_PATH,
} = require("../circuits/zk-helper.js");
async function makeWitness() {
  const secretDec = BigInt(ethers.hexlify(ethers.randomBytes(31))).toString();
  const tree = await createMerkleTree([
    await commit(1n),
    await commit(BigInt(secretDec)),
    await commit(3n),
  ]);
  return { ...tree.getProof(1), rootDec: tree.root.toString(), secretDec };
}
test("reject malformed ZK paths and wrong launch root", async () => {
  const w = await makeWitness();
  for (const patch of [
    { secretDec: "0" },
    { pathElements: [] },
    { pathIndices: [2, ...w.pathIndices.slice(1)] },
    { pathElements: ["1", ...w.pathElements.slice(1)] },
  ]) {
    await assert.rejects(
      validateVault(
        { ...data, orders: [{ ...order, witness: { ...w, ...patch } }] },
        scope,
        commit,
      ),
    );
  }
  await assert.rejects(validateWitness(w, commit, "0x00"));
});
test("merge a saved order path without replacing another browser identity and regenerate a Groth16 proof", async () => {
  const witness = await makeWitness();
  const text = await encryptVault(
    { ...data, orders: [{ ...order, witness }] },
    password,
  );
  assert(!text.includes(witness.secretDec));
  const backup = await decryptVault(text, password, scope, commit);
  const local = {
    ...data.identity,
    secretDec: "5",
    commitmentDec: await commit(5n),
  };
  const store = new Store([
    [vaultKeys.identity, JSON.stringify(local)],
    [vaultKeys.orders, JSON.stringify([order])],
  ]);
  const vault = await open(store);
  await vault.restore(backup, local.commitmentDec, false);
  vault.lock();
  const recovered = (await open(store)).snapshot();
  assert.deepEqual(recovered.identity, local);
  const [restored] = recovered.orders;
  assert.deepEqual(restored.witness, witness);
  const { secretDec, rootDec, pathElements, pathIndices } = restored.witness;
  const tokenAddress = BigInt(restored.tokenAddress).toString();
  const recipientBinding = BigInt(restored.stealthAddress).toString();
  const nullifierHash = await commit(BigInt(secretDec), BigInt(tokenAddress));
  const { groth16 } = require("../web/node_modules/snarkjs");
  const vk = require("../circuits/build/verification_key.json");
  try {
    const { proof, publicSignals } = await groth16.fullProve(
      {
        identitySecret: secretDec,
        merkleRoot: rootDec,
        pathElements,
        pathIndices,
        tokenAddress,
        recipientBinding,
        nullifierHash,
      },
      WASM_PATH,
      ZKEY_PATH,
    );
    assert.deepEqual(publicSignals, [
      rootDec,
      tokenAddress,
      nullifierHash,
      recipientBinding,
    ]);
    assert.equal(await groth16.verify(vk, publicSignals, proof), true);
  } finally {
    await globalThis.curve_bn128?.terminate();
  }
});

test("wallet callbacks racing chain recovery cannot downgrade an order or erase its key", async () => {
  const store = new Store(),
    v = await open(store);
  const draft = { ...order, commitId: order.commitHash };
  const depositTx = random();
  await v.saveReceipt(draft, account);
  await v.recordSubmission(draft, { declined: true });
  assert.equal(v.snapshot().orders[0].declined, true);
  await v.saveReceipt(order);
  await v.recordSubmission(draft, { depositTx });
  await v.recordSubmission(draft, { declined: true });
  const saved = (await open(store)).snapshot();
  assert.deepEqual(saved.orders, [{ ...order, depositTx, declined: false }]);
  assert.deepEqual(saved.positions, [account]);
  await assert.rejects(v.recordSubmission(draft, { depositTx: random() }));
});
test("vault imports preserve submission evidence through older drafts, confirmations and refusals", async () => {
  const draft = { ...order, commitId: order.commitHash },
    depositTx = random();
  const pack = (r) => ({ ...data, orders: [r] });
  const combine = (a, b) =>
    mergeVault(pack(a), pack(b), data.identity.commitmentDec, false).orders[0];
  const sent = { ...draft, depositTx };
  const restored = await decryptVault(
    await encryptVault(pack(sent), password),
    password,
    scope,
    commit,
  );
  assert.equal(restored.orders[0].depositTx, depositTx);
  const declined = { ...draft, declined: true };
  for (const [a, b] of [
    [draft, declined],
    [declined, draft],
  ])
    assert.equal(combine(a, b).declined, true);
  for (const [a, b] of [
    [sent, order],
    [order, sent],
  ])
    assert.deepEqual(combine(a, b), { ...order, depositTx, declined: false });
  for (const invalid of [
    { ...draft, depositTx: "bad" },
    { ...sent, declined: true },
    { ...order, declined: true },
    { ...draft, declined: "yes" },
  ])
    await assert.rejects(validateVault(pack(invalid), scope, commit));
});

test("a lock broadcast changes a dedicated key without touching the vault", async () => {
  const { lockKey, broadcastLock, privateKeys } = require("../web/src/lib/deviceVault.ts");
  assert.equal(privateKeys.includes(lockKey), false, "lock key is not vault data");
  const written = [];
  const store = {
    setItem: (k, v) => written.push([k, v]),
  };
  broadcastLock(store);
  broadcastLock(store);
  assert.deepEqual(written.map(([k]) => k), [lockKey, lockKey]);
  assert.notEqual(written[0][1], written[1][1], "every lock signal is a change");
  assert(!written[0][1].includes(wallet.slice(2, 8)), "no account data in the signal");
  // Storage failures never break a local lock.
  broadcastLock({ setItem: () => { throw Error("QuotaExceededError"); } });
});

test("a locked tab stays silent so the idle ticker cannot re-lock another tab", async () => {
  const { LockCoordinator } = require("../web/src/lib/lockCoordinator.ts");
  const signals = [];
  const sink = { setItem: (k, v) => signals.push([k, v]) };
  let clock = 1_000_000;
  const now = () => clock;
  const sessions = [];
  const make = () => {
    const s = { locked: false, lock() { this.locked = true; } };
    sessions.push(s);
    return s;
  };
  const tabA = new LockCoordinator(sink, () => {}, now, 1000);
  const tabB = new LockCoordinator({ setItem: () => {} }, () => {}, now, 1000);

  assert(tabA.open(make(), tabA.ticket));
  clock += 1000;
  tabA.tick();
  assert.equal(signals.length, 1, "the idle timeout broadcasts once");
  assert.equal(sessions[0].locked, true);
  for (let i = 0; i < 20; i++) {
    clock += 5000;
    tabA.tick();
  }
  assert.equal(signals.length, 1, "a locked tab never broadcasts again");

  // Another tab unlocks and stays unlocked through many idle polls.
  assert(tabB.open(make(), tabB.ticket));
  for (let i = 0; i < 20; i++) {
    clock += 100;
    tabA.tick();
  }
  assert.equal(signals.length, 1);
  assert.equal(tabB.unlocked, true);
  assert.equal(sessions[1].locked, false);
});

test("explicit lock and received lock do not echo, pagehide stays local", async () => {
  const { LockCoordinator } = require("../web/src/lib/lockCoordinator.ts");
  const signals = [];
  const coordinator = new LockCoordinator(
    { setItem: (k, v) => signals.push(k) },
    () => {},
    () => 5000,
    60000,
  );
  let locked = 0;
  const session = () => ({ lock() { locked++; } });
  // Locking with nothing open does nothing and sends nothing.
  assert.equal(coordinator.lock(true), false);
  assert.equal(signals.length, 0);
  coordinator.open(session(), coordinator.ticket);
  assert.equal(coordinator.lock(true), true);
  assert.equal(signals.length, 1, "explicit lock broadcasts once");
  assert.equal(locked, 1);
  // A second explicit lock on an already locked tab is a no-op.
  assert.equal(coordinator.lock(true), false);
  assert.equal(signals.length, 1);
  // A lock received from another tab (or a storage clear) never echoes.
  coordinator.open(session(), coordinator.ticket);
  assert(coordinator.lockLocal());
  assert.equal(signals.length, 1);
  assert.equal(locked, 2);
  // Closing the page locks this tab only.
  coordinator.open(session(), coordinator.ticket);
  assert(coordinator.lockLocal());
  assert.equal(signals.length, 1);
  assert.equal(locked, 3);
  // A failed broadcast never prevents the local lock.
  const failing = new LockCoordinator(
    { setItem: () => { throw Error("QuotaExceededError"); } },
    () => {},
    () => 5000,
    60000,
  );
  failing.open(session(), failing.ticket);
  assert.equal(failing.lock(true), true);
  assert.equal(failing.unlocked, false);
});

test("a lock that lands while the vault is opening discards the late session", async () => {
  const { LockCoordinator } = require("../web/src/lib/lockCoordinator.ts");
  const signals = [];
  const coordinator = new LockCoordinator(
    { setItem: () => signals.push(1) },
    () => {},
    () => 1000,
    60000,
  );
  coordinator.open({ lock() {} }, coordinator.ticket);
  const ticket = coordinator.ticket; // captured before DeviceVault.open starts
  // Another tab locks while the asynchronous unlock is still running.
  coordinator.lockLocal();
  let lateLocked = false;
  const opened = coordinator.open(
    { lock() { lateLocked = true; } },
    ticket,
  );
  assert.equal(opened, false);
  assert.equal(lateLocked, true, "the session that raced the lock is closed");
  assert.equal(coordinator.unlocked, false);
  // A fresh ticket after the lock opens normally.
  assert.equal(coordinator.open({ lock() {} }, coordinator.ticket), true);
});

test("activity after the idle deadline locks instead of extending the session", async () => {
  const { LockCoordinator } = require("../web/src/lib/lockCoordinator.ts");
  const signals = [];
  let clock = 0;
  const coordinator = new LockCoordinator(
    { setItem: () => signals.push(1) },
    () => {},
    () => clock,
    1000,
  );
  coordinator.open({ lock() {} }, coordinator.ticket);
  clock = 999;
  coordinator.tick();
  assert.equal(coordinator.unlocked, true);
  clock = 1000;
  coordinator.touch();
  assert.equal(coordinator.unlocked, false);
  assert.equal(signals.length, 1, "the expired session broadcasts once on wake");
  coordinator.touch();
  assert.equal(signals.length, 1, "further activity on a locked tab is silent");
});
