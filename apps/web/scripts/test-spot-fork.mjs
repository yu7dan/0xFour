// Local-only execution. The upstream RPC is read ONLY by the ephemeral Anvil process.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { getAddress, erc20Abi, parseEther } from "viem";
import { prepareOrder, sendReviewed, reader, balances } from "../src/lib/orders.ts";
import { parseFill, valueAsset } from "../src/lib/portfolio.ts";
import { manager, core, router } from "../src/lib/bsc.ts";

const privateSend = process.argv.includes("--hinkal");
const funds = privateSend || process.argv.includes("--funds");
const standard = process.argv.includes("--standard");
const issuance = standard || process.argv.includes("--issue");
const readUrl =
  process.env.BSC_MARKET_RPC || (funds ? "https://bsc-rpc.publicnode.com" : "https://56.rpc.thirdweb.com");
const block = standard ? 141788664 : issuance ? 141789073 : 141744037;
const fixtures = [
  ["Classic", "0x5b9494310129dc3A07e5696FC53FB85647654444", manager],
  ["OpenFour", "0x80e02a3ff19a5e7f3f31d2f4a93fa897b8a46666", core],
  ["PCS V2", "0x5c85d6c6825ab4032337f11ee92a72df936b46f6", router],
];
const host = "127.0.0.1";
const probe = createServer();
probe.listen(0, host);
await once(probe, "listening");
const { port } = probe.address();
probe.close();
await once(probe, "close");
const fork = spawn(
  "anvil",
  [
    "--host",
    host,
    "--port",
    String(port),
    "--fork-url",
    readUrl,
    ...(funds ? [] : ["--fork-block-number", String(block)]),
    "--chain-id",
    "56",
    "--no-storage-caching",
    "--timeout",
    "12000",
    "--retries",
    "2",
    ...(process.env.BSC_FORK_BY_NUMBER === "1" ? ["--fork-state-by-number"] : []),
    "--silent",
    "--accounts",
    "0",
  ],
  { stdio: "ignore" },
);
const exited = once(fork, "exit").catch(() => null);
const stop = () => fork.kill();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
let id = 0;
async function rpc(method, params = []) {
  assert.equal(fork.exitCode, null, "local fork exited");
  const response = await fetch("http://" + host + ":" + port, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(90000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: ++id }),
  }).catch((err) => {
    throw Error("Local RPC request failed for " + method + " (" + err.name + ")");
  });
  const body = await response.json();
  if (body.error?.code === 3)
    console.warn(
      method,
      "local simulation revert",
      body.error.message?.slice(0, 120),
      body.error.data?.slice?.(0, 10),
    );
  if (body.error) {
    // Only log the error category. Upstream messages may contain RPC credentials.
    const category = /429|rate limit/i.test(body.error.message)
      ? "rate limit"
      : /historical state|missing trie|archive|pruned/i.test(body.error.message)
        ? "historical state unavailable"
        : /timed? ?out|timeout/i.test(body.error.message)
          ? "timeout"
          : /403|unauthorized/i.test(body.error.message)
            ? "access denied"
            : "RPC error";
    console.warn("Local RPC", method, body.error.code, category);
    throw Error("Local RPC failed for " + method + " (" + body.error.code + ")");
  }
  return body.result;
}
try {
  await once(fork, "spawn");
  let version;
  for (let i = 0; i < 100 && !version; i++) {
    version = await rpc("web3_clientVersion").catch(() => null);
    if (!version) await wait(300);
  }
  assert.match(version ?? "", /^anvil/i, "expected local Anvil");
  if (!funds) assert.equal(Number(await rpc("eth_blockNumber")), block);
  if (privateSend) {
    const { testPrivateSend } = await import("./private-fork.mjs");
    await testPrivateSend(rpc);
  } else if (issuance) {
    const { testIssue } = await import("./issue-fork.mjs");
    await testIssue(rpc, readUrl, standard, "http://" + host + ":" + port);
  } else {
    const account = getAddress("0x1111111111111111111111111111111111111027");
    await rpc("anvil_impersonateAccount", [account]);
    await rpc("anvil_setBalance", [account, "0x4563918244f40000"]);
    let signed = 0;
    const session = {
      kind: "embedded",
      sendTrade: (tx) =>
        session.provider.request({
          method: "eth_sendTransaction",
          params: [{ ...tx, from: account, value: "0x" + tx.value.toString(16), chainId: 56 }],
        }),
      account,
      provider: {
        async request({ method, params }) {
          if (method === "eth_accounts") return [account];
          if (method === "eth_sendTransaction") {
            assert.equal(params[0].from, account);
            signed++;
          }
          return rpc(method, params);
        },
      },
    };
    if (funds) {
      const { testFunds } = await import("./funds-fork.mjs");
      await testFunds(rpc, session);
      assert.equal(signed, 2);
    } else if (process.argv.includes("--browser-only")) {
      const { testBrowser } = await import("./spot-browser.mjs");
      await testBrowser({ rpc, account, token: fixtures[0][1], localUrl: "http://" + host + ":" + port });
    } else {
      const client = reader(session);
      for (const [venue, address, spender] of fixtures) {
        const token = getAddress(address);
        const source = venue === "PCS V2" ? "Classic" : venue;
        const sell = venue === "PCS V2" ? "1" : "1000";
        const allowance = () =>
          client.readContract({
            address: token,
            abi: erc20Abi,
            functionName: "allowance",
            args: [account, spender],
          });
        const start = await balances(session, token);
        assert.equal(await allowance(), 0n);
        let bought;
        for (const action of ["buy", "approve", "sell"]) {
          const prior = await balances(session, token);
          const before = signed;
          const buy = action === "buy";
          const review = await prepareOrder(session, {
            token,
            source,
            venue,
            buy,
            input: buy ? "0.001" : sell,
            bps: 100,
          });
          assert.equal(before, signed);
          assert.equal(review.action, action);
          assert.equal(review.spender.toLowerCase(), spender.toLowerCase());
          assert(review.minOut > 0n);
          const hash = await sendReviewed(session, review, new AbortController().signal);
          assert.equal(signed, before + 1);
          const receipt = await client.waitForTransactionReceipt({
            hash,
            timeout: 90000,
            pollingInterval: 250,
          });
          assert.equal(receipt.status, "success");
          assert.equal(receipt.to.toLowerCase(), (action === "approve" ? token : spender).toLowerCase());
          const after = await balances(session, token);
          if (action !== "approve") {
            const fill = parseFill(receipt, account, token, action, review.tax);
            const gas = receipt.gasUsed * receipt.effectiveGasPrice;
            assert(fill, venue + " missing receipt fill");
            assert.equal(
              BigInt(fill.quantity),
              buy ? after.tokens - prior.tokens : prior.tokens - after.tokens,
            );
            assert.equal(BigInt(fill.bnb), buy ? prior.bnb - after.bnb - gas : after.bnb - prior.bnb + gas);
            const asset = { token, balance: after.tokens };
            const value = await valueAsset(session, asset, source);
            assert(value > 0n, venue + " valuation");
            assert.equal(await valueAsset(session, asset), value, venue + " imported token");
            assert.equal(parseFill(receipt, spender, token, action), undefined);
            assert.equal(parseFill(receipt, account, token, buy ? "sell" : "buy"), undefined);
            if (venue === "Classic") assert.equal(parseFill(receipt, account, token, action, 1), undefined);
          }
          if (buy) {
            bought = after.tokens;
            assert(bought - start.tokens >= review.minOut);
            assert(after.bnb < start.bnb);
          } else if (action === "approve") {
            assert.equal(after.tokens, bought);
            assert.equal(await allowance(), parseEther(sell));
          } else {
            assert.equal(after.tokens, bought - parseEther(sell));
            assert.equal(await allowance(), 0n);
            const tx = await client.getTransaction({ hash });
            assert.equal(tx.value, 0n);
          }
          console.log("Local fork", venue, action, "PASS");
        }
      }
      assert.equal(signed, 9);
    }
  }
} finally {
  stop();
  // A hung historical read can otherwise keep Anvil alive and mask the original failure.
  const killTimer = setTimeout(() => fork.kill("SIGKILL"), 5000);
  await exited;
  clearTimeout(killTimer);
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
}

// The venue checks change balances, prices, nonces and block heights. Start
// the browser journey at the same fixed block as the standalone UI test.
if (!funds && !issuance && process.argv.includes("--browser") && !process.argv.includes("--browser-only")) {
  const ui = spawn(process.execPath, [...process.execArgv, process.argv[1], "--browser-only"], {
    stdio: "inherit",
  });
  const [status] = await once(ui, "exit");
  assert.equal(status, 0, "Isolated browser journey failed");
}
