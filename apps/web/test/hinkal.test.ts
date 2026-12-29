import { describe, it, expect, vi, afterEach } from "vitest";
import { parseEther, toHex, toRlp, zeroAddress, type EIP1193Provider, type Hex } from "viem";
import {
  attest,
  broadcast,
  destination,
  parseQuote,
  payout,
  pool,
  preview,
  status,
  type Access,
} from "../src/lib/hinkal.ts";
import { historyKey, paymentGuidance, readPayments, savePayment, type Payment } from "../src/lib/privateHistory.ts";
import { type Session } from "../src/lib/orders.ts";
const account = "0x1111111111111111111111111111111111111027";
const recipient = "0x2222222222222222222222222222222222221027";
const id = crypto.randomUUID();
const hash = "0x" + "1".repeat(64);
const amount = parseEther("0.01"),
  fee = 42n,
  value = amount + fee;
const data: Hex = `0xbb3b5d78${"00".repeat(32)}`;
function serialized(chain: Hex = "0x", to: Hex = pool, v = value, bytes: Hex = data, tail: Hex[] = []) {
  const tx = toRlp([chain, "0x", "0x01", "0x01", "0x", to, toHex(v), bytes, [], ...tail]);
  return Buffer.from("02" + tx.slice(2), "hex").toString("base64");
}
const reply = {
  amountIn: String(value),
  amountOut: String(amount),
  fee: String(fee),
  txData: { to: pool, value: String(value), data },
  approvalAddress: pool,
  orderId: id,
  serializedTx: serialized(),
};
const read = (fields: object = {}) => parseQuote({ ...reply, ...fields }, account, recipient, amount);
function wallet() {
  const state = { account: String(account), chain: "0x38", balance: value + 42n, gas: 1n };
  const send = vi.fn(() => hash);
  const s: Session = {
    account,
    kind: "browser",
    provider: {
      async request({ method, params }: { method: string; params: unknown[] }) {
        switch (method) {
          case "eth_accounts":
            return [state.account];
          case "eth_chainId":
            return state.chain;
          case "eth_getBalance":
            return toHex(state.balance);
          case "eth_gasPrice":
            return toHex(state.gas);
          case "eth_call":
            return "0x";
          case "eth_estimateGas":
            return "0x2a";
          case "eth_sendTransaction":
            expect(params[0]).toEqual({ chainId: 56, from: account, to: pool, data, value: toHex(value) });
            return send();
          default:
            throw Error("unexpected wallet method");
        }
      },
    } as unknown as EIP1193Provider,
  };
  return { s, send, state };
}
afterEach(() => vi.unstubAllGlobals());
describe("Hinkal BNB orders", () => {
  it("requires a distinct destination and exact native amount", () => {
    const { s } = wallet();
    expect(destination(s, recipient, "0.01")).toEqual({ recipient, amount });
    for (const bad of [account, pool, zeroAddress, ""]) expect(() => destination(s, bad, "0.01")).toThrow();
    for (const bad of ["0", "-1", "1e-2", "0.0000000000000000001"])
      expect(() => destination(s, recipient, bad)).toThrow();
  });
  it("cross-checks both unsigned representations, pool, fee, selector, value and chain", () => {
    expect(read()).toMatchObject({ amount, value, fee, account, recipient, data });
    expect(read({ serializedTx: serialized("0x38") })).toMatchObject({ amount });
    for (const mutation of [
      { fee: "43" },
      { amountIn: "-1" },
      { amountOut: "0" },
      { orderId: "../bad" },
      { approvalAddress: recipient },
      { txData: { ...reply.txData, to: recipient } },
      { txData: { ...reply.txData, value: "0" } },
      { txData: { ...reply.txData, data: "0xdeadbeef" } },
      { serializedTx: serialized("0x01") },
      { serializedTx: serialized("0x", recipient) },
      { serializedTx: serialized("0x", pool, 1n) },
      { serializedTx: serialized("0x", pool, value, "0x") },
      { serializedTx: serialized("0x", pool, value, data, ["0x01", "0x01", "0x01"]) },
    ])
      expect(() => read(mutation)).toThrow();
  });
  it("fails before signing on wallet, balance, network fee, storage or expiry changes", async () => {
    const { s, send, state } = wallet(),
      signal = new AbortController().signal,
      r = read();
    const gas = await preview(s, r);
    expect(gas).toBe(42n);
    for (const delta of [
      { chain: "0x61" },
      { account: recipient },
      { balance: value },
      { balance: value + 43n, gas: 2n },
    ]) {
      const snapshot = { ...state };
      Object.assign(state, delta);
      await expect(broadcast(s, r, gas, signal)).rejects.toThrow();
      Object.assign(state, snapshot);
    }
    await expect(broadcast(s, { ...r, created: r.created - 91000 }, gas, signal)).rejects.toThrow();
    await expect(broadcast(s, r, gas, AbortSignal.abort())).rejects.toThrow();
    await expect(
      broadcast(s, r, gas, signal, () => {
        throw Error("no storage");
      }),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await expect(broadcast(s, r, gas, signal)).resolves.toBe(hash);
    expect(send).toHaveBeenCalledOnce();
  });
  it("distinguishes order creation, payout scheduling, broadcast and completion", () => {
    expect(payout({ status: "processing" }).stage).toBe("processing");
    const result = (status: string, txHash?: string) =>
      payout({ status: "scheduled", scheduledTransactions: [{ status, txHash }] });
    expect(result("pending").stage).toBe("scheduled");
    expect(result("sent_on_chain", hash).stage).toBe("sent_on_chain");
    expect(result("completed", hash)).toEqual({ stage: "completed", hash });
    expect(result("deposit_failed").stage).toBe("failed");
    expect(() => result("completed")).toThrow();
    expect(() => result("completed", "0x" + "0".repeat(64))).toThrow();
    expect(() => result("unknown")).toThrow();
    expect(() => payout({ status: "scheduled", scheduledTransactions: [] })).toThrow();
  });
  it("rejects untrusted attestation keys and unsigned status replies", async () => {
    const signal = new AbortController().signal;
    const part = Buffer.from('{"kid":"bad","alg":"RS256"}').toString("base64url");
    vi.stubGlobal("fetch", async () =>
      Response.json({ jwt: part + ".AA.AA", keys: [], success: true, status: "processing" }),
    );
    await expect(attest(signal)).rejects.toThrow();
    const expires = Date.now() + 30000;
    const access: Access = {
      account,
      auth: { expires, key: new Uint8Array(65) },
      expires,
      sign: () => "mock",
      sessionId: crypto.randomUUID(),
    };
    await expect(status(access, id, signal)).rejects.toThrow(/来源/);
  });
  it("can resume from minimal local references without recording wallet pairs, hashes or signatures", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => map.set(k, v),
    };
    const key = historyKey(account);
    const p: Payment = { id, time: Date.now(), direction: "in", stage: "unknown" };
    expect(paymentGuidance(p)).toContain("不要重复付款");
    expect(paymentGuidance({ ...p, stage: "scheduled" })).toContain("尚未到账");
    expect(paymentGuidance({ ...p, stage: "sent_on_chain" })).toContain("等待链上确认");
    expect(paymentGuidance({ ...p, stage: "completed" })).toContain("实际余额");
    const extra = { ...p, account, recipient, signature: hash, amount, hash };
    savePayment(storage, key, extra);
    expect(key).not.toContain(account.slice(2));
    expect(JSON.parse(map.get(key)!)).toEqual([p]);
    expect(readPayments(storage, historyKey(recipient))).toEqual([]);
    expect(savePayment(storage, key, null, id)).toEqual([]);
    savePayment(storage, key, { ...p, stage: "scheduled" });
    savePayment(storage, key, { ...p, stage: "processing" });
    expect(readPayments(storage, key)[0]?.stage).toBe("scheduled");
    savePayment(storage, key, { ...p, stage: "completed" });
    savePayment(storage, key, { ...p, stage: "failed" });
    expect(readPayments(storage, key)[0]?.stage).toBe("completed");
  });
});
