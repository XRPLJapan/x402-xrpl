import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client, Wallet } from "xrpl";
import { ExactXrplClientScheme } from "../../src/exact/client/scheme";
import { ExactXrplFacilitator } from "../../src/exact/facilitator/scheme";
import { XrplWalletSigner } from "../../src/signer";
import { encodeCurrencyCode } from "../../src/asset";
import { fundedWallet, TESTNET_WSS, T54_TESTNET_FACILITATOR, facilitatorPost } from "./helpers";
import type { PaymentRequirements } from "@x402/core/types";

const RUN = process.env.RUN_XRPL_INTEGRATION === "1";
const CURRENCY = encodeCurrencyCode("TST"); // 3-char passthrough "TST"

describe.skipIf(!RUN)("IOU e2e on testnet", () => {
  let client: Client;
  let issuer: Wallet;
  let payer: Wallet;
  let payTo: string;

  beforeAll(async () => {
    client = new Client(TESTNET_WSS);
    await client.connect();
    issuer = await fundedWallet(client);
    payer = await fundedWallet(client);
    const dest = await fundedWallet(client);
    payTo = dest.classicAddress;

    // XRPL requires the issuer to enable DefaultRipple (asfDefaultRipple = 8) so
    // issued-currency balances can ripple through to the destination. This must be
    // set BEFORE the trust lines are created, since DefaultRipple only governs the
    // default no-ripple state of subsequently-created trust lines.
    const setFlag = await client.autofill({
      TransactionType: "AccountSet",
      Account: issuer.classicAddress,
      SetFlag: 8,
    });
    await client.submitAndWait(issuer.sign(setFlag).tx_blob);

    // Payer + destination trust the issuer for CURRENCY.
    for (const w of [payer, dest]) {
      const trustSet = await client.autofill({
        TransactionType: "TrustSet", Account: w.classicAddress,
        LimitAmount: { currency: CURRENCY, issuer: issuer.classicAddress, value: "1000000" },
      });
      await client.submitAndWait(w.sign(trustSet).tx_blob);
    }
    // Issuer sends the payer some CURRENCY to spend.
    const pay = await client.autofill({
      TransactionType: "Payment", Account: issuer.classicAddress, Destination: payer.classicAddress,
      Amount: { currency: CURRENCY, issuer: issuer.classicAddress, value: "100" },
    });
    await client.submitAndWait(issuer.sign(pay).tx_blob);
  }, 120000);

  afterAll(async () => {
    await client?.disconnect();
  });

  function requirements(invoiceId: string): PaymentRequirements {
    return {
      scheme: "exact", network: "xrpl:1", asset: CURRENCY, amount: "1.5",
      payTo, maxTimeoutSeconds: 600, extra: { invoiceId, sourceTag: 804681468, issuer: issuer.classicAddress },
    };
  }

  it("settles an IOU payment through the self-hosted facilitator", async () => {
    const clientScheme = new ExactXrplClientScheme(new XrplWalletSigner(payer));
    const facilitator = new ExactXrplFacilitator();
    try {
      const req = requirements("INV-iou-" + Date.now());
      const { payload } = await clientScheme.createPaymentPayload(2, req);
      const full = { x402Version: 2, accepted: req, payload };

      const verify = await facilitator.verify(full, req);
      expect(verify.isValid).toBe(true);

      const settle = await facilitator.settle(full, req);
      expect(settle.success).toBe(true);
    } finally {
      await facilitator.close();
    }
  }, 120000);

  // 2026-07-04: t54 testnet rejects IOU assets on /verify: {"isValid":false,"invalidReason":"unsupported_payment_features","payer":"rEd6czdwvAzPJsCWEegvnpwMEuAQ6cXyCF"}
  // (HTTP 200; XRP interop against the same facilitator passes, so this is scheme-specific,
  // not a wire-format bug on our side) — skip until t54 adds IOU support.
  it.skip("is accepted by the t54 testnet facilitator (IOU interop)", async () => {
    const clientScheme = new ExactXrplClientScheme(new XrplWalletSigner(payer));
    const req = requirements("INV-iou-t54-" + Date.now());
    const { payload } = await clientScheme.createPaymentPayload(2, req);
    const body = {
      x402Version: 2,
      paymentPayload: { x402Version: 2, accepted: req, payload },
      paymentRequirements: req,
    };

    const verify = await facilitatorPost(T54_TESTNET_FACILITATOR, "/verify", body);
    expect(verify.status).toBe(200);
    expect((verify.json as { isValid: boolean }).isValid).toBe(true);

    const settle = await facilitatorPost(T54_TESTNET_FACILITATOR, "/settle", body);
    expect((settle.json as { success: boolean }).success).toBe(true);
  }, 120000);
});
