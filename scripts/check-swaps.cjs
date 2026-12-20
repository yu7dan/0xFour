// Read-only. Reconstruct inputs from the submitted calldata, independently
// of the displayed numbers, and check receipts using the app's verifier.
const assert = require("node:assert/strict");
const { ethers: e } = require("../web/node_modules/ethers");
const { verifyTrade } = require("../web/src/lib/trade.ts");
const abi = new e.Interface([
  "function buyByBudget(address token,uint256 amount,uint256 minimum,uint256,bytes) payable",
  "function sell(address token,uint256 amount,uint256 minimum,uint256,bytes)",
  "function stealthBuy(address token,address recipient,uint256 minimum,bytes,bytes1) payable",
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 minimum,address[] path,address to,uint256 deadline) payable",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amount,uint256 minimum,address[] path,address to,uint256 deadline)",
]);
async function read(route) {
  const response = await fetch("http://127.0.0.1:4000/api/" + route, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  return response.json();
}
async function check() {
  const h = await read("health");
  assert.equal(h.chainId, 31337);
  assert.equal(h.rpcUrl, "http://127.0.0.1:8545");
  const rpc = new e.JsonRpcProvider(h.rpcUrl, 31337);
  try {
    const { tokens } = await read("tokens");
    const verified = new Set();
    for (const t of tokens) {
      if (!["SHDW", "OBSD"].includes(t.symbol)) continue;
      const detail = await read("tokens/" + t.address);
      const fills = detail.activity.filter(
        (x) => x.kind === "buy" || x.kind === "sell",
      );
      for (const fill of fills) {
        const tx = await rpc.getTransaction(fill.txHash);
        assert.ok(tx);
        const call = abi.parseTransaction(tx);
        if (!call) continue;
        const args = call.args,
          pool = call.name.startsWith("swapExact"),
          sell =
            call.name === "sell" || call.name.startsWith("swapExactTokens");
        const key =
          (pool ? "V2" : call.name === "stealthBuy" ? "One-time" : "Curve") +
          " " +
          (sell ? "sell" : "buy");
        if (verified.has(key)) continue;
        if (pool) {
          const path = [h.addresses.wrappedNative, t.address];
          assert.deepEqual([...args.path], sell ? path.reverse() : path);
          assert.equal(args.to, tx.from);
          assert.ok(t.pcsPair);
        } else assert.equal(args.token, t.address);
        if (call.name === "buyByBudget") assert.equal(args.amount, tx.value);
        const receipt = await rpc.getTransactionReceipt(fill.txHash);
        const result = verifyTrade(
          h,
          { sell, input: sell ? args.amount : tx.value, minimum: args.minimum },
          {
            token: t.address,
            pair: pool ? t.pcsPair : null,
            oneTime: args.recipient,
            trader: tx.from,
            hash: fill.txHash,
          },
          receipt,
        );
        assert.equal(fill.kind, result.sell ? "sell" : "buy");
        assert.equal(fill.blockNumber, result.block);
        verified.add(key);
        console.log("Verified", key, t.symbol, "at block", result.block);
        if (verified.size === 5) break;
      }
    }
    for (const key of ["V2 buy", "V2 sell", "Curve buy", "Curve sell"])
      assert(verified.has(key), "Missing seeded " + key);
  } finally {
    rpc.destroy();
  }
}
check().catch((e) => {
  console.error(e.shortMessage || e.message);
  process.exitCode = 1;
});
