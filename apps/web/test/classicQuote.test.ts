import { describe, expect, it, vi } from "vitest";
import { zeroAddress } from "viem";
import { classicBuy, classicSell, pcsQuote } from "../src/lib/classicQuote.ts";
import { manager, wbnb } from "../src/lib/bsc.ts";

const token = "0xd4E8138b52aeBD3dac901c1e6De241667ab6FfFf";
const block = 141789088n;
function fixture(alreadyIncluded = false, rate = 2n) {
  const readContract = vi.fn(async ({ functionName, args, blockNumber }) => {
    expect(blockNumber).toBe(block);
    switch (functionName) {
      case "_tokenInfos":
        return [token, zeroAddress, 9n << 10n];
      case "feeRateBuy":
        return rate;
      case "feeRateSell":
        return rate;
      case "getTokenInfo":
        return [2n, manager, zeroAddress, 0n, 100n, 0n];
      case "tryBuy": {
        const budget = args[2];
        if (alreadyIncluded) return [manager, zeroAddress, 100000n, 10000n, 100n, 10300n, 0n, 10300n];
        return [manager, zeroAddress, budget * 10n, 10000n, 100n, budget, 0n, budget];
      }
      case "trySell":
        return [manager, zeroAddress, alreadyIncluded ? 9700n : 9900n, 100n];
      case "getAmountsOut":
        return [args[0], args[0] * 10n];
      default:
        throw Error("unexpected read");
    }
  });
  return { client: { readContract } as unknown as Parameters<typeof classicBuy>[0], readContract };
}
describe("TaxToken9 BNB quotes", () => {
  it("re-quotes a lower curve budget and preserves the original AMAP input", async () => {
    const { client, readContract } = fixture();
    expect(await classicBuy(client, token, 10100n, block)).toMatchObject({
      tax: 2,
      value: 10100n,
      funds: 10100n,
      output: 99030n,
    });
    expect(
      readContract.mock.calls.filter(([x]) => x.functionName === "tryBuy").map(([x]) => x.args[2]),
    ).toEqual([10100n, 9903n]);
  });
  it("does not subtract a tax already covered by the helper", async () => {
    const { client, readContract } = fixture(true);
    expect((await classicBuy(client, token, 10300n, block)).output).toBe(100000n);
    expect(readContract.mock.calls.filter(([x]) => x.functionName === "tryBuy")).toHaveLength(1);
  });
  it.each([true, false])(
    "distinguishes net proceeds from the gross sell floor (tax included %s)",
    async (included) => {
      const { client } = fixture(included);
      expect(await classicSell(client, token, 100n, block)).toEqual({
        output: 9700n,
        gross: 10000n,
        fee: 100n,
        tax: 2,
      });
    },
  );
  it("taxes the token side only on the migrated pair", async () => {
    const { client, readContract } = fixture();
    expect(await pcsQuote(client, token, true, true, 1000n, block)).toMatchObject({
      output: 9800n,
      path: [wbnb, token],
    });
    expect(await pcsQuote(client, token, true, false, 1000n, block)).toMatchObject({
      output: 9800n,
      path: [token, wbnb],
    });
    const quotes = readContract.mock.calls.filter(([x]) => x.functionName === "getAmountsOut");
    expect(quotes.map(([x]) => x.args[0])).toEqual([1000n, 980n]);
    expect((await pcsQuote(client, token, false, true, 1000n, block)).output).toBe(10000n);
  });
  it("rejects impossible rate data", async () => {
    await expect(classicBuy(fixture(false, 101n).client, token, 10300n, block)).rejects.toThrow("tax");
  });
});
