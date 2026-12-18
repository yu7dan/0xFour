// Verify the public fixture offline. Export only from a local, seeded fork.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { groth16 } = require("../web/node_modules/snarkjs");
const file = path.resolve(__dirname, "../docs/proof/sample.json");
async function capture() {
  const { publicRecord } = require("../web/src/lib/disclosure.ts");
  const { verifyOrderEvidence } = require("../web/src/lib/orderCheck.ts");
  const api = async (route) => {
    const res = await fetch("http://127.0.0.1:4000/api/" + route, {
      redirect: "error",
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const h = await api("health");
  assert.equal(h.chainId, 31337);
  assert.equal(h.rpcUrl, "http://127.0.0.1:8545");
  const project = (await api("tokens")).tokens.find(
    (t) => t.symbol === "OBSD" && t.privacy.zkEnabled,
  );
  assert.ok(project, "Missing seeded OBSD launch");
  const detail = await api("tokens/" + project.address);
  const record = publicRecord(detail, detail.reveals[0].commitId, h.chainId);
  const { inputs } = await verifyOrderEvidence(h, record);
  assert.ok(inputs);
  const { a, b, c, signals } = inputs;
  return {
    chainId: 31337,
    symbol: "OBSD",
    txHash: record.reveal.txHash,
    signals,
    proof: {
      pi_a: [...a, "1"],
      pi_b: [...b.map((row) => row.slice().reverse()), ["1", "0"]],
      pi_c: [...c, "1"],
      protocol: "groth16",
      curve: "bn128",
    },
    vkey: JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../circuits/build/verification_key.json"),
        "utf8",
      ),
    ),
  };
}
async function run() {
  for (const [installed, asset] of [
    ["build/snarkjs.min.js", "snarkjs.min.js"],
    ["COPYING", "COPYING.txt"],
  ]) {
    const source = fs.readFileSync(
      path.resolve(__dirname, "../web/node_modules/snarkjs", installed),
    );
    const published = fs.readFileSync(path.join(path.dirname(file), asset));
    assert.ok(
      source.equals(published),
      asset + " differs from installed snarkjs",
    );
  }
  const regenerate = process.argv[2] === "--export";
  assert.equal(process.argv.length, regenerate ? 3 : 2);
  const sample = regenerate
    ? await capture()
    : JSON.parse(fs.readFileSync(file, "utf8"));
  const { vkey, signals, proof } = sample;
  assert.equal(sample.chainId, 31337);
  assert.equal(sample.symbol, "OBSD");
  assert.match(sample.txHash, /^0x[0-9a-f]{64}$/i);
  assert.equal(signals.length, 4);
  assert.equal(vkey.nPublic, 4);
  assert.equal(
    await groth16.verify(vkey, signals, proof),
    true,
    "original proof",
  );
  for (let i = 0; i < 4; i++) {
    const changed = signals.slice();
    changed[i] = (BigInt(changed[i]) ^ 1n).toString();
    assert.equal(
      await groth16.verify(vkey, changed, proof),
      false,
      "changed public input " + i,
    );
  }
  if (regenerate)
    fs.writeFileSync(file, JSON.stringify(sample, null, 2) + "\n");
  console.log(
    "OBSD Groth16 verified. Changes to root, token, nullifier and recipient all rejected.",
  );
}
run().then(
  () => process.exit(0),
  (e) => {
    console.error(e.message);
    process.exit(1);
  },
);
