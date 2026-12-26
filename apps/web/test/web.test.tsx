import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Market } from "../src/components/Market.js";
import { LaunchStudio, validatePublishedMetadataUri } from "../src/components/LaunchStudio.js";
import { TokenRoom } from "../src/components/TokenRoom.js";
import type { TokenDetailResponse, TokenItem } from "../src/lib/marketApi.js";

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

  it("renders TokenRoom with live V3 ledger, anonymity set k, and zero pairing table", () => {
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
        zh={false}
        theme="light"
        ts={1798251000}
        chainId={97}
        onBack={() => {}}
        onRefresh={() => {}}
        favorite={null}
      />
    );
    expect(html).toContain("$ZFP1");
    expect(html).toContain("k = 3");
    expect(html).toContain("OpenFour");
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
