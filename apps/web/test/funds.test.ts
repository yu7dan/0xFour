import { describe, it, expect, vi } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  parseEther,
  toHex,
  zeroAddress,
  type EIP1193Provider,
} from "viem";
import {
  defaults,
  prepareTransfer,
  readAsset,
  sendTransfer,
  transferAmount,
  transferId,
} from "../src/lib/funds.ts";
import { type Session } from "../src/lib/orders.ts";
import { manager, wbnb } from "../src/lib/bsc.ts";

const account = "0x1111111111111111111111111111111111111027";
const to = "0x2222222222222222222222222222222222221027";
const hash = "0x" + "a".repeat(64);
function setup() {
  const state = {
    chain: "0x38",
    active: account,
    gas: 1n,
    balance: parseEther("1"),
    allow: true,
    decimals: 6,
    send: vi.fn((_p: unknown) => hash),
  };
  const provider = {
    request: async ({ method, params }: { method: string; params: any[] }) => {
      switch (method) {
        case "eth_accounts":
          return [state.active];
        case "eth_chainId":
          return state.chain;
        case "eth_getBalance":
          return toHex(state.balance);
        case "eth_call": {
          if (!params[0].data || params[0].data === "0x") return "0x";
          const { functionName } = decodeFunctionData({ abi: erc20Abi, data: params[0].data });
          if (functionName === "transfer") return toHex(state.allow ? 1n : 0n, { size: 32 });
          if (functionName === "decimals")
            return encodeFunctionResult({ abi: erc20Abi, functionName, result: state.decimals });
          if (functionName === "symbol")
            return encodeFunctionResult({ abi: erc20Abi, functionName, result: "TEST" });
          if (functionName === "balanceOf")
            return encodeFunctionResult({ abi: erc20Abi, functionName, result: 1000000n });
          throw Error("unexpected call");
        }
        case "eth_estimateGas":
          return toHex(21000n);
        case "eth_gasPrice":
          return toHex(state.gas);
        case "eth_sendTransaction":
          return state.send(params[0]);
        default:
          throw Error(method);
      }
    },
  } as unknown as EIP1193Provider;
  const session: Session = { provider, account, kind: "browser" };
  return { state, session, signal: new AbortController().signal };
}

describe("ordinary BSC wallet transfers", () => {
  it("does not round or accept invalid amounts", () => {
    expect(transferAmount("0.000001", 6)).toBe(1n);
    expect(transferAmount("9007199254740993", 0)).toBe(9007199254740993n);
    for (const input of ["0", "0.0", "0.0000009", "01", "1e2", "-1", "1.", " 2", "1".repeat(79)])
      expect(() => transferAmount(input, 6)).toThrow();
  });
  it("blocks invalid destinations, own address, token contract and spending all BNB", async () => {
    const { session, state } = setup();
    const asset = await readAsset(session, wbnb);
    for (const dest of ["", zeroAddress, account, wbnb])
      await expect(prepareTransfer(session, asset, dest, "0.1")).rejects.toThrow("地址");
    const native = await readAsset(session, zeroAddress);
    await expect(prepareTransfer(session, native, to, "1")).rejects.toThrow("网络费");
    await expect(prepareTransfer(session, asset, to, "2")).rejects.toThrow("余额");
    expect(state.send).not.toHaveBeenCalled();
  });
  it("stops native and token transfers at protocol destinations and on a changed pre-sign check", async () => {
    const { session, state, signal } = setup();
    for (const token of [zeroAddress, wbnb] as const) {
      const asset = await readAsset(session, token);
      await expect(prepareTransfer(session, asset, manager, "0.1")).rejects.toThrow("不能直接转账");
      const reviewed = await prepareTransfer(session, asset, to, "0.1");
      await expect(sendTransfer(session, reviewed, signal, async () => { throw Error("关联风险已变化"); }))
        .rejects.toThrow("关联风险已变化");
    }
    expect(state.send).not.toHaveBeenCalled();
  });
  it("only sends after review and uses direct transfer without approval", async () => {
    const { session, state, signal } = setup();
    const asset = await readAsset(session, defaults[2]!);
    const review = await prepareTransfer(session, asset, to, "0.100001");
    expect(review.amount).toBe(100001n);
    expect(transferId(review)).not.toBe(transferId({ ...review, recipient: account }));
    expect(state.send).not.toHaveBeenCalled();
    expect(await sendTransfer(session, review, signal)).toBe(hash);
    expect(state.send).toHaveBeenCalledTimes(1);
    const call = state.send.mock.calls[0]![0] as { data: `0x${string}` };
    expect(call).toMatchObject({ from: account, chainId: 56, to: asset.token, value: "0x0" });
    expect(decodeFunctionData({ abi: erc20Abi, data: call.data })).toEqual({
      functionName: "transfer",
      args: [to, 100001n],
    });
  });
  it("checks the chain, account, gas cost, fresh balance, expiry and cancellation again before requesting a signature", async () => {
    const { session, state, signal } = setup();
    const native = await readAsset(session, zeroAddress);
    const r = await prepareTransfer(session, native, to, "0.1");
    await expect(sendTransfer(session, { ...r, created: Date.now() - 31000 }, signal)).rejects.toThrow(
      "过期",
    );
    await expect(sendTransfer(session, r, AbortSignal.abort())).rejects.toThrow();
    state.chain = "0x61";
    await expect(sendTransfer(session, r, signal)).rejects.toThrow("主网");
    state.chain = "0x38";
    state.active = to;
    await expect(sendTransfer(session, r, signal)).rejects.toThrow("切换");
    state.active = account;
    state.gas = 3n;
    await expect(sendTransfer(session, r, signal)).rejects.toThrow("网络费");
    state.balance = 0n;
    await expect(sendTransfer(session, r, signal)).rejects.toThrow("余额");
    expect(state.send).not.toHaveBeenCalled();
  });
  it("blocks a false contract result or a decimals change on re-simulation", async () => {
    const { session, state, signal } = setup();
    const asset = await readAsset(session, wbnb);
    const r = await prepareTransfer(session, asset, to, "0.01");
    state.allow = false;
    await expect(sendTransfer(session, r, signal)).rejects.toThrow("拒绝");
    state.decimals = 8;
    await expect(sendTransfer(session, r, signal)).rejects.toThrow("变更");
    expect(state.send).not.toHaveBeenCalled();
  });
});
