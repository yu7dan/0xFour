import { describe, expect, it } from "vitest";
import { socialUrl } from "../src/lib/social.ts";

describe("public project links", () => {
  it.each([
    ["website", "HTTPS://Cat.Example:443", "https://cat.example/"],
    ["twitter", "https://WWW.Twitter.com/cat", "https://www.twitter.com/cat"],
    ["twitter", "https://x.com/@cat", "https://x.com/@cat"],
    ["telegram", "https://t.me/+Join?start=1", "https://t.me/+Join?start=1"],
    ["telegram", "https://telegram.me/cat", "https://telegram.me/cat"],
    ["debox", "HTTPS://APP.DEBOX.PRO/a/../group?id=42#cat", "https://app.debox.pro/group?id=42#cat"],
  ] as const)("normalizes %s URL %s without losing invitation details", (key, input, expected) => {
    expect(socialUrl(key, input)).toBe(expected);
    expect(socialUrl(key, expected)).toBe(expected);
  });

  it("rejects non-HTTPS, credentials, parser repairs, controls and non-public hosts", () => {
    for (const value of [undefined, null, {}, 0, "", "http://cat.example", "javascript:alert(1)",
      "//cat.example", "https:cat.example", "https:/cat.example", "https:///cat.example", "https:\\cat.example",
      "https://user:pass@cat.example", "https://@cat.example", "https://cat.example:8443", "https://cat.example:",
      " https://cat.example", "https://cat.example/a b", "https://cat.example/a\n", "https://cat.exa\tmple",
      "https://cat.example/\u202ecat", "https://cat.example/\u0000", "https://cat.example/\\evil.test",
      "https://localhost", "https://app.localhost", "https://app.local", "https://app.internal", "https://home.arpa",
      "https://127.0.0.1", "https://0x7f000001", "https://[::1]", "https://intranet", "https://-cat.example",
      "https://cat..example", "https://cat.example/" + "x".repeat(181)]) {
      expect(socialUrl("website", value), String(value)).toBeUndefined();
    }
  });

  it.each([
    ["twitter", "https://x.com.evil.example/cat"], ["twitter", "https://x.com@evil.example/cat"],
    ["telegram", "https://t.me.evil.example/cat"], ["telegram", "https://x.com/cat"],
    ["debox", "https://fake.debox.pro/cat"], ["debox", "https://debox.pro.evil.example"],
    ["debox", "https://debox.pro\\@evil.example"], ["debox", "https://evil.example@debox.pro"],
  ] as const)("rejects wrong or disguised %s host in %s", (key, input) => {
    expect(socialUrl(key, input)).toBeUndefined();
  });
});
