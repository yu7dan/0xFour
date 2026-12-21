// Public BSC testnet receipt and read-only calls. No wallet or signing API.
export const registration = {
  tx: "0xe1bbd69367042168daeffbe25d9ae11357582d01a1066ca2b820f279465cb54d",
  block: 149617840,
  blockHash:
    "0x0bcf79b44c3566b32f71a8c65d8e0eee7be46888ce524b048aa9a316e4a2bdf1",
  registry: "0xd2818588952e2d6e2e51d46c8f1959c09be603bb",
  core: "0xc3f3328a49302f7fa9a5494f641fde2b9eb89265",
  router: "0x385c033e75f8000461b00c7472f56a8c6ef100d9",
  preset: 900040001,
  presetDigest:
    "7f898a3758d340cbba0b02ec621760e6f30f64a54e77f59a55bb9f2e23253921",
};

const endpoints = [
  "https://bsc-testnet-dataseed.bnbchain.org",
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
];

async function rpc(calls, endpoint, signal) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(
      calls.map(([method, params], id) => ({
        jsonrpc: "2.0",
        id,
        method,
        params,
      })),
    ),
    signal,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
  });
  if (!res.ok) throw Error("RPC unavailable");
  const replies = await res.json();
  if (!Array.isArray(replies) || replies.length !== calls.length)
    throw Error("Incomplete RPC reply");
  const byId = new Map();
  for (const reply of replies) {
    const id = reply?.id;
    if (!Number.isInteger(id) || id < 0 || id >= calls.length || byId.has(id))
      throw Error("Malformed RPC reply");
    byId.set(id, reply);
  }
  return calls.map((_, id) => {
    const reply = byId.get(id);
    if (!reply?.result || reply.error) throw Error("Incomplete RPC reply");
    return reply.result;
  });
}

async function verify(read, endpoint, signal) {
  const r = registration;
  const [chain, receipt, height] = await read(
    [
      ["eth_chainId", []],
      ["eth_getTransactionReceipt", [r.tx]],
      ["eth_blockNumber", []],
    ],
    endpoint,
    signal,
  );
  if (
    chain !== "0x61" ||
    receipt?.status !== "0x1" ||
    receipt.transactionHash !== r.tx ||
    receipt.to?.toLowerCase() !== r.registry ||
    receipt.blockHash !== r.blockHash ||
    Number(receipt.blockNumber) !== r.block ||
    !/^0x[0-9a-f]+$/i.test(height) ||
    Number(height) < r.block
  )
    return false;
  const call = (to, data) => ["eth_call", [{ to, data }, height]];
  const [registry, core, preset] = await read(
    [
      call(r.core, "0x7b103999"), // registry()
      call(r.router, "0x8ecad39d"), // fourCore()
      call(r.registry, "0xaabc4b3c" + r.preset.toString(16).padStart(64, "0")), // getPreset(uint256)
    ],
    endpoint,
    signal,
  );
  const word = (address) => "0x" + address.slice(2).padStart(64, "0");
  if (
    registry !== word(r.registry) ||
    core !== word(r.core) ||
    !/^0x[0-9a-f]{1536}$/i.test(preset)
  )
    return false;
  const bytes = Uint8Array.from(preset.slice(2).match(/../g), (x) =>
    parseInt(x, 16),
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (n) => n.toString(16).padStart(2, "0")).join("") ===
    r.presetDigest
    ? Number(height)
    : false;
}

export async function checkRegistration(read = rpc) {
  let failure;
  for (const endpoint of endpoints) {
    const signal = AbortSignal.timeout(8000);
    try {
      return await verify(read, endpoint, signal);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}
