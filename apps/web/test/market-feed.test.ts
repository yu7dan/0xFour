import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress, parseEther, toHex, zeroAddress, type Address } from "viem";
import type * as Viem from "viem";
import { core, manager, wbnb } from "../src/lib/bsc.ts";
import type { PublicLaunch } from "../server/launches.ts";
import { boardSnapshot, detail, feed, marketApi } from "../server/market.ts";
import { metadata } from "../server/metadata.ts";

const chain = vi.hoisted(() => ({
  getChainId: vi.fn(), getBlockNumber: vi.fn(), getBlock: vi.fn(),
  readContract: vi.fn(), multicall: vi.fn(), getLogs: vi.fn(),
}));
const registeredLaunches = vi.hoisted(() => vi.fn<() => PublicLaunch[]>());
vi.mock("../server/launches.ts", () => ({ registeredLaunches }));
vi.mock("viem", async (original) => ({
  ...(await original<typeof Viem>()), createPublicClient: () => chain,
}));

const token = (n: number) => getAddress(toHex(n, { size: 20 }));
const creator = token(9999);
const pair = token(5000);
const launch = (n: number, source: PublicLaunch["source"] = "Classic"): PublicLaunch => ({
  address: token(n), creator, source, block: 10, launchedAt: 100, tx: toHex(n, { size: 32 }),
  name: "Cat", symbol: "CAT", description: "活动说明", image: "/api/spot/icon/four_cat_png?sig=signed",
});
const classic = (graduated = false) => [
  [2n, manager, zeroAddress, parseEther("0.5"), 0n, 0n, 0n, 0n, 0n, 1n, 2n, graduated], "Cat", "CAT", 18,
].map((result) => ({ status: "success", result }));
const log = { blockNumber: 8999n, blockTimestamp: 1000n, transactionHash: toHex(123, { size: 32 }), logIndex: 1 };
const trade = (address: Address) => ({
  ...log, eventName: "TokenPurchase", args: { token: address, cost: parseEther("2"), amount: parseEther("4") },
});

describe("registered market activity", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    chain.getChainId.mockResolvedValue(56);
    chain.getBlockNumber.mockResolvedValue(9003n);
    chain.getBlock.mockResolvedValue({ timestamp: BigInt(Math.floor(Date.now() / 1000)), hash: "0xabc" });
    chain.multicall.mockImplementation(async ({ contracts }) => contracts.flatMap((_: unknown, i: number) => i % 4 ? [] : classic()));
    chain.getLogs.mockResolvedValue([]);
  });

  it("does not advertise a registered token if its manager cannot be verified", async () => {
    registeredLaunches.mockReturnValue([launch(600)]);
    chain.multicall.mockResolvedValue([{ result: [2n, zeroAddress, zeroAddress] }, ...classic().slice(1)]);
    await expect(feed()).rejects.toMatchObject({ status: 503 });
    expect(chain.getLogs).not.toHaveBeenCalled();
  });

  it("keeps older inactive launches beyond the old sample size and excludes external trades and creations", async () => {
    const launches = Array.from({ length: 165 }, (_, i) => launch(i + 1));
    registeredLaunches.mockReturnValue(launches);
    chain.getLogs.mockImplementation(async ({ toBlock }) => toBlock === 9000n ? [
      trade(token(166)), { ...log, eventName: "TokenCreate", args: { token: token(167) } }, trade(token(165)),
    ] : []);
    const board = await feed();
    expect(board.listings.map((row) => row.address)).toEqual(launches.map((l) => l.address));
    expect(board.listings[0]).toMatchObject({ created: false, block: 10, trades: 0, volume: "0", launchTx: launches[0]!.tx });
    expect(board.listings.at(-1)).toMatchObject({ created: false, trades: 1, volume: "2", trend: [0.5] });
    expect(board.tape).toMatchObject([{ address: token(165), bnb: "2" }]);
  });

  it("replaces the board at the same head and prevents stale fallback on registry failure", async () => {
    registeredLaunches.mockReturnValue([launch(200)]);
    const { listings } = await boardSnapshot();
    expect(listings).toMatchObject([{ address: token(200), launchTx: launch(200).tx }]);
    const debox = "https://debox.pro/group";
    registeredLaunches.mockReturnValue([{ ...launch(200), debox }]);
    expect((await boardSnapshot()).listings).toMatchObject([{ address: token(200), debox }]);
    registeredLaunches.mockImplementation(() => { throw Error("registry offline"); });
    await expect(boardSnapshot()).rejects.toThrow("registry offline");
    registeredLaunches.mockReturnValue([]);
    chain.getLogs.mockClear();
    expect(await boardSnapshot()).toMatchObject({ listings: [], tape: [], partial: false, to: 9000 });
    expect(chain.getLogs).not.toHaveBeenCalled();
  });

  it("reads migrated prices and activity from the verified pair only", async () => {
    const migrated = launch(250);
    registeredLaunches.mockReturnValue([migrated]);
    chain.multicall.mockResolvedValue(classic(true));
    chain.readContract.mockImplementation(async ({ functionName }) => {
      if (functionName === "getPair") return pair;
      if (functionName === "getReserves") return [parseEther("4"), parseEther("1"), 10];
      throw Error("unexpected venue");
    });
    chain.getLogs.mockImplementation(async ({ address, toBlock }) => address === pair && toBlock === 9000n ? [{
      ...log, address: pair, args: { amount0In: 0n, amount1In: parseEther("1"), amount0Out: parseEther("5"), amount1Out: 0n },
    }] : []);
    const board = await feed();
    expect(board.listings).toMatchObject([{ address: migrated.address, graduated: true, price: "0.25", trades: 1, volume: "1", trend: [0.2] }]);
    expect(board.tape).toMatchObject([{ address: migrated.address, price: "0.2", buy: true }]);
  });

  it("omits an unavailable range without hiding verified OpenFour launches", async () => {
    const open = launch(300, "OpenFour");
    registeredLaunches.mockReturnValue([launch(301), open]);
    chain.readContract.mockImplementation(async ({ functionName }) => {
      if (functionName === "tokens") return [0, creator, 2n, open.address, "Cat", "CAT", 0n, 1n, 2n, wbnb, pair, 0, 0, 0, 0, 0, 10n, true, false];
      if (functionName === "phase") return 1;
      if (functionName === "decimals") return 18;
      if (functionName === "totalRaised") return 0n;
      throw Error("unexpected venue");
    });
    chain.getLogs.mockImplementation(async ({ address, toBlock }) => {
      if (address !== core) throw Error("manager unavailable");
      return toBlock === 9000n ? [{ ...log, args: { token: open.address, quoteAsset: wbnb, tokenAmount: parseEther("10"), curveQuoteAmount: parseEther("2"), isBuy: false } }] : [];
    });
    expect(await feed()).toMatchObject({
      partial: true, listings: [{ address: open.address, volume: "2", price: "0.2", source: "OpenFour" }],
      tape: [{ address: open.address, buy: false }],
    });
  });

  it("serves cached external DeBox links on direct reads without adding the token to the board", async () => {
    const address = token(410);
    registeredLaunches.mockReturnValue([]);
    chain.readContract.mockResolvedValue([address, zeroAddress, 0n]);
    const request = { method: "GET", url: `/api/spot/token/${address}`, headers: {} } as IncomingMessage;
    const end = vi.fn();
    const response = { setHeader: vi.fn(), end } as unknown as ServerResponse;
    vi.stubGlobal("fetch", async () => Response.json({ code: 0, data: {
      networkCode: "BSC", address, deboxUrl: "https://DEBOX.PRO/cat", webUrl: "https://localhost",
    } }));
    try {
      await marketApi(request, response, vi.fn());
      await metadata(address);
      await marketApi(request, response, vi.fn());
      const { listing } = JSON.parse(end.mock.calls.at(-1)![0]);
      expect(listing).toMatchObject({ address, debox: "https://debox.pro/cat" });
      expect(listing).not.toHaveProperty("website");
      expect((await feed()).listings).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("serves direct chain detail independently and decorates it only while a matching registration exists", async () => {
    const own = { ...launch(400), debox: "https://debox.pro/cat" };
    registeredLaunches.mockReturnValue([]);
    chain.getLogs.mockImplementation(async ({ toBlock }) => toBlock === 9000n ? [trade(own.address), trade(token(401))] : []);
    chain.readContract.mockResolvedValue([own.address, zeroAddress, 0n]);
    const external = await detail(own.address);
    expect(external.listing.launchTx).toBeUndefined();
    expect(external.history).toMatchObject([{ bnb: "2", buy: true }]);
    expect((await feed()).listings).toEqual([]);
    registeredLaunches.mockReturnValue([own]);
    expect((await detail(own.address)).listing).toMatchObject({
      launchTx: own.tx, creator, description: own.description, image: own.image, launchedAt: own.launchedAt,
      debox: own.debox,
    });
  });
});
