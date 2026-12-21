import { registration as r } from "../verify-testnet.mjs";
import { rpc } from "./chain.mjs";

const ROUTER = r.router.toLowerCase();
const SEALED_COMMITTED =
  "0x9c4a0c95f3fb9a6c213f4fef85e90938bc01a14735e7d8fb16b3d354b73aebc2";
const COMMITMENTS_SELECTOR = "839df945";
const HASH = /^0x[0-9a-f]{64}$/i;
const WORD = /^0x[0-9a-f]{64}$/i;
const ADDRESS_WORD = /^0x0{24}[0-9a-f]{40}$/i;
const CALL_RESULT = /^0x[0-9a-f]{384}$/i;
const ZERO = "0x" + "0".repeat(64);
const ZERO_ADDRESS = "0x" + "0".repeat(40);

function fail(message) {
  throw Error(message);
}

function toBlockNumber(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value))
    fail("Unavailable block number");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0)
    fail("Unavailable block number");
  return n;
}

function toAddress(word) {
  if (!WORD.test(word) || !ADDRESS_WORD.test(word))
    fail("Invalid address word");
  return "0x" + word.slice(26).toLowerCase();
}

function formatEther(wei) {
  const s = wei.toString();
  if (s.length <= 18) {
    const frac = s.padStart(18, "0").replace(/0+$/, "");
    return frac ? "0." + frac : "0";
  }
  const whole = s.slice(0, -18);
  const frac = s.slice(-18).replace(/0+$/, "");
  return frac ? whole + "." + frac : whole;
}

export async function lookupOrder(hash, read = rpc) {
  if (typeof hash !== "string" || !HASH.test(hash))
    fail("Invalid transaction hash");

  const receipt = await read("eth_getTransactionReceipt", [hash]);
  if (!receipt || typeof receipt !== "object") fail("Receipt unavailable");
  if (receipt.status !== "0x1") fail("Transaction failed");

  const receiptHash = receipt.transactionHash ?? receipt.hash;
  if (
    typeof receiptHash !== "string" ||
    receiptHash.toLowerCase() !== hash.toLowerCase()
  )
    fail("Receipt does not match transaction");
  if (typeof receipt.to !== "string" || receipt.to.toLowerCase() !== ROUTER)
    fail("Receipt is not for the router");
  if (typeof receipt.blockHash !== "string" || !HASH.test(receipt.blockHash))
    fail("Receipt block unavailable");
  if (typeof receipt.blockNumber !== "string")
    fail("Receipt block unavailable");
  const blockNumber = toBlockNumber(receipt.blockNumber);
  if (!Array.isArray(receipt.logs)) fail("Receipt logs unavailable");

  const block = await read("eth_getBlockByNumber", [
    receipt.blockNumber,
    false,
  ]);
  if (
    !block ||
    typeof block.hash !== "string" ||
    block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()
  )
    fail("Receipt block not canonical");
  if (block.number !== undefined && toBlockNumber(block.number) !== blockNumber)
    fail("Receipt block mismatch");

  const matches = receipt.logs.filter(
    (log) =>
      log &&
      typeof log.address === "string" &&
      log.address.toLowerCase() === ROUTER &&
      Array.isArray(log.topics) &&
      typeof log.topics[0] === "string" &&
      log.topics[0].toLowerCase() === SEALED_COMMITTED,
  );
  if (matches.length !== 1) fail("Missing or duplicate SealedCommitted event");

  const log = matches[0];
  if (log.topics.length !== 3) fail("Invalid SealedCommitted event");
  const token = toAddress(log.topics[1]);
  if (typeof log.topics[2] !== "string" || !WORD.test(log.topics[2]))
    fail("Invalid SealedCommitted commitId");
  const commitId = log.topics[2].toLowerCase();
  if (
    typeof log.data !== "string" ||
    !/^0x[0-9a-f]{128}$/i.test(log.data)
  )
    fail("Invalid SealedCommitted data");
  const commitHash = "0x" + log.data.slice(2, 66).toLowerCase();
  const bucketAmount = BigInt("0x" + log.data.slice(66));
  if (commitHash === ZERO || bucketAmount === 0n)
    fail("Invalid SealedCommitted event");

  const head = await read("eth_getBlockByNumber", ["latest", false]);
  if (
    !head ||
    typeof head.number !== "string" ||
    typeof head.hash !== "string" ||
    !HASH.test(head.hash)
  )
    fail("State block unavailable");
  const checkedAt = toBlockNumber(head.number);
  if (checkedAt < blockNumber) fail("State block behind receipt");

  const result = await read("eth_call", [
    {
      to: r.router,
      data: "0x" + COMMITMENTS_SELECTOR + commitId.slice(2),
    },
    head.number,
  ]);
  if (typeof result !== "string" || !CALL_RESULT.test(result))
    fail("Commitment unavailable");

  const words = result.slice(2).match(/.{64}/g);
  const payer = toAddress("0x" + words[0]);
  const storedToken = toAddress("0x" + words[1]);
  const storedHash = "0x" + words[2].toLowerCase();
  const storedBucket = BigInt("0x" + words[3]);
  const depositedAt = Number(BigInt("0x" + words[4]));
  const status = Number(BigInt("0x" + words[5]));
  if (!Number.isSafeInteger(depositedAt) || depositedAt <= 0)
    fail("Commitment unavailable");
  if (
    payer === ZERO_ADDRESS ||
    storedToken !== token ||
    storedHash !== commitHash ||
    storedBucket !== bucketAmount
  )
    fail("Commitment mismatch");
  if (![1, 2, 3].includes(status)) fail("Unknown commitment status");

  const after = await read("eth_getBlockByNumber", [head.number, false]);
  if (
    !after ||
    typeof after.hash !== "string" ||
    after.hash.toLowerCase() !== head.hash.toLowerCase()
  )
    fail("State block not canonical");

  return {
    token,
    commitId,
    payer,
    bucket: formatEther(bucketAmount),
    status,
    depositedAt,
    block: blockNumber,
    checkedAt,
  };
}
