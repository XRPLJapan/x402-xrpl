import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactXrplServerScheme } from "@xrpljapan/x402-xrpl";
import {
  EVM_FACILITATOR_URL,
  EVM_NETWORK,
  FACILITATOR_PORT,
  RLUSD_CURRENCY_HEX,
  RLUSD_TESTNET_ISSUER,
  SERVER_PORT,
  XRPL_NETWORK,
  loadEnv,
} from "./config.js";

const env = loadEnv();

// invoiceId must be stable across requests: the client pays against the
// invoiceId from the 402, and the middleware re-derives requirements on the
// paid retry — a per-request random id would never match.
const invoiceId = crypto.randomUUID();

const resourceServer = new x402ResourceServer([
  new HTTPFacilitatorClient({ url: `http://localhost:${FACILITATOR_PORT}` }),
  new HTTPFacilitatorClient({ url: EVM_FACILITATOR_URL }),
])
  .register(
    XRPL_NETWORK,
    new ExactXrplServerScheme({
      defaultUsdIou: { asset: RLUSD_CURRENCY_HEX, issuer: RLUSD_TESTNET_ISSUER },
    }),
  )
  .register(EVM_NETWORK, new ExactEvmScheme());

const app = express();

app.use(
  paymentMiddleware(
    {
      "GET /premium": {
        description: "Multichain premium content: pay with XRP, RLUSD, or USDC",
        accepts: [
          {
            scheme: "exact",
            network: XRPL_NETWORK,
            payTo: env.serverXrplAddress,
            // 0.1 XRP, expressed in drops (dollar pricing is IOU-only on XRPL).
            price: { asset: "XRP", amount: "100000" },
            extra: { invoiceId },
          },
          {
            scheme: "exact",
            network: XRPL_NETWORK,
            payTo: env.serverXrplAddress,
            price: "$0.10", // resolves to RLUSD via defaultUsdIou
            extra: { invoiceId },
          },
          {
            scheme: "exact",
            network: EVM_NETWORK,
            payTo: env.serverEvmAddress,
            price: "$0.10", // resolves to USDC on Base Sepolia
          },
        ],
      },
    },
    resourceServer,
  ),
);

app.get("/premium", (req, res) => {
  res.json({
    report: "Access granted: this is the paid multichain content.",
    paidAt: new Date().toISOString(),
  });
});

app.listen(SERVER_PORT, () => {
  console.log(`Resource server listening on http://localhost:${SERVER_PORT}`);
  console.log(`Paid route: GET /premium (XRP | RLUSD | Base Sepolia USDC)`);
});
