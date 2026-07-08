import { describe, it, expect } from "vitest";
import { Wallet } from "xrpl";
import { ExactXrplClientScheme, type XrplLedgerClient } from "../../src/exact/client/scheme";
import { XrplWalletSigner, type XrplSigner } from "../../src/signer";
import type { PaymentRequirements } from "@x402/core/types";

const wallet = Wallet.generate();
const signer = new XrplWalletSigner(wallet);
const payTo = Wallet.generate().classicAddress;
const req: PaymentRequirements = {
  scheme: "exact", network: "xrpl:1", asset: "XRP", amount: "1000000",
  payTo, maxTimeoutSeconds: 600, extra: { invoiceId: "INV-1", sourceTag: 804681468 },
};

function ledger(overrides: Partial<XrplLedgerClient> = {}): XrplLedgerClient {
  return {
    getLedgerIndex: async () => 1000,
    getSequence: async () => 5,
    getTransferRate: async () => undefined,
    disconnect: async () => {},
    ...overrides,
  };
}

describe("ExactXrplClientScheme failure handling", () => {
  it("propagates a connection failure", async () => {
    const scheme = new ExactXrplClientScheme(signer, undefined, {
      connect: async () => { throw new Error("connection refused"); },
    });
    await expect(scheme.createPaymentPayload(2, req)).rejects.toThrow("connection refused");
  });

  it("disconnects when a ledger call fails mid-build", async () => {
    let disconnected = false;
    const scheme = new ExactXrplClientScheme(signer, undefined, {
      connect: async () => ledger({
        getSequence: async () => { throw new Error("socket dropped"); },
        disconnect: async () => { disconnected = true; },
      }),
    });
    await expect(scheme.createPaymentPayload(2, req)).rejects.toThrow("socket dropped");
    expect(disconnected).toBe(true);
  });

  it("disconnects when the signer fails", async () => {
    let disconnected = false;
    const failingSigner: XrplSigner = {
      address: wallet.classicAddress,
      sign: async () => { throw new Error("signer unavailable"); },
    };
    const scheme = new ExactXrplClientScheme(failingSigner, undefined, {
      connect: async () => ledger({ disconnect: async () => { disconnected = true; } }),
    });
    await expect(scheme.createPaymentPayload(2, req)).rejects.toThrow("signer unavailable");
    expect(disconnected).toBe(true);
  });
});
