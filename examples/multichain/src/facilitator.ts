import express from "express";
import { x402Facilitator } from "@x402/core/facilitator";
import { ExactXrplFacilitator } from "@xrpljapan/x402-xrpl";
import { FACILITATOR_PORT, XRPL_NETWORK, XRPL_TESTNET_WSS } from "./config.js";

const xrplScheme = new ExactXrplFacilitator({ rpcConfig: { rpcUrl: XRPL_TESTNET_WSS } });
const facilitator = new x402Facilitator().register([XRPL_NETWORK], xrplScheme);

const app = express();
app.use(express.json());

app.get("/supported", (_req, res) => {
  res.json(facilitator.getSupported());
});

app.post("/verify", async (req, res) => {
  const { paymentPayload, paymentRequirements } = req.body ?? {};
  try {
    res.json(await facilitator.verify(paymentPayload, paymentRequirements));
  } catch (err) {
    res.json({
      isValid: false,
      invalidReason: "unexpected_verify_error",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
});

app.post("/settle", async (req, res) => {
  const { paymentPayload, paymentRequirements } = req.body ?? {};
  try {
    res.json(await facilitator.settle(paymentPayload, paymentRequirements));
  } catch (err) {
    res.json({
      success: false,
      errorReason: "unexpected_settle_error",
      errorMessage: err instanceof Error ? err.message : String(err),
      transaction: "",
      network: XRPL_NETWORK,
    });
  }
});

// Malformed request bodies (e.g. invalid JSON) must still produce the
// 200 + protocol-shaped JSON contract that HTTPFacilitatorClient expects.
app.use(
  (err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (req.path === "/settle") {
      res.json({
        success: false,
        errorReason: "malformed_request",
        errorMessage: err.message,
        transaction: "",
        network: XRPL_NETWORK,
      });
    } else {
      res.json({ isValid: false, invalidReason: "malformed_request", errorMessage: err.message });
    }
  },
);

app.listen(FACILITATOR_PORT, () => {
  console.log(`XRPL facilitator listening on http://localhost:${FACILITATOR_PORT}`);
  console.log(`Supported kinds: ${JSON.stringify(facilitator.getSupported().kinds)}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void xrplScheme.close().finally(() => process.exit(0));
  });
}
