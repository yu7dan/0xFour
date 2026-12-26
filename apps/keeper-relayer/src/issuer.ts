/**
 * Isolated Creation Signer (`ARCHITECTURE.md` §7.2):
 * - Separate signer key & strict policy enforcement:
 *   - presaleQuote === 0n, trusted presetId, bounded expiry, unique requestId
 *   - All 6 initParams slots verified against trusted plan & pool before signing
 * - Stopping or disabling this service ONLY blocks new token creation — NEVER blocks Relayer claims or Keeper refunds.
 */
import {
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { randomBytes } from "node:crypto";
import { DEFAULT_PLANS, TESTNET_PLANS, type Plan } from "@0xfour/sdk";
import type { MediaStore } from "./media.js";

export interface IssueRequestBody {
  caller: Address;
  request: {
    name: string;
    symbol: string;
    iconURI: string;
    planId: string;
    capWei: string | bigint;
  };
  initParams: readonly Hex[];
}

export interface CreationSignerAdapter {
  signCreateTokenPayload(params: {
    caller: Address;
    requestId: bigint;
    presetId: bigint;
    validTimestamp: bigint;
    createFee: bigint;
    presaleQuote: bigint;
    antiSniperEnabled: boolean;
    partner: Address;
    initParamsTuple: {
      name: string;
      symbol: string;
      tokenUri: string;
      maxSupply: bigint;
      saleAmount: bigint;
      raiseAmount: bigint;
      quoteAsset: Address;
      tokenSalt: Hex;
      tokenParams: Hex;
      vaultParams: Hex;
      curveParams: Hex;
      tradeParams: Hex;
      migrateParams: Hex;
      customDataParams: Hex;
    };
  }): Promise<Hex>;
}

function isEmptyHex(v: Hex | undefined): boolean {
  return !v || v === "0x";
}

function isValidTokenUri(uri: string, allowLocalUri: boolean): boolean {
  if (/^https:\/\/.+/.test(uri) || /^ipfs:\/\/.+/.test(uri)) return true;
  if (allowLocalUri && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/.+/.test(uri)) return true;
  return false;
}

export class CreationSignerService {
  private enabled = true;
  private readonly usedRequestIds = new Set<string>();
  private readonly presetId: bigint;
  private readonly wrappedNative: Address;
  private readonly poolAddress?: Address;
  private readonly createFee: bigint;
  private readonly allowLocalUri: boolean;
  private readonly media?: MediaStore;
  private readonly plans: readonly Plan[];
  private readonly signer: CreationSignerAdapter;
  private readonly nowSec: () => bigint;

  constructor(opts: {
    presetId: bigint;
    wrappedNative: Address;
    poolAddress?: Address;
    createFee?: bigint;
    allowLocalUri?: boolean;
    media?: MediaStore;
    plans?: readonly Plan[];
    signer: CreationSignerAdapter;
    nowSec?: () => bigint;
  }) {
    this.presetId = opts.presetId;
    this.wrappedNative = getAddress(opts.wrappedNative);
    this.poolAddress = opts.poolAddress ? getAddress(opts.poolAddress) : undefined;
    this.createFee = opts.createFee ?? 0n;
    this.allowLocalUri = opts.allowLocalUri ?? false;
    this.media = opts.media;
    this.plans = opts.plans ?? [...DEFAULT_PLANS, ...TESTNET_PLANS];
    this.signer = opts.signer;
    this.nowSec = opts.nowSec ?? (() => BigInt(Math.floor(Date.now() / 1000)));
  }

  setEnabled(value: boolean): void {
    this.enabled = value;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async issue(
    body: IssueRequestBody
  ): Promise<{ status: 200; body: { createArg: Hex; signature: Hex } } | { status: 400 | 503; body: { error: string } }> {
    if (!this.enabled) {
      return { status: 503, body: { error: "creation_signer_disabled" } };
    }
    if (!body || !isAddress(body.caller) || body.caller.toLowerCase() === zeroAddress) {
      return { status: 400, body: { error: "invalid_caller" } };
    }
    if (!body.request || !Array.isArray(body.initParams) || body.initParams.length !== 6) {
      return { status: 400, body: { error: "invalid_init_params" } };
    }

    const plan = this.plans.find((p) => p.planId === body.request.planId);
    if (!plan) {
      return { status: 400, body: { error: "unknown_plan" } };
    }

    const name = String(body.request.name ?? "").trim();
    const symbol = String(body.request.symbol ?? "").trim();
    const iconURI = String(body.request.iconURI ?? "").trim();
    if (!name || !symbol) {
      return { status: 400, body: { error: "invalid_metadata" } };
    }
    if (this.media) {
      // Strict same-origin metadata enforcement: issuer ONLY signs existing hosted metadata matching name & symbol
      const expectedPrefix = `${this.media.publicBase}/api/metadata/`;
      if (!iconURI.startsWith(expectedPrefix)) {
        return { status: 400, body: { error: "metadata_must_be_hosted" } };
      }
      const stored = this.media.resolveLocalMetadataByUri(iconURI);
      if (!stored || stored.name !== name || stored.symbol.toUpperCase() !== symbol.toUpperCase()) {
        return { status: 400, body: { error: "metadata_mismatch_or_missing" } };
      }
    } else if (!isValidTokenUri(iconURI, this.allowLocalUri)) {
      return { status: 400, body: { error: "invalid_metadata" } };
    }

    let capWei: bigint;
    try {
      capWei = BigInt(body.request.capWei);
    } catch {
      return { status: 400, body: { error: "invalid_cap_wei" } };
    }
    const maxTotal = plan.d * BigInt(plan.maxParticipants);
    if (capWei < plan.d || capWei > maxTotal) {
      return { status: 400, body: { error: "cap_out_of_bounds" } };
    }

    // Verify all 6 OpenFour initParams slots against our strict preset policy
    if (
      !isEmptyHex(body.initParams[0]) ||
      !isEmptyHex(body.initParams[1]) ||
      !isEmptyHex(body.initParams[2]) ||
      !isEmptyHex(body.initParams[3]) ||
      !isEmptyHex(body.initParams[4])
    ) {
      return { status: 400, body: { error: "non_empty_slot_params" } };
    }

    const customDataParams = body.initParams[5]!;
    if (this.poolAddress) {
      try {
        const [cfg] = decodeAbiParameters(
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
          customDataParams
        );
        if (
          getAddress(cfg.pool).toLowerCase() !== this.poolAddress.toLowerCase() ||
          BigInt(cfg.denomination) !== plan.d ||
          BigInt(cfg.capWei) !== capWei ||
          Number(cfg.maxParticipants) !== plan.maxParticipants ||
          BigInt(cfg.startDelay) !== 0n ||
          BigInt(cfg.windowSeconds) !== plan.windowSeconds ||
          BigInt(cfg.graceSeconds) !== plan.graceSeconds ||
          BigInt(cfg.maxPriceWeiPerToken) !== plan.maxPriceWeiPerToken ||
          Number(cfg.maxFeeBps) !== plan.maxFeeBps
        ) {
          return { status: 400, body: { error: "custom_data_plan_mismatch" } };
        }
      } catch {
        return { status: 400, body: { error: "invalid_custom_data_params" } };
      }
    }

    const requestId = BigInt("0x" + randomBytes(16).toString("hex"));
    const reqKey = requestId.toString();
    if (this.usedRequestIds.has(reqKey)) {
      return { status: 400, body: { error: "duplicate_request_id" } };
    }
    this.usedRequestIds.add(reqKey);

    const validTimestamp = this.nowSec() + 600n;
    const tokenSalt = ("0x" + randomBytes(32).toString("hex")) as Hex;

    const initParamsTuple = {
      name,
      symbol,
      tokenUri: iconURI,
      maxSupply: 1_000_000_000n * 10n ** 18n,
      saleAmount: 800_000_000n * 10n ** 18n,
      raiseAmount: plan.raiseAmount,
      quoteAsset: this.wrappedNative,
      tokenSalt,
      tokenParams: "0x" as Hex,
      vaultParams: "0x" as Hex,
      curveParams: "0x" as Hex,
      tradeParams: "0x" as Hex,
      migrateParams: "0x" as Hex,
      customDataParams,
    };

    // Policy lock: presaleQuote MUST ALWAYS be 0n (OF-2)
    const presaleQuote = 0n;
    const antiSniperEnabled = false;
    const partner = zeroAddress;

    const signature = await this.signer.signCreateTokenPayload({
      caller: getAddress(body.caller),
      requestId,
      presetId: this.presetId,
      validTimestamp,
      createFee: this.createFee,
      presaleQuote,
      antiSniperEnabled,
      partner,
      initParamsTuple,
    });

    const createArg = encodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { name: "requestId", type: "uint256" },
            { name: "presetId", type: "uint256" },
            { name: "validTimestamp", type: "uint256" },
            { name: "createFee", type: "uint256" },
            { name: "presaleQuote", type: "uint256" },
            { name: "antiSniperEnabled", type: "bool" },
            { name: "partner", type: "address" },
            {
              name: "initParams",
              type: "tuple",
              components: [
                { name: "name", type: "string" },
                { name: "symbol", type: "string" },
                { name: "tokenUri", type: "string" },
                { name: "maxSupply", type: "uint256" },
                { name: "saleAmount", type: "uint256" },
                { name: "raiseAmount", type: "uint256" },
                { name: "quoteAsset", type: "address" },
                { name: "tokenSalt", type: "bytes32" },
                { name: "tokenParams", type: "bytes" },
                { name: "vaultParams", type: "bytes" },
                { name: "curveParams", type: "bytes" },
                { name: "tradeParams", type: "bytes" },
                { name: "migrateParams", type: "bytes" },
                { name: "customDataParams", type: "bytes" },
              ],
            },
          ],
        },
      ],
      [
        {
          requestId,
          presetId: this.presetId,
          validTimestamp,
          createFee: this.createFee,
          presaleQuote,
          antiSniperEnabled,
          partner,
          initParams: initParamsTuple,
        },
      ]
    );

    return { status: 200, body: { createArg, signature } };
  }
}
