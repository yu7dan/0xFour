import { describe, expect, it } from "vitest";
import { parseEther, parseGwei, type Address } from "viem";
import { manager } from "../src/lib/bsc.ts";
import { pool as hinkalPool } from "../src/lib/hinkal.ts";
import {
  assessWalletHygiene,
  checkTaxRecipientPrivacy,
  checkTransferLinkage,
  externalAccounts,
  publicDestination,
} from "../src/lib/privacyGuard.ts";
import type { Activity } from "../src/lib/history.ts";

const wallet1 = "0x1111111111111111111111111111111111111111" as Address;
const wallet2 = "0x2222222222222222222222222222222222222222" as Address;
const external = "0x3333333333333333333333333333333333333333" as Address;
const stranger = "0x4444444444444444444444444444444444444444" as Address;

const siblings = [
  { address: wallet1, alias: "钱包 1", index: 0 },
  { address: wallet2, alias: "主仓钱包", index: 1 },
];

describe("privacyGuard linkage and hygiene analyzer", () => {
  it("flags self-transfers, sibling embedded wallets, external login wallets and protocol contracts", () => {
    expect(checkTransferLinkage({ sender: wallet1, recipientInput: "not-an-address" })).toBeNull();
    expect(
      checkTransferLinkage({
        sender: wallet1,
        recipientInput: stranger,
        siblingWallets: siblings,
        externalWallets: [external],
      }),
    ).toBeNull();

    expect(
      checkTransferLinkage({
        sender: wallet1,
        recipientInput: wallet1.toLowerCase(),
        siblingWallets: siblings,
      }),
    ).toMatchObject({ code: "self_transfer", severity: "info", suggestPrivateSend: false });

    expect(
      checkTransferLinkage({
        sender: wallet1,
        recipientInput: wallet2,
        siblingWallets: siblings,
      }),
    ).toMatchObject({
      code: "sibling_wallet_link",
      severity: "critical",
      suggestPrivateSend: true,
      matchedAlias: "主仓钱包",
    });

    expect(
      checkTransferLinkage({
        sender: wallet1,
        recipientInput: external,
        siblingWallets: siblings,
        externalWallets: [external],
      }),
    ).toMatchObject({
      code: "external_wallet_link",
      severity: "high",
      suggestPrivateSend: true,
    });

    for (const contract of [manager, hinkalPool]) {
      expect(
        checkTransferLinkage({ sender: wallet1, recipientInput: contract, siblingWallets: siblings }),
      ).toMatchObject({ code: "protocol_contract", severity: "critical", suggestPrivateSend: false });
    }
  });
  it("rechecks hidden wallets and every authorized address for public transfers and royalties", () => {
    const hidden = [{ ...siblings[1]!, hidden: true }];
    const connected = externalAccounts([stranger, external]);
    for (const route of ["tax", stranger, "0x0000000000000000000000000000000000000000"] as const) {
      expect(publicDestination(wallet1, route, manager, hidden).blocked).toBe(true);
      const linked = publicDestination(wallet1, route, wallet2, hidden, connected);
      expect(linked.requiresConsent).toBe(true);
      expect(JSON.stringify(linked)).not.toContain("主仓钱包");
      const current = publicDestination(wallet1, route, external, hidden, connected);
      expect(current.requiresConsent).toBe(true);
      expect(current.key).not.toBe(linked.key);
      expect(publicDestination(wallet1, route, external, hidden, externalAccounts([stranger])).key).not.toBe(current.key);
      const failed = externalAccounts(null, connected);
      expect(failed.available).toBe(false);
      expect(publicDestination(wallet1, route, external, hidden, failed).requiresConsent).toBe(true);
    }
  });

  it("warns when a TaxToken9 public recipient exposes the current or sibling wallet", () => {
    expect(
      checkTaxRecipientPrivacy({
        recipientInput: wallet1,
        currentWallet: wallet1,
        siblingWallets: siblings,
      }),
    ).toMatchObject({ severity: "info" });

    expect(
      checkTaxRecipientPrivacy({
        recipientInput: wallet2,
        currentWallet: wallet1,
        siblingWallets: siblings,
      }),
    ).toMatchObject({ severity: "high" });

    expect(
      checkTaxRecipientPrivacy({
        recipientInput: stranger,
        currentWallet: wallet1,
        siblingWallets: siblings,
      }),
    ).toBeNull();
  });

  it("evaluates gas reserve tiers, unverified receipts, storage exposure and sibling count", () => {
    const empty = assessWalletHygiene({
      balanceWei: 0n,
      gasPriceWei: parseGwei("0.1"),
      activities: [],
      historySaved: false,
      privateOrderCount: 0,
      hasIssueDraft: false,
      siblingCount: 1,
    });
    expect(empty.gasStatus).toBe("empty");
    expect(empty.checks.some((c) => c.id === "gas" && c.status === "risk")).toBe(true);

    const sampleUnverified: Activity = {
      hash: ("0x" + "a".repeat(64)) as `0x${string}`,
      action: "create",
      token: "",
      status: "unverified",
      time: Date.now(),
    };
    const healthy = assessWalletHygiene({
      balanceWei: parseEther("0.01"),
      gasPriceWei: parseGwei("0.1"),
      activities: [sampleUnverified],
      historySaved: true,
      privateOrderCount: 2,
      hasIssueDraft: true,
      siblingCount: 2,
    });
    expect(healthy.gasStatus).toBe("ready");
    expect(healthy.gasGwei).toBe("0.10");
    expect(healthy.unverifiedCount).toBe(1);
    expect(healthy.localFootprint).toEqual({
      historyMode: "device",
      activityCount: 1,
      privateOrderCount: 2,
      hasIssueDraft: true,
    });
    expect(healthy.checks.some((c) => c.id === "unverified" && c.status === "risk")).toBe(true);
    expect(healthy.checks.some((c) => c.id === "storage" && c.status === "warn")).toBe(true);
    expect(healthy.checks.some((c) => c.id === "siblings")).toBe(true);
  });
});
