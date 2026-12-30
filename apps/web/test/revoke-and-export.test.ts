import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData, encodeAbiParameters, erc20Abi, parseEther, parseGwei, toHex, type Address, type Hash } from "viem";
import { core, manager, router } from "../src/lib/bsc.ts";
import { isKnownVenueSpender, prepareRevoke, sendRevoke } from "../src/lib/revoke.ts";
import { formatActivityCsv } from "../src/lib/exportHistory.ts";
import { changeHistory, emptyHistory, type Activity } from "../src/lib/history.ts";
import { costMessage, position } from "../src/lib/portfolio.ts";
import type { Session } from "../src/lib/orders.ts";

const account = "0x1111111111111111111111111111111111111111" as Address;
const token = "0x5d5a6cF653dD8109B7C7e759e34dA1060BbBfFff" as Address;
const randomSpender = "0x9999999999999999999999999999999999999999" as Address;

function mockSession(opts: { allowance: bigint; balance: bigint; sendHash?: Hash }): Session {
  const sendTrade = vi.fn(async () => opts.sendHash ?? (("0x" + "c".repeat(64)) as Hash));
  const provider = {
    request: vi.fn(async ({ method, params }: { method: string; params?: any[] }) => {
      if (method === "eth_chainId") return "0x38";
      if (method === "eth_accounts") return [account];
      if (method === "eth_getBalance") return toHex(opts.balance);
      if (method === "eth_gasPrice") return toHex(parseGwei("0.1"));
      if (method === "eth_estimateGas") return toHex(46_000n);
      if (method === "eth_call") {
        const data = params?.[0]?.data as `0x${string}`;
        // allowance(address,address) selector = 0xdd62ed3e
        if (data?.startsWith("0xdd62ed3e")) {
          return encodeAbiParameters([{ type: "uint256" }], [opts.allowance]);
        }
        // approve(address,uint256) returns true
        return encodeAbiParameters([{ type: "bool" }], [true]);
      }
      throw new Error("unexpected rpc " + method);
    }),
  };
  return { account, kind: "embedded", provider: provider as never, sendTrade };
}

describe("ERC-20 allowance revocation (fail-closed)", () => {
  it("whitelists only known venue spenders", () => {
    expect(isKnownVenueSpender(manager, "Classic")).toBe(true);
    expect(isKnownVenueSpender(core, "OpenFour")).toBe(true);
    expect(isKnownVenueSpender(router, "PCS V2")).toBe(true);
    expect(isKnownVenueSpender(core, "Classic")).toBe(false);
    expect(isKnownVenueSpender(randomSpender)).toBe(false);
  });

  it("prepares and broadcasts exact approve(spender, 0) and rejects zero allowance or expired reviews", async () => {
    const zeroSession = mockSession({ allowance: 0n, balance: parseEther("0.1") });
    await expect(
      prepareRevoke(zeroSession, { token, spender: manager, venue: "Classic" }),
    ).rejects.toThrow("剩余授权已为 0");

    const poorSession = mockSession({ allowance: parseEther("100"), balance: 1n });
    await expect(
      prepareRevoke(poorSession, { token, spender: manager, venue: "Classic" }),
    ).rejects.toThrow("BNB 余额不足");

    const okSession = mockSession({ allowance: parseEther("500"), balance: parseEther("0.05") });
    await expect(
      prepareRevoke(okSession, { token, spender: randomSpender, venue: "Classic" }),
    ).rejects.toThrow("仅支持撤销已知交易合约");

    const review = await prepareRevoke(okSession, { token, spender: manager, venue: "Classic" });
    expect(review.action).toBe("revoke");
    expect(review.value).toBe(0n);
    expect(review.previousAllowance).toBe(parseEther("500"));
    const decoded = decodeFunctionData({ abi: erc20Abi, data: review.data });
    expect(decoded).toEqual({ functionName: "approve", args: [manager, 0n] });

    const hash = await sendRevoke(okSession, review, new AbortController().signal);
    expect(hash).toBe("0x" + "c".repeat(64));
    expect(okSession.sendTrade).toHaveBeenCalledTimes(1);

    await expect(
      sendRevoke(okSession, { ...review, created: Date.now() - 35_000 }, new AbortController().signal),
    ).rejects.toThrow("已过期");
  });

  it("persists revoke activity cleanly without breaking cost basis calculation", () => {
    const mem = new Map<string, string>();
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    const buyRow: Activity = {
      hash: ("0x" + "1".repeat(64)) as Hash,
      action: "buy",
      token,
      source: "Classic",
      status: "confirmed",
      time: 1_798_600_000_000,
      fill: { quantity: String(parseEther("100")), bnb: String(parseEther("0.01")), block: "100", index: 0 },
    };
    const revokeRow: Activity = {
      hash: ("0x" + "2".repeat(64)) as Hash,
      action: "revoke",
      token,
      source: "Classic",
      status: "confirmed",
      time: 1_798_600_010_000,
    };
    let h = changeHistory(account, emptyHistory(), { type: "record", row: buyRow }, store, store);
    h = changeHistory(account, h, { type: "record", row: revokeRow }, store, store);
    expect(h.rows).toHaveLength(2);
    expect(h.rows[0]?.action).toBe("revoke");
    expect(position(h.rows, parseEther("100"))).toEqual({ cost: parseEther("0.01"), realized: 0n });
    expect(costMessage([revokeRow])).toContain("没有该代币的买入记录");
  });
});

describe("privacy-safe CSV activity export", () => {
  it("formats public activities with BOM and neutralizes formula injection", () => {
    const rows: Activity[] = [
      {
        hash: ("0x" + "a".repeat(64)) as Hash,
        action: "buy",
        status: "confirmed",
        source: "OpenFour",
        token,
        tax: 2,
        time: Date.UTC(2026, 11, 30, 1, 0, 0),
        fill: {
          quantity: String(parseEther("1000")),
          bnb: String(parseEther("0.001")),
          block: "142206300",
          index: 2,
        },
      },
      {
        hash: ("0x" + "b".repeat(64)) as Hash,
        action: "revoke",
        status: "confirmed",
        source: "Classic",
        token: "=CMD()",
        time: Date.UTC(2026, 11, 30, 1, 5, 0),
      },
    ];
    const csv = formatActivityCsv(account, rows);
    expect(csv.startsWith("\uFEFFAccount,TimeISO,Action")).toBe(true);
    expect(csv).toContain("买入,已确认,OpenFour");
    expect(csv).toContain("1000,0.001,142206300");
    expect(csv).toContain("撤销授权,已确认,Classic,'=CMD()");
    expect(csv).not.toContain("hinkal");
  });
});
