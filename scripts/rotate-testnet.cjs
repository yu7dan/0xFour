// Offline administrator workstation only. Never include this in the beta runtime.
const fs = require("node:fs");
const path = require("node:path");
const backend = require("node:module").createRequire(require.resolve("../backend/package.json"));
backend("tsx/cjs");
const { ethers } = backend("ethers");
const { inspectDeployment, verifyProofFiles, validateManifest } = require("../backend/src/deployment.ts");
const dir = path.resolve(__dirname, "../deployments");
const abi = new ethers.Interface(["function setSigner(address)"]);
const gasLimit = 100000n;
const gasPrice = 100000000n;
function check(ok) {
  if (!ok) throw Error("Rotation check failed");
}

function plan(original, online, rollback) {
  const owner = ethers.getAddress(original.signerAddress);
  const split = { ...original, ownerAddress: owner, signerAddress: ethers.getAddress(online) };
  check(!original.ownerAddress);
  validateManifest(split, "testnet");
  const [before, after] = rollback ? [split, original] : [original, split];
  const call = (m) => ({
    from: owner, to: ethers.getAddress(original.addresses.core),
    data: abi.encodeFunctionData("setSigner", [m.signerAddress]),
  });
  return { before, after, tx: call(after), undo: call(before) };
}

async function preflight(nodes, change, inspect = inspectDeployment) {
  const { before, tx, undo } = change;
  check(nodes.length === 2);
  const views = await Promise.all(nodes.map(async (p) => {
    const { blockNumber } = await inspect(before, "testnet", p);
    const [latest, pending, balance, estimate, result, reverse] = await Promise.all([
      p.getTransactionCount(tx.from, "latest"),
      p.getTransactionCount(tx.from, "pending"),
      p.getBalance(tx.from, "pending"),
      p.estimateGas(tx), p.call(tx), p.call(undo),
    ]);
    check(latest === pending && balance >= 2n * gasPrice * gasLimit);
    check(estimate <= gasLimit && result === "0x" && reverse === "0x");
    return { blockNumber, latest, balance };
  }));
  const [a, b] = views;
  check(a.latest === b.latest && a.balance === b.balance);
  check(Math.abs(a.blockNumber - b.blockNumber) <= 20);
  const height = Math.min(a.blockNumber, b.blockNumber);
  const blocks = await Promise.all(nodes.map(p => p.getBlock(height)));
  check(blocks[0].hash && blocks[0].hash === blocks[1].hash);
  check(Math.abs(Date.now()/1000 - blocks[0].timestamp) < 90);
  return { ...tx, type: 0, chainId: 97, nonce: a.latest, gasLimit, gasPrice };
}

async function reconcile(nodes, change, record, inspect = inspectDeployment) {
  check(nodes.length === 2 && ethers.isHexString(record.hash, 32));
  const { tx, after } = change;
  const results = await Promise.all(nodes.map(async (p) => {
    const [r, sent] = await Promise.all([
      p.getTransactionReceipt(record.hash), p.getTransaction(record.hash),
    ]);
    check(r?.status === 1 && r.hash === record.hash && sent?.hash === r.hash);
    check(sent.blockHash === r.blockHash && sent.blockNumber === r.blockNumber);
    check(sent.from === tx.from && sent.to === tx.to && sent.data === tx.data);
    check(sent.chainId === 97n && sent.value === 0n && sent.nonce === record.nonce);
    const block = await p.getBlock(r.blockNumber);
    check(block.hash === r.blockHash);
    const state = await inspect(after, "testnet", p);
    check(state.blockNumber >= r.blockNumber + 12);
    return r.blockHash;
  }));
  check(results[0] === results[1]);
  return after;
}

module.exports = { plan, preflight, reconcile, submitOnce, activate };

function persist(file, value) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(value, null, 2) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

async function submitOnce(node, journal, raw) {
  const hash = ethers.keccak256(raw);
  const signed = ethers.Transaction.from(raw);
  check(signed.chainId === 97n && signed.isSigned());
  persist(journal, { hash, nonce: signed.nonce });
  check(await node.send("eth_sendRawTransaction", [raw]) === hash);
}

function activate(file, change) {
  const current = JSON.parse(fs.readFileSync(file, "utf8"));
  if (JSON.stringify(current) === JSON.stringify(change.after)) return;
  check(JSON.stringify(current) === JSON.stringify(change.before));
  const { atomicWrite } = require("../backend/src/state.ts");
  atomicWrite(file, JSON.stringify(change.after, null, 2) + "\n");
}

async function main() {
  const [, , mode, direction] = process.argv;
  check(process.argv.length === 4 && ["check", "send", "confirm"].includes(mode));
  check(["split", "rollback"].includes(direction));
  if (mode !== "check") {
    const { lockTestnet, statePaths } = require("../backend/src/state.ts");
    process.once("exit", lockTestnet(statePaths(path.dirname(dir), "testnet").data));
  }
  const rollback = direction === "rollback";
  const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
  const active = path.join(dir, "bsc-testnet.json");
  const archive = path.join(dir, "bsc-testnet-original.json");
  const original = read(fs.existsSync(archive) ? archive : active);
  const { registration } = await import("../docs/verify-testnet.mjs");
  for (const field of ["registry", "core", "router"])
    check(original.addresses[field].toLowerCase() === registration[field]);
  verifyProofFiles(path.resolve(dir, "../circuits/build"), original.proof);
  const change = plan(original, process.env.ZEROXFOUR_ONLINE_ADDRESS, rollback);
  const journal = path.join(dir, direction + "-97.json");

  const nodes = ["https://bsc-testnet-dataseed.bnbchain.org", "https://bsc-testnet-rpc.publicnode.com"]
    .map(url => new ethers.JsonRpcProvider(url, 97, { cacheTimeout: -1 }));
  try {
    if (mode === "confirm") {
      check(fs.existsSync(archive));
      if (!rollback) check(!fs.existsSync(path.join(dir, "rollback-97.json")));
      await reconcile(nodes, change, read(journal));
      activate(active, change);
      console.log("Both nodes confirmed transaction, depth and active roles.");
      return;
    }
    check(!fs.existsSync(journal) && !fs.existsSync(path.join(dir, "testnet.pending")));
    check(JSON.stringify(read(active)) === JSON.stringify(change.before));
    if (rollback) {
      check(fs.existsSync(archive));
      const split = plan(original, process.env.ZEROXFOUR_ONLINE_ADDRESS, false);
      await reconcile(nodes, split, read(path.join(dir, "split-97.json")));
    } else check(!fs.existsSync(path.join(dir, "rollback-97.json")));
    const tx = await preflight(nodes, change);
    if (mode === "check") {
      console.log("Two-node preflight passed. No transaction signed.");
      return;
    }
    const owner = new ethers.Wallet(process.env.ZEROXFOUR_TESTNET_OWNER_KEY);
    check(owner.address === tx.from);
    if (!rollback) {
      const { testnetKeys } = require("../backend/src/runtime.ts");
      testnetKeys({ ...process.env, ZEROXFOUR_WEB_ORIGIN: "https://beta.test" }, change.after);
    }
    if (!fs.existsSync(archive)) fs.copyFileSync(active, archive, fs.constants.COPYFILE_EXCL);
    check(JSON.stringify(read(archive)) === JSON.stringify(original));
    await submitOnce(nodes[0], journal, await owner.signTransaction(tx));
    console.log("Submitted once. Use confirm after 12 further blocks.");
  } finally {
    nodes.forEach(p => p.destroy());
  }
}

if (require.main === module) main().catch(() => {
  console.error("Stopped. Check local journal and both RPCs. Never retry a pending send.");
  process.exitCode = 1;
});
