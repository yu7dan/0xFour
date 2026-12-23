# 0xFour

A sealed-order token launchpad built on [Four.meme OpenFour](https://github.com/four-meme-community/openfour-docs) for the BNB Chain privacy track. [中文体验指南](docs/本地体验.md) · [Demo guide](docs/DEMO.md) · [Architecture and privacy limits](docs/ARCHITECTURE.md)

**Local demo by default.** The app uses an isolated Hardhat fork of BSC testnet. Use the local test wallet. Never deposit real funds or import a personal key. The contracts have not been independently audited.

**[Open live BSC Testnet markets](https://yu7dan.github.io/0xFour/live/)** · [中文](https://yu7dan.github.io/0xFour/live/?lang=zh). Read the latest 5,000 blocks ending three blocks behind the head for launches under preset 900040001. Older projects remain accessible by token address. [Open ORBIT97](https://yu7dan.github.io/0xFour/live/#project=0x2deb7e2ebe5caca487bfd329987617abd7fb68e5) to inspect a real test launch and compare two public sample deposits. Check a test wallet's tBNB balance or look up a sealed deposit by transaction hash. Address and transaction queries go to public RPC providers. This page never signs transactions or recovers reveal secrets. The practice markets below remain separate.

**[Check the BSC testnet deployment](https://yu7dan.github.io/0xFour/#testnet).** OpenFour preset `900040001` was [registered at block 149617840](https://testnet.bscscan.com/tx/0xe1bbd69367042168daeffbe25d9ae11357582d01a1066ca2b820f279465cb54d). The public checker reads the registration receipt and compares the router, core, registry and current preset configuration. The signing service remains private.

[Try a launch without a wallet](https://yu7dan.github.io/0xFour/markets/#launch). Create a project, seal an order, inspect the public view, then reveal or claim a late refund. Buy and sell on the curve, graduate the token and try a pool swap. Compare the quoted and final price, then inspect the updated reserves. This browser simulation uses a practice balance and manual time controls. Reload to start again.

[Open the interactive markets](https://yu7dan.github.io/0xFour/markets/). Compare the buyer and public views of an ORBT order, explore the SHDW chart and follow the OBSD migration to its pool and reveal proof. These are read-only local fork snapshots. Prices and deadlines are frozen at capture.

[Explore the walkthrough by chapter](https://yu7dan.github.io/0xFour/) · [Download the 2 min 25 sec video](https://yu7dan.github.io/0xFour/0xFour.mp4) · English and Chinese captions. The walkthrough uses screenshots captured on local forks. The public site cannot sign or submit transactions.

[Verify a reveal in your browser](https://yu7dan.github.io/0xFour/proof/). Try the captured OBSD membership proof, then change the recipient. The verifier checks a local fork sample under the included demo key. No RPC or wallet is needed. Run `node scripts/check-public-proof.cjs` after setup to repeat the check offline.

![0xFour markets on the local fork](docs/markets.png)

## Try the lifecycle

1. **Sealed launch** — create a token with launch windows, project links, a fixed-price allocation and an optional Groth16 membership check. Deposit a standard BNB tier. Keep the receipt to reveal your exact budget and minimum output. Missed reveals can be refunded after the deadline, less the timeout fee.
2. **Curve trading** — inspect trades, candles and remaining supply. Trade from the connected wallet or use a separate one-time account. The fixed-price allocation is finite. Reveal order can affect execution.
3. **Graduated** — inspect the migration transaction and PancakeSwap V2 pool. Migration checks liquidity and handles residual sale dust.

The funding address, deposit tier and time are public. Revealing discloses order details. Membership proofs hide the secret used to qualify. Reusing addresses can link transactions. A wallet address alone cannot recover an order. New private records require an encrypted browser vault. Legacy records stay unencrypted until you complete migration.

## Return to a launch draft

While editing a launch, you can visit the market and return to **Create** within the same page and wallet session. Drafts stay in memory. Reloading, closing the page, switching accounts or locking the vault can clear them. A browser may warn before leaving. Use **Clear draft** to discard the form. Submitted transactions have a separate recovery record.

## Return to a sealed order

After the deposit is confirmed in the full app, import the optional calendar file. It names 0xFour and the reveal times, without a wallet, token, budget or order link. Calendar support varies. Reconnect the original wallet and unlock the browser vault to find the next deadline. **Portfolio → Orders** opens the selected receipt. **Portfolio → History → Verify result** checks the deposit and settlement against the configured chain. The calendar cannot submit a reveal or update an event after a fork time jump.

## Run locally

Use Node.js 24 with npm, Git, Bash, curl and lsof on macOS or Linux. Allow network access for dependencies, the compiler and public testnet RPC reads.

```sh
git clone https://github.com/yu7dan/0xFour.git
cd 0xFour
node scripts/setup.mjs
./start-local.command
```

Setup installs the pinned upstream sources and dependencies, generates **demo-only** proving material and compiles the contracts. The launcher builds the app, selects a recent BSC testnet block and seeds markets on a local chain (31337). Open [127.0.0.1:3000](http://127.0.0.1:3000). Ports 3000, 4000 and 8545 must be free. Keep the services on loopback. Ctrl+C stops the demo. Relaunching creates a new chain with fresh state.

By default the fork starts six blocks behind the testnet head. The launcher checks the network, block and upstream Registry storage before starting Hardhat. It prints the block number and hash and saves diagnostics in the temporary log folder. To replay a specific block, set `ZEROXFOUR_FORK_BLOCK` to a decimal height from 148973271 through the current head. Old blocks, including the original 148973271 snapshot, may require archive access. If the public RPC refuses the read, leave the override unset for a fresh demo.

## Verify launch behavior

After installing dependencies, run `node --test scripts/check-launch.cjs scripts/check-exercise.cjs`. On a seeded local fork, run `node scripts/check-curve.cjs` to compare the practice commitment, prices and curve quotes against deployed contracts. The GitHub workflow runs offline tests, type checks, proof verification and demo and production builds. It does not deploy contracts or exercise the live fork.

## Testnet readiness

Run `node scripts/check-testnet.cjs` for offline guard checks and `node scripts/testnet.cjs --check` for read-only BSC testnet preflight. The repository includes a public receipt checker. Private runtime state and signing credentials stay outside Git. Use a clean checkout for rebuilding demo circuits. The separate beta runner needs dedicated test accounts, a verified deployment, matching proof assets and a restricted HTTPS host. See the [testnet runbook](docs/TESTNET.md).

## Open the browser vault

Public markets and public event records work without a password. Connect the local test wallet, go to **Portfolio → Open vault** and choose a separate vault password of at least 12 characters. Do not enter a wallet password, recovery phrase or private key. If you used an older build, close older tabs and select **Protect records** to encrypt the existing identity, receipts and one-time keys. A single vault covers all wallets on this browser origin. Migration verifies the saved ciphertext before removing the old entries.

Refresh, disconnect, account or network changes and 15 minutes of inactivity lock the vault. The browser cannot reset a lost password. Anyone with access to the unlocked page can see sensitive data. Use a separate encrypted backup and keep its password safe.

## Back up a sealed order

Choose **Back up my vault** from the deposit receipt or open **Portfolio → Encrypted backup**. Save the encrypted JSON and keep the password separately. Choose **Check file** and reopen that download to compare receipts, one-time keys, identity and saved membership paths with this wallet. This local check leaves the vault unchanged. Repeat it after new orders or one-time purchases. On a fresh browser, reconnect the same wallet to the same deployment, create or unlock the local vault, choose **Restore from file**, decrypt and review. A different browser identity is preserved unless you explicitly select replacement. New ZK receipts include their original secret and Merkle path so they can generate a fresh proof even when the browser identity changes. Older receipts may need the original identity and list. Back it up before replacing it. Losing the password prevents backup recovery. Restarting the demo creates a different deployment.

## Review a swap

On SHDW (curve) or OBSD (PancakeSwap V2), inspect the minimum output, destination and fees. The review holds its minimum through price changes. Refresh and review again if the estimate drops below the minimum or the quote becomes 60 seconds old. Network fees are separate. A sale may require an approval followed by a second wallet confirmation. The result shows amounts verified from transaction logs. Check wallet activity before retrying an interrupted swap.

## Follow a launch or recover a deposit

Use **Portfolio → My launches** with the creator wallet to view each project's deadlines, orders and migration details. The default local windows are 10 minutes for orders and 5 minutes to reveal. On testnet the defaults are 24 hours and 2 hours. Custom windows accept whole seconds, minutes, hours or days up to 365 days each.

During ordering, enter a budget and set a minimum quantity. The browser estimates an upper bound locally before fees. Fills execute in reveal order. Save the encrypted backup and optionally download a calendar reminder. Changing the fork clock can invalidate the reminder.

If a wallet reply is interrupted, check wallet activity and **Portfolio → History** before retrying. Keep the original vault. The app checks the saved transaction hash and looks for a matching indexed deposit if the reply was lost or the transaction was replaced. It never automatically resubmits a deposit.

If you lose the local receipt, open **Portfolio → Find an order** and enter the deposit transaction hash. An expired pending deposit can be returned to the original wallet without opening the vault. This cannot recover a reveal secret or a lost signing key. The timeout fee can change before execution. Wallets that reject native change or refunds receive WBNB in the new router. See the [internal review](docs/PROTOCOL_REVIEW.md).

## Verify a reveal

Open the project’s **Privacy** tab and choose an on-chain order. Choose **Verify on-chain** to compare the record with the configured RPC. Its public JSON contains the deposit and any matching reveal or expiry refund. It cannot restore a wallet. The encrypted backup is separate.

If a relay reply is lost, the app checks the router before showing success or offering wallet submission. Check transaction activity before retrying. A late transaction can still cost gas. You can also submit a one-time withdrawal or sale with **My wallet**. Direct submission costs gas and links the submitting wallet to the one-time account in public. It sets the relay fee to zero. See the [tested recovery flow](docs/本地体验.md#zk-白名单恢复与中继中断).

## Verify

```sh
node scripts/check-local.cjs --fresh   # immediately after launch, omit --fresh as windows expire
node scripts/check-deployment.cjs local --markets
node scripts/check-backend.cjs
node scripts/check-orders.cjs
node scripts/check-product.cjs
node scripts/check-records.cjs
node scripts/check-swaps.cjs   # read-only, requires the running local demo
node scripts/check-backup.cjs
node scripts/check-wallet.cjs
node scripts/check-public-proof.cjs
node scripts/export-markets.cjs  # check the tracked snapshot offline
node scripts/check-web.cjs       # isolated build, safe while a demo is running
node --test scripts/check-testnet.cjs scripts/check-monitor.cjs scripts/check-state.cjs scripts/check-recovery.cjs scripts/check-fork-block.cjs
node --test scripts/check-gateway.cjs   # optional, requires Caddy 2 and OpenSSL
npm --prefix web run typecheck
npm --prefix backend run typecheck
(cd openfour-docs/developer/startup && ../node_modules/.bin/hardhat test --network hardhat test/zeroxfour.test.js)
```

### Browser recovery checks

Run `node scripts/check-web.cjs --browser` with Playwright and its Chromium browser installed. The check uses an isolated production build and intercepts requests inside a fresh browser profile. It tests the market and three project stages at 375 and 1280 pixels, including lost connections, invalid responses, switching projects, automatic recovery and manual retries. It uses bundled samples without connecting to a wallet or a live node.

For a separate, disposable fork run `./start-local.command --check-relay` with the demo ports free. It tests concurrent submissions and chain rollback, then stops. See [公测前的部署核对](docs/TESTNET.md) for the read-only deployment checks.

Change contracts and tests in `protocol/`. Run `node scripts/setup.mjs --sync` to copy changes into the local toolkit before testing. The setup script guards against overwriting independent edits. See [third-party notices](NOTICE.md).
