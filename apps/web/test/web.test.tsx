import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Market } from "../src/components/Market.js";
import { LaunchStudio, validatePublishedMetadataUri } from "../src/components/LaunchStudio.js";
import { TokenRoom } from "../src/components/TokenRoom.js";
import { ClaimPanel, nextRelayFallbackState } from "../src/components/ClaimPanel.js";
import { PortfolioView } from "../src/components/PortfolioView.js";
import { TradePanel } from "../src/components/TradePanel.js";
import { decryptVoucherFile, encryptVoucherFile } from "../src/lib/voucherCrypto.js";
import { mapRelayHttpError } from "../src/sdk-context.js";
import type { TokenDetailResponse, TokenItem } from "../src/lib/marketApi.js";
import type { SDK } from "@0xfour/sdk";
import type { TradingClient } from "@0xfour/sdk/trading";

const MOCK_SDK = {
  tickets: async () => [],
  release: () => {},
} as unknown as SDK;

const MOCK_TRADING = {
  resolveVenue: async () => ({ venue: "openfour" }),
  getBalances: async () => ({ nativeWei: 0n, tokenWei: 0n, allowanceOpenFourWei: 0n, allowancePcsV2Wei: 0n }),
  quote: async () => {
    throw new Error("mock");
  },
  execute: async () => {
    throw new Error("mock");
  },
} as unknown as TradingClient;

const SAMPLE_TOKEN: TokenItem = {
  address: "0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50",
  name: "ZeroXFour Alpha",
  symbol: "ZFP1",
  creator: "0xbE4a9c3477003aB53692db48f832d6938131Ef1A",
  presetId: "9004001",
  quoteAsset: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd",
  quoteSymbol: "BNB",
  isNativeBnb: true,
  maxSupply: "1000000000",
  saleAmount: "800000000",
  raiseAmount: "0.05",
  remainingForSale: "360000000",
  totalRaised: "0.0119",
  initialPrice: "0.0000000625",
  lastPrice: "0.00000009",
  vault: "0x1111111111111111111111111111111111111111",
  customData: "0x2222222222222222222222222222222222222222",
  tokenMetaUri: "https://preview.0xfour.test/api/metadata/aaaaaaaaaaaaaaaaaaaaaaaa.json",
  blockNumber: 150682100,
  launchTimestamp: 1798250000,
  metadata: {
    name: "ZeroXFour Alpha",
    symbol: "ZFP1",
    description: "Live BSC Testnet verified launch",
    image: "https://preview.0xfour.test/uploads/bbbbbbbbbbbbbbbbbbbbbbbb.png",
  },
  vaultPhase: "Trading",
  graduated: false,
  volume24h: 0.015,
  change24h: 12.5,
  priceHistory: [0.0000000625, 0.00000009],
  launch: {
    status: "Settled",
    rawStatus: 2,
    denominationWei: "10000000000000000",
    denominationBnb: "0.01",
    capWei: "12000000000000000",
    capBnb: "0.012",
    participantCount: 3,
    maxParticipants: 256,
    minParticipants: 3,
    startTime: 1798250000,
    endTime: 1798250300,
    deadline: 1798253900,
    totalDepositedWei: "30000000000000000",
    netSpentWei: "12000000000000000",
    tokensAcquiredWei: "439934512451700000000000000",
    tokenPerTicketWei: "146644837483900000000000000",
    refundPerTicketWei: "6000000000000000",
    claimedTokensWei: "0",
    unclaimedTokensWei: "439934512451700000000000000",
    paidRefundsWei: "18000000000000000",
    dueRefundsWei: "0",
    settledBlock: 150682500,
    finalRoot: "123456",
  },
};

describe("@0xfour/web (PR #22: Restored v1 Full Launchpad UI on V3 Protocol)", () => {
  it("renders Market with real token avatar, symbol, name, progress and explicit offline retry state", () => {
    const html = renderToStaticMarkup(
      <Market
        filter={0}
        setFilter={() => {}}
        sort="new"
        setSort={() => {}}
        tokens={[SAMPLE_TOKEN]}
        zh={true}
        ts={1798251000}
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
      />
    );
    expect(html).toContain("ZFP1");
    expect(html).toContain("ZeroXFour Alpha");
    expect(html).toContain(SAMPLE_TOKEN.metadata!.image);

    const openToken: TokenItem = {
      ...SAMPLE_TOKEN,
      address: "0x699349b4003196592412F236d849e4C25038cE40",
      symbol: "ZF22",
      vaultPhase: "Trading", // OpenFour Vault starts in Trading while TradeModule locks external buys
      launch: { ...SAMPLE_TOKEN.launch, status: "Open", rawStatus: 0, participantCount: 0 },
    };
    const openHtml = renderToStaticMarkup(
      <Market
        filter={0}
        setFilter={() => {}}
        sort="new"
        setSort={() => {}}
        tokens={[openToken]}
        zh={true}
        ts={1798250100}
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
      />
    );
    expect(openHtml).toContain("隐私认购中");
    expect(openHtml).not.toContain("交易中 · 可领币");

    const offlineHtml = renderToStaticMarkup(
      <Market
        filter={0}
        setFilter={() => {}}
        sort="new"
        setSort={() => {}}
        tokens={[]}
        zh={false}
        ts={1798251000}
        query=""
        open={() => {}}
        favorite={() => null}
        stars={[]}
        watch={false}
        toggle={() => {}}
        loading={false}
        offline={true}
        retry={() => {}}
        reset={() => {}}
      />
    );
    expect(offlineHtml).toContain("Indexer temporarily unreachable");
    expect(offlineHtml).toContain("Retry");
  });

  it("renders LaunchStudio with local image file upload (no raw icon URL input) and testnet plans", () => {
    const html = renderToStaticMarkup(
      <LaunchStudio
        sdk={{} as never}
        health={{ ok: true, issuerEnabled: true }}
        walletAddr={null}
        onConnect={() => {}}
        onDeployed={async () => {}}
        zh={true}
        notify={() => {}}
      />
    );
    expect(html).toContain('type="file"');
    expect(html).toContain("accept=\"image/png,image/jpeg,image/webp\"");
    expect(html).toContain("拖放或选择 Logo");
    expect(html).toContain("测试网标准档");
    expect(html).toContain("测试网毕业档");
    expect(html).not.toContain("代币图标链接");
  });

  it("renders TokenRoom with live V3 ledger, anonymity set k, stage-driven actions, and zero pairing table", () => {
    const detail: TokenDetailResponse = {
      token: SAMPLE_TOKEN,
      candles: [{ time: 1798250400, open: 0.00000006, high: 0.00000009, low: 0.00000006, close: 0.00000009, volume: 0.012 }],
      trades: [],
      updatedAt: Date.now(),
      indexedBlock: 150682550,
      headBlock: 150682553,
      gaps: [],
    };
    const html = renderToStaticMarkup(
      <TokenRoom
        detail={detail}
        loading={false}
        sdk={MOCK_SDK}
        trading={MOCK_TRADING}
        walletAddr={null}
        onConnect={() => {}}
        notify={() => {}}
        zh={false}
        theme="light"
        ts={1798251000}
        chainId={97}
        onBack={() => {}}
        onRefresh={() => {}}
        favorite={null}
        onVerify={() => {}}
      />
    );
    expect(html).toContain("$ZFP1");
    expect(html).toContain("k = 3");
    expect(html).toContain("Curve Trade");
    expect(html).toContain("0-Gas Claim");
    expect(html).toContain("Refund");
    // The privacy claim is the product's core promise, so it is the default settled tab;
    // the public trading panel must NOT be the first thing a participant sees.
    expect(html).not.toContain("OpenFour Bonding Curve");
    expect(html).toContain("Claim Voucher");
    // The verify entry point must be present in the privacy audit panel.
    expect(html).toContain("Verify these rules on-chain");

    // Open stage shows Join CTA (no Claim and no TradePanel)
    const openDetail: TokenDetailResponse = {
      ...detail,
      token: {
        ...SAMPLE_TOKEN,
        launch: { ...SAMPLE_TOKEN.launch, status: "Open", rawStatus: 1, endTime: 1798259999 },
      },
    };
    const openHtml = renderToStaticMarkup(
      <TokenRoom
        detail={openDetail}
        loading={false}
        sdk={MOCK_SDK}
        trading={MOCK_TRADING}
        walletAddr={"0x7ECD00000000000000000000000000000000Cb2B"}
        onConnect={() => {}}
        notify={() => {}}
        zh={true}
        theme="light"
        ts={1798251000}
        chainId={97}
        onBack={() => {}}
        onRefresh={() => {}}
        favorite={null}
      />
    );
    expect(openHtml).toContain("参与隐私认购 (0.01 BNB)");
    expect(openHtml).not.toContain("一键 0 Gas 免手续费隐私领币");
    expect(openHtml).not.toContain("OpenFour 内盘联合曲线");

    // AwaitingSettlement shows Auto-Keeper status + manual fallback
    const awaitingDetail: TokenDetailResponse = {
      ...detail,
      token: {
        ...SAMPLE_TOKEN,
        launch: { ...SAMPLE_TOKEN.launch, status: "AwaitingSettlement", rawStatus: 1, endTime: 1798250000, deadline: 1798259999 },
      },
    };
    const awaitingHtml = renderToStaticMarkup(
      <TokenRoom
        detail={awaitingDetail}
        loading={false}
        sdk={MOCK_SDK}
        trading={MOCK_TRADING}
        walletAddr={null}
        onConnect={() => {}}
        notify={() => {}}
        zh={true}
        theme="light"
        ts={1798251000}
        chainId={97}
        onBack={() => {}}
        onRefresh={() => {}}
        favorite={null}
      />
    );
    expect(awaitingHtml).toContain("自动清算中");
    expect(awaitingHtml).toContain("手动兜底：立即触发结算");

    // AwaitingSettlement with N=0 and endTime <= chainNow < deadline uses finalize() cancellation copy
    const underQuorumDetail: TokenDetailResponse = {
      ...detail,
      headTimestamp: 1798251000,
      token: {
        ...SAMPLE_TOKEN,
        launch: { ...SAMPLE_TOKEN.launch, status: "AwaitingSettlement", rawStatus: 0, participantCount: 0, endTime: 1798250000, deadline: 1798259999 },
      },
    };
    const underQuorumHtml = renderToStaticMarkup(
      <TokenRoom
        detail={underQuorumDetail}
        loading={false}
        sdk={MOCK_SDK}
        trading={MOCK_TRADING}
        walletAddr={null}
        onConnect={() => {}}
        notify={() => {}}
        zh={true}
        theme="light"
        ts={1798251000}
        chainId={97}
        onBack={() => {}}
        onRefresh={() => {}}
        favorite={null}
      />
    );
    expect(underQuorumHtml).toContain("手动兜底：立即结束并解锁退款");

    // Past deadline (chainNow >= deadline) uses cancelExpired() copy
    const expiredDetail: TokenDetailResponse = {
      ...detail,
      headTimestamp: 1798260000,
      token: {
        ...SAMPLE_TOKEN,
        launch: { ...SAMPLE_TOKEN.launch, status: "AwaitingSettlement", rawStatus: 1, participantCount: 3, endTime: 1798250000, deadline: 1798259999 },
      },
    };
    const expiredHtml = renderToStaticMarkup(
      <TokenRoom
        detail={expiredDetail}
        loading={false}
        sdk={MOCK_SDK}
        trading={MOCK_TRADING}
        walletAddr={null}
        onConnect={() => {}}
        notify={() => {}}
        zh={true}
        theme="light"
        ts={1798251000}
        chainId={97}
        onBack={() => {}}
        onRefresh={() => {}}
        favorite={null}
      />
    );
    expect(expiredHtml).toContain("手动兜底：过期取消并解锁退款");

    // Cancelled stage shows pure 100% refund card
    const cancelledDetail: TokenDetailResponse = {
      ...detail,
      token: {
        ...SAMPLE_TOKEN,
        launch: { ...SAMPLE_TOKEN.launch, status: "Cancelled", rawStatus: 3 },
      },
    };
    const cancelledHtml = renderToStaticMarkup(
      <TokenRoom
        detail={cancelledDetail}
        loading={false}
        sdk={MOCK_SDK}
        trading={MOCK_TRADING}
        walletAddr={null}
        onConnect={() => {}}
        notify={() => {}}
        zh={true}
        theme="light"
        ts={1798251000}
        chainId={97}
        onBack={() => {}}
        onRefresh={() => {}}
        favorite={null}
      />
    );
    expect(cancelledHtml).toContain("发射已取消 · 原路全额退款");
    expect(cancelledHtml).not.toContain("一键 0 Gas 免手续费隐私领币");
    expect(cancelledHtml).not.toContain("OpenFour 内盘联合曲线");
  });

  it("renders TradePanel for OpenFour curve, graduated PancakeSwap V2, and disabled MigratePending state", () => {
    const curveHtml = renderToStaticMarkup(
      <TradePanel
        trading={MOCK_TRADING}
        token={SAMPLE_TOKEN.address}
        symbol="ZFP1"
        vaultPhase="Trading"
        graduated={false}
        chainId={97}
        walletAddr={null}
        onConnect={() => {}}
        onTraded={() => {}}
        notify={() => {}}
        zh={true}
      />
    );
    expect(curveHtml).toContain("OpenFour 内盘联合曲线");
    expect(curveHtml).toContain("买入 $ZFP1");
    expect(curveHtml).toContain("卖出 $ZFP1");

    const pcsHtml = renderToStaticMarkup(
      <TradePanel
        trading={MOCK_TRADING}
        token={SAMPLE_TOKEN.address}
        symbol="ZFP1"
        vaultPhase="Migrated"
        graduated={true}
        chainId={97}
        walletAddr={null}
        onConnect={() => {}}
        onTraded={() => {}}
        notify={() => {}}
        zh={true}
      />
    );
    expect(pcsHtml).toContain("PancakeSwap V2 流动性池");

    const migratingHtml = renderToStaticMarkup(
      <TradePanel
        trading={MOCK_TRADING}
        token={SAMPLE_TOKEN.address}
        symbol="ZFP1"
        vaultPhase="MigratePending"
        graduated={false}
        chainId={97}
        walletAddr={null}
        onConnect={() => {}}
        onTraded={() => {}}
        notify={() => {}}
        zh={true}
      />
    );
    expect(migratingHtml).toContain("流动性迁移/过渡阶段暂不可交易");
    expect(migratingHtml).not.toContain("确认买入");
  });

  it("encrypts and decrypts .0xfour.json voucher files via PBKDF2-SHA256 + AES-256-GCM and enforces size/KDF bounds", async () => {
    const voucher = "0x4-v1-testnet-sample-voucher-payload-0123456789abcdef";
    const encrypted = await encryptVoucherFile(voucher, "StrongPass!2026", "ZFP1");
    expect(encrypted).not.toContain(voucher);
    expect(encrypted).toContain('"format": "0xfour-voucher-v1"');

    const decrypted = await decryptVoucherFile(encrypted, "StrongPass!2026");
    expect(decrypted).toBe(voucher);

    await expect(decryptVoucherFile(encrypted, "WrongPass!2026")).rejects.toThrow();
    await expect(encryptVoucherFile(voucher, "123")).rejects.toThrow("passphrase_too_short");

    // Reject oversized file (> 16 KB) & out-of-range KDF iterations (DoS / downgrade protection)
    await expect(decryptVoucherFile(" ".repeat(20_000), "StrongPass!2026")).rejects.toThrow("voucher_file_too_large");
    const parsed = JSON.parse(encrypted) as Record<string, unknown>;
    await expect(
      decryptVoucherFile(JSON.stringify({ ...parsed, iterations: 1000 }), "StrongPass!2026")
    ).rejects.toThrow("invalid_kdf_iterations");
    await expect(
      decryptVoucherFile(JSON.stringify({ ...parsed, iterations: 5_000_000 }), "StrongPass!2026")
    ).rejects.toThrow("invalid_kdf_iterations");
  });

  it("renders walletless ClaimPanel and PortfolioView with in-place 0-gas claim", () => {
    const claimHtml = renderToStaticMarkup(
      <ClaimPanel
        sdk={MOCK_SDK}
        token={SAMPLE_TOKEN.address}
        symbol={SAMPLE_TOKEN.symbol}
        chainId={97}
        zh={true}
        notify={() => {}}
      />
    );
    expect(claimHtml).toContain("0x4-v1-...");
    expect(claimHtml).toContain("导入加密文件");
    expect(claimHtml).toContain("隐私体检");
    expect(claimHtml).toContain("一键 0 Gas 免手续费隐私领币");

    const portfolioHtml = renderToStaticMarkup(
      <PortfolioView
        sdk={MOCK_SDK}
        tokens={[SAMPLE_TOKEN]}
        walletAddr={null}
        walletChainId={97}
        chainId={97}
        onConnect={() => {}}
        onOpenToken={() => {}}
        onRefresh={() => {}}
        notify={() => {}}
        zh={true}
      />
    );
    expect(portfolioHtml).toContain("我的认购与隐私领币");
    expect(portfolioHtml).toContain("原地 0 Gas 隐私领币");
    expect(portfolioHtml).toContain("ZFP1");
  });

  it("maps Relayer HTTP business rejections to explicit SDK error codes (never misclassifying 409/400 as relayUnavailable)", () => {
    expect(mapRelayHttpError(409, "already_spent").code).toBe("alreadySpent");
    expect(mapRelayHttpError(409, "nullifier_recipient_conflict").code).toBe("alreadySpent");
    expect(mapRelayHttpError(400, "invalidProof").code).toBe("proof");
    expect(mapRelayHttpError(400, "notReady").code).toBe("notReady");
    expect(mapRelayHttpError(400, "unsafe_recipient").code).toBe("unsafeRecipient");
    expect(mapRelayHttpError(400, "wrong_chain").code).toBe("wrongChain");
    expect(mapRelayHttpError(400, "malformed_json").code).toBe("invalidInput");
    expect(mapRelayHttpError(429, "rate_limited_ip").code).toBe("rateLimited");
    expect(mapRelayHttpError(503, "queue_full").code).toBe("relayUnavailable");
  });

  it("clears stale direct-fallback state on every new relay retry (rateLimited -> directAck -> retry alreadySpent must disable fallback)", () => {
    let st = { relayFailed: false, directAck: false };
    // Round 1: transient rateLimited opens fallback, user ticks directAck
    st = nextRelayFallbackState(st, { type: "relay_start" });
    st = nextRelayFallbackState(st, { type: "relay_error", code: "rateLimited" });
    expect(st).toEqual({ relayFailed: true, directAck: false });
    st = nextRelayFallbackState(st, { type: "toggle_direct_ack", value: true });
    expect(st).toEqual({ relayFailed: true, directAck: true });

    // Round 2: user retries relay -> IMMEDIATELY clears fallback & directAck; returning alreadySpent keeps fallback CLOSED
    st = nextRelayFallbackState(st, { type: "relay_start" });
    expect(st).toEqual({ relayFailed: false, directAck: false });
    st = nextRelayFallbackState(st, { type: "relay_error", code: "alreadySpent" });
    expect(st).toEqual({ relayFailed: false, directAck: false });
  });

  it("validates canonical metadata URI across local Vite proxy, public same-origin HTTPS, explicit API_BASE, and rejects foreign/non-canonical URIs", () => {
    const validPath = "/api/metadata/0123456789abcdef01234567.json";

    // Local Vite dev proxy: localhost:3000 -> 127.0.0.1:8787 (reported via /health publicBase)
    expect(
      validatePublishedMetadataUri(`http://127.0.0.1:8787${validPath}`, {
        apiBase: "",
        pageOrigin: "http://localhost:3000",
        healthPublicBase: "http://127.0.0.1:8787",
      })
    ).toBe(validPath);

    // Public HTTPS same-origin: strictly matches pageOrigin even if healthPublicBase differed
    expect(
      validatePublishedMetadataUri(`https://app.0xfour.xyz${validPath}`, {
        apiBase: "",
        pageOrigin: "https://app.0xfour.xyz",
        healthPublicBase: "https://app.0xfour.xyz",
      })
    ).toBe(validPath);

    expect(() =>
      validatePublishedMetadataUri(`https://evil.example${validPath}`, {
        apiBase: "",
        pageOrigin: "https://app.0xfour.xyz",
        healthPublicBase: "https://evil.example",
      })
    ).toThrow();

    // Explicit VITE_API_BASE
    expect(
      validatePublishedMetadataUri(`https://api.0xfour.xyz${validPath}`, {
        apiBase: "https://api.0xfour.xyz",
        pageOrigin: "https://app.0xfour.xyz",
      })
    ).toBe(validPath);

    // Reject extra path segment, query string, or foreign origin
    expect(() =>
      validatePublishedMetadataUri(`http://127.0.0.1:8787/api/metadata/extra/0123456789abcdef01234567.json`, {
        apiBase: "",
        pageOrigin: "http://localhost:3000",
        healthPublicBase: "http://127.0.0.1:8787",
      })
    ).toThrow();
    expect(() =>
      validatePublishedMetadataUri(`https://app.0xfour.xyz${validPath}?x=1`, {
        apiBase: "",
        pageOrigin: "https://app.0xfour.xyz",
      })
    ).toThrow();
  });
});
