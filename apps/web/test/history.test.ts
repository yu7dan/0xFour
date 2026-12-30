import { describe, it, expect } from "vitest";
import {
  changeHistory,
  emptyHistory,
  readHistory,
  historyKey,
  HISTORY_LIMIT,
  type Activity,
} from "../src/lib/history.ts";
import { position } from "../src/lib/portfolio.ts";
import { toHex, keccak256, toBytes } from "viem";
import { verifyReplacement } from "../src/lib/replacement.ts";
import { formatActivityCsv } from "../src/lib/exportHistory.ts";
import type { Session } from "../src/lib/orders.ts";

const wallet = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const token = "0x3333333333333333333333333333333333333333";
const pending: Activity = {
  hash: toHex(1, { size: 32 }),
  time: 1,
  action: "buy",
  source: "Classic",
  token,
  status: "pending",
};
const confirmed: Activity = {
  ...pending,
  status: "confirmed",
  fill: { block: "121", index: 9, quantity: "42", bnb: "65" },
};
function storage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

describe("per-wallet BSC receipt history", () => {
  it("isolates a missing receipt, resumes it after reload and ignores stale actions after settlement", () => {
    const disk = storage(), tab = storage();
    const prior = { ...confirmed, hash: toHex(10, { size: 32 }), time: 0 };
    const saved = changeHistory(wallet, { ...emptyHistory(), rows: [prior, pending], tokens: [token] },
      { type: "remember" }, disk, tab);
    const pause = { type: "tracking", hash: pending.hash, status: "review" } as const;
    changeHistory(wallet, saved, pause, disk, tab);
    const reopened = readHistory(wallet, disk, storage());
    expect(reopened.rows).toEqual([{ ...pending, status: "review" }, prior]);
    expect(reopened.tokens).toEqual([token]);
    const resumed = changeHistory(wallet, reopened, { ...pause, status: "pending" }, disk, tab);
    expect(resumed.rows).toEqual([pending, prior]);
    const row = { ...confirmed, networkFee: "1200000000000" };
    changeHistory(wallet, resumed, { type: "settle", row }, disk, tab);
    const result = changeHistory(wallet, reopened, pause, disk, storage());
    expect(result.rows).toEqual([row, prior]);
    expect(formatActivityCsv(wallet, result.rows)).toContain(",0.0000012,");
  });

  it("requires the original sender, nonce and three confirmations before recognizing a replacement", async () => {
    const replacement = toHex(9, { size: 32 });
    const blockHash = toHex(102, { size: 32 });
    const tx = { hash: replacement, from: wallet as string, nonce: "0x2", blockHash, blockNumber: "0x64" };
    let head = "0x65";
    const provider = { async request({ method }: { method: string }) {
      if (method === "eth_chainId") return "0x38";
      if (method === "eth_accounts") return [wallet];
      if (method === "eth_getTransactionByHash") return tx;
      if (method === "eth_getTransactionReceipt") return { ...tx, transactionHash: replacement, logs: [], status: "0x1" };
      if (method === "eth_blockNumber") return head;
      throw Error(method);
    } };
    const s = { provider, account: wallet, kind: "embedded" } as unknown as Session;
    const row = { ...pending, nonce: 2 };
    await expect(verifyReplacement(s, row, row.hash)).rejects.toThrow("另一笔");
    await expect(verifyReplacement(s, row, replacement)).rejects.toThrow("3 次");
    head = "0x66";
    tx.from = other;
    await expect(verifyReplacement(s, row, replacement)).rejects.toThrow("不匹配");
    tx.from = wallet;
    await expect(verifyReplacement(s, { ...row, nonce: 3 }, replacement)).rejects.toThrow("不匹配");
    expect(await verifyReplacement(s, row, replacement)).toBe(replacement);
    const disk = storage(), tab = storage();
    const before = changeHistory(wallet, emptyHistory(), { type: "record", row }, disk, tab);
    const after = changeHistory(wallet, before, { type: "replacement", hash: row.hash, replacement }, disk, tab);
    expect(readHistory(wallet, disk, tab).rows).toEqual([{ ...row, status: "replaced", replacement }]);
    expect(position(after.rows, 42n)).toBeUndefined();
    expect(changeHistory(wallet, after, { type: "settle", row: confirmed }, disk, tab)).toEqual(after);
  });
  it("keeps the default scoped to a tab and carries existing rows plus imported tokens across a restart only after consent", () => {
    const local = storage(),
      tab = storage();
    const previousKey = keccak256(toBytes(wallet));
    tab.setItem("0xcat.activity." + previousKey, JSON.stringify([confirmed]));
    tab.setItem("0xcat.tokens." + previousKey, JSON.stringify([token, token, "not an address"]));
    const legacy = readHistory(wallet, local, tab);
    expect(legacy.tokens).toEqual([token]);
    expect(readHistory(wallet, local, storage())).toEqual(emptyHistory());
    expect(local.data.size).toBe(0);
    const saved = changeHistory(wallet, legacy, { type: "remember" }, local, tab);
    expect(tab.data.size).toBe(0);
    const reopened = readHistory(wallet, local, storage());
    expect(reopened).toEqual(saved);
    expect(reopened.saved).toBe(true);
    expect(position(reopened.rows, 42n)).toEqual({ cost: 65n, realized: 0n });
    expect(readHistory(other, local, tab)).toEqual(emptyHistory());
  });
  it("preserves pending orders across restart; discards late results after clear", () => {
    const local = storage(),
      tab = storage();
    const saved = changeHistory(wallet, emptyHistory(), { type: "remember" }, local, tab);
    changeHistory(wallet, saved, { type: "record", row: pending }, local, tab);
    const reopen = readHistory(wallet, local, storage());
    expect(reopen.rows).toEqual([pending]);
    const settled = changeHistory(wallet, reopen, { type: "settle", row: confirmed }, local, tab);
    expect(settled.rows).toEqual([confirmed]);
    changeHistory(wallet, settled, { type: "clear" }, local, tab);
    const late = changeHistory(wallet, reopen, { type: "settle", row: confirmed }, local, tab);
    expect(late).toEqual(emptyHistory());
    expect(local.getItem(historyKey(wallet))).toBeNull();
    expect(readHistory(wallet, local, tab)).toEqual(emptyHistory());
  });
  it("preserves the OpenFour receipt source alongside older Classic launch records", () => {
    const local = storage(),
      tab = storage();
    const classic: Activity = {
      hash: toHex(4, { size: 32 }),
      action: "create",
      status: "confirmed",
      requestId: "7",
      time: 1,
      token,
    };
    const open: Activity = {
      hash: toHex(5, { size: 32 }),
      action: "create",
      source: "OpenFour",
      status: "pending",
      requestId: "7",
      time: 2,
      token: "",
    };
    changeHistory(wallet, { ...emptyHistory(), rows: [classic, open] }, { type: "remember" }, local, tab);
    const reopened = readHistory(wallet, local, storage());
    expect(reopened.rows).toEqual([open, classic]);
    const settled = { ...open, status: "confirmed" as const, token, fill: confirmed.fill };
    expect(changeHistory(wallet, reopened, { type: "settle", row: settled }, local, tab).rows).toEqual([
      settled,
      classic,
    ]);
    expect(position(readHistory(wallet, local, storage()).rows, 42n)).toEqual({ cost: 65n, realized: 0n });
  });
  it("merges interleaved tabs by tx hash and cannot regress confirmed to pending", () => {
    const local = storage(),
      tab = storage(),
      tab2 = storage();
    const saved = changeHistory(wallet, emptyHistory(), { type: "remember" }, local, tab);
    const first = changeHistory(wallet, saved, { type: "record", row: pending }, local, tab);
    const another = { ...pending, time: 3, hash: toHex(3, { size: 32 }) };
    const second = changeHistory(wallet, saved, { type: "record", row: another }, local, tab2);
    changeHistory(wallet, first, { type: "settle", row: confirmed }, local, tab);
    changeHistory(wallet, second, { type: "record", row: pending }, local, tab2);
    expect(readHistory(wallet, local, tab).rows).toEqual([another, confirmed]);
  });
  it("writes only known receipt fields and never removes private orders or a second wallet", () => {
    const local = storage(),
      tab = storage();
    local.setItem("unrelated.payment", "keep");
    const unknown = {
      ...confirmed,
      privateKey: "DO_NOT_STORE",
      recipient: other,
      signature: "DO_NOT_STORE",
      fill: { ...confirmed.fill!, private: "DO_NOT_STORE" },
    };
    const saved = changeHistory(
      wallet,
      { saved: false, rows: [unknown], tokens: [] },
      { type: "remember" },
      local,
      tab,
    );
    expect(local.getItem(historyKey(wallet))).not.toMatch(/DO_NOT_STORE|recipient|privateKey|signature/);
    changeHistory(other, { ...emptyHistory(), tokens: [token] }, { type: "remember" }, local, tab);
    changeHistory(wallet, saved, { type: "clear" }, local, tab);
    expect(local.getItem("unrelated.payment")).toBe("keep");
    expect(readHistory(other, local, tab).tokens).toEqual([token]);
  });
  it("retains pending rows outside the finished limit, validates fills, and rejects malformed storage", () => {
    const local = storage(),
      tab = storage();
    const key = historyKey(wallet);
    local.setItem(key, "{");
    expect(readHistory(wallet, local, tab)).toEqual(emptyHistory());
    const rows = Array.from({ length: HISTORY_LIMIT + 1 }, (_, i) => ({
      ...confirmed,
      time: i + 2,
      hash: toHex(i + 2, { size: 32 }),
    }));
    local.setItem(
      key,
      JSON.stringify({
        rows: [
          null,
          {},
          pending,
          ...rows,
          { ...confirmed, time: 990, hash: toHex(990, { size: 32 }), fill: { quantity: "NaN" } },
        ],
        tokens: [],
      }),
    );
    const result = readHistory(wallet, local, tab);
    expect(result.rows.length).toBe(HISTORY_LIMIT + 1);
    expect(result.rows.at(-1)).toEqual(pending);
    expect(result.rows[0]?.fill).toBeUndefined();
  });
  it("surfaces storage denial and preserves in-memory orders when quota is exhausted", () => {
    const local = storage(),
      tab = storage();
    const blocked = {
      ...local,
      setItem() {
        throw Error("disabled");
      },
    };
    const before = changeHistory(wallet, emptyHistory(), { type: "record", row: pending }, local, tab);
    const result = changeHistory(wallet, before, { type: "remember" }, blocked, tab);
    expect(result.saved).toBe(false);
    expect(result.warning).toBeTruthy();
    expect(readHistory(wallet, local, tab).rows).toEqual([pending]);
    const enabled = changeHistory(wallet, before, { type: "remember" }, local, tab);
    const updated = changeHistory(wallet, enabled, { type: "settle", row: confirmed }, blocked, tab);
    expect(updated.warning).toBeTruthy();
    expect(updated.rows).toEqual([confirmed]);
    const otherTab = { ...pending, time: 3, hash: toHex(3, { size: 32 }) };
    changeHistory(wallet, enabled, { type: "record", row: otherTab }, local, storage());
    const recovered = changeHistory(wallet, updated, { type: "import", token }, local, tab);
    expect(recovered.warning).toBeUndefined();
    expect(readHistory(wallet, local, storage()).rows).toEqual([otherTab, confirmed]);
  });
});
