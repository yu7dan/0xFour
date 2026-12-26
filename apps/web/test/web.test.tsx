import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { SDK } from "@0xfour/sdk";
import { App } from "../src/App.js";
import { MAIN_COPY } from "../src/copy.js";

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
      throw new Error("noop");
    },
    watch: () => () => {},
    create: async () => {
      throw new Error("noop");
    },
    prepare: async () => {
      throw new Error("noop");
    },
    confirmBackup: () => {},
    join: async () => {
      throw new Error("noop");
    },
    tickets: async () => [],
    recover: async () => {
      throw new Error("noop");
    },
    isSpent: async () => false,
    release: () => {},
    hygiene: async () => {
      throw new Error("noop");
    },
    prove: async () => {
      throw new Error("noop");
    },
    submit: async () => {
      throw new Error("noop");
    },
    act: async () => {
      throw new Error("noop");
    },
    verify: async () => ({ block: 0n, coverage: [], checks: [] }),
  };
}

describe("@0xfour/web (ENG-02 / UX-05 / 4+1 routes)", () => {
  it("has zero PRD §5.4 forbidden developer terms across all 4 main routes copy (zh-CN & en)", () => {
    const allMainStrings = [
      ...Object.values(MAIN_COPY["zh-CN"]),
      ...Object.values(MAIN_COPY.en),
    ];
    for (const term of FORBIDDEN_TERMS) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
      for (const str of allMainStrings) {
        expect(re.test(str), `Forbidden term "${term}" found in MAIN_COPY: ${str}`).toBe(false);
      }
    }
  });

  it("renders all 5 routes cleanly with zero forbidden terms on the 4 main consumer routes", () => {
    const sdk = makeNoopSdk();
    const routes = [
      "/",
      "/create",
      "/launch/0x0000000000000000000000000000000000002001",
      "/my",
      "/verify/0x0000000000000000000000000000000000002001",
    ];

    for (const route of routes) {
      const html = renderToStaticMarkup(
        React.createElement(
          MemoryRouter,
          { initialEntries: [route] },
          React.createElement(App, { injectedSdk: sdk })
        )
      );
      expect(html.length).toBeGreaterThan(200);

      if (!route.startsWith("/verify")) {
        for (const term of FORBIDDEN_TERMS) {
          const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
          expect(re.test(html), `Forbidden term "${term}" rendered on route ${route}`).toBe(false);
        }
      }
    }
  });

  it("ENG-02: contains zero direct writeContract, hand-written ABI, snarkjs, or circomlibjs imports", () => {
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
      }
      return out;
    };

    for (const file of walk(SRC_DIR)) {
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toContain("writeContract");
      expect(src, file).not.toContain("parseAbi");
      expect(src, file).not.toMatch(/from\s+["']snarkjs["']/);
      expect(src, file).not.toMatch(/from\s+["']circomlibjs["']/);
      expect(src, file).not.toMatch(/from\s+["']@0xfour\/circuits["']/);
    }
  });
});
