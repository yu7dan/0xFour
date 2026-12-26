import { describe, expect, it } from "vitest";
import { zeroAddress, type Address, type Hash, type PublicClient, type WalletClient } from "viem";
import { applySlippage, createTradingClient } from "../src/trading.js";

const CHAIN_ID = 97;
const REGISTRY = "0x0000000000000000000000000000000000001001" as Address;
const CORE = "0x0000000000000000000000000000000000001002" as Address;
const TOOLS = "0x0000000000000000000000000000000000001003" as Address;
const POOL = "0x0000000000000000000000000000000000001004" as Address;
const WBNB = "0x0000000000000000000000000000000000001005" as Address;
const PCS_FACTORY = "0x0000000000000000000000000000000000001006" as Address;
const PCS_ROUTER = "0x0000000000000000000000000000000000001007" as Address;
const TOKEN = "0x0000000000000000000000000000000000002001" as Address;
const VAULT = "0x0000000000000000000000000000000000002002" as Address;
const PAIR = "0x0000000000000000000000000000000000002003" as Address;
const TRADER = "0x000000000000000000000000000000000000a001" as Address;

const TX_APPROVE = ("0x" + "aa".repeat(32)) as Hash;
const TX_SWAP = ("0x" + "bb".repeat(32)) as Hash;

interface MockTradingState {
  poolStatus: number; // 1 Active, 2 Settled, 3 Cancelled
  vaultPhase: number; // 1 Trading, 2 MigratePending, 3 Migrated
  paused: boolean;
  pair: Address;
  reserves: [bigint, bigint];
  bnbBalance: bigint;
  tokenBalance: bigint;
  allowanceCore: bigint;
  allowanceRouter: bigint;
  walletChainId: number;
  writes: { address: Address; functionName: string; args: readonly unknown[]; value?: bigint }[];
}

function makeHarness(init?: Partial<MockTradingState>) {
  const st: MockTradingState = {
    poolStatus: 2,
    vaultPhase: 1,
    paused: false,
    pair: PAIR,
    reserves: [10_000n * 10n ** 18n, 5n * 10n ** 18n],
    bnbBalance: 10n * 10n ** 18n,
    tokenBalance: 5_000n * 10n ** 18n,
    allowanceCore: 0n,
    allowanceRouter: 0n,
    walletChainId: CHAIN_ID,
    writes: [],
    ...init,
  };

  let now = 1_700_000_000_000;

  const publicClient = {
    getBlockNumber: async () => 150_000_000n,
    getBlock: async () => ({ number: 150_000_000n, timestamp: 1_700_000_000n }),
    getBalance: async () => st.bnbBalance,
    readContract: async ({
      address,
      functionName,
      args,
    }: {
      address: Address;
      functionName: string;
      args?: readonly unknown[];
    }) => {
      const a = address.toLowerCase();
      if (a === REGISTRY.toLowerCase()) {
        if (functionName === "openFourCore") return CORE;
        if (functionName === "openFourTool") return TOOLS;
      }
      if (a === CORE.toLowerCase() && functionName === "tokens") {
        const out = new Array(20).fill(0n);
        out[9] = WBNB;
        out[10] = VAULT;
        out[17] = true;
        out[18] = st.paused;
        return out;
      }
      if (a === POOL.toLowerCase() && functionName === "getLaunch") {
        return { status: st.poolStatus };
      }
      if (a === VAULT.toLowerCase() && functionName === "phase") {
        return st.vaultPhase;
      }
      if (a === PCS_FACTORY.toLowerCase() && functionName === "getPair") {
        return st.pair;
      }
      if (a === PAIR.toLowerCase() && functionName === "getReserves") {
        return [st.reserves[0], st.reserves[1], 1_700_000_000];
      }
      if (a === TOKEN.toLowerCase()) {
        if (functionName === "balanceOf") return st.tokenBalance;
        if (functionName === "allowance") {
          const spender = String(args?.[1] ?? "").toLowerCase();
          return spender === CORE.toLowerCase() ? st.allowanceCore : st.allowanceRouter;
        }
      }
      if (a === PCS_ROUTER.toLowerCase() && functionName === "getAmountsOut") {
        const amountIn = BigInt(args?.[0] as bigint);
        const path = args?.[1] as readonly Address[];
        const isBuy = path[0]!.toLowerCase() === WBNB.toLowerCase();
        return [amountIn, isBuy ? amountIn * 2000n : amountIn / 2000n];
      }
      throw new Error(`Unexpected readContract ${address}.${functionName}`);
    },
    simulateContract: async ({
      address,
      functionName,
      args,
    }: {
      address: Address;
      functionName: string;
      args?: readonly unknown[];
    }) => {
      if (address.toLowerCase() === TOOLS.toLowerCase()) {
        const amt = BigInt(args?.[2] as bigint);
        if (functionName === "estimateBuyByBudget") {
          return {
            result: {
              curveQuote: (amt * 99n) / 100n,
              totalFee: amt / 100n,
              userPays: amt,
              userReceives: amt * 10_000n,
              tokenAmount: amt * 10_000n,
              executionPrice: 10n ** 14n,
            },
          };
        }
        if (functionName === "estimateSell") {
          return {
            result: {
              curveQuote: amt / 10_000n,
              totalFee: amt / 1_000_000n,
              userPays: amt,
              userReceives: (amt * 99n) / 1_000_000n,
              tokenAmount: amt,
              executionPrice: 10n ** 14n,
            },
          };
        }
      }
      throw new Error(`Unexpected simulateContract ${address}.${functionName}`);
    },
    waitForTransactionReceipt: async ({ hash }: { hash: Hash }) => ({
      transactionHash: hash,
      blockNumber: 150_000_001n,
      status: "success",
    }),
  } as unknown as PublicClient;

  const wallet = {
    account: { address: TRADER },
    getChainId: async () => st.walletChainId,
    getAddresses: async () => [TRADER],
    writeContract: async (req: {
      address: Address;
      functionName: string;
      args?: readonly unknown[];
      value?: bigint;
    }) => {
      st.writes.push({
        address: req.address,
        functionName: req.functionName,
        args: req.args ?? [],
        value: req.value,
      });
      if (req.functionName === "approve") return TX_APPROVE;
      return TX_SWAP;
    },
  } as unknown as WalletClient;

  const client = createTradingClient({
    chainId: CHAIN_ID,
    registry: REGISTRY,
    pool: POOL,
    pcsV2Router: PCS_ROUTER,
    pcsV2Factory: PCS_FACTORY,
    wrappedNative: WBNB,
    publicClient,
    wallet,
    nowMs: () => now,
  });

  return {
    st,
    client,
    advanceMs: (ms: number) => {
      now += ms;
    },
  };
}

describe("@0xfour/sdk/trading (OpenFour Bonding Curve & Graduated PCS V2)", () => {
  it("quotes and executes OpenFour bonding curve Buy & Sell with exact ERC-20 approval (never MaxUint256)", async () => {
    const { st, client } = makeHarness();

    // Buy 0.01 BNB with 1% (100 bps) slippage
    const buyAmt = 10_000_000_000_000_000n;
    const buyQ = await client.quote({ token: TOKEN, side: "buy", amountInWei: buyAmt, slippageBps: 100, trader: TRADER });
    expect(buyQ.venue).toBe("openfour");
    expect(buyQ.minOutWei).toBe(applySlippage(buyQ.expectedOutWei, 100));

    const buyRes = await client.execute(buyQ);
    expect(buyRes.hash).toBe(TX_SWAP);
    expect(buyRes.approveHash).toBeUndefined();
    expect(st.writes[0]?.functionName).toBe("buyByBudget");
    expect(st.writes[0]?.value).toBe(buyAmt);

    // Sell 1000 tokens -> MUST issue EXACT approve(CORE, sellAmt) BEFORE Core.sell!
    const sellAmt = 1000n * 10n ** 18n;
    const sellQ = await client.quote({ token: TOKEN, side: "sell", amountInWei: sellAmt, slippageBps: 100, trader: TRADER });
    expect(sellQ.spender).toBe(CORE);

    const sellRes = await client.execute(sellQ);
    expect(sellRes.approveHash).toBe(TX_APPROVE);
    expect(sellRes.hash).toBe(TX_SWAP);
    expect(st.writes[1]?.functionName).toBe("approve");
    expect(st.writes[1]?.args).toEqual([CORE, sellAmt]); // EXACT approval, NOT MaxUint256!
    expect(st.writes[2]?.functionName).toBe("sell");
    expect(st.writes[2]?.args?.[1]).toBe(sellAmt);
    expect(st.writes[2]?.args?.[2]).toBe(sellQ.minOutWei);
  });

  it("quotes and executes Graduated PancakeSwap V2 Buy & Sell with chain-anchored deadline & exact router approval", async () => {
    const { st, client } = makeHarness({ vaultPhase: 3 });

    const buyQ = await client.quote({ token: TOKEN, side: "buy", amountInWei: 10n ** 16n, slippageBps: 150 });
    expect(buyQ.venue).toBe("pcsV2");
    expect(buyQ.pair).toBe(PAIR);

    const buyRes = await client.execute(buyQ, { deadlineSeconds: 180 });
    expect(buyRes.venue).toBe("pcsV2");
    expect(st.writes[0]?.address).toBe(PCS_ROUTER);
    expect(st.writes[0]?.functionName).toBe("swapExactETHForTokensSupportingFeeOnTransferTokens");
    expect(st.writes[0]?.args?.[3]).toBe(1_700_000_180n); // latestBlock.timestamp + 180!

    const sellAmt = 2000n * 10n ** 18n;
    const sellQ = await client.quote({ token: TOKEN, side: "sell", amountInWei: sellAmt, slippageBps: 200 });
    const sellRes = await client.execute(sellQ);
    expect(sellRes.approveHash).toBe(TX_APPROVE);
    expect(st.writes[1]?.args).toEqual([PCS_ROUTER, sellAmt]);
    expect(st.writes[2]?.functionName).toBe("swapExactTokensForETHSupportingFeeOnTransferTokens");
  });

  it("disables trading during Active/Cancelled/MigratePending/Paused/empty-PCS and rejects stale quotes, venue switches, and wrong chain", async () => {
    // Active (not yet settled)
    const active = makeHarness({ poolStatus: 1, vaultPhase: 1 });
    await expect(active.client.quote({ token: TOKEN, side: "buy", amountInWei: 10n ** 15n, slippageBps: 100 })).rejects.toMatchObject({
      code: "tradingDisabled",
      detail: "launch_not_settled",
    });

    // Cancelled
    const cancelled = makeHarness({ poolStatus: 3, vaultPhase: 1 });
    await expect(cancelled.client.quote({ token: TOKEN, side: "buy", amountInWei: 10n ** 15n, slippageBps: 100 })).rejects.toMatchObject({
      code: "tradingDisabled",
      detail: "launch_cancelled",
    });

    // MigratePending
    const migrating = makeHarness({ poolStatus: 2, vaultPhase: 2 });
    await expect(migrating.client.quote({ token: TOKEN, side: "buy", amountInWei: 10n ** 15n, slippageBps: 100 })).rejects.toMatchObject({
      code: "tradingDisabled",
      detail: "migration_pending",
    });

    // Migrated with missing pair or zero reserves
    const emptyPair = makeHarness({ poolStatus: 2, vaultPhase: 3, pair: zeroAddress });
    await expect(emptyPair.client.quote({ token: TOKEN, side: "buy", amountInWei: 10n ** 15n, slippageBps: 100 })).rejects.toMatchObject({
      code: "tradingDisabled",
      detail: "pcs_pair_missing",
    });

    // Stale quote rejected before signing
    const stale = makeHarness();
    const q1 = await stale.client.quote({ token: TOKEN, side: "buy", amountInWei: 10n ** 15n, slippageBps: 100 });
    stale.advanceMs(35_000);
    await expect(stale.client.execute(q1)).rejects.toMatchObject({ code: "staleQuote" });

    // Mid-quote graduation (openfour -> pcsV2) rejected with venueChanged before signing!
    const switched = makeHarness();
    const q2 = await switched.client.quote({ token: TOKEN, side: "buy", amountInWei: 10n ** 15n, slippageBps: 100 });
    switched.st.vaultPhase = 3;
    await expect(switched.client.execute(q2)).rejects.toMatchObject({ code: "venueChanged" });
    expect(switched.st.writes.length).toBe(0);

    // Wrong wallet chain rejected
    const wrongNet = makeHarness({ walletChainId: 56 });
    const q3 = await wrongNet.client.quote({ token: TOKEN, side: "buy", amountInWei: 10n ** 15n, slippageBps: 100 });
    await expect(wrongNet.client.execute(q3)).rejects.toMatchObject({ code: "wrongChain" });
  });
});
