import { describe, it, expect, vi } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  parseEther,
  zeroAddress,
  type EIP1193Provider,
} from "viem";
import { abi, manager, helper } from "../src/lib/bsc.js";
import { prepareOrder, sendReviewed, withSlippage, type Intent, type Session } from "../src/lib/orders.js";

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
    revert: false,
    send: vi.fn(() => hash),
    cost: parseEther("0.01"),
  };
  const provider = {
    request: async ({ method, params }: { method: string; params: any[] }) => {
      switch (method) {
        case "eth_chainId":
          return state.chain;
        case "eth_accounts":
          return [state.active];
        case "eth_getBlockByNumber":
          return { number: "0xff", timestamp: "0x123", transactions: [] };
        case "eth_blockNumber":
          return "0xff";
        case "eth_gasPrice":
          return "0x3b9aca00";
        case "eth_getBalance":
          return "0xde0b6b3a7640000";
        case "eth_estimateGas":
          if (state.revert) throw Error("reverted");
          return "0x186a0";
        case "eth_sendTransaction":
          return state.send();
        case "eth_call": {
          const { data, to } = params[0];
          if (to.toLowerCase() === helper.toLowerCase()) {
            const { functionName } = decodeFunctionData({ abi, data });
            if (functionName === "getTokenInfo")
              return encodeFunctionResult({
                abi,
                functionName,
                result: [2n, manager, zeroAddress, 0n, 0n, 0n, 0n, 1n, 2n, 1n, 2n, state.migrated],
              });
            if (functionName === "tryBuy")
              return encodeFunctionResult({
                abi,
                functionName,
                result: [manager, zeroAddress, 10000n, 2n, 1n, state.cost, 0n, 300n],
              });
            if (functionName === "trySell")
              return encodeFunctionResult({ abi, functionName, result: [manager, zeroAddress, 990n, 10n] });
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
  const s: Session = { account, provider, kind: "browser" };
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
  it("limits approval to the sell quantity and requires a second review for sale", async () => {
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
});
