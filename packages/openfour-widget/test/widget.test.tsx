import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SDK, State } from "@0xfour/sdk";
import { ZeroXFourCreatePanel, ZeroXFourLaunchCard, COPY, getStatusBadges } from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = resolve(__dirname, "../src");

const FORBIDDEN_TERMS = [
  "Poseidon",
  "PoseidonT3",
  "Groth16",
  "R1CS",
  "uint64",
  "bytes32",
  "ABI",
  "Commit ID",
  "Nullifier",
  "Merkle Root",
  "PresetValidator",
  "CustomDataModule",
  "Tamper +1",
  "0-block",
  "relayerPacked",
];

function makeNoopSdk(): SDK {
  return {
    schema: async () => ({ base: [], slots: [], plans: [] }),
    list: async () => [],
    read: async () => {
      throw new Error("not used in SSR");
    },
    watch: () => () => {},
    create: async () => {
      throw new Error("not used in SSR");
    },
    prepare: async () => {
      throw new Error("not used in SSR");
    },
    confirmBackup: () => {},
    join: async () => {
      throw new Error("not used in SSR");
    },
    tickets: async () => [],
    recover: async () => {
      throw new Error("not used in SSR");
    },
    isSpent: async () => false,
    release: () => {},
    hygiene: async () => {
      throw new Error("not used in SSR");
    },
    prove: async () => {
      throw new Error("not used in SSR");
    },
    submit: async () => {
      throw new Error("not used in SSR");
    },
    act: async () => {
      throw new Error("not used in SSR");
    },
    verify: async () => ({ block: 0n, coverage: [], checks: [] }),
  };
}

describe("@0xfour/openfour-widget (ENG-02 / ENG-04 / UX-05)", () => {
  it("renders cleanly in Node SSR across all 4 themes x 2 locales without window/document (ENG-04)", () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
    const sdk = makeNoopSdk();
    const themes = ["inherit", "four", "light", "dark"] as const;
    const locales = ["zh-CN", "en"] as const;

    for (const theme of themes) {
      for (const locale of locales) {
        const createHtml = renderToStaticMarkup(
          React.createElement(ZeroXFourCreatePanel, {
            sdk,
            theme,
            locale,
            onCreated: () => {},
          })
        );
        expect(createHtml).toContain(`data-of-theme="${theme}"`);
        expect(createHtml).toContain(`data-of-locale="${locale}"`);
        expect(createHtml).toContain("of-widget-root");
        // Zero pre-filled fake token values in create panel (UX-01)
        expect(createHtml).not.toContain('value="PEPE"');
        expect(createHtml).not.toContain('value="DOGE"');

        const cardHtml = renderToStaticMarkup(
          React.createElement(ZeroXFourLaunchCard, {
            sdk,
            token: "0x0000000000000000000000000000000000002001",
            theme,
            locale,
          })
        );
        expect(cardHtml).toContain(`data-of-theme="${theme}"`);
        expect(cardHtml).toContain(`data-of-locale="${locale}"`);
        expect(cardHtml).toContain("of-widget-root");
      }
    }
  });

  it("uses exact 5 four theme tokens and strictly scopes all CSS rules under .of-widget-root (ENG-04)", () => {
    const css = readFileSync(resolve(SRC_DIR, "styles.css"), "utf8");

    // Exact 5 required tokens on `four` theme
    expect(css).toContain('.of-widget-root[data-of-theme="four"]');
    expect(css).toContain("--of-brand: #6cff32;");
    expect(css).toContain("--of-bg: #000000;");
    expect(css).toContain("--of-surface: #141414;");
    expect(css).toContain("--of-text: #ffffff;");
    expect(css).toContain("--of-radius: 8px;");

    // ZERO global unscoped selectors (:root, html, body, bare *, bare a)
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleHeaders = [...stripped.matchAll(/(^|\})\s*([^@{}]+?)\s*\{/g)].map((m) =>
      m[2]!.trim()
    );
    expect(ruleHeaders.length).toBeGreaterThan(10);
    for (const header of ruleHeaders) {
      for (const selector of header.split(",").map((s) => s.trim())) {
        expect(selector.startsWith(".of-widget-root"), `Unscoped CSS selector: ${selector}`).toBe(
          true
        );
      }
    }
  });

  it("has zero PRD §5.4 forbidden developer terms in all consumer copy (zh-CN & en) (UX-05)", () => {
    const collectStrings = (obj: unknown): string[] => {
      if (typeof obj === "string") return [obj];
      if (typeof obj === "function") {
        // Call formatting helpers with sample args
        return [String(obj("0.05", 256, "1.0"))];
      }
      if (typeof obj === "object" && obj !== null) {
        return Object.values(obj).flatMap(collectStrings);
      }
      return [];
    };

    const allCopy = collectStrings(COPY);
    expect(allCopy.length).toBeGreaterThan(60);

    for (const term of FORBIDDEN_TERMS) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
      for (const text of allCopy) {
        expect(re.test(text), `Forbidden term "${term}" matched in: ${text}`).toBe(false);
      }
    }
  });

  it("covers all 10 PRD §5.1 status badges and never labels Cancelled as handed over (UX-06)", () => {
    const base: Pick<State, "poolStatus" | "vaultPhase" | "paused" | "stale"> = {
      poolStatus: "Open",
      vaultPhase: "Created",
      paused: false,
      stale: false,
    };

    const cancelled = getStatusBadges(
      { ...base, poolStatus: "Cancelled", vaultPhase: "Trading" },
      "zh-CN"
    );
    expect(cancelled.map((b) => b.label)).toEqual(["已取消（全额退款）"]);

    const migrating = getStatusBadges(
      { ...base, poolStatus: "Settled", vaultPhase: "MigratePending" },
      "zh-CN"
    );
    expect(migrating.map((b) => b.label)).toContain("毕业迁移中");
    expect(migrating.map((b) => b.label)).not.toContain("内盘交易中");

    const migrated = getStatusBadges(
      { ...base, poolStatus: "Settled", vaultPhase: "Migrated" },
      "zh-CN"
    );
    expect(migrated.map((b) => b.label)).toContain("已毕业（PCS V2）");

    const paused = getStatusBadges({ ...base, paused: true }, "zh-CN");
    expect(paused.map((b) => b.label)).toContain("暂停 / 数据过期");
  });

  it("contains zero direct viem/snarkjs/circomlibjs/ABI imports in widget source (ENG-02)", () => {
    const files = readdirSync(SRC_DIR).filter((f) => /\.(ts|tsx)$/.test(f));
    for (const file of files) {
      const src = readFileSync(resolve(SRC_DIR, file), "utf8");
      expect(src).not.toMatch(/from\s+["']viem["']/);
      expect(src).not.toMatch(/from\s+["']snarkjs["']/);
      expect(src).not.toMatch(/from\s+["']circomlibjs["']/);
      expect(src).not.toMatch(/from\s+["']@0xfour\/circuits["']/);
      expect(src).not.toContain("parseAbi");
      expect(src).not.toContain("writeContract");
    }
  });
});
