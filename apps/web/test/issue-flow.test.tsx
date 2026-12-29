import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Activity, History } from "../src/lib/history.ts";

const mockState = vi.hoisted(() => ({
  activities: [] as Activity[],
  history: { rows: [] as Activity[], tokens: [], saved: false } as History,
}));

vi.mock("../src/components/TradingAccount.js", () => ({
  stateLabel: {
    unverified: "请核对链上记录",
    pending: "确认中",
    confirmed: "已确认",
    failed: "已回退",
  },
  actionLabel: { transfer: "转出", create: "发行", buy: "买入", sell: "卖出", approve: "授权" },
  useTradingAccount: () => ({
    session: {
      account: "0x1111111111111111111111111111111111111111",
      kind: "embedded",
      provider: { request: vi.fn() },
    },
    member: true,
    signing: false,
    activities: mockState.activities,
    history: mockState.history,
    sign: vi.fn(),
    withWallet: vi.fn(),
    choose: vi.fn(),
    setMember: vi.fn(),
    message: "",
    editHistory: vi.fn(),
  }),
}));

import { IssueStudio } from "../src/components/IssueStudio.tsx";
import { firstDraftError, type Draft } from "../src/lib/issue.ts";
import { defaultTax } from "../src/lib/launchSettings.ts";

const pendingCreate: Activity = {
  hash: ("0x" + "b".repeat(64)) as `0x${string}`,
  action: "create",
  requestId: "103497799",
  status: "pending",
  token: "",
  time: 1798500000000,
};

describe("IssueStudio pending and recovery flows", () => {
  it("automatically recovers a pending creation after reload, locks the form, and links to local history", () => {
    mockState.activities = [pendingCreate];
    mockState.history = { rows: [pendingCreate], tokens: [], saved: false };
    const html = renderToStaticMarkup(<IssueStudio active />);
    expect(html).toContain("确认中");
    expect(html).toContain("发行交易已广播");
    expect(html).toContain("记录仅在当前标签页");
    expect(html).toContain("https://bscscan.com/tx/" + pendingCreate.hash);
    expect(html).toContain("在我的资产开启本机记录");
    expect(html).toMatch(/<fieldset[^>]*disabled=""/);
    expect(html).not.toContain("签名并预览费用");
  });

  it("hides the local history prompt when persistence is already enabled", () => {
    mockState.activities = [pendingCreate];
    mockState.history = { rows: [pendingCreate], tokens: [], saved: true };
    const html = renderToStaticMarkup(<IssueStudio active />);
    expect(html).toContain("确认中");
    expect(html).not.toContain("在我的资产开启本机记录");
  });

  it("keeps unverified OpenFour launches visible after reload until the wallet owner checks", () => {
    const missing: Activity = { ...pendingCreate, source: "OpenFour", status: "unverified" };
    mockState.activities = [missing];
    mockState.history = { rows: [missing], tokens: [], saved: true };
    const html = renderToStaticMarkup(<IssueStudio active />);
    expect(html).toContain("未匹配到发行事件");
    expect(html).toContain("我已核对，返回编辑");
    expect(html).toContain("BNB · OpenFour");
    expect(html).not.toContain("签名并预览费用");
  });

  it("leaves the form unlocked when only prior confirmed creations exist on a fresh visit", () => {
    const prior: Activity = {
      ...pendingCreate,
      status: "confirmed",
      token: "0x7336fd8e38f251ef829cBCb52691B8e405D14444",
    };
    mockState.activities = [prior];
    mockState.history = { rows: [prior], tokens: [], saved: true };
    const html = renderToStaticMarkup(<IssueStudio active />);
    expect(html).toContain("上次已确认发行");
    expect(html).toContain("#/bsc/" + prior.token);
    expect(html).toContain("阶段 1/2");
    expect(html).not.toContain("再发一枚");
    expect(html).not.toMatch(/<fieldset[^>]*disabled=""/);
  });

  it("identifies the first invalid issuance field in form order for scroll-to-error", () => {
    const okLogo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const base: Draft = {
      label: "Meme",
      tax: null,
      feePlan: false,
      webUrl: "",
      twitterUrl: "",
      telegramUrl: "",
      deboxUrl: "",
      name: "Cat",
      symbol: "CAT",
      desc: "hello",
      preSale: "0",
      logo: okLogo,
    };
    expect(firstDraftError(base)).toBeNull();
    expect(firstDraftError({ ...base, logo: "" })?.fieldId).toBe("issue-logo");
    expect(firstDraftError({ ...base, name: " Cat" })?.fieldId).toBe("issue-name");
    expect(firstDraftError({ ...base, symbol: "" })?.fieldId).toBe("issue-symbol");
    expect(firstDraftError({ ...base, desc: "" })?.fieldId).toBe("issue-desc");
    expect(firstDraftError({ ...base, twitterUrl: "https://example.com" })?.fieldId).toBe("issue-twitterUrl");
    expect(firstDraftError({ ...base, preSale: "abc" })?.fieldId).toBe("issue-preSale");
    expect(
      firstDraftError({
        ...base,
        tax: {
          ...defaultTax,
          recipientRate: 50,
          divideRate: 50,
          burnRate: 0,
          liquidityRate: 0,
          giggleCharityRate: 0,
          recipientAddress: "",
        },
      })?.fieldId,
    ).toBe("tax-wallet");
    expect(
      firstDraftError({
        ...base,
        tax: { ...defaultTax, feeRate: 11 },
      })?.fieldId,
    ).toBe("issue-tax");
  });
});
