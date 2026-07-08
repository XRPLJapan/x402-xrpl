import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client, Wallet } from "xrpl";
import { ExactXrplClientScheme } from "../../src/exact/client/scheme";
import { ExactXrplFacilitator } from "../../src/exact/facilitator/scheme";
import { XrplWalletSigner } from "../../src/signer";
import { STANDALONE_WSS, fundFromGenesis, startLedgerTicker } from "./standalone-helpers";
import type { PaymentRequirements } from "@x402/core/types";

const RUN = process.env.RUN_XRPL_STANDALONE === "1";
const rpcConfig = { rpcUrl: STANDALONE_WSS };

describe.skipIf(!RUN)("XRP e2e on local standalone rippled", () => {
  let client: Client;
  let stopTicker: (() => void) | undefined;
  let payer: Wallet;
  let payTo: string;

  beforeAll(async () => {
    client = new Client(STANDALONE_WSS);
    await client.connect();
    stopTicker = startLedgerTicker(client);
    payer = await fundFromGenesis(client);
    payTo = (await fundFromGenesis(client)).classicAddress;
  }, 60000);

  afterAll(async () => {
    stopTicker?.();
    await client?.disconnect();
  });

  function requirements(invoiceId: string, maxTimeoutSeconds = 600): PaymentRequirements {
    return {
      scheme: "exact", network: "xrpl:1", asset: "XRP", amount: "1000000",
      payTo, maxTimeoutSeconds, extra: { invoiceId, sourceTag: 804681468 },
    };
  }

  it("settles, then rejects a replay of the same blob", async () => {
    const clientScheme = new ExactXrplClientScheme(new XrplWalletSigner(payer), rpcConfig);
    const facilitator = new ExactXrplFacilitator({ rpcConfig });
    try {
      const req = requirements("INV-standalone-settle");
      const { payload } = await clientScheme.createPaymentPayload(2, req);
      const full = { x402Version: 2, accepted: req, payload };

      const verify = await facilitator.verify(full, req);
      expect(verify.isValid).toBe(true);

      const settle = await facilitator.settle(full, req);
      expect(settle.success).toBe(true);
      expect(settle.transaction).toMatch(/^[0-9A-F]{64}$/i);

      // The sequence is now consumed on the real ledger: a replayed blob must
      // die in the pre-submit verify, not reach submission.
      const replay = await facilitator.settle(full, req);
      expect(replay.success).toBe(false);
      expect(replay.errorReason).toBe("verify_failed:sequence_too_old");
    } finally {
      await facilitator.close();
    }
  }, 60000);

  it("rejects an expired payment at verify", async () => {
    const clientScheme = new ExactXrplClientScheme(new XrplWalletSigner(payer), rpcConfig);
    const facilitator = new ExactXrplFacilitator({ rpcConfig });
    try {
      // maxTimeoutSeconds 4 → LastLedgerSequence = current + 1; the ticker
      // closes a ledger every ~500ms, so 3s later the tx is past its window.
      const req = requirements("INV-standalone-expiry", 4);
      const { payload } = await clientScheme.createPaymentPayload(2, req);
      await new Promise((r) => setTimeout(r, 3000));

      const res = await facilitator.verify({ x402Version: 2, accepted: req, payload }, req);
      expect(res.isValid).toBe(false);
      expect(res.invalidReason).toBe("expired");
    } finally {
      await facilitator.close();
    }
  }, 60000);
});
