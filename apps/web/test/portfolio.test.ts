import { describe, it, expect } from "vitest";
import { position, displayBNB, valueAsset } from "../src/lib/portfolio.ts";
import { wbnb } from "../src/lib/bsc.ts";
import { zeroAddress } from "viem";
import type { Session } from "../src/lib/orders.ts";

function trade(action: string, quantity: number, bnb: number, index: number, block = "41") {
  return {
    hash: "tx" + index,
    action,
    status: "confirmed",
    fill: { quantity: String(quantity), bnb: String(bnb), block, index },
  };
}
const buy = trade("buy", 6, 10, 1);
const next = trade("buy", 2, 14, 2);
const sold = trade("sell", 4, 17, 3);

describe("current wallet in-tab trading P&L", () => {
  it("orders by chain position and apportions remaining cost using integer amounts", () => {
    expect(position([sold, next, buy], 4n)).toEqual({ cost: 12n, realized: 5n });
    expect(position([trade("sell", 4, 8, 0, "42"), sold, next, buy], 0n)).toEqual({ cost: 0n, realized: 1n });
  });
  it("clears rounding dust on closing a position and preserves realized profit after reentry", () => {
    const a = trade("sell", 1, 1, 2);
    expect(position([buy, a], 5n)).toEqual({ cost: 9n, realized: 0n });
    expect(position([buy, a, trade("sell", 5, 7, 3), trade("buy", 1, 2, 4)], 1n)).toEqual({
      cost: 2n,
      realized: -2n,
    });
  });
  it("never assigns a zero cost to imported assets or incomplete histories", () => {
    expect(position([], 8n)).toBeUndefined();
    expect(position([buy], 7n)).toBeUndefined();
    expect(position([buy, buy], 12n)).toBeUndefined();
    expect(position([sold, buy, trade("sell", 3, 5, 4)], 0n)).toBeUndefined();
    for (const row of [
      { ...next, action: "transfer" },
      { ...next, action: "create", status: "unverified" },
      { ...next, status: "unverified" },
      { ...next, status: "pending" },
      { ...next, fill: undefined },
      { ...next, fill: { ...next.fill, bnb: "1.2" } },
    ]) {
      expect(position([buy, row], 8n)).toBeUndefined();
    }
  });
  it("calculates verified trades for a launched token when the fills reconcile to the wallet balance", () => {
    const launch = { ...next, action: "create", fill: undefined };
    expect(position([launch], 0n)).toBeUndefined();
    expect(position([launch, buy], 6n)).toEqual({ cost: 10n, realized: 0n });
    expect(position([launch, buy, sold], 2n)).toEqual({ cost: 4n, realized: 11n });
    expect(position([launch, buy], 7n)).toBeUndefined();
  });
  it("ignores reverted trades and approvals", () => {
    expect(position([buy, { ...next, status: "failed" }, { ...sold, action: "approve" }], 6n)).toEqual({
      cost: 10n,
      realized: 0n,
    });
  });
  it("marks tiny values with explicit sign and preserves negative amounts", () => {
    expect(displayBNB(1n, true)).toBe("+1.000e-18");
    expect(displayBNB(-1000000000000000n, true)).toBe("−0.001");
    expect(displayBNB(0n, true)).toBe("0");
  });
  it("values native and wrapped BNB 1:1 and skips RPC for zero balances", async () => {
    for (const token of [zeroAddress, wbnb] as const) {
      expect(await valueAsset({} as Session, { token, decimals: 18, symbol: "BNB", balance: 13n })).toBe(13n);
    }
    expect(
      await valueAsset({} as Session, { token: "0x1234", decimals: 3, symbol: "TEST", balance: 0n }),
    ).toBe(0n);
  });
});
