# 0xFour · Four.meme privacy track

[Explore markets](https://yu7dan.github.io/0xFour/markets/) · [Try a proof](https://yu7dan.github.io/0xFour/proof/) · [Watch the 2:25 demo](https://yu7dan.github.io/0xFour/) · [Run the app](../README.md#run-locally) · [Source](https://github.com/yu7dan/0xFour)

An early buyer wants to join a launch without broadcasting an exact budget before other orders close. A creator wants to check a community allocation without posting a list of members' wallet addresses. 0xFour combines sealed orders with an optional eligibility proof, then opens the same market for curve trading and PancakeSwap V2 graduation.

## Try both order outcomes

Open [the launch exercise](https://yu7dan.github.io/0xFour/markets/#launch). Keep the defaults or change the project details, review and launch. Submit the default 0.037 BNB order. Switch to the public view to see the 0.05 BNB deposit and commitment. Advance to reveal and check the returned 0.013 BNB. Enter curve trading, try a buy and a sale, then simulate the remaining purchases to graduate. Try a 0.01 BNB practice pool buy. Compare the projected price with the new pool price. Sell 25% of the holding, then expand **Exact reserves**. The pool changes while the curve total stays fixed.

Reload and skip the reveal. Claim 0.049 BNB after the 0.001 BNB timeout fee. The exact order stays sealed. Time advances manually and membership is simulated. For a real proof check use the separate OBSD sample below.

## Reproduce the difference

1. Open [ORBT](https://yu7dan.github.io/0xFour/markets/#ORBT) in the read-only explorer and select 0.075 test BNB. In the public view the exact budget disappears while the deposit remains at 0.1 BNB. [SHDW](https://yu7dan.github.io/0xFour/markets/#SHDW) shows trades and graduation progress. [OBSD](https://yu7dan.github.io/0xFour/markets/#OBSD) shows the migrated pool, original curve fills and the link to the proof. In the browser experiment, verify the original OBSD reveal. Change the recipient and verify again. The same proof fails because it binds the recipient along with the launch token, allowlist root and nullifier. This is a captured sample with a demo verification key. No live chain data is fetched.
2. For the full product, launch a local fork. Open **Graduated → OBSD → Privacy**, choose a revealed order and verify the router state, events, commitment and membership proof against the local node.
3. Connect the local test wallet. In **ORBT**, try a budget of 0.037 test BNB with a 0.05 deposit. Save the encrypted backup, use the fork clock to reach reveal and inspect the fill and change. The deposit tier hides the exact budget only until reveal. Actual execution depends on fees and available supply.
4. Compare the SHDW curve with the OBSD pool. In a one-time position, compare a relayed exit with **My wallet** before signing. Direct submission links the wallet and position publicly.

## What changed

OpenFour supplies the core, token, standard vault, module interfaces and developer fork tooling. This repository implements a launch preset, validator, hybrid pricing curve, trading and migration modules, sealed-order router, membership circuit, relay, browser vault and market interface. Creators keep a single token and market across the three stages. The launch module gates early buys and the router checks commitments, eligibility and limits. See [architecture](ARCHITECTURE.md) and [upstream credits](../NOTICE.md).

## What can go wrong

- Observers see the payer, deposit tier and time. Reveals expose the order parameters, recipient and fill. The relay sees the submitted reveal. An allowlist issuer may retain off-chain identity records. Repeated use of a membership within one launch is linkable.
- Early reveals can consume the fixed tranche. Multiple credentials can defeat intended per-person limits. A relayer can delay a submission. A user who cannot reveal in time may incur a fee. An encrypted backup requires its password.
- Markets, balances and the accelerated clock are local fixtures on a BSC testnet fork. Local wallet keys are public. The public website hosts a frozen market snapshot, a recorded walkthrough and an interactive proof. It cannot trade. Mock contracts are used in boundary tests. The setup and contracts have no independent audit.

## Evidence and next milestone

The [verification commands](../README.md#verify) cover app logic, isolated contract tests and public-order checks. The [Chinese walkthrough](本地体验.md) records local transaction outcomes. [Protocol review](PROTOCOL_REVIEW.md) covers remaining risks. The next milestone is an [invite-only testnet trial](TESTNET.md) with dedicated accounts, actual wallet approval and rejection, recovery on a second device and an independent review before wider use.
