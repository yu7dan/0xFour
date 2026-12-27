import { describe, expect, it } from "vitest";
import {
  hygieneCoverageText,
  hygieneReasonText,
  hygieneUnknownText,
  isHygieneCodeTranslated,
} from "../src/hygiene-copy.js";

const FORBIDDEN_RAW = [
  "recipient_nonzero_native_balance",
  "native_transfer_scan_unavailable_for_range",
  "incomplete_or_degraded_data",
  "erc20_logs_incomplete",
];

describe("consumer-safe hygiene copy", () => {
  it("translates every red/amber reason code in both locales", () => {
    const codes = [
      "invalid_recipient",
      "zero_address",
      "dangerous_protocol_address",
      "recipient_is_depositor",
      "recipient_already_used_in_launch",
      "direct_funding_edge_with_depositor",
      "recipient_nonzero_nonce",
      "recipient_nonzero_native_balance",
      "recipient_is_contract",
      "recipient_erc20_balance_or_history",
      "shared_funding_source_observed",
      "small_anonymity_set",
      "single_ticket_no_anonymity",
      "settled_under_600s",
      "connected_wallet_disconnect_recommended",
      "recipient_exposed_in_session",
      "incomplete_or_degraded_data",
    ];
    for (const code of codes) {
      for (const locale of ["zh-CN", "en"] as const) {
        expect(isHygieneCodeTranslated(code, locale)).toBe(true);
        expect(hygieneReasonText(code, locale)).not.toBe(code);
      }
    }
  });

  it("translates unknown codes including dynamic prefixed ones", () => {
    expect(hygieneUnknownText("native_transfer_scan_unavailable_for_range", "zh-CN")).not.toContain(
      "native_transfer_scan"
    );
    const dyn = hygieneUnknownText(
      "erc20_logs_incomplete:0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50",
      "en"
    );
    expect(dyn).toContain("0x4a74");
    expect(dyn).not.toContain("erc20_logs_incomplete");
    expect(hygieneUnknownText("missing_joined_logs:150682507-150682756", "zh-CN")).toContain(
      "150682507-150682756"
    );
  });

  it("translates coverage codes and never leaks raw identifiers", () => {
    const coverage = [
      "launch_events",
      "recipient_state(balance,nonce,code)",
      "top_level_native_transfers",
      "native_value_transfers_provably_none(nonce=0,balance=0,full_history)",
      "uncovered:internal_call_transfers",
      "uncovered:zero_value_transactions",
      "erc20:0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50",
      "blocks:150682822..150820153",
    ];
    for (const code of coverage) {
      for (const locale of ["zh-CN", "en"] as const) {
        const text = hygieneCoverageText(code, locale);
        expect(text).not.toBe(code);
        expect(isHygieneCodeTranslated(code, locale)).toBe(true);
      }
    }
  });

  it("falls back to a generic sentence instead of leaking an unrecognized code", () => {
    for (const code of FORBIDDEN_RAW.concat(["totally_new_code_from_a_future_sdk"])) {
      const text = hygieneReasonText(`totally_new_${code}`, "zh-CN");
      expect(text).not.toContain("totally_new");
    }
    expect(isHygieneCodeTranslated("totally_new_code", "en")).toBe(false);
  });
});
