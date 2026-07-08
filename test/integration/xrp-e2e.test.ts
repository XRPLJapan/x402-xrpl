import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "xrpl";
import { ExactXrplClientScheme } from "../../src/exact/client/scheme";
import { ExactXrplFacilitator } from "../../src/exact/facilitator/scheme";
import { XrplWalletSigner } from "../../src/signer";
import { fundedWallet, TESTNET_WSS, T54_TESTNET_FACILITATOR, facilitatorPost } from "./helpers";
import type { PaymentRequirements } from "@x402/core/types";

const RUN = process.env.RUN_XRPL_INTEGRATION === "1";

describe.skipIf(!RUN)("XRP e2e on testnet", () => {
  let client: Client;
  let signer: XrplWalletSigner;
  let payTo: string;

  beforeAll(async () => {
    client = new Client(TESTNET_WSS);
    await client.connect();
    const payer = await fundedWallet(client);
    const dest = await fundedWallet(client);
    signer = new XrplWalletSigner(payer);
    payTo = dest.classicAddress;
  }, 120000);

  afterAll(async () => {
    await client?.disconnect();
  });

  function requirements(invoiceId: string): PaymentRequirements {
    return {
      scheme: "exact", network: "xrpl:1", asset: "XRP", amount: "1000000",
      payTo, maxTimeoutSeconds: 600, extra: { invoiceId, sourceTag: 804681468 },
    };
  }

  it("settles through the self-hosted facilitator", async () => {
    const clientScheme = new ExactXrplClientScheme(signer);
    const facilitator = new ExactXrplFacilitator();
    try {
      const req = requirements("INV-selfhost-" + Date.now());
      const { payload } = await clientScheme.createPaymentPayload(2, req);
      const full = { x402Version: 2, accepted: req, payload };

      const verify = await facilitator.verify(full, req);
      expect(verify.isValid).toBe(true);

      const settle = await facilitator.settle(full, req);
      expect(settle.success).toBe(true);
      expect(settle.transaction).toMatch(/^[0-9A-F]{64}$/i);
    } finally {
      await facilitator.close();
    }
  }, 120000);

  it("is accepted by the t54 testnet facilitator (interop)", async () => {
    const clientScheme = new ExactXrplClientScheme(signer);
    const req = requirements("INV-t54-" + Date.now());
    const { payload } = await clientScheme.createPaymentPayload(2, req);
    const body = { x402Version: 2, paymentPayload: { x402Version: 2, accepted: req, payload }, paymentRequirements: req };

    const verify = await facilitatorPost(T54_TESTNET_FACILITATOR, "/verify", body);
    expect(verify.status).toBe(200);
    expect((verify.json as { isValid: boolean }).isValid).toBe(true);

    const settle = await facilitatorPost(T54_TESTNET_FACILITATOR, "/settle", body);
    expect((settle.json as { success: boolean }).success).toBe(true);
  }, 120000);
});
