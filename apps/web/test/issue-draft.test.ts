import { describe, expect, it } from "vitest";
import { draftFields, draftKey } from "../src/lib/issueDraft.ts";
import { defaultTax } from "../src/lib/launchSettings.ts";

const draft = {
  name: "未完成的草稿",
  symbol: "",
  desc: "",
  webUrl: "",
  twitterUrl: "",
  deboxUrl: "",
  telegramUrl: "",
  label: "Meme" as const,
  logo: "",
  preSale: "0",
  tax: defaultTax,
  feePlan: false,
  signature: "DO_NOT_SAVE",
  nonce: "DO_NOT_SAVE",
  review: { data: "DO_NOT_SAVE" },
};

describe("issuance draft checkpoints", () => {
  it("only keeps form data and discards hidden tax settings for OpenFour", () => {
    const saved = draftFields("Classic", draft);
    expect(saved.draft.name).toBe(draft.name);
    expect(saved.draft.tax?.feeRate).toBe(1);
    expect(JSON.stringify(saved)).not.toContain("DO_NOT_SAVE");
    expect(draftFields("OpenFour", draft).draft.tax).toBeNull();
  });
  it("rejects remote image URLs, malformed fields and unsupported engines", () => {
    expect(() => draftFields("Classic", { ...draft, logo: "https://example.org/icon.png" })).toThrow();
    expect(() => draftFields("Classic", { ...draft, name: "x".repeat(49) })).toThrow();
    expect(() => draftFields("invalid" as "Classic", draft)).toThrow();
  });
  it("separates guests and accounts", () => {
    const keys = [
      draftKey(),
      draftKey("0x1111111111111111111111111111111111111111"),
      draftKey("0x2222222222222222222222222222222222222222"),
    ];
    expect(new Set(keys).size).toBe(3);
  });
});
