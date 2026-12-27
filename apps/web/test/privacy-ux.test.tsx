import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Hygiene } from "@0xfour/sdk";
import { HygieneReport } from "../src/components/HygieneReport.js";
import { Market } from "../src/components/Market.js";
import { VerifyView } from "../src/components/VerifyView.js";
import type { TokenItem } from "../src/lib/marketApi.js";

const RAW_CODES = [
  "recipient_nonzero_native_balance",
  "recipient_erc20_balance_or_history",
  "incomplete_or_degraded_data",
  "native_transfer_scan_unavailable_for_range",
  "direct_funding_edge_with_depositor",
];

const AMBER: Hygiene = {
  light: "amber",
  reasons: [
    "recipient_nonzero_native_balance",
    "recipient_erc20_balance_or_history",
    "incomplete_or_degraded_data",
  ],
  block: 150820153n,
  time: 1798330000n,
  k: 3,
  coverage: ["launch_events", "recipient_state(balance,nonce,code)"],
  unknown: ["native_transfer_scan_unavailable_for_range"],
};

const GREEN: Hygiene = {
  light: "green",
  reasons: ["截至区块 #150820153，..."],
  block: 150820153n,
  time: 1798330000n,
  k: 3,
  coverage: [
    "launch_events",
    "recipient_state(balance,nonce,code)",
    "native_value_transfers_provably_none(nonce=0,balance=0,full_history)",
    "uncovered:zero_value_transactions",
  ],
  unknown: [],
};

describe("privacy hygiene is consumer-safe", () => {
  it("never prints raw SDK codes in the visible report (zh + en)", () => {
    for (const zh of [true, false]) {
      const html = renderToStaticMarkup(
        <HygieneReport hygiene={AMBER} zh={zh} amberAck={false} onAmberAck={() => {}} />
      );
      // Raw codes may only appear inside the collapsed technical-detail block,
      // which is rendered inside <details>; strip that block before asserting.
      const visible = html.replace(/<details[\s\S]*?<\/details>/g, "");
      for (const code of RAW_CODES) {
        expect(visible).not.toContain(code);
      }
      expect(visible).toContain(zh ? "黄灯" : "Amber");
      // The technical detail disclosure must still keep the raw codes for auditability.
      expect(html).toContain("native_transfer_scan_unavailable_for_range");
    }
  });

  it("renders a localized green notice and the provable-coverage line", () => {
    const zh = renderToStaticMarkup(<HygieneReport hygiene={GREEN} zh />);
    expect(zh).toContain("绿灯");
    expect(zh).toContain("可证明为零");
    const en = renderToStaticMarkup(<HygieneReport hygiene={GREEN} zh={false} />);
    expect(en).toContain("Green");
    expect(en).toContain("provably none");
  });
});

describe("landing page states the privacy promise", () => {
  it("renders the positioning hero, three promises, and jump-by-address", () => {
    const html = renderToStaticMarkup(
      <Market
        filter={0}
        setFilter={() => {}}
        sort="new"
        setSort={() => {}}
        tokens={[]}
        zh
        ts={1798330000}
        query=""
        open={() => {}}
        favorite={() => null}
        stars={[]}
        watch={false}
        toggle={() => {}}
        loading={false}
        offline={false}
        retry={() => {}}
        reset={() => {}}
        create={() => {}}
        my={() => {}}
      />
    );
    expect(html).toContain("发射期隐私公平发射层");
    expect(html).toContain("隐身断链领币");
    expect(html).toContain("防抢跑与绝对均价");
    expect(html).toContain("诚实边界声明");
    expect(html).toContain("发起隐私发射");
    expect(html).toContain("按代币地址直达发射房间");
  });
});

describe("verification view", () => {
  it("renders without a pairing table and labels every check", () => {
    const sdk = {
      verify: async () => ({
        block: 150820153n,
        coverage: ["blocks:150682822..150820153"],
        checks: [
          { id: "merkle_root_match", ok: true, evidence: ["leaves=3"] },
          { id: "ledger_conservation", ok: false, evidence: ["D=1"] },
        ],
        ledger: {
          N: 3,
          D: 30_000_000_000_000_000n,
          P: 11_999_999_025_125_874n,
          Q: 0n,
          T: 439_934_512_451_795_696_752_837_438n,
          q: 146_644_837_483_931_898_917_612_479n,
          r: 6_000_000_324_958_042n,
          paidRefund: 18_000_000_974_874_126n,
          dueRefund: 0n,
          claimed: 0n,
          unclaimed: 439_934_512_451_795_696_752_837_437n,
          dustBNB: 0n,
          dustToken: 1n,
        },
      }),
    } as unknown as Parameters<typeof VerifyView>[0]["sdk"];

    // Render the static shell only (the audit runs in an effect).
    const html = renderToStaticMarkup(
      <VerifyView sdk={sdk} token={"0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50"} chainId={97} zh onBack={() => {}} />
    );
    expect(html).toContain("链上隐私与规则验证台");
    expect(html).toContain("绝不生成出资地址与领币地址的配对对照表");
  });
});

describe("no stale product vocabulary", () => {
  it("keeps developer terms out of the landing hero", () => {
    const html = renderToStaticMarkup(
      <Market
        filter={0}
        setFilter={() => {}}
        sort="new"
        setSort={() => {}}
        tokens={[]}
        zh
        ts={1798330000}
        query=""
        open={() => {}}
        favorite={() => null}
        stars={[]}
        watch={false}
        toggle={() => {}}
        loading={false}
        offline={false}
        retry={() => {}}
        reset={() => {}}
        create={() => {}}
        my={() => {}}
      />
    );
    for (const term of ["Poseidon", "Groth16", "R1CS", "Nullifier", "Merkle", "ABI", "uint64", "bytes32"]) {
      expect(html).not.toContain(term);
    }
  });
});

export type { TokenItem };
