// Live Hinkal API for a throwaway, unfunded identity. Only the local, ephemeral
// Anvil initialized by test-spot-fork.mjs receives an eth_sendTransaction.
import assert from "node:assert/strict";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { hexToString, parseEther, toHex } from "viem";
import { authorize, quote, status, preview, broadcast, pool } from "../src/lib/hinkal.ts";
import { reader } from "../src/lib/orders.ts";

export async function testPrivateSend(rpc) {
  assert.match(await rpc("web3_clientVersion"), /^anvil/i);
  const wallet = privateKeyToAccount(generatePrivateKey());
  const recipient = privateKeyToAccount(generatePrivateKey()).address;
  let sends = 0;
  await rpc("anvil_impersonateAccount", [wallet.address]);
  await rpc("anvil_setBalance", [wallet.address, toHex(parseEther("1"))]);
  const s = {
    account: wallet.address,
    kind: "browser",
    provider: {
      async request({ method, params }) {
        if (method === "eth_accounts") return [wallet.address];
        if (method === "personal_sign") {
          const message = hexToString(params[0]);
          assert(message.startsWith("Authorize Hinkal session\n"));
          assert(!message.includes("submit transactions"));
          return wallet.signMessage({ message });
        }
        if (method === "eth_signTypedData_v4") {
          const typed = JSON.parse(params[1]);
          assert.equal(typed.primaryType, "PrivateSend");
          assert.equal(typed.domain.chainId, 56);
          assert.equal(typed.message.recipients[0].recipient, recipient);
          return wallet.signTypedData(typed);
        }
        if (method === "eth_sendTransaction") {
          assert.equal(params[0].to, pool);
          assert.equal(params[0].from, wallet.address);
          assert.equal(params[0].chainId, 56);
          assert.equal(++sends, 1);
        }
        return rpc(method, params);
      },
    },
  };
  const signal = new AbortController().signal;
  const access = await authorize(s, signal);
  console.log("Attested Hinkal session confirmed");
  const r = await quote(s, access, recipient, parseEther("0.01"), signal);
  assert.equal(r.amount + r.fee, r.value);
  console.log("Authenticated quote received and unsigned BNB transaction checked");
  assert.equal((await status(access, r.orderId, signal)).stage, "processing");
  const resumed = await authorize(s, signal);
  assert.equal((await status(resumed, r.orderId, signal)).stage, "processing");
  assert.equal(sends, 0);
  console.log("Order lookup after fresh session confirmed");
  const gas = await preview(s, r);
  const hash = await broadcast(s, r, gas, signal);
  const client = reader(s);
  const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 500, timeout: 30000 });
  assert.equal(receipt.status, "success");
  const tx = await client.getTransaction({ hash });
  assert.equal(tx.value, r.value);
  assert.equal(tx.input, r.data);
  assert.equal(sends, 1);
  console.log("Hinkal BNB deposit confirmed on local Anvil only. No live transfer or payout.");
}
