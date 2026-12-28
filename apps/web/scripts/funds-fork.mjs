import assert from "node:assert/strict";
import { parseEther, toHex, zeroAddress } from "viem";
import { reader } from "../src/lib/orders.ts";
import { readAsset, prepareTransfer, sendTransfer, transferId, verifiedTransfer } from "../src/lib/funds.ts";
import { wbnb } from "../src/lib/bsc.ts";
export async function testFunds(rpc, s) {
  assert.match(await rpc("web3_clientVersion"), /^anvil/i);
  const recipient = "0x2222222222222222222222222222222222221027";
  const client = reader(s);
  for (const token of [zeroAddress, wbnb]) {
    if (token === wbnb) {
      const deposit = await rpc("eth_sendTransaction", [
        { from: s.account, to: wbnb, value: toHex(parseEther("0.2")), data: "0xd0e30db0" },
      ]);
      assert.equal(
        (await client.waitForTransactionReceipt({ timeout: 30000, pollingInterval: 500, hash: deposit }))
          .status,
        "success",
      );
    }
    const receiver = { ...s, account: recipient };
    const before = await readAsset(receiver, token);
    const asset = await readAsset(s, token);
    const review = await prepareTransfer(s, asset, recipient, "0.01");
    const hash = await sendTransfer(s, review, new AbortController().signal);
    const receipt = await client.waitForTransactionReceipt({ timeout: 30000, pollingInterval: 500, hash });
    assert.equal(await verifiedTransfer(s, receipt, token, transferId(review)), true);
    assert.equal(await verifiedTransfer(s, receipt, token, transferId({ ...review, amount: 1n })), false);
    assert.equal((await readAsset(receiver, token)).balance - before.balance, parseEther("0.01"));
    console.log(asset.symbol, "transfer and receipt verified on local Anvil");
  }
}
