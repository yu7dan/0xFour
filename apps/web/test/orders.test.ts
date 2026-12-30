import { describe, it, expect, vi } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  parseEther,
  toHex,
  zeroAddress,
  type EIP1193Provider,
} from "viem";
import { abi, manager, helper } from "../src/lib/bsc.js";
import {
  approvalSnapshot,
  executeTrade,
  InsufficientOrderBnb,
  needsImpactConsent,
  prepareOrder,
  sendReviewed,
  withSlippage,
  type Intent,
  type Session,
} from "../src/lib/orders.js";

const account = "0x1111111111111111111111111111111111111111";
const token = "0x2222222222222222222222222222222222222222";
const intent: Intent = { token, buy: true, bps: 100, source: "Classic", venue: "Classic", input: "0.01" };
const hash = "0x" + "1".repeat(64);
function setup() {
  const state = {
    chain: "0x38",
    active: account,
    migrated: false,
    allowance: 0n,
    proceeds: 990n,
    buyProbe: 100n as bigint | null,
    sellProbe: undefined as bigint | undefined,
    buyReads: [] as { amount: bigint; block: string }[],
    preflight: () => {},
    receipt: () => ({
      status: "0x1",
      transactionHash: hash,
      from: account,
      to: token,
      blockNumber: "0xff",
      logs: [],
    }),
    revert: false,
    send: vi.fn(() => hash),
    cost: parseEther("0.01"),
    bnb: parseEther("1"),
  };
  const provider = {
    request: async ({ method, params }: { method: string; params: any[] }) => {
      switch (method) {
        case "eth_chainId":
          state.preflight();
          return state.chain;
        case "eth_accounts":
          return [state.active];
        case "eth_getTransactionByHash":
          return {
            from: account,
            to: token,
            hash,
            blockNumber: "0x70",
            value: "0x0",
            input: encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [manager, parseEther("4")],
            }),
          };
        case "eth_getTransactionReceipt":
          return state.receipt();
        case "eth_getBlockByNumber":
          return { number: "0xff", timestamp: "0x123", transactions: [] };
        case "eth_blockNumber":
          return "0xff";
        case "eth_gasPrice":
          return "0x3b9aca00";
        case "eth_getBalance":
          return toHex(state.bnb);
        case "eth_estimateGas":
          if (state.revert) throw Error("reverted");
          return "0x186a0";
        case "eth_sendTransaction":
          return state.send();
        case "eth_call": {
          const { data, to } = params[0];
          if (to.toLowerCase() === helper.toLowerCase()) {
            const { functionName, args } = decodeFunctionData({ abi, data });
            if (functionName === "getTokenInfo")
              return encodeFunctionResult({
                abi,
                functionName,
                result: [2n, manager, zeroAddress, 0n, 0n, 0n, 0n, 1n, 2n, 1n, 2n, state.migrated],
              });
            if (functionName === "tryBuy") {
              const amount = args[2];
              state.buyReads.push({ amount, block: params[1] });
              const small = amount < parseEther(intent.input);
              const output = small ? state.buyProbe : 10000n;
              if (output === null) throw Error("reference unavailable");
              return encodeFunctionResult({
                abi,
                functionName,
                result: [manager, zeroAddress, output, 2n, 1n, small ? amount : state.cost, 0n, 300n],
              });
            }
            if (functionName === "trySell") {
              const proceeds = args[1] < parseEther(intent.input)
                ? (state.sellProbe ?? state.proceeds / 100n)
                : state.proceeds;
              return encodeFunctionResult({
                abi,
                functionName,
                result: [manager, zeroAddress, proceeds, 10n],
              });
            }
          }
          if (to.toLowerCase() === token) {
            const { functionName } = decodeFunctionData({ abi: erc20Abi, data });
            if (functionName === "approve")
              return encodeFunctionResult({ abi: erc20Abi, functionName, result: true });
            if (functionName === "allowance" || functionName === "balanceOf")
              return encodeFunctionResult({
                abi: erc20Abi,
                functionName,
                result: functionName === "allowance" ? state.allowance : parseEther("100"),
              });
          }
          if (to.toLowerCase() === manager.toLowerCase()) {
            if (data === encodeFunctionData({ abi, functionName: "_tokenInfos", args: [token] }))
              return encodeFunctionResult({
                abi,
                functionName: "_tokenInfos",
                result: [token, zeroAddress, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
              });
            return "0x";
          }
          throw Error("unexpected call");
        }
        default:
          throw Error("unexpected RPC " + method);
      }
    },
  } as unknown as EIP1193Provider;
  const s: Session = {
    account,
    provider,
    kind: "embedded",
    sendTrade: async () => state.send() as `0x${string}`,
  };
  return { state, s };
}
describe("wallet-side mainnet orders", () => {
  it("blocks wrong chains, switched accounts and malformed amounts before signing", async () => {
    const { state, s } = setup();
    state.chain = "0x61";
    await expect(prepareOrder(s, intent)).rejects.toThrow("BSC 主网");
    state.chain = "0x38";
    state.active = token;
    await expect(prepareOrder(s, intent)).rejects.toThrow("已切换");
    state.active = account;
    await expect(prepareOrder(s, { ...intent, buy: false, input: "0.0000000001" })).rejects.toThrow("9 位");
    expect(state.send).not.toHaveBeenCalled();
  });
  it("enforces a positive floor and a bounded tolerance with integer arithmetic", () => {
    expect(withSlippage(101n, 100)).toBe(99n);
    for (const bps of [501, 1.1, -1]) expect(() => withSlippage(100n, bps)).toThrow();
    expect(() => withSlippage(1n, 1)).toThrow();
  });
  it("prepares without sending and checks the budget", async () => {
    const { s, state } = setup();
    const r = await prepareOrder(s, intent);
    expect(r).toMatchObject({ action: "buy", recipient: manager, minOut: 9900n, value: state.cost });
    state.cost++;
    await expect(prepareOrder(s, intent)).rejects.toThrow("预算");
    expect(state.send).not.toHaveBeenCalled();
    await expect(sendReviewed(s, r, new AbortController().signal)).resolves.toBe(hash);
    expect(state.send).toHaveBeenCalledTimes(1);
  });
  it.each([120n, null])("requires fresh consent for high or unavailable same-block impact (%s)", async (probe) => {
    const { s, state } = setup();
    state.buyProbe = probe;
    const order = await prepareOrder(s, intent);
    expect(state.buyReads).toEqual([
      { amount: parseEther(intent.input), block: "0xff" },
      { amount: parseEther(intent.input) / 100n, block: "0xff" },
    ]);
    expect(order.impact?.level ?? null).toBe(probe === null ? null : "high");
    expect(needsImpactConsent(order)).toBe(true);
    expect(needsImpactConsent(order, order)).toBe(false);
    expect(needsImpactConsent(await prepareOrder(s, intent), order)).toBe(true);
    expect(needsImpactConsent({ ...order, account: token }, order)).toBe(true);
    expect(needsImpactConsent({ ...order, output: order.output - 1n }, order)).toBe(true);
    expect(state.send).not.toHaveBeenCalled();
  });
  it("counts the first wallet call against the quote lifetime and rejects late results", async () => {
    const { s, state } = setup();
    let now = 100000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      state.preflight = vi.fn().mockImplementationOnce(() => { now += 12000; });
      const order = await prepareOrder(s, intent);
      expect(order.created).toBe(100000);
      expect(needsImpactConsent(order)).toBe(false);
      now += 18000;
      await expect(sendReviewed(s, order, new AbortController().signal)).rejects.toThrow("失效");
      state.preflight = vi.fn().mockImplementationOnce(() => { now += 30000; });
      await expect(prepareOrder(s, intent)).rejects.toThrow("过期");
      expect(state.send).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
  it("identifies BNB needed for gas even when the order value itself fits in the wallet", async () => {
    const { s, state } = setup();
    state.bnb = state.cost + 1n;
    await expect(prepareOrder(s, intent)).rejects.toBeInstanceOf(InsufficientOrderBnb);
    state.bnb = 100000n * 1000000000n;
    await expect(prepareOrder(s, { ...intent, buy: false })).rejects.toBeInstanceOf(InsufficientOrderBnb);
    expect(state.send).not.toHaveBeenCalled();
  });
  it("does not sign after cancellation, quote expiry, account or venue change or failed simulation", async () => {
    const { s, state } = setup();
    const r = await prepareOrder(s, intent);
    const controller = new AbortController();
    const send = () => sendReviewed(s, r, controller.signal);
    await expect(sendReviewed(s, { ...r, created: Date.now() - 30000 }, controller.signal)).rejects.toThrow(
      "失效",
    );
    state.active = token;
    await expect(send()).rejects.toThrow("已切换");
    state.active = account;
    state.migrated = true;
    await expect(send()).rejects.toThrow("通道");
    state.migrated = false;
    state.revert = true;
    await expect(send()).rejects.toThrow();
    state.revert = false;
    controller.abort();
    await expect(send()).rejects.toThrow();
    expect(state.send).not.toHaveBeenCalled();
  });
  it("prepares an exact approval and checks subsequent allowance", async () => {
    const { s, state } = setup();
    const sell = { ...intent, buy: false };
    const first = await prepareOrder(s, sell);
    expect(first.action).toBe("approve");
    expect(first.recipient).toBe(token);
    expect(decodeFunctionData({ abi: erc20Abi, data: first.data })).toMatchObject({
      functionName: "approve",
      args: [manager, parseEther(intent.input)],
    });
    await sendReviewed(s, first, new AbortController().signal);
    state.allowance = parseEther(intent.input);
    const second = await prepareOrder(s, sell);
    expect(second).toMatchObject({ action: "sell", recipient: manager, output: 990n, minOut: 990n });
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it("reads the spender and current allowance from the original approval without resubmitting", async () => {
    const { s, state } = setup();
    state.allowance = parseEther("1");
    const id = hash as `0x${string}`;
    expect(await approvalSnapshot(s, token, id)).toMatchObject({
      approved: parseEther("4"),
      remaining: parseEther("1"),
      venue: "Classic",
      blockNumber: 255n,
    });
    await expect(approvalSnapshot(s, account, id)).rejects.toThrow("原授权");
    state.active = token;
    await expect(approvalSnapshot(s, token, id)).rejects.toThrow("已切换");
    expect(state.send).not.toHaveBeenCalled();
  });

  it("never falls back to external transaction prompts", async () => {
    const { s, state } = setup();
    const r = await prepareOrder(s, intent);
    for (const missing of [
      { ...s, kind: "browser" as const },
      { ...s, sendTrade: undefined },
    ]) {
      await expect(executeTrade(missing, r, new AbortController().signal, vi.fn())).rejects.toThrow(
        "内置交易钱包",
      );
    }
    expect(state.send).not.toHaveBeenCalled();
  });
  it("does not spend approval gas on a sale below the combined fee reserve", async () => {
    const { s, state } = setup();
    state.proceeds = 150000000000000n;
    const r = await prepareOrder(s, { ...intent, buy: false });
    expect(r.output).toBeGreaterThan(r.gasEstimate);
    await expect(executeTrade(s, r, new AbortController().signal, vi.fn())).rejects.toThrow("网络费");
    expect(state.send).not.toHaveBeenCalled();
  });
  it.each(["success", "price", "impact", "account", "aborted", "revert", "no-allowance", "venue", "expiry"])(
    "one sell click respects the original intent after approval (%s)",
    async (mode) => {
      const { s, state } = setup();
      const ctrl = new AbortController();
      state.proceeds = parseEther("0.01");
      const r = await prepareOrder(s, { ...intent, buy: false });
      const record = vi.fn();
      const receipt = state.receipt;
      state.receipt = () => {
        if (mode !== "no-allowance") state.allowance = parseEther(intent.input);
        if (mode === "account") state.active = token;
        if (mode === "aborted") ctrl.abort();
        if (mode === "venue") state.migrated = true;
        if (mode === "expiry") r.created -= 31000;
        if (mode === "impact") state.sellProbe = parseEther("0.00012");
        state.proceeds = mode === "price" ? parseEther("0.009") : parseEther("0.00995");
        return { ...receipt(), status: mode === "revert" ? "0x0" : "0x1" };
      };
      const result = executeTrade(s, r, ctrl.signal, record);
      if (mode === "success") {
        await result;
        expect(record.mock.calls.map(([order]) => order.action)).toEqual(["approve", "sell"]);
        expect(record.mock.calls[1]?.[0].data).toBe(r.saleData);
        expect(state.send).toHaveBeenCalledTimes(2);
      } else {
        await expect(result).rejects.toThrow();
        expect(state.send).toHaveBeenCalledTimes(1);
        expect(record.mock.calls.map(([order]) => order.action)).toEqual(["approve"]);
      }
    },
  );
});
