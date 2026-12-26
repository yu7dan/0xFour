import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import {
  evaluateHygiene,
  formatGreenNoticeZh,
  type HygieneEvaluationInput,
} from "../src/hygiene.js";

const A1 = "0x00000000000000000000000000000000000000a1" as Address;
const A2 = "0x00000000000000000000000000000000000000a2" as Address;
const USED_B = "0x00000000000000000000000000000000000000b1" as Address;
const FRESH_B = "0x00000000000000000000000000000000000000b2" as Address;
const POOL = "0x00000000000000000000000000000000000000f1" as Address;

function baseGreenInput(overrides: Partial<HygieneEvaluationInput> = {}): HygieneEvaluationInput {
  return {
    recipientRaw: FRESH_B,
    block: 150650600n,
    time: 1_700_001_000n,
    k: 5,
    settledTime: 1_700_000_000n, // 1000s elapsed (>= 600s)
    isSettled: true,
    depositors: new Set([A1.toLowerCase(), A2.toLowerCase()]),
    usedRecipients: new Set([USED_B.toLowerCase()]),
    dangerousAddresses: new Set([POOL.toLowerCase()]),
    recipientNonce: 0n,
    recipientNativeBalance: 0n,
    recipientHasCode: false,
    recipientErc20Activity: false,
    directEdgeObserved: false,
    sharedFunderObserved: false,
    coverage: ["blocks:150650540..150650600", "launch_events", "top_level_native_transfers"],
    unknown: [],
    ...overrides,
  };
}

describe("RES-09 Hygiene Engine (Red > Amber > Green)", () => {
  it("returns green with verbatim PRD §5.3 notice when all checks pass and >= 600s elapsed", () => {
    const res = evaluateHygiene(baseGreenInput());
    expect(res.light).toBe("green");
    expect(res.unknown).toEqual([]);
    expect(res.k).toBe(5);
    expect(res.reasons).toEqual([formatGreenNoticeZh(150650600n)]);
    expect(res.reasons[0]).toContain("截至区块 #150650600");
    expect(res.reasons[0]).toContain("切勿从原认购钱包转入 Gas");
  });

  it("returns red for every mandatory Red condition", () => {
    const redCases: [string, Partial<HygieneEvaluationInput>, string][] = [
      ["invalid address", { recipientRaw: "not-an-address" }, "invalid_recipient"],
      ["zero address", { recipientRaw: "0x0000000000000000000000000000000000000000" }, "zero_address"],
      ["dangerous protocol address", { recipientRaw: POOL }, "dangerous_protocol_address"],
      ["original depositor A1", { recipientRaw: A1 }, "recipient_is_depositor"],
      ["other depositor A2", { recipientRaw: A2 }, "recipient_is_depositor"],
      ["already used B", { recipientRaw: USED_B }, "recipient_already_used_in_launch"],
      ["direct funding edge between depositor and recipient", { directEdgeObserved: true }, "direct_funding_edge_with_depositor"],
    ];

    for (const [label, override, expectedReason] of redCases) {
      const res = evaluateHygiene(baseGreenInput(override));
      expect(res.light, label).toBe("red");
      expect(res.reasons, label).toContain(expectedReason);
    }
  });

  it("returns amber for every mandatory Amber condition", () => {
    const amberCases: [string, Partial<HygieneEvaluationInput>, string][] = [
      ["nonzero nonce", { recipientNonce: 1n }, "recipient_nonzero_nonce"],
      ["nonzero native balance / stranger dust", { recipientNativeBalance: 1n }, "recipient_nonzero_native_balance"],
      ["contract code", { recipientHasCode: true }, "recipient_is_contract"],
      ["ERC-20 balance or transfer history", { recipientErc20Activity: true }, "recipient_erc20_balance_or_history"],
      ["shared funder", { sharedFunderObserved: true }, "shared_funding_source_observed"],
      ["k = 2 small set", { k: 2 }, "small_anonymity_set"],
      ["k = 1 single ticket", { k: 1 }, "single_ticket_no_anonymity"],
      ["settled 599 seconds ago (< 600s)", { time: 1_700_000_599n }, "settled_under_600s"],
      ["session exposed B", { sessionExposedAddresses: new Set([FRESH_B.toLowerCase()]) }, "recipient_exposed_in_session"],
      ["RPC conflict / missing pages", { unknown: ["rpc_block_hash_conflict"] }, "incomplete_or_degraded_data"],
    ];

    for (const [label, override, expectedReason] of amberCases) {
      const res = evaluateHygiene(baseGreenInput(override));
      expect(res.light, label).toBe("amber");
      expect(res.reasons, label).toContain(expectedReason);
    }
  });

  it("special case: connected wallet == fresh B (not in depositors) is Amber disconnect warning, NEVER Red", () => {
    const res = evaluateHygiene(
      baseGreenInput({
        connectedWallet: FRESH_B,
      })
    );
    expect(res.light).toBe("amber");
    expect(res.reasons).toContain("connected_wallet_disconnect_recommended");
    expect(res.reasons).not.toContain("recipient_is_depositor");
  });

  it("special case: settled at exactly 600 seconds is Green (boundary check)", () => {
    const res = evaluateHygiene(
      baseGreenInput({
        settledTime: 1_700_000_000n,
        time: 1_700_000_600n,
      })
    );
    expect(res.light).toBe("green");
  });

  it("priority Red > Amber > Green: unknown/missing data NEVER overrides a confirmed Red condition", () => {
    const res = evaluateHygiene(
      baseGreenInput({
        recipientRaw: A1,
        recipientNativeBalance: 5n,
        unknown: ["rpc_block_hash_conflict", "missing_pages"],
      })
    );
    expect(res.light).toBe("red");
    expect(res.reasons).toContain("recipient_is_depositor");
    expect(res.reasons).toContain("incomplete_or_degraded_data");
    expect(res.unknown).toEqual(["rpc_block_hash_conflict", "missing_pages"]);
  });
});
