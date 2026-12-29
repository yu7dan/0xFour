import { describe, expect, it } from "vitest";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  erc20Abi,
  toHex,
  zeroAddress,
  type EIP1193Provider,
  type TransactionReceipt,
} from "viem";
import { abi, classicEvents, manager } from "../src/lib/bsc.ts";
import { costMessage, position, settledFill } from "../src/lib/portfolio.ts";
import type { Session } from "../src/lib/orders.ts";

const account = "0x1111111111111111111111111111111111111111";
const token = "0x2222222222222222222222222222222222222222";
function sample(buy: boolean) {
  const event = classicEvents[buy ? 1 : 2];
  const trade = {
    address: manager,
    topics: encodeEventTopics({ abi: [event] }),
    data: encodeAbiParameters(event.inputs, [token, account, 7n, 12n, 1001n, 10n, 0n, 0n]),
  };
  const transfer = {
    address: token,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: {
        from: buy ? manager : account,
        to: buy ? account : manager,
      },
    }),
    data: encodeAbiParameters([{ type: "uint256" }], [12n]),
  };
  const receipt = {
    status: "success",
    blockNumber: 100n,
    transactionIndex: 1,
    from: account,
    to: manager,
    logs: [trade, transfer],
    gasUsed: 5n,
    effectiveGasPrice: 3n,
  } as unknown as TransactionReceipt;
  const state = { rate: 2n, after: 10000n - 15n + (buy ? -1031n : 971n) };
  const provider = {
    async request({ method, params }: { method: string; params: any[] }) {
      if (method === "eth_getBalance") return toHex(params[1] === "0x63" ? 10000n : state.after);
      if (method === "eth_call") {
        const { functionName } = decodeFunctionData({ abi, data: params[0].data });
        if (functionName === "_tokenInfos")
          return encodeFunctionResult({
            abi,
            functionName,
            result: [token, zeroAddress, 9n << 10n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
          });
        if (functionName === (buy ? "feeRateBuy" : "feeRateSell"))
          return encodeFunctionResult({ abi, functionName, result: state.rate });
      }
      throw Error("unexpected wallet call");
    },
  } as unknown as EIP1193Provider;
  const session: Session = { account, provider, kind: "embedded" };
  return { session, receipt, state };
}

describe("receipt-based cost reconciliation", () => {
  it.each(["create", "buy", "sell"] as const)(
    "includes verified net cash for %s, excluding gas",
    async (action) => {
      const { session, receipt, state } = sample(action !== "sell");
      const read = () => settledFill(session, receipt, token, action, action === "create" ? undefined : 2);
      const fill = await read();
      expect(fill).toMatchObject({ bnb: action === "sell" ? "971" : "1031", quantity: "12" });
      if (action === "create")
        expect(position([{ hash: "tx", action, status: "confirmed", fill }], 12n)).toEqual({
          cost: 1031n,
          realized: 0n,
        });
      state.after += 1n;
      expect(await read()).toBeUndefined();
      state.after -= 1n;
      state.rate = 3n;
      expect(await read()).toBeUndefined();
    },
  );

  it("explains gaps without guessing a transferred or taxed cost", () => {
    const row = { hash: "tx", action: "buy", status: "confirmed" };
    expect(costMessage([])).toContain("没有");
    expect(costMessage([{ ...row, tax: 2 }])).toContain("有税");
    expect(costMessage([{ ...row, action: "transfer" }])).toContain("转出");
    expect(costMessage([{ ...row, status: "pending" }])).toContain("确认中");
  });
});
