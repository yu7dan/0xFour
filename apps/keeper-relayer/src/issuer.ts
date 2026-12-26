/**
 * Isolated Creation Signer (`ARCHITECTURE.md` §7.2):
 * - Separate signer key & policy enforcement (presaleQuote === 0n, trusted presetId, bounded expiry, unique requestId).
 * - Stopping or disabling this service ONLY blocks new token creation — NEVER blocks Relayer claims or Keeper refunds.
 */
import { encodeAbiParameters, getAddress, isAddress, zeroAddress, type Address, type Hex } from "viem";
import { randomBytes } from "node:crypto";
import { DEFAULT_PLANS } from "@0xfour/sdk";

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

export class CreationSignerService {
  private enabled = true;
  private readonly usedRequestIds = new Set<string>();
  private readonly presetId: bigint;
  private readonly wrappedNative: Address;
  private readonly createFee: bigint;
  private readonly signer: CreationSignerAdapter;
  private readonly nowSec: () => bigint;

  constructor(opts: {
    presetId: bigint;
    wrappedNative: Address;
    createFee?: bigint;
    signer: CreationSignerAdapter;
    nowSec?: () => bigint;
  }) {
    this.presetId = opts.presetId;
    this.wrappedNative = getAddress(opts.wrappedNative);
    this.createFee = opts.createFee ?? 0n;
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

    const plan = DEFAULT_PLANS.find((p) => p.planId === body.request.planId);
    if (!plan) {
      return { status: 400, body: { error: "unknown_plan" } };
    }

    const name = String(body.request.name ?? "").trim();
    const symbol = String(body.request.symbol ?? "").trim();
    const iconURI = String(body.request.iconURI ?? "").trim();
    if (!name || !symbol || (!iconURI.startsWith("https://") && !iconURI.startsWith("ipfs://"))) {
      return { status: 400, body: { error: "invalid_metadata" } };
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
      tokenParams: body.initParams[0]!,
      vaultParams: body.initParams[1]!,
      curveParams: body.initParams[2]!,
      tradeParams: body.initParams[3]!,
      migrateParams: body.initParams[4]!,
      customDataParams: body.initParams[5]!,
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
