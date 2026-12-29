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
