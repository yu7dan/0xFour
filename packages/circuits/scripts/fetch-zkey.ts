/**
 * Fetches and SHA-256-verifies the hash-pinned `claim_final.zkey` declared in `artifacts/claim-manifest.json`.
 * Never runs Groth16 setup and never overwrites locked verification keys or Solidity verifiers.
 */
import { ensurePinnedZkey, readLockedManifest } from "./zkey-lib.js";

async function main() {
  const manifest = readLockedManifest();
  const zkeyPath = await ensurePinnedZkey(
    manifest.hashes.zkey,
    manifest.setup?.phase2?.zkeyDownloadUrl
  );
  console.log(`Verified hash-pinned zkey at ${zkeyPath} (${manifest.hashes.zkey})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
