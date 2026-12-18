// Cross-check every public order in the running demo against node receipts.
const { verifyRecord } = require("../web/src/lib/orderCheck.ts");
const { publicRecord } = require("../web/src/lib/disclosure.ts");
const assert = require("node:assert/strict");
const api = async (route) => {
  const r = await fetch("http://127.0.0.1:4000/api/" + route);
  assert.equal(r.status, 200);
  return r.json();
};
(async () => {
  const h = await api("health");
  assert.equal(h.chainId, 31337);
  assert.equal(h.rpcUrl, "http://127.0.0.1:8545");
  const { tokens } = await api("tokens");
  let count = 0;
  for (const t of tokens) {
    if (!t.commitCount) continue;
    const detail = await api("tokens/" + t.address);
    for (const c of detail.commits) {
      const record = publicRecord(detail, c.commitId, h.chainId);
      assert.ok(record);
      const checked = await verifyRecord(h, record);
      assert.ok(checked >= record.commit.blockNumber);
      count++;
    }
  }
  assert.ok(count > 0, "No public records to check");
  console.log("Verified " + count + " records from transaction receipts");
})().catch((e) => {
  console.error(e.shortMessage || e.message);
  process.exitCode = 1;
});
