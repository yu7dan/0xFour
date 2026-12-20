// Read-only comparison on BSC 97. No wallet, signing API or local deployment required.
const assert = require("node:assert/strict");
const backend = require("node:module").createRequire(require.resolve("../backend/package.json"));
backend("tsx/cjs");
const { ethers } = backend("ethers");
const { snapshot, TOKEN_CREATED } = require("../backend/src/history.ts");
const { assertChain } = require("../backend/src/deployment.ts");

async function measure(provider) {
  const { registration: r } = await import("../docs/verify-testnet.mjs");
  await assertChain(provider, 97);
  const block = await provider.getBlock(r.block);
  assert.equal(block?.hash, r.blockHash);
  const core = new ethers.Contract(r.core, [TOKEN_CREATED], provider);
  const filter = core.filters.TokenCreated(null, BigInt(r.preset));
  const initial = await provider.getBlock("latest");
  assert.ok(initial?.hash && initial.number >= r.block);
  const reference = [];
  const start = performance.now();
  for (let from = r.block; from <= initial.number; from += 1000) {
    const end = Math.min(from + 999, initial.number);
    reference.push(...await core.queryFilter(filter, from, end));
  }
  assert.equal((await provider.getBlock(initial.number))?.hash, initial.hash);
  const serialMs = Math.round(performance.now() - start);
  async function scan(head) {
    const before = performance.now();
    const chain = snapshot(provider, head);
    const rows = await chain.logs(core, filter, r.block);
    await chain.verify();
    return { rows, ms: Math.round(performance.now() - before) };
  }
  function events(rows) {
    return rows.map(({ blockHash, transactionHash, index, data, topics }) =>
      [blockHash, transactionHash, index, data, ...topics]);
  }
  const cold = await scan(initial);
  assert.deepEqual(events(cold.rows), events(reference));
  const next = await provider.getBlock("latest");
  assert.ok(next?.hash && next.number >= initial.number);
  const warm = await scan(next);
  assert.equal((await provider.getBlock(initial.number))?.hash, initial.hash);
  assert.deepEqual(events(warm.rows.filter(x => x.blockNumber <= initial.number)), events(reference));
  console.log({
    chain: 97, from: r.block, through: initial.number, launches: reference.length,
    serialMs, coldMs: cold.ms, additionalBlocks: next.number - initial.number, warmMs: warm.ms,
  });
}
const rpc = new ethers.JsonRpcProvider("https://bsc-testnet-rpc.publicnode.com", 97, { cacheTimeout: -1 });
measure(rpc).catch(() => {
  console.error("Could not verify matching BSC 97 launch history.");
  process.exitCode = 1;
}).finally(() => rpc.destroy());
