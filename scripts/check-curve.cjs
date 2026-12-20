// Read-only parity against an already running seeded local fork.
const assert = require("node:assert/strict");
const { ethers: e } = require("../web/node_modules/ethers");
const {
  spot,
  quote,
  commitHash,
  seal,
  poolQuote,
} = require("../web/preview/engine.ts");
const u = e.parseEther;
const read = async (route) => {
  const res = await fetch("http://127.0.0.1:4000/api/" + route, {
    redirect: "error",
    signal: AbortSignal.timeout(7000),
  });
  assert.equal(res.status, 200);
  return res.json();
};
(async () => {
  const h = await read("health");
  assert.equal(h.rpcUrl, "http://127.0.0.1:8545");
  assert.equal(h.chainId, 31337);
  const t = (await read("tokens")).tokens.find(
    (t) => t.symbol === "OBSD" && t.metadata?.name === "Obsidian Frog",
  );
  assert.ok(t, "Seeded OBSD required");
  const rpc = new e.JsonRpcProvider(h.rpcUrl, 31337);
  try {
    assert.equal((await rpc.getNetwork()).chainId, 31337n);
    const router = new e.Contract(
      h.addresses.router,
      [
        "function computeCommitHash(address,address,uint256,uint256,bytes32) pure returns(bytes32)",
      ],
      rpc,
    );
    const o = seal(t.address, u("0.037"), u("35000"));
    assert.equal(
      commitHash(o),
      await router.computeCommitHash(
        o.token,
        o.recipient,
        o.budget,
        o.minimum,
        o.salt,
      ),
    );
    const curve = new e.Contract(
      t.curveModule,
      [
        "function params() view returns(uint256,uint256,uint256,uint256)",
        "function evaluate((address,address,uint256,bool,uint256,uint256,uint256,bytes)) view returns ((bool,uint256,uint256,string))",
        "function getLastPrice(address,uint256,uint256) view returns(uint256)",
      ],
      rpc,
    );
    const c = {
      sale: u(t.saleAmount),
      fixed: u(t.sealedSupplyCap),
      floor: u(t.initialPrice),
      end: u(t.endPrice),
    };
    const [, , minimum] = await curve.params();
    const points = [
      0n,
      c.fixed - u("100.2"),
      c.fixed,
      c.fixed + 1n,
      c.sale - u("250.123456"),
      c.sale - 1n,
      c.sale,
    ];
    let count = 0;
    for (const x of points) {
      assert.equal(
        spot(c, x),
        await curve.getLastPrice(t.address, c.sale - x, u("10")),
      );
      for (const y of points.filter((n) => n > x)) {
        for (const buy of [true, false]) {
          if (buy && y - x < minimum && y !== c.sale) continue;
          const result = await curve.evaluate([
            t.address,
            t.creator,
            y - x,
            buy,
            c.sale - (buy ? x : y),
            u("10"),
            h.blockTimestamp,
            "0x",
          ]);
          assert.equal(result[0], true);
          assert.equal(result[1], quote(c, x, y, buy));
          count++;
        }
      }
    }
    const pool = { tokens: u(t.poolTokens), bnb: u(t.poolQuote) };
    for (const sell of [true, false]) {
      for (const input of [u("0.01"), u("1"), u(sell ? "1000" : "0.037")]) {
        const actual = await read(
          "pcs-quote?token=" +
            t.address +
            "&side=" +
            (sell ? "sell" : "buy") +
            "&amountIn=" +
            input,
        );
        assert.equal(actual.pcsRouter, h.pcsRouter);
        assert.equal(
          BigInt(actual.amountOut),
          poolQuote(pool, sell, input).output,
        );
      }
    }
    console.log("Verified 6 V2 buy and sell quotes against the seeded pool.");
    console.log(
      "Verified commitment, " +
        points.length +
        " spot prices and " +
        count +
        " directional quotes against the fork contracts.",
    );
  } finally {
    rpc.destroy();
  }
})().catch((err) => {
  console.error(err.shortMessage || err.message);
  process.exitCode = 1;
});
