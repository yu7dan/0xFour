// Called only by ./start-local.command --check-relay on its own fresh fork.
// Never fast-forward the regular interactive demo.
if (process.argv[2] !== String(process.ppid)) {
  console.error("Run ./start-local.command --check-relay instead");
  process.exit(2);
}
const assert = require("node:assert/strict");
const { ethers: e } = require("../backend/node_modules/ethers");
const p = new e.JsonRpcProvider("http://127.0.0.1:8545", 31337, {
  cacheTimeout: -1,
  pollingInterval: 100,
});
const base = "http://127.0.0.1:4000/api/";
const get = async (path) => (await fetch(base + path)).json();
async function post(path, data) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const body = await res.json();
  return { status: res.status, ...body };
}
async function main() {
  const h = await get("health");
  assert.equal(h.rpcUrl, "http://127.0.0.1:8545");
  assert.equal(await p.send("eth_chainId", []), "0x7a69");
  assert.match(await p.send("web3_clientVersion", []), /hardhat/i);
  const projects = (await get("tokens")).tokens;
  assert.equal(projects.length, 4);
  const project = projects.find((t) => t.symbol === "ORBT");
  assert.equal(project.commitCount, 0);
  const checkpoint = await p.send("evm_snapshot", []);
  await p.send("hardhat_mine", ["0x1771", "0x1"]);
  const later = (await get("tokens")).tokens;
  assert.deepEqual(
    later.map((t) => t.address),
    projects.map((t) => t.address),
  );
  assert.equal(project.privacy.lifecyclePhase, 0);
  const token = project.address;
  const owners = [],
    forms = [];
  for (let i = 0; i < 3; i++) {
    const wallet = e.Wallet.createRandom(),
      salt = e.hexlify(e.randomBytes(32)),
      value = e.parseEther("0.05"),
      spend = e.parseEther("0.03");
    const router = new e.Contract(
      h.addresses.router,
      [
        "function computeCommitHash(address,address,uint256,uint256,bytes32) pure returns(bytes32)",
        "function commitOrder(address,bytes32) payable",
        "event SealedCommitted(address indexed token, bytes32 indexed commitId, bytes32 commitHash, uint256 bucketAmount)",
      ],
      await p.getSigner(i + 1),
    );
    const hash = await router.computeCommitHash(
      token,
      wallet.address,
      spend,
      1,
      salt,
    );
    const rec = await (await router.commitOrder(token, hash, { value })).wait();
    const commitId = rec.logs.find(
      (l) => l.fragment?.name === "SealedCommitted",
    ).args.commitId;
    forms.push({
      commitId,
      stealthRecipient: wallet.address,
      salt,
      actualSpendWei: String(spend),
    });
    owners.push(wallet);
  }
  const details = () => get("tokens/" + token);
  assert.equal((await details()).commits.length, 3);
  const moved = await post("dev/advance-time", {
    seconds:
      project.privacy.commitEnd - (await p.getBlock("latest")).timestamp + 1,
  });
  assert.equal(moved.ok, true);
  const nonce = () => p.getTransactionCount(h.relayerAddress);
  const before = await nonce();
  const reveal = (f) => post("relay/reveal", f);
  const [bad, first, dup] = await Promise.all([
    reveal({ ...forms[0], salt: e.ZeroHash }),
    reveal(forms[0]),
    reveal(forms[0]),
  ]);
  console.log("bad, valid, duplicate", bad.status, first.status, dup.status);
  assert.equal(bad.status, 400);
  assert.equal(first.ok, true);
  assert.equal(dup.txHash, first.txHash);
  assert.equal(await nonce(), before + 1);
  const read = new e.Contract(
    h.addresses.router,
    ["function stealthBalances(address,address) view returns(uint256)"],
    p,
  );
  const amount = await read.stealthBalances(token, owners[0].address);
  assert.ok(amount > 0n);
  const domain = {
    name: "ZeroXFourRouter",
    version: "1",
    chainId: 31337,
    verifyingContract: h.addresses.router,
  };
  const types = {
    StealthExitOrder:
      "token:address stealthOwner:address amount:uint256 minBnbOut:uint256 payoutRecipient:address relayerFeeBps:uint16 nonce:uint256 deadline:uint256 withdrawRawTokens:bool"
        .split(" ")
        .map((item) => {
          const [name, type] = item.split(":");
          return { name, type };
        }),
  };
  const order = {
    token,
    stealthOwner: owners[0].address,
    amount: String(amount),
    minBnbOut: "0",
    payoutRecipient: e.Wallet.createRandom().address,
    relayerFeeBps: 0,
    nonce: 0,
    deadline: moved.blockTimestamp + 3600,
    withdrawRawTokens: true,
  };
  const signature = await owners[0].signTypedData(domain, types, order);
  const exit = () => post("relay/stealth-exit", { order, signature });
  const batch = await Promise.all([
    reveal(forms[1]),
    exit(),
    reveal(forms[2]),
    exit(),
  ]);
  console.log(
    "reveal, exit, reveal, duplicate exit",
    batch.map((b) => b.status),
  );
  assert.ok(batch.every((r) => r.ok));
  assert.equal(batch[1].txHash, batch[3].txHash);
  assert.equal(await nonce(), before + 4);
  const erc = new e.Contract(
    token,
    ["function balanceOf(address) view returns(uint256)"],
    p,
  );
  assert.equal(await erc.balanceOf(order.payoutRecipient), amount);
  assert.equal(await read.stealthBalances(token, owners[0].address), 0n);
  const result = await details();
  assert.equal(result.reveals.length, 3);
  assert.equal(result.stealthExits.length, 1);
  assert.equal(result.trades.length, 0);
  assert.equal((await exit()).status, 400);
  assert.equal(await nonce(), before + 4);
  assert.equal(await p.send("evm_revert", [checkpoint]), true);
  const rolledBack = await details();
  assert.equal(rolledBack.commits.length, 0);
  assert.equal(rolledBack.reveals.length, 0);
  assert.equal(rolledBack.token.privacy.lifecyclePhase, 0);
  console.log("PASS: 6001 blocks and snapshot rollback");
  console.log(
    "PASS: 3 reveals + 1 exit, balances, nonce, activity and replay rejection",
  );
}
main()
  .catch((err) => {
    console.error(
      err.shortMessage || err.message,
      err.stack
        ?.split("\n")
        .filter((l) => l.includes("check-relay.cjs"))
        .map((l) => l.slice(l.indexOf("check-relay.cjs")))
        .slice(-1),
    );
    process.exitCode = 1;
  })
  .finally(() => p.destroy());
