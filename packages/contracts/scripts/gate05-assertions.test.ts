/**
 * Automated negative/fault regression tests for Gate 0.5 live harness assertions.
 * Covers:
 * - succeeding calls rejected by assertExactCustomError
 * - RPC timeouts & non-revert JSON-RPC -32602 InvalidParams carrying revert-like `.data` rejected by BOTH helpers
 * - wrong revert selectors rejected
 * - authentic ContractFunctionRevertedError / RawContractError accepted
 * - mixed TradeExecuted logs (valid + wrong-trader) rejected without catch swallowing
 * - foreign-token PhaseTransition logs rejected without catch swallowing
 * - duplicate roles & manifest codeHash drifts rejected
 */
import assert from "node:assert/strict";
import {
  createPublicClient,
  encodeAbiParameters,
  encodeEventTopics,
  http,
  parseAbi,
  parseEther,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import { bscTestnet } from "viem/chains";
import {
  assertDistinctRoles,
  assertExactCustomError,
  assertManifestMatches,
  CUSTOM_ERROR_SELECTORS,
  observeLockedEstimate,
  TRUSTED_BSC_TESTNET_MANIFEST,
  verifyGraduationLogs,
  verifySinglePoolTradeExecuted,
  type RawLogEntry,
} from "./gate05-assertions";

const EVENTS_ABI = parseAbi([
  "event TradeExecuted(address indexed token,address indexed trader,uint256 indexed presetId,bool isBuy,address quoteAsset,address vault,uint256 requestedTokenAmount,uint256 tokenAmount,uint256 curveQuoteAmount,uint256 traderQuoteAmount,uint256 lastPrice,uint256 slippageLimit,uint256 protocolFee,uint256 taxFee,uint256 devFee,uint256 antiSniperFee,uint256 totalRaised,uint256 remainingForSale)",
  "event PhaseTransition(address indexed token,uint8 from,uint8 to,address operator)",
  "event MigrateExecuted(uint256 indexed presetId,address indexed caller,address indexed token,address vault,address migrateModule,bytes8 migrateTagId,uint256 totalRaised,uint256 remainingForSale,bytes32 hookDataHash,uint8 migratedDataVersion,bytes encodedMigratedData)",
]);

function mkTradeLog(core: Address, token: Address, trader: Address, vault: Address): RawLogEntry {
  const topics = encodeEventTopics({
    abi: EVENTS_ABI,
    eventName: "TradeExecuted",
    args: { token, trader, presetId: 9004001n },
  }) as Hex[];
  const data = encodeAbiParameters(
    [
      { type: "bool" },
      { type: "address" },
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
    ],
    [true, TRUSTED_BSC_TESTNET_MANIFEST.wbnb, vault, 1n, 1n, 1n, 1n, 1n, 1n, 0n, 0n, 0n, 0n, 1n, 0n, 0n]
  );
  return { address: core, topics, data };
}

function mkPhaseLog(core: Address, token: Address, from: number, to: number): RawLogEntry {
  const topics = encodeEventTopics({
    abi: EVENTS_ABI,
    eventName: "PhaseTransition",
    args: { token },
  }) as Hex[];
  const data = encodeAbiParameters([{ type: "uint8" }, { type: "uint8" }, { type: "address" }], [from, to, core]);
  return { address: core, topics, data };
}

function mkMigrateLog(
  core: Address,
  token: Address,
  vault: Address,
  migrateModule: Address,
  pair: Address
): RawLogEntry {
  const topics = encodeEventTopics({
    abi: EVENTS_ABI,
    eventName: "MigrateExecuted",
    args: { presetId: 9004001n, caller: core, token },
  }) as Hex[];
  const data = encodeAbiParameters(
    [
      { type: "address" },
      { type: "address" },
      { type: "bytes8" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
      { type: "uint8" },
      { type: "bytes" },
    ],
    [
      vault,
      migrateModule,
      TRUSTED_BSC_TESTNET_MANIFEST.expectedMigrateTagId,
      100n,
      0n,
      zeroHash,
      1,
      encodeAbiParameters([{ type: "address" }], [pair]),
    ]
  );
  return { address: core, topics, data };
}

async function run() {
  // 1. Succeeding call MUST fail assertExactCustomError.
  await assert.rejects(
    () => assertExactCustomError("sniper.buy", async () => ({ ok: true }), "CoreErrTradeRejected"),
    /ExpectedRevertButSucceeded/
  );

  // 2. RPC timeout MUST fail assertExactCustomError.
  await assert.rejects(
    () =>
      assertExactCustomError(
        "of2.presale",
        async () => {
          throw new Error("HTTP request failed: timeout");
        },
        "CoreErrTradeRejected"
      ),
    /UnexpectedNonRevertError/
  );

  // 3. Non-revert JSON-RPC -32602 InvalidParams WITH revert-like data=0x57896ebc MUST fail BOTH helpers!
  const invalidParamsRpcErr = {
    name: "ContractFunctionExecutionError",
    cause: {
      name: "CallExecutionError",
      cause: {
        name: "InvalidParamsRpcError",
        code: -32602,
        shortMessage: "Invalid parameters were provided to the RPC method.",
        data: CUSTOM_ERROR_SELECTORS.CoreErrTradeRejected,
      },
    },
  };
  await assert.rejects(
    () =>
      assertExactCustomError(
        "rpc.invalidParams",
        async () => {
          throw invalidParamsRpcErr;
        },
        "CoreErrTradeRejected"
      ),
    /UnexpectedNonRevertError/
  );
  await assert.rejects(
    () =>
      observeLockedEstimate("rpc.invalidParams.estimate", async () => {
        throw invalidParamsRpcErr;
      }),
    /UnexpectedNonRevertError/
  );

  // 4. Wrong revert selector on authentic RawContractError MUST fail.
  await assert.rejects(
    () =>
      assertExactCustomError(
        "of3.minOut",
        async () => {
          throw {
            name: "ContractFunctionExecutionError",
            cause: { name: "RawContractError", data: CUSTOM_ERROR_SELECTORS.CoreErrTradeRejected },
          };
        },
        "CoreErrSlippage"
      ),
    /UnexpectedRevertSelector/
  );

  // 5. Authentic RawContractError with matching selector succeeds.
  const ok = await assertExactCustomError(
    "of1.buyByBudget",
    async () => {
      throw {
        name: "ContractFunctionExecutionError",
        cause: { name: "RawContractError", raw: CUSTOM_ERROR_SELECTORS.CoreErrBudgetNotExecutable },
      };
    },
    "CoreErrBudgetNotExecutable"
  );
  assert.equal(ok.reverted, true);
  assert.equal(ok.errorName, "CoreErrBudgetNotExecutable");
  assert.equal(ok.selector, CUSTOM_ERROR_SELECTORS.CoreErrBudgetNotExecutable);

  // 6. Non-zero locked estimate MUST fail observeLockedEstimate.
  await assert.rejects(
    () => observeLockedEstimate("ext.estimateBuy", async () => ({ userPays: 1n, tokenAmount: 0n })),
    /NonZeroLockedEstimate/
  );

  // 7. Authentic zero estimate and authentic revert estimate are distinguished cleanly.
  const z = await observeLockedEstimate("ext.estimateBuy", async () => ({ userPays: 0n, tokenAmount: 0n }));
  assert.equal(z.outcome, "returned_zero");
  const r = await observeLockedEstimate("ext.estimateSell", async () => {
    throw { name: "RawContractError", data: CUSTOM_ERROR_SELECTORS.LaunchLocked };
  });
  assert.equal(r.outcome, "reverted");
  assert.equal(r.selector, CUSTOM_ERROR_SELECTORS.LaunchLocked);

  // 8. Mixed TradeExecuted logs (1 valid Pool trade + 1 extra wrong-trader trade on same Core) MUST FAIL!
  const core = "0x000000000000000000000000000000000000c001" as Address;
  const pool = "0x0000000000000000000000000000000000009001" as Address;
  const sniper = "0x0000000000000000000000000000000000005a19" as Address;
  const token = "0x0000000000000000000000000000000000007001" as Address;
  const foreignToken = "0x0000000000000000000000000000000000007002" as Address;
  const vault = "0x000000000000000000000000000000000000a001" as Address;
  const migMod = "0x000000000000000000000000000000000000b001" as Address;
  const pair = "0x000000000000000000000000000000000000d001" as Address;

  assert.throws(
    () =>
      verifySinglePoolTradeExecuted(
        [mkTradeLog(core, token, pool, vault), mkTradeLog(core, token, sniper, vault)],
        core,
        token,
        pool
      ),
    /TradeExecutedMismatch: wrong trader/
  );

  // 9. Foreign-token PhaseTransition inside graduation logs MUST FAIL (never swallowed)!
  assert.throws(
    () =>
      verifyGraduationLogs(
        [
          mkTradeLog(core, token, pool, vault),
          mkPhaseLog(core, token, 1, 5),
          mkPhaseLog(core, foreignToken, 1, 5),
          mkPhaseLog(core, token, 5, 2),
          mkPhaseLog(core, token, 2, 3),
          mkMigrateLog(core, token, vault, migMod, pair),
        ],
        {
          core,
          pool,
          presetId: 9004001n,
          token,
          vault,
          migrateModule: migMod,
          migrateTagId: TRUSTED_BSC_TESTNET_MANIFEST.expectedMigrateTagId,
        }
      ),
    /PhaseTransitionMismatch: foreign token/
  );

  // 10. Clean graduation logs pass strictly.
  const gradOk = verifyGraduationLogs(
    [
      mkTradeLog(core, token, pool, vault),
      mkPhaseLog(core, token, 1, 5),
      mkPhaseLog(core, token, 5, 2),
      mkPhaseLog(core, token, 2, 3),
      mkMigrateLog(core, token, vault, migMod, pair),
    ],
    {
      core,
      pool,
      presetId: 9004001n,
      token,
      vault,
      migrateModule: migMod,
      migrateTagId: TRUSTED_BSC_TESTNET_MANIFEST.expectedMigrateTagId,
    }
  );
  assert.equal(gradOk.tradeExecutedCount, 1);
  assert.equal(gradOk.migrateExecutedCount, 1);
  assert.equal(gradOk.pair, pair);

  // 11. Duplicate roles & manifest drift MUST fail.
  assert.throws(
    () =>
      assertDistinctRoles({
        deployer: "0x0000000000000000000000000000000000000001",
        signer: "0x0000000000000000000000000000000000000001",
      }),
    /DuplicateRoleAddress/
  );
  assert.throws(
    () =>
      assertManifestMatches({
        chainId: 97,
        wbnb: TRUSTED_BSC_TESTNET_MANIFEST.wbnb,
        impls: {
          registry: { address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.impl, codeHash: "0xdeadbeef" },
          feeRouter: { address: TRUSTED_BSC_TESTNET_MANIFEST.official.feeRouter.impl, codeHash: TRUSTED_BSC_TESTNET_MANIFEST.official.feeRouter.codeHash },
          core: { address: TRUSTED_BSC_TESTNET_MANIFEST.official.core.impl, codeHash: TRUSTED_BSC_TESTNET_MANIFEST.official.core.codeHash },
          createDeployer: { address: TRUSTED_BSC_TESTNET_MANIFEST.official.createDeployer.impl, codeHash: TRUSTED_BSC_TESTNET_MANIFEST.official.createDeployer.codeHash },
          tools: { address: TRUSTED_BSC_TESTNET_MANIFEST.official.tools.impl, codeHash: TRUSTED_BSC_TESTNET_MANIFEST.official.tools.codeHash },
        },
      }),
    /ManifestMismatch/
  );

  // 12. Real viem `http({ fetchFn })` + `simulateContract` end-to-end JSON-RPC envelope tests:
  //     Covers real code=3, code=-32000 (revert), code=-32015 (revert), code=-32602 (InvalidParams),
  //     code=-32000 (non-revert), and HTTP 502 transport failure through viem's exact error wrappers.
  const simCoreAbi = parseAbi([
    "function buyByBudget(address token,uint256 maxPayAmount,uint256 minAmountOut,uint256 options,bytes proof) payable",
    "function buy(address token,uint256 amount,uint256 maxPayAmount,uint256 options,bytes proof) payable",
  ]);
  const mkMockClient = (rpcResponse: { status?: number; body: unknown }) =>
    createPublicClient({
      chain: bscTestnet,
      transport: http("http://127.0.0.1:0", {
        retryCount: 0,
        fetchFn: async (_url, init) => {
          const req = JSON.parse(String(init?.body ?? "{}")) as { id?: number };
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id ?? 1, ...(rpcResponse.body as object) }), {
            status: rpcResponse.status ?? 200,
            headers: { "content-type": "application/json" },
          });
        },
      }),
    });

  // 12a. code=3 execution reverted -> CoreErrBudgetNotExecutable PASSES through real viem wrappers
  const viemCode3 = await assertExactCustomError(
    "viem.code3.buyByBudget",
    () =>
      mkMockClient({
        body: { error: { code: 3, message: "execution reverted", data: CUSTOM_ERROR_SELECTORS.CoreErrBudgetNotExecutable } },
      }).simulateContract({
        address: core,
        abi: simCoreAbi,
        functionName: "buyByBudget",
        args: [token, parseEther("0.01"), 1n, 0n, "0x"],
        value: parseEther("0.01"),
      }),
    "CoreErrBudgetNotExecutable"
  );
  assert.equal(viemCode3.selector, CUSTOM_ERROR_SELECTORS.CoreErrBudgetNotExecutable);

  // 12b. code=-32000 execution reverted -> CoreErrTradeRejected PASSES through real viem wrappers
  const viemCode32000 = await assertExactCustomError(
    "viem.code-32000.buy",
    () =>
      mkMockClient({
        body: { error: { code: -32000, message: "execution reverted", data: CUSTOM_ERROR_SELECTORS.CoreErrTradeRejected } },
      }).simulateContract({
        address: core,
        abi: simCoreAbi,
        functionName: "buy",
        args: [token, parseEther("1000"), parseEther("0.01"), 0n, "0x"],
        value: parseEther("0.01"),
      }),
    "CoreErrTradeRejected"
  );
  assert.equal(viemCode32000.selector, CUSTOM_ERROR_SELECTORS.CoreErrTradeRejected);

  // 12c. code=-32015 VM execution error -> CoreErrSlippage PASSES through real viem wrappers
  const viemCode32015 = await assertExactCustomError(
    "viem.code-32015.slippage",
    () =>
      mkMockClient({
        body: { error: { code: -32015, message: "VM execution error", data: CUSTOM_ERROR_SELECTORS.CoreErrSlippage } },
      }).simulateContract({
        address: core,
        abi: simCoreAbi,
        functionName: "buyByBudget",
        args: [token, parseEther("0.01"), 1n, 0n, "0x"],
        value: parseEther("0.01"),
      }),
    "CoreErrSlippage"
  );
  assert.equal(viemCode32015.selector, CUSTOM_ERROR_SELECTORS.CoreErrSlippage);

  // 12d. code=-32602 InvalidParams carrying revert-like data -> MUST FAIL with UnexpectedNonRevertError
  await assert.rejects(
    () =>
      assertExactCustomError(
        "viem.code-32602.invalidParams",
        () =>
          mkMockClient({
            body: { error: { code: -32602, message: "invalid argument 0", data: CUSTOM_ERROR_SELECTORS.CoreErrTradeRejected } },
          }).simulateContract({
            address: core,
            abi: simCoreAbi,
            functionName: "buy",
            args: [token, parseEther("1000"), parseEther("0.01"), 0n, "0x"],
            value: parseEther("0.01"),
          }),
        "CoreErrTradeRejected"
      ),
    /UnexpectedNonRevertError/
  );

  // 12e. code=-32000 non-revert message ("header not found") carrying data -> MUST FAIL
  await assert.rejects(
    () =>
      assertExactCustomError(
        "viem.code-32000.nonRevert",
        () =>
          mkMockClient({
            body: { error: { code: -32000, message: "header not found", data: CUSTOM_ERROR_SELECTORS.CoreErrTradeRejected } },
          }).simulateContract({
            address: core,
            abi: simCoreAbi,
            functionName: "buy",
            args: [token, parseEther("1000"), parseEther("0.01"), 0n, "0x"],
            value: parseEther("0.01"),
          }),
        "CoreErrTradeRejected"
      ),
    /UnexpectedNonRevertError/
  );

  // 12f. HTTP 502 transport error -> MUST FAIL
  await assert.rejects(
    () =>
      assertExactCustomError(
        "viem.http502",
        () =>
          mkMockClient({ status: 502, body: { error: "Bad Gateway" } }).simulateContract({
            address: core,
            abi: simCoreAbi,
            functionName: "buy",
            args: [token, parseEther("1000"), parseEther("0.01"), 0n, "0x"],
            value: parseEther("0.01"),
          }),
        "CoreErrTradeRejected"
      ),
    /UnexpectedNonRevertError/
  );

  console.log("gate05-assertions.test.ts: ALL 17 NEGATIVE & POSITIVE REGRESSION CHECKS PASSED");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
