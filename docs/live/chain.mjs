// Read-only BSC testnet live market reader. No wallet, signing, or credentials.
import { registration as r } from "../verify-testnet.mjs";

const RPC_URLS = [
  "https://bsc-testnet-dataseed.bnbchain.org",
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
];
const LOG_URLS = [
  "https://bsc-testnet-rpc.publicnode.com",
  "https://bsc-testnet.publicnode.com",
];
const CHAIN_ID = "0x61";
const TOKEN_CREATED_TOPIC =
  "0x7dae4dcd1b20eb0445e7cc1d02b3e2e7f32fa63081a0e764732c269f2b8f228f";
const PRESET_TOPIC =
  "0x" + BigInt(r.preset).toString(16).padStart(64, "0");
const RANGE = 5000;
const PAGE = 1000;
const CONCURRENCY = 3;
const TIMEOUT_MS = 12000;

function timeoutSignal() {
  if (
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
  ) {
    return AbortSignal.timeout(TIMEOUT_MS);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), TIMEOUT_MS);
  return controller.signal;
}

const REQUEST_ID = 1;

class TransportError extends Error {}

async function post(url, method, params, signal) {
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: REQUEST_ID,
        method,
        params,
      }),
      signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
  } catch (err) {
    throw new TransportError(
      err && typeof err.message === "string" ? err.message : "RPC unavailable",
    );
  }
  if (!res.ok) throw new TransportError("RPC unavailable");
  let reply;
  try {
    reply = await res.json();
  } catch {
    throw new TransportError("Invalid RPC response");
  }
  if (!reply || typeof reply !== "object" || Array.isArray(reply))
    throw Error("Invalid RPC response");
  if (reply.jsonrpc !== "2.0" || reply.id !== REQUEST_ID)
    throw Error("Invalid RPC response");
  if (reply.error) throw Error("RPC error");
  if (reply.result === null || reply.result === undefined)
    throw Error("Null RPC result");
  return reply.result;
}

function requireChain(result) {
  if (typeof result !== "string" || result.toLowerCase() !== CHAIN_ID)
    throw Error("Wrong chain");
}

function nonNull(result) {
  if (result === null || result === undefined)
    throw Error("Null RPC result");
}

async function rpcOn(url, method, params, signal) {
  if (method === "eth_chainId") {
    const result = await post(url, method, params, signal);
    requireChain(result);
    return result;
  }
  requireChain(await post(url, "eth_chainId", [], signal));
  const result = await post(url, method, params, signal);
  nonNull(result);
  return result;
}

export async function rpc(method, params = []) {
  let lastError;
  for (const url of RPC_URLS) {
    try {
      return await rpcOn(url, method, params, timeoutSignal());
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new TransportError("RPC unavailable");
}

async function readChain(url, signal) {
  const result = await post(url, "eth_chainId", [], signal);
  requireChain(result);
  return result;
}

async function logRpc(url, params, signal) {
  const result = await post(url, "eth_getLogs", params, signal);
  if (!Array.isArray(result)) throw Error("Invalid log response");
  return result;
}

function hexToInt(value, label) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value))
    throw Error("Invalid " + label);
  const big = BigInt(value);
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("Invalid " + label);
  return Number(big);
}

function isHash(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

async function readBlock(url, height, signal) {
  const block = await post(
    url,
    "eth_getBlockByNumber",
    ["0x" + height.toString(16), false],
    signal,
  );
  if (!block || typeof block !== "object" || Array.isArray(block))
    throw Error("Missing block");
  if (hexToInt(block.number, "block number") !== height)
    throw Error("Unexpected block number");
  if (!isHash(block.hash)) throw Error("Invalid block hash");
  const timestamp = hexToInt(block.timestamp, "block timestamp");
  return { hash: block.hash.toLowerCase(), timestamp };
}

function topicAddress(topic) {
  if (typeof topic !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(topic))
    throw Error("Invalid topic");
  if (!/^0x0{24}[0-9a-fA-F]{40}$/.test(topic))
    throw Error("Invalid address topic");
  return "0x" + topic.slice(26).toLowerCase();
}

function validateLog(log, start, end) {
  if (!log || typeof log !== "object" || Array.isArray(log))
    throw Error("Malformed log");
  if (typeof log.removed !== "boolean") throw Error("Malformed log");
  if (log.removed) throw Error("Removed log");
  if (
    typeof log.address !== "string" ||
    log.address.toLowerCase() !== r.core.toLowerCase()
  )
    throw Error("Unexpected log address");
  if (
    !Array.isArray(log.topics) ||
    log.topics.length !== 4 ||
    typeof log.topics[0] !== "string" ||
    log.topics[0].toLowerCase() !== TOKEN_CREATED_TOPIC ||
    typeof log.topics[1] !== "string" ||
    log.topics[1].toLowerCase() !== PRESET_TOPIC
  )
    throw Error("Unexpected log topics");
  const creator = topicAddress(log.topics[2]);
  const token = topicAddress(log.topics[3]);
  const block = hexToInt(log.blockNumber, "log block");
  if (block < start || block > end) throw Error("Log out of range");
  if (!isHash(log.transactionHash)) throw Error("Invalid transaction hash");
  if (
    typeof log.logIndex !== "string" ||
    !/^0x[0-9a-fA-F]+$/.test(log.logIndex)
  )
    throw Error("Invalid log index");
  const logIndex = hexToInt(log.logIndex, "log index");
  if (typeof log.data !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(log.data))
    throw Error("Invalid log data");
  if (!isHash(log.blockHash)) throw Error("Invalid log block hash");
  return {
    block,
    logIndex,
    blockHash: log.blockHash.toLowerCase(),
    token,
    creator,
    tx: log.transactionHash.toLowerCase(),
  };
}

async function fetchPage(url, start, end, signal) {
  const logs = await logRpc(
    url,
    [
      {
        address: r.core,
        fromBlock: "0x" + start.toString(16),
        toBlock: "0x" + end.toString(16),
        topics: [TOKEN_CREATED_TOPIC, PRESET_TOPIC],
      },
    ],
    signal,
  );
  return logs.map((log) => validateLog(log, start, end));
}

async function readMarketAt(url) {
  const signal = timeoutSignal();
  const chainBefore = await readChain(url, signal);
  const head = hexToInt(
    await post(url, "eth_blockNumber", [], signal),
    "head",
  );
  const to = head - 3;
  const from = to - RANGE + 1;
  if (!Number.isSafeInteger(from) || from < 0)
    throw Error("Invalid market range");

  const before = await readBlock(url, to, signal);
  const pages = [];
  for (let start = from; start <= to; start += PAGE) {
    pages.push({ start, end: Math.min(start + PAGE - 1, to) });
  }

  const rows = [];
  const blockHashes = new Map();
  const seenLogs = new Set();
  for (let i = 0; i < pages.length; i += CONCURRENCY) {
    const batch = pages.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(({ start, end }) => fetchPage(url, start, end, signal)),
    );
    for (const pageRows of results) {
      for (const row of pageRows) {
        if (row.block === to && row.blockHash !== before.hash)
          throw Error("Chain changed during market read");
        const known = blockHashes.get(row.block);
        if (known && known !== row.blockHash)
          throw Error("Inconsistent log block hash");
        blockHashes.set(row.block, row.blockHash);
        const key = row.blockHash + ":" + row.logIndex;
        if (seenLogs.has(key)) throw Error("Duplicate log");
        seenLogs.add(key);
        rows.push(row);
      }
    }
  }

  const after = await readBlock(url, to, signal);
  const chainAfter = await readChain(url, signal);
  if (chainAfter.toLowerCase() !== chainBefore.toLowerCase())
    throw Error("Chain changed during read");
  if (after.hash !== before.hash || after.timestamp !== before.timestamp)
    throw Error("Chain changed during market read");

  rows.sort(
    (a, b) =>
      b.block - a.block ||
      b.logIndex - a.logIndex ||
      (a.tx < b.tx ? -1 : a.tx > b.tx ? 1 : 0),
  );
  return {
    from,
    to,
    timestamp: before.timestamp,
    projects: rows.map(({ token, creator, tx, block }) => ({
      token,
      creator,
      tx,
      block,
    })),
  };
}

export async function readMarket() {
  let lastError;
  for (const url of LOG_URLS) {
    try {
      return await readMarketAt(url);
    } catch (err) {
      if (!(err instanceof TransportError)) throw err;
      lastError = err;
    }
  }
  throw lastError ?? new TransportError("RPC unavailable");
}

export async function readBalance(address) {
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address))
    throw Error("Invalid address");
  const result = await rpc("eth_getBalance", [address, "latest"]);
  if (typeof result !== "string" || !/^0x[0-9a-fA-F]+$/.test(result))
    throw Error("Invalid balance");
  const wei = BigInt(result);
  const unit = 10n ** 18n;
  const whole = wei / unit;
  const fraction = (wei % unit).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

// Resolve a project at one canonical block. A fallback starts a new snapshot
// so a partial response from one endpoint never completes another's result.
export async function projectSnapshot(load) {
  let lastError;
  for (const url of RPC_URLS) {
    const signal = timeoutSignal();
    try {
      requireChain(await post(url, "eth_chainId", [], signal));
      const tip = hexToInt(await post(url, "eth_blockNumber", [], signal), "tip");
      const height = tip - 3;
      if (height < r.block) throw Error("Deployment not available");
      const before = await readBlock(url, height, signal);
      const call = (to, data) => post(url, "eth_call", [
        { to, data }, "0x" + height.toString(16),
      ], signal);
      const project = await load(call, height, before.timestamp);
      const after = await readBlock(url, height, signal);
      if (before.hash !== after.hash) throw Error("Snapshot replaced");
      return project;
    } catch (err) {
      if (!(err instanceof TransportError)) throw err;
      lastError = err;
    }
  }
  throw lastError ?? Error("Unavailable");
}
