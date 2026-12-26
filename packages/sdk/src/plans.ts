import { encodeAbiParameters, type Address, type Hex } from "viem";
import { DENOMINATIONS_WEI } from "@0xfour/circuits/constants";
import type { Plan } from "./types.js";

/**
 * Canonical 0xFour V3 P0 preset plans (strictly aligned with the 5 allowed tiers).
 * Creators pick a planId and capWei; contradictions are prevented by design.
 */
export const DEFAULT_PLANS: readonly Plan[] = [
  {
    planId: "micro-001",
    d: DENOMINATIONS_WEI[0], // 0.01 BNB
    maxParticipants: 256,
    windowSeconds: 300n,
    graceSeconds: 3600n,
    maxPriceWeiPerToken: 1_000_000_000_000_000_000n, // 1 BNB per 1e18 token upper bound
    maxFeeBps: 500,
    raiseAmount: 1_000_000_000_000_000_000n, // 1.0 BNB curve raise target
  },
  {
    planId: "standard-005",
    d: DENOMINATIONS_WEI[1], // 0.05 BNB
    maxParticipants: 256,
    windowSeconds: 600n,
    graceSeconds: 3600n,
    maxPriceWeiPerToken: 1_000_000_000_000_000_000n,
    maxFeeBps: 500,
    raiseAmount: 2_000_000_000_000_000_000n, // 2.0 BNB
  },
  {
    planId: "community-010",
    d: DENOMINATIONS_WEI[2], // 0.10 BNB
    maxParticipants: 512,
    windowSeconds: 900n,
    graceSeconds: 3600n,
    maxPriceWeiPerToken: 1_000_000_000_000_000_000n,
    maxFeeBps: 500,
    raiseAmount: 5_000_000_000_000_000_000n, // 5.0 BNB
  },
  {
    planId: "pro-050",
    d: DENOMINATIONS_WEI[3], // 0.50 BNB
    maxParticipants: 1024,
    windowSeconds: 1800n,
    graceSeconds: 7200n,
    maxPriceWeiPerToken: 2_000_000_000_000_000_000n,
    maxFeeBps: 500,
    raiseAmount: 18_000_000_000_000_000_000n, // 18.0 BNB
  },
  {
    planId: "whale-100",
    d: DENOMINATIONS_WEI[4], // 1.00 BNB
    maxParticipants: 4096,
    windowSeconds: 3600n,
    graceSeconds: 7200n,
    maxPriceWeiPerToken: 5_000_000_000_000_000_000n,
    maxFeeBps: 500,
    raiseAmount: 24_000_000_000_000_000_000n, // 24.0 BNB
  },
] as const;

/**
 * BSC Testnet verifiable launch plans sized for 3-ticket live end-to-end demonstrations:
 * - `testnet-partial-001`: 0.01 BNB/ticket, raiseAmount 0.05 BNB (3-ticket partial fill -> OpenFour trading)
 * - `testnet-grad-001`: 0.01 BNB/ticket, raiseAmount 0.015 BNB (3-ticket cap 0.03 BNB -> auto PCS V2 graduation)
 */
export const TESTNET_PLANS: readonly Plan[] = [
  {
    planId: "testnet-partial-001",
    d: DENOMINATIONS_WEI[0], // 0.01 BNB
    maxParticipants: 256,
    windowSeconds: 180n,
    graceSeconds: 3600n,
    maxPriceWeiPerToken: 1_000_000_000_000_000_000n,
    maxFeeBps: 500,
    raiseAmount: 50_000_000_000_000_000n, // 0.05 BNB
  },
  {
    planId: "testnet-grad-001",
    d: DENOMINATIONS_WEI[0], // 0.01 BNB
    maxParticipants: 256,
    windowSeconds: 180n,
    graceSeconds: 3600n,
    maxPriceWeiPerToken: 1_000_000_000_000_000_000n,
    maxFeeBps: 500,
    raiseAmount: 15_000_000_000_000_000n, // 0.015 BNB
  },
] as const;

export function encodeLaunchConfigParams(cfg: {
  pool: Address;
  denomination: bigint;
  capWei: bigint;
  maxParticipants: number;
  startDelay: bigint;
  windowSeconds: bigint;
  graceSeconds: bigint;
  maxPriceWeiPerToken: bigint;
  maxFeeBps: number;
}): Hex {
  return encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { name: "pool", type: "address" },
          { name: "denomination", type: "uint256" },
          { name: "capWei", type: "uint256" },
          { name: "maxParticipants", type: "uint16" },
          { name: "startDelay", type: "uint64" },
          { name: "windowSeconds", type: "uint64" },
          { name: "graceSeconds", type: "uint64" },
          { name: "maxPriceWeiPerToken", type: "uint256" },
          { name: "maxFeeBps", type: "uint16" },
        ],
      },
    ],
    [
      {
        pool: cfg.pool,
        denomination: cfg.denomination,
        capWei: cfg.capWei,
        maxParticipants: cfg.maxParticipants,
        startDelay: cfg.startDelay,
        windowSeconds: cfg.windowSeconds,
        graceSeconds: cfg.graceSeconds,
        maxPriceWeiPerToken: cfg.maxPriceWeiPerToken,
        maxFeeBps: cfg.maxFeeBps,
      },
    ]
  );
}

export function encodeTradeInitParams(pool: Address): Hex {
  return encodeAbiParameters([{ name: "pool", type: "address" }], [pool]);
}
