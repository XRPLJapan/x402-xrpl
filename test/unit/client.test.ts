import { describe, it, expect } from "vitest";
import { decode } from "xrpl";
import { Wallet } from "xrpl";
import BigNumber from "bignumber.js";
import { ExactXrplClientScheme, type XrplLedgerClient } from "../../src/exact/client/scheme";
import { XrplWalletSigner } from "../../src/signer";
import { invoiceIdHash } from "../../src/invoice";

const RLUSD_HEX = "524C555344000000000000000000000000000000";

function fakeLedger(seq = 5, index = 1000, transferRate?: number): XrplLedgerClient {
  return {
    getLedgerIndex: async () => index,
    getSequence: async () => seq,
    getTransferRate: async () => transferRate,
    disconnect: async () => {},
  };
}

describe("ExactXrplClientScheme", () => {
  const wallet = Wallet.generate();
  const signer = new XrplWalletSigner(wallet);
  const payTo = Wallet.generate().classicAddress;
  // NOTE: "rIssuerXYZ" (as in the task brief fixture) is not a valid XRPL classic
  // address (contains 'I', outside the XRPL base58 alphabet), so xrpl v5's
  // wallet.sign() throws "Unknown letter: I" when encoding the Amount.issuer field.
  // Using a real, generated classic address here to keep the signing path valid;
  // all other assertions/logic are unchanged from the brief.
  const issuer = Wallet.generate().classicAddress;

  it("builds and signs an XRP Payment with invoice binding and expiry", async () => {
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => fakeLedger(5, 1000) });
    const res = await scheme.createPaymentPayload(2, {
      scheme: "exact", network: "xrpl:1", asset: "XRP", amount: "1000000",
      payTo, maxTimeoutSeconds: 600, extra: { invoiceId: "INV-1", sourceTag: 804681468 },
    });
    expect(res.payload.invoiceId).toBe("INV-1"); // t54 wire format echoes invoiceId in the payload
    const tx = decode((res.payload as { signedTxBlob: string }).signedTxBlob) as Record<string, unknown>;
    expect(tx.TransactionType).toBe("Payment");
    expect(tx.Account).toBe(wallet.classicAddress);
    expect(tx.Destination).toBe(payTo);
    expect(tx.Amount).toBe("1000000");
    expect(tx.InvoiceID).toBe(invoiceIdHash("INV-1"));
    expect(tx.SourceTag).toBe(804681468);
    expect(tx.LastLedgerSequence).toBe(1000 + 150);
    expect((tx.Flags as number ?? 0) & 0x00020000).toBe(0); // no partial payment
  });

  it("builds an IOU Payment amount object", async () => {
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => fakeLedger() });
    const res = await scheme.createPaymentPayload(2, {
      scheme: "exact", network: "xrpl:1", asset: RLUSD_HEX, amount: "0.01",
      payTo, maxTimeoutSeconds: 60, extra: { invoiceId: "INV-2", sourceTag: 804681468, issuer },
    });
    const tx = decode((res.payload as { signedTxBlob: string }).signedTxBlob) as Record<string, unknown>;
    expect(tx.Amount).toEqual({ currency: RLUSD_HEX, issuer, value: "0.01" });
  });

  it("rejects an unsupported network", async () => {
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => fakeLedger() });
    await expect(
      scheme.createPaymentPayload(2, {
        scheme: "exact", network: "eip155:1", asset: "XRP", amount: "1",
        payTo, maxTimeoutSeconds: 60, extra: { invoiceId: "x", sourceTag: 1 },
      }),
    ).rejects.toThrow(/Unsupported XRPL network/);
  });

  it("rejects an IOU without issuer", async () => {
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => fakeLedger() });
    await expect(
      scheme.createPaymentPayload(2, {
        scheme: "exact", network: "xrpl:1", asset: RLUSD_HEX, amount: "1",
        payTo, maxTimeoutSeconds: 60, extra: { invoiceId: "x", sourceTag: 1 },
      }),
    ).rejects.toThrow(/issuer/);
  });

  it("sets SendMax covering the issuer transfer fee", async () => {
    // TransferRate 1,002,000,000 = 0.2% fee → SendMax = 100 × 1.002 = 100.2
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => fakeLedger(5, 1000, 1_002_000_000) });
    const res = await scheme.createPaymentPayload(2, {
      scheme: "exact", network: "xrpl:1", asset: RLUSD_HEX, amount: "100",
      payTo, maxTimeoutSeconds: 60, extra: { invoiceId: "INV-3", sourceTag: 804681468, issuer },
    });
    const tx = decode((res.payload as { signedTxBlob: string }).signedTxBlob) as Record<string, unknown>;
    expect(tx.SendMax).toEqual({ currency: RLUSD_HEX, issuer, value: "100.2" });
  });

  it("omits SendMax when the issuer charges no transfer fee", async () => {
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => fakeLedger() });
    const res = await scheme.createPaymentPayload(2, {
      scheme: "exact", network: "xrpl:1", asset: RLUSD_HEX, amount: "100",
      payTo, maxTimeoutSeconds: 60, extra: { invoiceId: "INV-4", sourceTag: 804681468, issuer },
    });
    const tx = decode((res.payload as { signedTxBlob: string }).signedTxBlob) as Record<string, unknown>;
    expect(tx.SendMax).toBeUndefined();
  });

  it("computes SendMax exactly at extreme magnitudes", async () => {
    // 1e-20 × 1.002: dividedBy(1e9) rounds at DECIMAL_PLACES=20 and drops the fee
    // portion (so SendMax=Amount), but shiftedBy(-9) is an exponent shift, so it stays exact.
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => fakeLedger(5, 1000, 1_002_000_000) });
    const res = await scheme.createPaymentPayload(2, {
      scheme: "exact", network: "xrpl:1", asset: RLUSD_HEX, amount: "0.00000000000000000001",
      payTo, maxTimeoutSeconds: 60, extra: { invoiceId: "INV-5", sourceTag: 804681468, issuer },
    });
    const tx = decode((res.payload as { signedTxBlob: string }).signedTxBlob) as Record<string, unknown>;
    const sendMax = tx.SendMax as { value: string };
    expect(new BigNumber(sendMax.value).toFixed()).toBe("0.00000000000000000001002");
  });
});
