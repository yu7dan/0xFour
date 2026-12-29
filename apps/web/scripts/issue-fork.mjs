// The upstream provides a public historical transaction only. All writes use the isolated Anvil adapter.
import assert from "node:assert/strict";
import { createPublicClient, http, decodeFunctionData, parseAbi, formatEther, isAddressEqual } from "viem";
import { manager } from "../src/lib/bsc.ts";
import { creationCall, issuedToken } from "../src/lib/issue.ts";
import { prepareCreation, sendReviewed, reader } from "../src/lib/orders.ts";
export async function testIssue(rpc, readUrl, standard, localUrl) {
  const tx = await createPublicClient({ transport: http(readUrl) }).getTransaction({
    hash: standard
      ? "0x3ba7b6326f0119afed58de99cc418ee1764463e853d01efee26d87697337d536"
      : "0x0c0b3e02a2d64c9d8f5778f51351fd7bd53f34169c8ff3703f5e65dfcf483eb9",
  });
  assert.equal(tx.blockNumber, standard ? 141788665n : 141789074n);
  assert.ok(isAddressEqual(tx.to, manager));
  const {
    args: [createArg, signature],
  } = decodeFunctionData({
    abi: parseAbi(["function createToken(bytes args,bytes signature) payable"]),
    data: tx.input,
  });
  const draft = standard
    ? { name: "量子猫", symbol: "量子猫", preSale: "1.5", feePlan: true, tax: null }
    : {
        tax: {
          feeRate: 2,
          feeRateSell: 2,
          recipientRate: 97,
          recipientAddress: "0xAA22C112E56A3DFdD9497caCC8ef4Ab4DFD3B5b3",
          divideRate: 3,
          minSharing: 10000,
          burnRate: 0,
          liquidityRate: 0,
          giggleCharityRate: 0,
        },
        feePlan: false,
        name: "央视新闻明奶",
        symbol: "2027你放羊过来吧",
        preSale: formatEther(tx.value),
      };
  const call = creationCall(
    draft,
    { target: "16.985", feeBuy: "0.01", feeSell: "0.01" },
    { createArg, signature },
  );
  assert.equal(call.data, tx.input);
  assert.throws(() =>
    creationCall({ ...draft, feePlan: !draft.feePlan }, { target: "16.985" }, { createArg, signature }),
  );
  if (!standard)
    assert.throws(() =>
      creationCall({ ...draft, tax: null }, { target: "16.985" }, { createArg, signature }),
    );
  const account = tx.from;
  await rpc("anvil_impersonateAccount", [account]);
  await rpc("evm_setNextBlockTimestamp", [standard ? 1798372840 : 1798373024]);
  const session = {
    kind: "browser",
    account,
    provider: {
      request: async ({ method, params }) => (method === "eth_accounts" ? [account] : rpc(method, params)),
    },
  };
  const review = await prepareCreation(session, call);
  const hash = await sendReviewed(session, review, new AbortController().signal);
  const receipt = await reader(session).waitForTransactionReceipt({ hash });
  const token = issuedToken(receipt, account, standard ? "103497799" : "103497810");
  assert.equal(
    token,
    standard ? "0x7336fd8e38f251ef829cBCb52691B8e405D14444" : "0xd4E8138b52aeBD3dac901c1e6De241667ab6FfFf",
  );
  if (!standard) {
    const names = [
      "feeRateBuy",
      "feeRateSell",
      "rateFounder",
      "rateHolder",
      "rateBurn",
      "rateLiquidity",
      "rateGiggleCharity",
      "rateBinanceCharity",
      "minShare",
      "founder",
    ];
    const state = await Promise.all(
      names.map((functionName) =>
        reader(session).readContract({
          address: token,
          abi: parseAbi([
            "function " +
              functionName +
              "() view returns (" +
              (functionName === "founder" ? "address" : "uint256") +
              ")",
          ]),
          functionName,
        }),
      ),
    );
    assert.deepEqual(state, [
      2n,
      2n,
      97n,
      3n,
      0n,
      0n,
      0n,
      0n,
      10000n * 10n ** 18n,
      draft.tax.recipientAddress,
    ]);
  }
  assert.equal(issuedToken(receipt, account, "0"), undefined);
  console.log("Isolated Four.meme creation PASS", token, receipt.gasUsed);
  if (localUrl) {
    // Verify immediate post-launch detail & quote while head - 3 is still before creation.
    process.env.BSC_MARKET_RPC = localUrl;
    const { detail, estimate } = await import("../server/market.ts");
    const info = await detail(token);
    assert.equal(info.listing.address.toLowerCase(), token.toLowerCase());
    assert.equal(info.venue, "Classic");
    assert(Number(info.listing.price) > 0, "expected positive launch price");
    assert(info.history.length >= 1, "expected pre-sale trade in launch history");
    const q = await estimate(token, true, "0.01");
    assert.equal(q.venue, "Classic");
    assert(Number(q.output) > 0, "expected positive immediate buy quote");
    assert.equal(q.tax, standard ? undefined : 2);
    console.log("Immediate post-launch detail & quote PASS", token, "trades=" + info.history.length, "tax=" + q.tax);
  }
  if (process.argv.includes("--roundtrip")) await testNewMarket(rpc, token);
}

// Exercise a new buyer against the token actually emitted by this fork's creation.
// The second account and its BNB exist only on this local chain.
async function testNewMarket(rpc, token) {
  assert.match(await rpc("web3_clientVersion"), /^anvil/i);
  const { balances, prepareOrder } = await import("../src/lib/orders.ts");
  const { erc20Abi, parseEther, toHex, zeroAddress } = await import("viem");
  const { readAsset, prepareTransfer, sendTransfer, transferId, verifiedTransfer } =
    await import("../src/lib/funds.ts");
  const buyer = "0x1111111111111111111111111111111111111027";
  const recipient = "0x2222222222222222222222222222222222221027";
  await rpc("anvil_impersonateAccount", [buyer]);
  await rpc("anvil_setBalance", [buyer, toHex(parseEther("0.1"))]);
  await rpc("anvil_mine", ["0x3"]);
  const s = {
    account: buyer,
    kind: "embedded",
    sendTrade: (tx) =>
      rpc("eth_sendTransaction", [{ ...tx, from: buyer, value: toHex(tx.value), chainId: 56 }]),
    provider: {
      request: ({ method, params }) => (method === "eth_accounts" ? [buyer] : rpc(method, params)),
    },
  };
  const c = reader(s);
  const signal = new AbortController().signal;
  const allowance = () =>
    c.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [buyer, manager] });
  const confirm = (hash) => c.waitForTransactionReceipt({ hash, pollingInterval: 500, timeout: 45000 });
  const before = await balances(s, token);
  assert.equal(before.tokens, 0n);
  let sold;
  for (const action of ["buy", "approve", "sell"]) {
    const buy = action === "buy";
    const r = await prepareOrder(s, {
      token,
      source: "Classic",
      venue: "Classic",
      buy,
      input: buy ? "0.01" : formatEther(sold),
      bps: 100,
    });
    assert.equal(r.action, action);
    const prev = await balances(s, token);
    const mined = await confirm(await sendReviewed(s, r, signal));
    assert.equal(mined.status, "success");
    const after = await balances(s, token);
    if (buy) {
      assert(after.tokens > 0n);
      sold = (after.tokens / 1000000000n) * 1000000000n;
      assert(sold > 0n);
      assert(after.tokens >= r.minOut);
      if (r.tax) assert.equal((after.tokens * 10000n) / r.output, 10000n);
      console.log("Actual new-token receipt vs quote (bps)", String((after.tokens * 10000n) / r.output));
    } else if (action === "approve") {
      assert.equal(await allowance(), sold);
      assert.equal(after.tokens, prev.tokens);
    } else {
      assert.equal(await allowance(), 0n);
      assert.equal(after.tokens, prev.tokens - sold);
      const proceeds = after.bnb - prev.bnb + mined.gasUsed * mined.effectiveGasPrice;
      assert(proceeds > 0n);
      assert.equal((proceeds * 10000n) / r.output, 10000n);
      console.log("Actual BNB proceeds vs quote (bps)", String((proceeds * 10000n) / r.output));
    }
    console.log("New Classic market", action, "PASS");
  }
  const out = await prepareTransfer(s, await readAsset(s, zeroAddress), recipient, "0.001");
  const start = await c.getBalance({ address: recipient });
  const tx = await confirm(await sendTransfer(s, out, signal));
  assert(await verifiedTransfer(s, tx, zeroAddress, transferId(out)));
  assert.equal((await c.getBalance({ address: recipient })) - start, parseEther("0.001"));
  console.log("Post-sale BNB transfer PASS on local Anvil");
}
