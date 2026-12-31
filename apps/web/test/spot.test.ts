import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseEther, zeroAddress } from "viem";
import { primaryIndex, readPrefs, setHidden } from "../src/lib/identities.js";
import { emptySearchState, toCandles, tradingRules, validAmount, type Listing, type Trade } from "../src/lib/spot.js";
import { creatorPreset, creatorTags } from "../src/lib/openIssue.ts";
import { selectWatchRows } from "../src/components/MarketBoard.js";

const chain = vi.hoisted(() => ({
  getChainId: vi.fn(),
  getBlockNumber: vi.fn(),
  getBlock: vi.fn(),
  multicall: vi.fn(),
  readContract: vi.fn(),
  simulateContract: vi.fn(),
  getLogs: vi.fn(),
}));
vi.mock("viem", async (original) => ({
  ...(await original<typeof import("viem")>()),
  createPublicClient: () => chain,
}));
vi.mock("../server/launches.ts", () => ({
  registeredLaunches: () => [{ address: addr, creator: pair, source: "Classic", block: 1900, launchedAt: 14900,
    name: "Cat", symbol: "CAT", tx: "0x" + "1".repeat(64) }],
}));
import { detail, estimate, feed } from "../server/market.ts";
const addr = "0x1111111111111111111111111111111111111111";
const pair = "0x2222222222222222222222222222222222222222";
const manager = "0x5c952063c7fc8610FFDB798152D69F0B9550762b";
const wbnb = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
function classic(graduated = false) {
  return [[2n, manager, zeroAddress, 1n, 1n, 1n, 0n, 1n, 1n, 0n, 1n, graduated], "Cat", "CAT", 18].map(
    (result) => ({ status: "success", result }),
  );
}
describe("0xcat mainnet adapter", () => {
  it("searches saved tokens outside the market sample after metadata loads, including on reload", () => {
    const listing: Listing = { address: addr, name: "0xcat Mainnet Test", symbol: "0XCATQA", source: "Classic",
      graduated: false, raised: "0", target: "18", price: null, trades: 0, volume: "0", block: 42, created: false, trend: [] };
    const details = { [addr]: { listing, failed: false, round: 0 } };
    expect(selectWatchRows([addr], [], {}, "catqa", 0)).toMatchObject({ pending: 1, queue: [addr] });
    for (const query of ["0xcatqa", "MAINNET test", "0x1111", addr]) {
      expect(selectWatchRows([addr], [], details, query, 0).rows[0]?.listing).toEqual(listing);
    }
    expect(selectWatchRows([addr], [], { [addr]: { failed: true, round: 0 } }, "catqa", 0))
      .toMatchObject({ failed: 1, pending: 0, rows: [] });
    expect(selectWatchRows([addr], [listing], details, "0xcatqa", 1).rows).toHaveLength(1);
  });
  beforeEach(() => {
    vi.resetAllMocks();
    chain.getChainId.mockResolvedValue(56);
    chain.getBlockNumber.mockResolvedValue(2000n);
    chain.getBlock.mockResolvedValue({ timestamp: 15000n });
    chain.multicall.mockResolvedValue(classic());
  });
  it("reads a single confirmed block and shares concurrent scans", async () => {
    chain.getLogs
      .mockResolvedValue([])
      .mockResolvedValueOnce([
        { eventName: "TokenCreate", args: { token: addr }, blockNumber: 1900n },
        { eventName: "TokenCreate", args: { token: pair }, blockNumber: 1910n },
        { eventName: "TokenSale", args: { token: pair, cost: parseEther("99"), amount: parseEther("5") },
          blockNumber: 1940n, blockTimestamp: 14930n, logIndex: 1, transactionHash: "0x9876" },
        {
          eventName: "TokenPurchase",
          args: { token: addr, cost: parseEther("1"), amount: parseEther("5") },
          blockNumber: 1990n,
          blockTimestamp: 14990n,
          logIndex: 3,
          transactionHash: "0x1234",
        },
      ])
      .mockResolvedValueOnce([]);
    const [snapshot, second] = await Promise.all([feed(), feed()]);
    expect(second).toBe(snapshot);
    expect(snapshot).toMatchObject({
      from: 0,
      to: 1997,
      listings: [{ created: true, volume: "1", trades: 1, trend: [0.2] }],
    });
    expect(snapshot.listings.map(row => row.address)).toEqual([addr]);
    expect(snapshot.tape?.map(t => t.address)).toEqual([addr]);
    const scans = chain.getLogs.mock.calls.reduce((groups, call) => {
      const address = String(call[0].address);
      const pages = groups.get(address) ?? [];
      pages.push(call);
      groups.set(address, pages);
      return groups;
    }, new Map<string, unknown[][]>());
    expect([...scans.keys()]).toEqual([manager]);
    for (const pages of scans.values()) {
      let cursor = 1900n;
      for (const call of pages) {
        const { fromBlock, toBlock } = call[0] as { fromBlock: bigint; toBlock: bigint };
        expect(fromBlock).toBe(cursor);
        expect(toBlock - fromBlock).toBeLessThan(1000n);
        cursor = toBlock + 1n;
      }
      expect(cursor).toBe(BigInt(snapshot.to + 1));
    }
    });
  it("rejects chain 97 and malformed or over-precision amounts before quoting", async () => {
    for (const v of ["0", "-1", "+0.2", "1e3", "Infinity", "0.0000000000000000001", "", "1."])
      expect(validAmount(v)).toBe(false);
    expect(validAmount("0.000000000000000001")).toBe(true);
    await expect(estimate(addr, true, "0")).rejects.toMatchObject({ status: 400 });
    expect(chain.getChainId).not.toHaveBeenCalled();
    chain.getChainId.mockResolvedValue(97);
    await expect(estimate(addr, true, "1")).rejects.toThrow("chain");
    expect(chain.multicall).not.toHaveBeenCalled();
  });
  it("uses actual buy cost and net sell proceeds, never subtracting fees twice", async () => {
    chain.readContract
      .mockResolvedValueOnce([
        manager,
        zeroAddress,
        parseEther("100"),
        0n,
        parseEther("0.01"),
        parseEther("0.9"),
      ])
      .mockResolvedValueOnce([addr, zeroAddress, 0n])
      .mockResolvedValueOnce([manager, zeroAddress, parseEther("0.8"), parseEther("0.01")])
      .mockResolvedValueOnce([addr, zeroAddress, 0n]);
    expect(await estimate(addr, true, "1")).toMatchObject({
      input: "0.9",
      output: "100",
      fee: "0.01",
      venue: "Classic",
    });
    expect(await estimate(addr, false, "100")).toMatchObject({ input: "100", output: "0.8", fee: "0.01" });
    expect(chain.readContract.mock.calls[0]![0].args).toEqual([addr, 0n, parseEther("1")]);
  });
  it("does not route migrated assets without positive reserves", async () => {
    chain.multicall.mockResolvedValue(classic(true));
    chain.readContract
      .mockResolvedValueOnce(zeroAddress)
      .mockResolvedValueOnce(pair)
      .mockResolvedValueOnce([0n, 3n, 0]);
    for (const side of [true, false])
      await expect(estimate(addr, side, "1")).rejects.toMatchObject({ status: 422 });
    chain.readContract
      .mockResolvedValueOnce(pair)
      .mockResolvedValueOnce([1n, 2n, 0])
      .mockResolvedValueOnce([addr, zeroAddress, 0n])
      .mockResolvedValueOnce([parseEther("1"), parseEther("20")]);
    expect(await estimate(addr, true, "1")).toMatchObject({ venue: "PCS V2", output: "20" });
    expect(chain.readContract.mock.calls.at(-1)![0].args[1]).toEqual([wbnb, addr]);
  });
  it("honours an OpenFour pause and reads Tools only on Trading", async () => {
    chain.multicall.mockResolvedValue([]);
    for (const paused of [true, false]) {
      chain.readContract
        .mockResolvedValueOnce([
          0,
          addr,
          2n,
          addr,
          "Cat",
          "CAT",
          0n,
          1n,
          2n,
          wbnb,
          pair,
          0,
          0,
          0,
          0,
          0,
          1n,
          true,
          paused,
        ])
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0n)
        .mockResolvedValueOnce(18);
      if (paused) {
        await expect(estimate(addr, false, "10")).rejects.toMatchObject({ status: 422 });
        expect(chain.simulateContract).not.toHaveBeenCalled();
      } else {
        chain.simulateContract.mockResolvedValueOnce({
          result: { userReceives: parseEther("0.5"), totalFee: 0n },
        });
        expect(await estimate(addr, false, "10")).toMatchObject({ venue: "OpenFour", output: "0.5" });
      }
    }
  });
  it.each([
    ["0x5555555555555555555555555555555555555555", 0n, undefined, undefined, "买 0% / 卖 0%"],
    ["0x6666666666666666666666666666666666666666", 8n, 0n, undefined, "买 0% / 卖 未知"],
    ["0x7777777777777777777777777777777777777777", 9n, 100n, 3n, "买 未知 / 卖 3%"],
    ["0x8888888888888888888888888888888888888888", 12n, 0n, 0n, "买 未知 / 卖 未知"],
    ["0x9999999999999999999999999999999999999999", undefined, undefined, undefined, "买 未知 / 卖 未知"],
  ] as const)("distinguishes verified and missing Classic tax rates for %s", async (token, creator, buy, sell, text) => {
    chain.getLogs.mockResolvedValue([]);
    if (creator === undefined) chain.readContract.mockRejectedValue(Error("RPC unavailable"));
    else chain.readContract.mockResolvedValue([token, zeroAddress, creator << 10n]);
    chain.multicall.mockResolvedValueOnce(classic()).mockResolvedValueOnce(
      [buy, sell].map((result) => result === undefined ? { status: "failure" } : { status: "success", result }),
    );
    expect(tradingRules(await detail(token))).toContain(text);
  });
  it.each([
    ["0x1111111111111111111111111111111111111116", BigInt(creatorPreset), creatorTags, "创作者激励模板（毕业后生效）", true],
    ["0x1111111111111111111111111111111111111112", BigInt(creatorPreset), creatorTags, "创作者激励模板（毕业后生效）", false],
    ["0x1111111111111111111111111111111111111113", BigInt(creatorPreset), "0x00", `模板 ${creatorPreset} · 规则未核实`, false],
    ["0x1111111111111111111111111111111111111114", BigInt(creatorPreset), null, `模板 ${creatorPreset} · 读取失败`, false],
    ["0x1111111111111111111111111111111111111115", 9007199254740993n, creatorTags, "模板 9007199254740993 · 规则未核实", false],
  ] as const)("requires the OpenFour preset and launch tags for %s", async (token, presetId, encodedTags, text, emptyFirst) => {
    chain.multicall.mockResolvedValue([]);
    chain.readContract
      .mockResolvedValueOnce([0, addr, presetId, token, "Cat", "CAT", 0n, 1n, 2n, wbnb, pair, 0, 0, 0, 0, 0, 1n, true, false])
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(18);
    let historyReads = 0;
    chain.getLogs.mockImplementation(async ({ fromBlock, toBlock }) => {
      if (fromBlock !== 1n || toBlock !== 1n) return [];
      if (emptyFirst && ++historyReads === 1) return [];
      if (!encodedTags) throw Error("RPC unavailable");
      return [{ args: { token, quoteAsset: wbnb, presetId: BigInt(creatorPreset), encodedTags } }];
    });
    expect(tradingRules(await detail(token))).toBe(text);
  });
  it("does not infer creator incentives from an ambiguous historical launch", async () => {
    const token = "0x1111111111111111111111111111111111111117";
    const presetId = BigInt(creatorPreset);
    chain.multicall.mockResolvedValue([]);
    chain.readContract
      .mockResolvedValueOnce([0, addr, presetId, token, "Cat", "CAT", 0n, 1n, 2n, wbnb, pair, 0, 0, 0, 0, 0, 1n, true, false])
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(18);
    const launch = { args: { token, quoteAsset: wbnb, presetId, encodedTags: creatorTags } };
    chain.getLogs.mockImplementation(async ({ fromBlock }) => fromBlock === 1n ? [launch, launch] : []);
    expect(tradingRules(await detail(token))).toBe(`模板 ${creatorPreset} · 读取失败`);
  });
  it("builds honest candles in block and log order without inventing ticks in gaps", () => {
    const tick: Trade = {
      time: 100,
      tx: "0x12",
      index: 0,
      block: 1,
      buy: true,
      price: "2",
      bnb: "1",
      amount: "0.5",
    };
    const items = [
      { ...tick, time: 105, block: 3 },
      { ...tick, index: 1, price: "3" },
      tick,
      { ...tick, block: 2, price: "1" },
    ];
    expect(toCandles(items)).toEqual([
      { time: 100, open: 2, close: 1, high: 3, low: 1, volume: 3 },
      { time: 105, open: 2, close: 2, high: 2, low: 2, volume: 1 },
    ]);
    expect(items[0]?.time).toBe(105);
  });
  it("falls back to chain tip for a newly launched token detail and quote when head - 3 returns 404", async () => {
    const freshToken = "0x3333333333333333333333333333333333333333";
    const missingToken = "0x4444444444444444444444444444444444444444";
    chain.getLogs.mockImplementation(async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (fromBlock <= 1999n && toBlock >= 1999n) {
        return [
          { eventName: "TokenCreate", args: { token: freshToken }, blockNumber: 1999n },
          {
            eventName: "TokenPurchase",
            args: { token: freshToken, cost: parseEther("0.5"), amount: parseEther("1000") },
            blockNumber: 1999n,
            blockTimestamp: 15006n,
            logIndex: 1,
            transactionHash: "0x" + "a".repeat(64),
          },
        ];
      }
      return [];
    });
    chain.multicall.mockImplementation(async ({ contracts, blockNumber }: { contracts: any[]; blockNumber: bigint }) => {
      const target = contracts[0]?.args?.[0]?.toLowerCase();
      if (target === freshToken.toLowerCase() && blockNumber >= 1999n) return classic(false);
      return [{ status: "success", result: [0n, zeroAddress, zeroAddress, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, false] }];
    });
    chain.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => {
      if (functionName === "tokens")
        return [0, zeroAddress, 0n, zeroAddress, "", "", 0n, 0n, 0n, zeroAddress, zeroAddress, 0, 0, 0, 0, 0, 0n, false, false];
      if (functionName === "tryBuy")
        return [manager, zeroAddress, parseEther("50"), 0n, parseEther("0.001"), parseEther("0.01")];
      if (functionName === "_tokenInfos") return [freshToken, zeroAddress, 0n];
      throw Error("unexpected readContract " + functionName);
    });

    const info = await detail(freshToken);
    expect(info).toMatchObject({
      to: 2000,
      venue: "Classic",
      listing: { address: freshToken, created: true, trades: 1, volume: "0.5" },
    });
    expect(info.history).toHaveLength(1);

    const quote = await estimate(freshToken, true, "0.01");
    expect(quote).toMatchObject({ venue: "Classic", block: 2000, output: "50", input: "0.01" });

    await expect(detail(missingToken)).rejects.toMatchObject({ status: 404 });
    await expect(estimate(missingToken, true, "0.01")).rejects.toMatchObject({ status: 404 });
  });
});
describe("wallet display preferences", () => {
  it("hides and restores a wallet without changing its HD index or silently switching back", () => {
    const prefs = readPrefs('{"hidden":[],"primary":1,"aliases":{"1":"主钱包"}}');
    expect(primaryIndex([0, 1], prefs)).toBe(1);
    const next = setHidden(prefs, 1, true);
    expect(primaryIndex([0, 1], next)).toBe(0);
    expect(primaryIndex([1], next)).toBeUndefined();
    const restored = setHidden(next, 1, false);
    expect(restored.aliases[1]).toBe("主钱包");
    expect(primaryIndex([0, 1], restored)).toBe(0);
    expect(readPrefs("malformed")).toEqual({ hidden: [], aliases: {} });
  });
});
describe("search empty states", () => {
  it("distinguishes read failures, out-of-sample addresses, sample misses and default empty views", () => {
    const raw = "0x2c9355b92c0e2d6b3c0e1ea6bfd7e5e5e0f34444";
    expect(emptySearchState(raw, true, false)).toMatchObject({
      kind: "read_error",
      address: "0x2C9355b92C0e2d6B3C0E1EA6bFD7e5E5e0f34444",
    });
    expect(emptySearchState(raw, false, false)).toMatchObject({
      kind: "address_outside_sample",
      address: "0x2C9355b92C0e2d6B3C0E1EA6bFD7e5E5e0f34444",
    });
    expect(emptySearchState("PEPE", false, false)).toMatchObject({ kind: "sample_miss" });
    expect(emptySearchState("", false, true)).toMatchObject({ kind: "empty" });
    expect(emptySearchState("", false, false).message).toContain("0xcat");
  });
});
