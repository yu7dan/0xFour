# 0xFour internal protocol review

This review covers the application router, launch modules, preset validator, eligibility circuit and receipt handling in this repository. It excludes the internals of the upstream OpenFour deployment, wallets, external RPC services and PancakeSwap. The local fork and mock tests exercise integration and specific boundaries. They do not constitute an independent audit.

## Execution and allocation

`ZeroXFourTradeModule` blocks trading before the commitment window closes. During reveal it checks buys from the configured router and blocks sells. The router verifies the commitment preimage and the interval `commitEnd <= block.timestamp < revealEnd`. The creator chooses a public wallet cap or a cumulative cap per eligible identity. These caps do not establish one person per order.

Fills are sequential. The hybrid curve prices the initial tranche at the floor and charges increasing prices above it. A fill can straddle both regions. Revealing earlier can matter. There is no batch auction, guaranteed allocation or pro-rata distribution. A strict minimum can leave an order unfilled. At expiry the applicable fee is the router's current rate, initially 2% and configurable up to 10%. Standard tiers are also owner-configurable.

The browser computes an optimistic upper bound at the floor in integer units, using the original cap, remaining supply and single-buy limit. Prior fills by the same participant, protocol fees, project fees and price movement may all reduce actual output. A preset percentage is a minimum quantity relative to that bound. It is not a live quote.

## Returning funds to a contract wallet

In earlier builds, rejection of a native transfer by the payer or treasury reverted settlement. In this router, reveal change, curve-buy change, expiry refunds and late fees try a bounded native transfer first. If it fails, the router deposits the same amount into the wrapper configured by OpenFour Core, checks the minted balance and transfers to the same payee. The recipient balance must rise by exactly that amount. Settlement reverts on a mismatch. The `RefundWrapped` event distinguishes the fee from the payer's refund. A zero commitment ID is reserved for open buys.

This depends on Core returning a working, canonical, one-to-one wrapper. A contract wallet must be able to manage the returned token. Even a payable contract can receive WBNB if its fallback needs more than the native transfer gas allowance. A signed one-time sale still pays native BNB. Choose a compatible receiving wallet. Older immutable routers require a new deployment to acquire the fallback.

The expiry function can be called by anyone on-chain. The UI limits submission to the original payer. No caller can redirect a refund. The order lookup checks a single deposit transaction on the current network. It cannot recreate a lost salt, Merkle witness or signing key.

## What remains observable

- The funding wallet, transaction timing, deposit tier and commitment are public. A tier constrains the possible budget. A relayer sees reveal inputs before inclusion.
- Reveal discloses the submitted budget, minimum and recipient. Both events share a commitment ID. A one-time recipient does not break this link. A sale also publishes its payout address.
- A Groth16 membership proof protects the identity secret. The deterministic per-token nullifier links split reveals, allowing cumulative enforcement. Off-chain enrollment can leak information independently.
- A public order export contains selected event fields. Browser verification checks the configured RPC, router, canonical block hashes, recorded amounts, recipient and accounting. It relies on the RPC and deployment configuration. An encrypted backup has a different purpose and contains sensitive material.

## Release gates

The browser must retain the secret needed to reveal and the one-time key needed to exit. Back up before changing devices. A lost key can strand balances. The relayer may be unavailable or respond late. A queued submission is not proof of inclusion. Reconcile before retrying.

Run the [verification commands](../README.md#verify) including the disposable relay run. Check the [testnet deployment](TESTNET.md) separately. Before considering public funds, obtain an independent review, verify the deployed contracts and wrapper, replace the single-party development proving setup with an independently verifiable ceremony, and rehearse operator recovery and cross-device restoration.
