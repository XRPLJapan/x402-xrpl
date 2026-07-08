# Multichain x402 example: XRP / RLUSD / Base Sepolia USDC

One Express resource server offers `GET /premium` behind an x402 v2
paywall with three payment options; a CLI client picks a rail and pays:

| Rail | Ledger | Asset | Facilitator |
|------|--------|-------|-------------|
| `xrp` | XRPL testnet (`xrpl:1`) | XRP (0.1) | self-hosted, `localhost:8402` (this example) |
| `rlusd` | XRPL testnet (`xrpl:1`) | RLUSD IOU ($0.10) | self-hosted, `localhost:8402` (this example) |
| `usdc` | Base Sepolia (`eip155:84532`) | USDC ($0.10) | official `https://x402.org/facilitator` |

The XRPL rails run through `@xrpljapan/x402-xrpl` (this repository);
the USDC rail runs through the official `@x402/evm` package. Both are
registered on the same `x402ResourceServer`, which routes verify/settle
to the right facilitator per network.

## Prerequisites

- Node >= 22, pnpm
- Internet access (XRPL testnet WebSocket + Base Sepolia facilitator)

## Setup

```bash
# 1. Build the parent package (the example depends on file:../..)
cd ../.. && pnpm install && pnpm build && cd examples/multichain

# 2. Install example deps
pnpm install

# 3. Generate wallets, fund via XRPL testnet faucet, set RLUSD trustlines,
#    write .env
pnpm run setup
```

`pnpm run setup` leaves the XRP rail ready immediately. The other two rails
need one manual faucet visit each (addresses are printed by setup):

- RLUSD: https://tryrlusd.com → XRPL Testnet → client XRPL address
- USDC: https://faucet.circle.com → Base Sepolia → client EVM address

## Run

Three terminals (or background the first two):

```bash
pnpm run facilitator   # XRPL facilitator on :8402
pnpm run server        # resource server on :4021
pnpm run client xrp    # or: rlusd | usdc | all
```

Each successful rail prints the fetched content plus the settlement
network and transaction hash decoded from the `PAYMENT-RESPONSE` header.

## Unattended check

```bash
pnpm run smoke   # boots facilitator + server, pays with XRP, asserts success
```

Only the XRP rail is automated — it is the one rail that needs no
manual faucet step.

## How it works

- `src/facilitator.ts` — `x402Facilitator` + `ExactXrplFacilitator`
  exposed over the standard `/supported` `/verify` `/settle` surface.
  Unlike the public t54 facilitator, it settles IOU (RLUSD) payments too.
- `src/server.ts` — one `x402ResourceServer` with two
  `HTTPFacilitatorClient`s (local XRPL + official EVM) and two schemes
  (`ExactXrplServerScheme`, `ExactEvmScheme`). The route declares three
  `accepts`; dollar prices resolve to RLUSD on XRPL (via
  `defaultUsdIou`) and USDC on Base Sepolia. The two XRPL accepts pin a boot-time `invoiceId` — the client pays against the invoiceId from the 402 and the middleware re-derives requirements on the paid retry, so a per-request random id would never match. A production server should mint a per-challenge invoiceId instead.
- `src/client.ts` — `wrapFetchWithPaymentFromConfig` with both scheme
  clients registered; a `paymentRequirementsSelector` picks the accepts
  entry matching the requested rail.
