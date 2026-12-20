import { ethers } from "ethers";
import type { HealthInfo, LocalReceipt } from "./api";
import type { publicRecord } from "./disclosure";

type PublicOrder = NonNullable<ReturnType<typeof publicRecord>>;
const abi = [
  "function commitOrder(address token,bytes32 commitHash) payable returns (bytes32)",
  "event StealthExited(address indexed token,address indexed stealthOwner,address indexed payoutRecipient,uint256 tokenAmount,uint256 bnbOut,uint256 relayerFee,bool withdrewRawTokens)",
  "event RefundWrapped(address indexed token,bytes32 indexed commitId,address indexed recipient,address wrappedNative,uint256 amount,bool isPenalty)",
  "event SealedCommitted(address indexed token,bytes32 indexed commitId,bytes32 commitHash,uint256 bucketAmount)",
  "event SealedRevealed(address indexed token,bytes32 indexed commitId,address indexed stealthRecipient,uint256 quoteSpent,uint256 tokensBought,uint256 quoteRefunded)",
  "event ExpiredCommitmentRefunded(address indexed token,bytes32 indexed commitId,address indexed committer,uint256 refundedAmount,uint256 penaltyAmount)",
  "function commitments(bytes32) view returns(address committer,address token,bytes32 commitHash,uint256 bucketAmount,uint64 committedAt,uint8 status)",
  "function timeoutPenaltyBps() view returns(uint16)",
  "function refundExpiredCommitment(bytes32)",
];
const events = new ethers.Interface(abi);
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function expect(ok: unknown): asserts ok {
  if (!ok) throw Error("Order mismatch");
}
type Log = Pick<ethers.Log, "address" | "data" | "topics">;
export function checkedEvent(
  logs: readonly Log[],
  router: string,
  name: string,
  id?: string,
) {
  const fragment = events.getEvent(name)!;
  const matches = logs.filter(
    (l) =>
      eq(l.address, router) &&
      l.topics[0] === fragment.topicHash &&
      (!id || l.topics[2] === id),
  );
  expect(matches.length === 1);
  return events.decodeEventLog(fragment, matches[0].data, matches[0].topics);
}
export function checkDeposit(
  router: string,
  draft: Pick<
    LocalReceipt,
    "committer" | "tokenAddress" | "commitHash" | "bucketBnb"
  >,
  hash: string,
  r: Pick<
    ethers.TransactionReceipt,
    "status" | "hash" | "logs" | "to" | "from"
  > | null,
) {
  expect(
    r?.status === 1 &&
      r.to &&
      eq(r.to, router) &&
      eq(r.from, draft.committer) &&
      eq(r.hash, hash),
  );
  const ev = checkedEvent(r.logs, router, "SealedCommitted");
  expect(
    eq(ev.token, draft.tokenAddress) &&
      ev.commitHash === draft.commitHash &&
      ev.bucketAmount === ethers.parseEther(draft.bucketBnb) &&
      ev.commitId !== ethers.ZeroHash,
  );
  return String(ev.commitId);
}

// A speed-up can leave the original hash without a receipt. The project
// index is only a source of candidate hashes. Resolve them against the RPC.
export async function recoverDeposit(
  router: string,
  draft: LocalReceipt,
  rpc: Pick<ethers.Provider, "getTransactionReceipt" | "getTransaction">,
  lookup: () => Promise<string | undefined>,
) {
  const original = draft.depositTx;
  let hash = original;
  let receipt = hash ? await rpc.getTransactionReceipt(hash) : null;
  if (!receipt) {
    hash = await lookup();
    if (!hash || hash === original) return { state: "pending" } as const;
    receipt = await rpc.getTransactionReceipt(hash);
  }
  if (!hash || !receipt) return { state: "pending" } as const;
  if (receipt.status === 0) {
    // A reverted transaction has no SealedCommitted log. Verify the input
    // before allowing a retry without the possible-duplicate warning.
    expect(
      original &&
        eq(hash, original) &&
        eq(receipt.hash, hash) &&
        receipt.to &&
        eq(receipt.to, router) &&
        eq(receipt.from, draft.committer),
    );
    const tx = await rpc.getTransaction(hash);
    expect(
      tx &&
        eq(tx.hash, hash) &&
        tx.to &&
        eq(tx.to, router) &&
        eq(tx.from, draft.committer) &&
        tx.value === ethers.parseEther(draft.bucketBnb) &&
        eq(
          tx.data,
          events.encodeFunctionData("commitOrder", [
            draft.tokenAddress,
            draft.commitHash,
          ]),
        ),
    );
    return { state: "reverted" } as const;
  }
  return {
    state: "confirmed",
    id: checkDeposit(router, draft, hash, receipt),
    hash,
  } as const;
}

type RefundTarget = Pick<
  CheckedOrder,
  "token" | "committer" | "wrapper" | "id" | "amount"
>;
function refundAsset(
  logs: readonly Log[],
  router: string,
  order: RefundTarget,
  amount: bigint,
) {
  const fragment = events.getEvent("RefundWrapped")!;
  const matches = logs
    .filter(
      (l) =>
        eq(l.address, router) &&
        l.topics[0] === fragment.topicHash &&
        l.topics[2] === order.id,
    )
    .map((l) => events.decodeEventLog(fragment, l.data, l.topics))
    .filter((ev) => !ev.isPenalty);
  if (!matches.length) return "BNB";
  const ev = matches[0];
  expect(
    matches.length === 1 &&
      eq(ev.token, order.token) &&
      eq(ev.recipient, order.committer) &&
      eq(ev.wrappedNative, order.wrapper) &&
      ev.amount === amount &&
      amount > 0n,
  );
  return "WBNB";
}
function reader(h: HealthInfo) {
  if (![31337, 97].includes(h.chainId)) throw Error("Wrong network");
  return new ethers.JsonRpcProvider(h.rpcUrl, h.chainId, { cacheTimeout: -1 });
}
async function receipt(rpc: ethers.JsonRpcProvider, hash: string) {
  expect(ethers.isHexString(hash, 32));
  const r = await rpc.getTransactionReceipt(hash);
  expect(r?.status === 1 && eq(r.hash, hash));
  expect((await rpc.getBlock(r.blockNumber))?.hash === r.blockHash);
  return r;
}

// Only query the configured chain. No wallet address, secret, proof or backup
// is posted to the application server, and a wallet isn't needed to inspect.
export async function lookupOrder(
  h: HealthInfo,
  hash: string,
  commitId?: string,
) {
  const rpc = reader(h);
  try {
    const router = h.addresses.router;
    const [r, tip, network] = await Promise.all([
      receipt(rpc, hash),
      rpc.getBlock("latest"),
      rpc.getNetwork(),
    ]);
    expect(
      tip?.hash &&
        network.chainId === BigInt(h.chainId) &&
        r.blockNumber >= h.deployBlock,
    );
    const ev = checkedEvent(r.logs, router, "SealedCommitted", commitId);
    const at = { blockTag: tip.number };
    const market = new ethers.Contract(router, abi, rpc);
    const token = new ethers.Contract(
      ev.token,
      [
        "function customData() view returns(address)",
        "function symbol() view returns(string)",
      ],
      rpc,
    );
    const [status, fee, customData, symbol] = await Promise.all([
      market.commitments(ev.commitId, at),
      market.timeoutPenaltyBps(at),
      token.customData(at),
      token.symbol(at),
    ]);
    expect(
      eq(status.token, ev.token) &&
        status.commitHash === ev.commitHash &&
        status.bucketAmount === ev.bucketAmount &&
        [1n, 2n, 3n].includes(status.status),
    );
    const config = await new ethers.Contract(
      customData,
      [
        "function getPrivacyConfig() view returns(uint64 commitEnd,uint64 revealEnd,bytes32 root,uint256,address authorizedRouter,address verifier)",
      ],
      rpc,
    ).getPrivacyConfig(at);
    expect(
      eq(config.authorizedRouter, router) &&
        config.commitEnd < config.revealEnd &&
        fee <= 1000n,
    );
    expect((await rpc.getBlock(tip.number))?.hash === tip.hash);
    const amount = BigInt(status.bucketAmount);
    const penalty = (amount * BigInt(fee)) / 10000n;
    return {
      root: String(config.root),
      verifier: String(config.verifier),
      wrapper: h.addresses.wrappedNative,
      token: String(ev.token),
      symbol: String(symbol),
      id: String(ev.commitId),
      hash: String(ev.commitHash),
      depositHash: r.hash,
      block: r.blockNumber,
      checkedBlock: tip.number,
      committer: String(status.committer),
      amount,
      fee: Number(fee),
      penalty,
      net: amount - penalty,
      commitEnd: Number(config.commitEnd),
      revealEnd: Number(config.revealEnd),
      now: tip.timestamp,
      status: Number(status.status),
    };
  } finally {
    rpc.destroy();
  }
}
export type CheckedOrder = Awaited<ReturnType<typeof lookupOrder>>;
export function checkRecord(
  record: PublicOrder,
  order: CheckedOrder,
  logs: readonly Log[],
) {
  expect(
    eq(record.token, order.token) &&
      record.commit.id === order.id &&
      record.commit.hash === order.hash &&
      order.depositHash === record.commit.txHash &&
      record.commit.blockNumber === order.block &&
      ethers.parseEther(record.commit.depositBnb) === order.amount,
  );
  const r = record.reveal,
    f = record.expiryRefund;
  if (r) {
    expect(!f && order.status === 2);
    const ev = checkedEvent(logs, record.router, "SealedRevealed", order.id);
    expect(
      r.refundAsset ===
        refundAsset(logs, record.router, order, ev.quoteRefunded),
    );
    expect(
      eq(ev.token, order.token) &&
        eq(ev.stealthRecipient, r.recipient) &&
        ev.quoteSpent === ethers.parseEther(r.spentBnb) &&
        ev.tokensBought === ethers.parseEther(r.tokens) &&
        ev.quoteRefunded === ethers.parseEther(r.refundBnb) &&
        ev.quoteSpent + ev.quoteRefunded === order.amount,
    );
  } else if (f) {
    expect(order.status === 3);
    const ev = checkedEvent(
      logs,
      record.router,
      "ExpiredCommitmentRefunded",
      order.id,
    );
    expect(
      f.refundAsset ===
        refundAsset(logs, record.router, order, ev.refundedAmount),
    );
    expect(
      eq(ev.token, order.token) &&
        eq(ev.committer, order.committer) &&
        ev.refundedAmount === ethers.parseEther(f.refundBnb) &&
        ev.penaltyAmount === ethers.parseEther(f.feeBnb) &&
        ev.refundedAmount + ev.penaltyAmount === order.amount,
    );
  } else expect(order.status === 1);
}
// The four public inputs must come from this launch and this reveal. No
// membership secret, Merkle path or commitment preimage is exported.
const revealInterface = new ethers.Interface([
  "function revealAndBuy(bytes32 commitId,address stealthRecipient,uint256 actualSpend,uint256 minTokensOut,bytes32 salt, (bytes32 nullifierHash,uint256[2] pA,uint256[2][2] pB,uint256[2] pC) zk, bytes ephemeralPubKey, bytes1 viewTag)",
]);
export function revealInputs(
  order: CheckedOrder,
  recipient: string,
  data: string,
) {
  const args = revealInterface.decodeFunctionData("revealAndBuy", data);
  expect(args.commitId === order.id && eq(args.stealthRecipient, recipient));
  const commitment = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["address", "address", "uint256", "uint256", "bytes32"],
      [order.token, recipient, args.actualSpend, args.minTokensOut, args.salt],
    ),
  );
  expect(commitment === order.hash);
  const zk = args.zk;
  const pair = (p: readonly bigint[]) => [String(p[0]), String(p[1])];
  return {
    a: pair(zk.pA),
    b: [pair(zk.pB[0]), pair(zk.pB[1])],
    c: pair(zk.pC),
    signals: [order.root, order.token, zk.nullifierHash, recipient].map((x) =>
      BigInt(x).toString(),
    ),
  };
}
export function checkSavedRecord(
  r: Pick<
    LocalReceipt,
    | "tokenAddress"
    | "commitId"
    | "commitHash"
    | "committer"
    | "stealthAddress"
    | "bucketBnb"
    | "actualSpendBnb"
    | "minTokensOutWei"
  >,
  record: PublicOrder,
) {
  expect(
    eq(record.token, r.tokenAddress) &&
      record.commit.id === r.commitId &&
      record.commit.hash === r.commitHash &&
      ethers.parseEther(record.commit.depositBnb) ===
        ethers.parseEther(r.bucketBnb) &&
      !!record.reveal !== !!record.expiryRefund,
  );
  if (record.reveal)
    expect(
      eq(record.reveal.recipient, r.stealthAddress) &&
        ethers.parseEther(record.reveal.tokens) >= BigInt(r.minTokensOutWei) &&
        ethers.parseEther(record.reveal.spentBnb) <=
          ethers.parseEther(r.actualSpendBnb),
    );
}

export async function verifyOrderEvidence(
  h: HealthInfo,
  record: PublicOrder,
  payer?: string,
) {
  expect(record.chainId === h.chainId && eq(record.router, h.addresses.router));
  const order = await lookupOrder(h, record.commit.txHash, record.commit.id);
  if (payer) expect(eq(order.committer, payer));
  const hash = record.reveal?.txHash ?? record.expiryRefund?.txHash;
  const rpc = reader(h);
  try {
    const result = hash ? await receipt(rpc, hash) : null;
    expect(!result || result.blockNumber <= order.checkedBlock);
    checkRecord(record, order, result?.logs || []);
    const block = order.checkedBlock;
    if (!result || !record.reveal || order.root === ethers.ZeroHash)
      return { block };
    expect(eq(order.verifier, h.addresses.zkVerifier));
    const tx = await rpc.getTransaction(result.hash);
    expect(
      tx?.to &&
        eq(tx.to, h.addresses.router) &&
        tx.blockHash === result.blockHash,
    );
    const inputs = revealInputs(order, record.reveal.recipient, tx.data);
    const verifier = new ethers.Contract(
      order.verifier,
      [
        "function verifyProof(uint256[2],uint256[2][2],uint256[2],uint256[4]) view returns(bool)",
      ],
      rpc,
    );
    expect(
      await verifier.verifyProof(inputs.a, inputs.b, inputs.c, inputs.signals, {
        blockTag: block,
      }),
    );
    return { block, inputs };
  } finally {
    rpc.destroy();
  }
}
export async function verifyRecord(
  h: HealthInfo,
  record: PublicOrder,
  payer?: string,
) {
  return (await verifyOrderEvidence(h, record, payer)).block;
}
export function canRefund(order: CheckedOrder, who: string) {
  return (
    order.status === 1 &&
    order.now >= order.revealEnd &&
    eq(order.committer, who)
  );
}
export async function submitRefund(
  h: HealthInfo,
  order: CheckedOrder,
  signer: ethers.Signer,
  onSent: (hash: string) => void,
) {
  const latest = await lookupOrder(h, order.depositHash, order.id);
  expect(
    latest.fee === order.fee &&
      latest.amount === order.amount &&
      latest.hash === order.hash &&
      canRefund(latest, await signer.getAddress()),
  );
  return sendRefund(h, latest, signer, onSent);
}

// Portfolio and token pages already hold an encrypted receipt. Check it
// directly on the configured chain without sending private inputs to the API.
export function checkRefundTerms(
  r: Pick<
    LocalReceipt,
    "committer" | "tokenAddress" | "commitHash" | "bucketBnb"
  >,
  chain: {
    status: bigint;
    committer: string;
    token: string;
    commitHash: string;
    bucketAmount: bigint;
  },
  payer: string,
  expectedFee: bigint,
  actualFee: bigint,
) {
  expect(
    chain.status === 1n &&
      eq(payer, r.committer) &&
      eq(chain.committer, payer) &&
      eq(r.tokenAddress, chain.token) &&
      r.commitHash === chain.commitHash &&
      ethers.parseEther(r.bucketBnb) === chain.bucketAmount &&
      actualFee === expectedFee &&
      actualFee >= 0n &&
      actualFee <= 1000n,
  );
}
export async function refundSavedOrder(
  h: HealthInfo,
  r: LocalReceipt,
  fee: bigint,
  signer: ethers.Signer,
  onSent: (hash: string) => void,
) {
  const rpc = reader(h);
  try {
    const router = new ethers.Contract(h.addresses.router, abi, rpc);
    const tip = await rpc.getBlock("latest");
    expect(tip?.hash && tip.number >= h.deployBlock);
    const at = { blockTag: tip.number };
    const [c, bps, payer] = await Promise.all([
      router.commitments(r.commitId, at),
      router.timeoutPenaltyBps(at),
      signer.getAddress(),
    ]);
    checkRefundTerms(r, c, payer, fee, bps);
    return await sendRefund(
      h,
      {
        token: c.token,
        committer: payer,
        amount: c.bucketAmount,
        id: r.commitId,
        wrapper: h.addresses.wrappedNative,
      },
      signer,
      onSent,
    );
  } finally {
    rpc.destroy();
  }
}

async function sendRefund(
  h: HealthInfo,
  order: RefundTarget,
  signer: ethers.Signer,
  onSent: (hash: string) => void,
) {
  expect((await signer.provider?.getNetwork())?.chainId === BigInt(h.chainId));
  const router = new ethers.Contract(h.addresses.router, abi, signer);
  // The router enforces the reveal deadline, even with a stale screen.
  await router.refundExpiredCommitment.staticCall(order.id);
  const tx = await router.refundExpiredCommitment(order.id);
  onSent(tx.hash);
  const mined = await tx.wait();
  expect(
    mined?.status === 1 &&
      mined.hash === tx.hash &&
      mined.to &&
      eq(mined.to, h.addresses.router) &&
      eq(mined.from, order.committer),
  );
  return checkedRefund(h.addresses.router, order, mined.logs);
}

export function checkedRefund(
  router: string,
  order: RefundTarget,
  logs: readonly Log[],
) {
  const ev = checkedEvent(logs, router, "ExpiredCommitmentRefunded", order.id);
  expect(
    eq(ev.committer, order.committer) &&
      eq(ev.token, order.token) &&
      ev.penaltyAmount + ev.refundedAmount === order.amount,
  );
  return (
    ethers.formatEther(ev.refundedAmount) +
    " " +
    refundAsset(logs, router, order, ev.refundedAmount)
  );
}

export async function refundFailed(h: HealthInfo, hash: string) {
  const rpc = reader(h);
  try {
    return (await rpc.getTransactionReceipt(hash))?.status === 0;
  } finally {
    rpc.destroy();
  }
}

type ExitOrder = {
  token: string;
  stealthOwner: string;
  payoutRecipient: string;
  amount: string;
  minBnbOut: string;
  relayerFeeBps: number;
  withdrawRawTokens: boolean;
  nonce: string;
  deadline: string;
};
export function checkExit(
  order: ExitOrder,
  logs: readonly Log[],
  router: string,
) {
  const ev = checkedEvent(logs, router, "StealthExited");
  expect(
    eq(ev.token, order.token) &&
      eq(ev.stealthOwner, order.stealthOwner) &&
      eq(ev.payoutRecipient, order.payoutRecipient) &&
      ev.tokenAmount === BigInt(order.amount) &&
      ev.withdrewRawTokens === order.withdrawRawTokens,
  );
  const gross = ev.bnbOut + ev.relayerFee;
  if (order.withdrawRawTokens) expect(gross === 0n);
  else
    expect(
      gross > 0n &&
        gross >= BigInt(order.minBnbOut) &&
        ev.relayerFee === (gross * BigInt(order.relayerFeeBps)) / 10000n,
    );
  return {
    net: ethers.formatEther(
      order.withdrawRawTokens ? ev.tokenAmount : ev.bnbOut,
    ),
    fee: ethers.formatEther(ev.relayerFee),
  };
}
const exitAbi = [
  "function stealthExit((address token,address stealthOwner,uint256 amount,uint256 minBnbOut,address payoutRecipient,uint16 relayerFeeBps,uint256 nonce,uint256 deadline,bool withdrawRawTokens) order,bytes signature)",
];
export async function submitWalletExit(
  h: HealthInfo,
  signer: ethers.Signer,
  account: string,
  order: ExitOrder,
  signature: string,
  beforeSend: () => void,
  sent: (hash: string) => void,
) {
  expect([31337, 97].includes(h.chainId) && order.relayerFeeBps === 0);
  expect(
    eq(await signer.getAddress(), account) &&
      (await signer.provider?.getNetwork())?.chainId === BigInt(h.chainId),
  );
  const contract = new ethers.Contract(h.addresses.router, exitAbi, signer);
  await contract.stealthExit.staticCall(order, signature);
  beforeSend();
  const tx = await contract.stealthExit(order, signature);
  sent(tx.hash);
  const result = await tx.wait(1, 60000);
  expect(result?.status === 1);
  return tx.hash as string;
}
export async function verifyExit(
  h: HealthInfo,
  hash: string,
  order: ExitOrder,
  signature: string,
) {
  const rpc = reader(h);
  try {
    const r = await receipt(rpc, hash);
    const tx = await rpc.getTransaction(hash);
    const iface = new ethers.Interface(exitAbi);
    expect(
      tx?.to &&
        eq(tx.to, h.addresses.router) &&
        tx.chainId === BigInt(h.chainId) &&
        tx.blockHash === r.blockHash &&
        tx.data === iface.encodeFunctionData("stealthExit", [order, signature]),
    );
    return checkExit(order, r.logs, h.addresses.router);
  } finally {
    rpc.destroy();
  }
}
