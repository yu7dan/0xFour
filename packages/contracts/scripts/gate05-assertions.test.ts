/**
 * Automated negative/fault regression tests for Gate 0.5 live harness assertions.
 * Proves that succeeding calls, non-zero locked estimates, RPC timeouts, wrong revert selectors,
 * duplicate role addresses, and manifest codeHash drifts ALWAYS fail loudly.
 */
import assert from "node:assert/strict";
import {
  assertDistinctRoles,
  assertExactCustomError,
  assertManifestMatches,
  CUSTOM_ERROR_SELECTORS,
  observeLockedEstimate,
  TRUSTED_BSC_TESTNET_MANIFEST,
} from "./gate05-assertions";

async function run() {
  // 1. Succeeding call MUST fail assertExactCustomError (never counted as blocked).
  await assert.rejects(
    () => assertExactCustomError("sniper.buy", async () => ({ ok: true }), "CoreErrTradeRejected"),
    /ExpectedRevertButSucceeded/
  );

  // 2. RPC timeout / network error MUST fail assertExactCustomError (never counted as revert).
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

  // 3. Wrong revert selector MUST fail assertExactCustomError.
  await assert.rejects(
    () =>
      assertExactCustomError(
        "of3.minOut",
        async () => {
          throw { cause: { data: CUSTOM_ERROR_SELECTORS.CoreErrTradeRejected } };
        },
        "CoreErrSlippage"
      ),
    /UnexpectedRevertSelector/
  );

  // 4. Exact matching custom error selector passes and returns structured evidence.
  const ok = await assertExactCustomError(
    "of1.buyByBudget",
    async () => {
      throw { cause: { raw: CUSTOM_ERROR_SELECTORS.CoreErrBudgetNotExecutable } };
    },
    "CoreErrBudgetNotExecutable"
  );
  assert.equal(ok.reverted, true);
  assert.equal(ok.errorName, "CoreErrBudgetNotExecutable");
  assert.equal(ok.selector, CUSTOM_ERROR_SELECTORS.CoreErrBudgetNotExecutable);

  // 5. Non-zero locked estimate MUST fail observeLockedEstimate (never swallowed as revert).
  await assert.rejects(
    () => observeLockedEstimate("ext.estimateBuy", async () => ({ userPays: 1n, tokenAmount: 0n })),
    /NonZeroLockedEstimate/
  );

  // 6. RPC timeout in estimate MUST fail observeLockedEstimate.
  await assert.rejects(
    () =>
      observeLockedEstimate("ext.estimateBuy", async () => {
        throw new Error("429 Too Many Requests");
      }),
    /UnexpectedNonRevertError/
  );

  // 7. Zero locked estimate and explicit revert are reported separately & faithfully.
  const z = await observeLockedEstimate("ext.estimateBuy", async () => ({ userPays: 0n, tokenAmount: 0n }));
  assert.equal(z.outcome, "returned_zero");
  const r = await observeLockedEstimate("ext.estimateSell", async () => {
    throw { data: CUSTOM_ERROR_SELECTORS.LaunchLocked };
  });
  assert.equal(r.outcome, "reverted");
  assert.equal(r.selector, CUSTOM_ERROR_SELECTORS.LaunchLocked);

  // 8. Duplicate role addresses MUST fail.
  assert.throws(
    () =>
      assertDistinctRoles({
        deployer: "0x0000000000000000000000000000000000000001",
        signer: "0x0000000000000000000000000000000000000001",
      }),
    /DuplicateRoleAddress/
  );

  // 9. Manifest codeHash drift MUST fail.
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

  console.log("gate05-assertions.test.ts: ALL 9 NEGATIVE & POSITIVE REGRESSION CHECKS PASSED");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
