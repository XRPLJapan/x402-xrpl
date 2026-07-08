import { describe, it, expect } from "vitest";
import { encode, decode, type Transaction } from "xrpl";
import { Wallet } from "xrpl";
import { ExactXrplFacilitator, type XrplAccountView } from "../../src/exact/facilitator/scheme";
import { invoiceIdHash } from "../../src/invoice";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";

const payer = Wallet.generate();
const payTo = Wallet.generate().classicAddress;

function view(overrides: Partial<XrplAccountView> = {}): XrplAccountView {
  return {
    getLedgerIndex: async () => 1000,
    getAccountState: async () => ({ xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1, iou: [] }),
    getReserves: async () => ({ baseDrops: "1000000", ownerIncrementDrops: "200000" }),
    getTransferRate: async () => undefined,
    submitBlob: async () => ({ engineResult: "tesSUCCESS", validated: true, txHash: "HASH" }),
    disconnect: async () => {},
    ...overrides,
  };
}

function signedXrpPayment(fields: Record<string, unknown> = {}): string {
  const tx = {
    TransactionType: "Payment",
    Account: payer.classicAddress,
    Destination: payTo,
    Amount: "1000000",
    InvoiceID: invoiceIdHash("INV-1"),
    SourceTag: 804681468,
    Sequence: 1,
    LastLedgerSequence: 2000,
    Fee: "12",
    Flags: 0,
    ...fields,
  };
  return payer.sign(tx as unknown as Transaction).tx_blob;
}

const requirements: PaymentRequirements = {
  scheme: "exact", network: "xrpl:1", asset: "XRP", amount: "1000000",
  payTo, maxTimeoutSeconds: 600, extra: { invoiceId: "INV-1", sourceTag: 804681468 },
};
const payload = (blob: string): PaymentPayload => ({
  x402Version: 2, accepted: requirements, payload: { signedTxBlob: blob, invoiceId: "INV-1" },
});

const RLUSD = "524C555344000000000000000000000000000000";
const iouIssuer = Wallet.generate().classicAddress;
function signedIouPayment(fields: Record<string, unknown> = {}): string {
  const tx = {
    TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo,
    Amount: { currency: RLUSD, issuer: iouIssuer, value: "1.5" },
    InvoiceID: invoiceIdHash("INV-IOU"), SourceTag: 804681468, Sequence: 1,
    LastLedgerSequence: 2000, Fee: "12", Flags: 0, ...fields,
  };
  return payer.sign(tx as unknown as Transaction).tx_blob;
}
const iouRequirements: PaymentRequirements = {
  scheme: "exact", network: "xrpl:1", asset: RLUSD, amount: "1.5",
  payTo, maxTimeoutSeconds: 600, extra: { invoiceId: "INV-IOU", sourceTag: 804681468, issuer: iouIssuer },
};
const iouPayload = (blob: string): PaymentPayload => ({ x402Version: 2, accepted: iouRequirements, payload: { signedTxBlob: blob, invoiceId: "INV-IOU" } });

describe("ExactXrplFacilitator.verify", () => {
  it("accepts a well-formed XRP payment", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const res = await f.verify(payload(signedXrpPayment()), requirements);
    expect(res).toEqual({ isValid: true, payer: payer.classicAddress });
  });

  it("rejects a dummy/invalid TxnSignature without attributing a payer", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const blob = encode({
      TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo,
      Amount: "1000000", InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468,
      Sequence: 1, LastLedgerSequence: 2000, Fee: "12", Flags: 0,
      SigningPubKey: payer.publicKey, TxnSignature: "30450221",
    } as unknown as Transaction);
    const res = await f.verify(payload(blob), requirements);
    expect(res.invalidReason).toBe("invalid_signature");
    expect(res.payer).toBeUndefined();
  });

  it("rejects a forged Account signed by an unauthorized key", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const attacker = Wallet.generate();
    const victim = Wallet.generate().classicAddress;
    const blob = attacker.sign({
      TransactionType: "Payment", Account: victim, Destination: payTo,
      Amount: "1000000", InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468,
      Sequence: 1, LastLedgerSequence: 2000, Fee: "12", Flags: 0,
    } as unknown as Transaction).tx_blob;
    const res = await f.verify(payload(blob), requirements);
    expect(res.invalidReason).toBe("invalid_signature");
    // The forged Account must not be attributed as payer.
    expect(res.payer).toBeUndefined();
  });

  it("accepts a payment signed with the account's regular key", async () => {
    const regular = Wallet.generate();
    const f = new ExactXrplFacilitator({
      connect: async () => view({
        getAccountState: async () => ({
          xrpDrops: "100000000", ownerCount: 0, regularKey: regular.classicAddress, masterKeyDisabled: true, sequence: 1, iou: [],
        }),
      }),
    });
    const blob = regular.sign({
      TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo,
      Amount: "1000000", InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468,
      Sequence: 1, LastLedgerSequence: 2000, Fee: "12", Flags: 0,
    } as unknown as Transaction).tx_blob;
    expect(await f.verify(payload(blob), requirements)).toEqual({ isValid: true, payer: payer.classicAddress });
  });

  it("rejects a master-key signature when the master key is disabled", async () => {
    const f = new ExactXrplFacilitator({
      connect: async () => view({
        getAccountState: async () => ({ xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: true, sequence: 1, iou: [] }),
      }),
    });
    const res = await f.verify(payload(signedXrpPayment()), requirements);
    expect(res.invalidReason).toBe("invalid_signature");
    expect(res.payer).toBeUndefined();
  });

  it("rejects a payload missing invoiceId", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const p: PaymentPayload = {
      x402Version: 2, accepted: requirements, payload: { signedTxBlob: signedXrpPayment() },
    };
    expect((await f.verify(p, requirements)).invalidReason).toBe("invalid_payload");
  });

  it("advertises no signers and no extra (no custody)", () => {
    const f = new ExactXrplFacilitator();
    expect(f.caipFamily).toBe("xrpl:*");
    expect(f.getSigners("xrpl:1")).toEqual([]);
    expect(f.getExtra("xrpl:1")).toBeUndefined();
  });

  it("rejects wrong x402Version", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const res = await f.verify({ ...payload(signedXrpPayment()), x402Version: 1 }, requirements);
    expect(res.isValid).toBe(false);
    expect(res.invalidReason).toBe("invalid_x402_version");
  });

  it("rejects destination mismatch", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const res = await f.verify(payload(signedXrpPayment({ Destination: Wallet.generate().classicAddress })), requirements);
    expect(res.invalidReason).toBe("invalid_payload");
  });

  it("rejects amount mismatch", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const res = await f.verify(payload(signedXrpPayment({ Amount: "999999" })), requirements);
    expect(res.invalidReason).toBe("amount_mismatch");
  });

  it("rejects partial payment flag", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const res = await f.verify(payload(signedXrpPayment({ Flags: 0x00020000 })), requirements);
    expect(res.invalidReason).toBe("partial_payment_forbidden");
  });

  it("rejects a payment without LastLedgerSequence (unbounded validity)", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const tx = {
      TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo,
      Amount: "1000000", InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468,
      Sequence: 1, Fee: "12", Flags: 0,
    };
    const blob = payer.sign(tx as unknown as Transaction).tx_blob;
    const res = await f.verify(payload(blob), requirements);
    expect(res.invalidReason).toBe("missing_last_ledger_sequence");
    expect(res.payer).toBe(payer.classicAddress);
  });

  it("rejects missing invoice binding", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const res = await f.verify(payload(signedXrpPayment({ InvoiceID: invoiceIdHash("OTHER") })), requirements);
    expect(res.invalidReason).toBe("invoice_binding_missing");
  });

  it("rejects expired LastLedgerSequence", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ getLedgerIndex: async () => 5000 }) });
    const res = await f.verify(payload(signedXrpPayment({ LastLedgerSequence: 2000 })), requirements);
    expect(res.invalidReason).toBe("expired");
  });

  it("rejects insufficient XRP balance", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ getAccountState: async () => ({ xrpDrops: "5", ownerCount: 0, masterKeyDisabled: false, sequence: 1, iou: [] }) }) });
    const res = await f.verify(payload(signedXrpPayment()), requirements);
    expect(res.invalidReason).toBe("insufficient_funds");
  });

  it("rejects LastLedgerSequence equal to current index (expiry boundary)", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ getLedgerIndex: async () => 2000 }) });
    expect((await f.verify(payload(signedXrpPayment({ LastLedgerSequence: 2000 })), requirements)).invalidReason).toBe("expired");
  });

  it("rejects unsupported scheme", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const p = payload(signedXrpPayment());
    expect((await f.verify({ ...p, accepted: { ...p.accepted, scheme: "upto" } }, requirements)).invalidReason).toBe("unsupported_scheme");
  });

  it("rejects network mismatch", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    expect((await f.verify(payload(signedXrpPayment()), { ...requirements, network: "xrpl:0" })).invalidReason).toBe("network_mismatch");
  });

  it("rejects a non-XRPL network", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const p = payload(signedXrpPayment());
    expect((await f.verify({ ...p, accepted: { ...p.accepted, network: "eip155:1" } }, { ...requirements, network: "eip155:1" })).invalidReason).toBe("invalid_network");
  });

  it("rejects an undecodable blob", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    expect((await f.verify(payload("ZZZZ"), requirements)).invalidReason).toBe("invalid_payload");
  });

  it("rejects a non-Payment transaction", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const blob = encode({ TransactionType: "AccountSet", Account: payer.classicAddress, Sequence: 1, Fee: "12", SigningPubKey: payer.publicKey, TxnSignature: "30450221" } as unknown as Transaction);
    expect((await f.verify(payload(blob), requirements)).invalidReason).toBe("invalid_payload");
  });

  it("rejects asset mismatch (IOU tx when XRP expected)", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    expect((await f.verify(payload(signedXrpPayment({ Amount: { currency: RLUSD, issuer: iouIssuer, value: "1" } })), requirements)).invalidReason).toBe("asset_mismatch");
  });

  it("accepts a valid IOU payment", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ getAccountState: async () => ({ xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1, iou: [{ currency: RLUSD, issuer: iouIssuer, value: "10" }] }) }) });
    expect(await f.verify(iouPayload(signedIouPayment()), iouRequirements)).toEqual({ isValid: true, payer: payer.classicAddress });
  });

  it("rejects IOU with no trustline", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ getAccountState: async () => ({ xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1, iou: [] }) }) });
    expect((await f.verify(iouPayload(signedIouPayment()), iouRequirements)).invalidReason).toBe("no_trustline");
  });

  it("rejects IOU with insufficient trustline balance", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ getAccountState: async () => ({ xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1, iou: [{ currency: RLUSD, issuer: iouIssuer, value: "0.5" }] }) }) });
    expect((await f.verify(iouPayload(signedIouPayment()), iouRequirements)).invalidReason).toBe("insufficient_funds");
  });

  it("rejects a payment missing the required DestinationTag", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const req2: PaymentRequirements = {
      ...requirements,
      extra: { invoiceId: "INV-1", sourceTag: 804681468, destinationTag: 7 },
    };
    const res = await f.verify({ ...payload(signedXrpPayment()), accepted: req2 }, req2);
    expect(res.invalidReason).toBe("destination_tag_mismatch");
    expect(res.payer).toBe(payer.classicAddress);
  });

  it("accepts a payment carrying the required DestinationTag", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const req2: PaymentRequirements = {
      ...requirements,
      extra: { invoiceId: "INV-1", sourceTag: 804681468, destinationTag: 7 },
    };
    const res = await f.verify(
      { ...payload(signedXrpPayment({ DestinationTag: 7 })), accepted: req2 },
      req2,
    );
    expect(res).toEqual({ isValid: true, payer: payer.classicAddress });
  });

  it("rejects requirements without extra instead of throwing", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const bare = { ...requirements, extra: undefined } as unknown as PaymentRequirements;
    const res = await f.verify({ ...payload(signedXrpPayment()), accepted: bare }, bare);
    expect(res.invalidReason).toBe("invalid_requirements");
  });

  it("rejects a payload whose invoiceId echo mismatches the requirements", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const p: PaymentPayload = {
      x402Version: 2, accepted: requirements,
      payload: { signedTxBlob: signedXrpPayment(), invoiceId: "OTHER" },
    };
    const res = await f.verify(p, requirements);
    expect(res.invalidReason).toBe("invalid_payload");
  });

  it("rejects an XRP payment that would dip into the base reserve", async () => {
    // balance 2,000,000 − reserve 1,000,000 − fee 12 = 999,988 available < 1,000,000
    const f = new ExactXrplFacilitator({
      connect: async () => view({
        getAccountState: async () => ({ xrpDrops: "2000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1, iou: [] }),
      }),
    });
    expect((await f.verify(payload(signedXrpPayment()), requirements)).invalidReason).toBe("insufficient_funds");
  });

  it("counts the owner reserve in the XRP balance check (exact boundary)", async () => {
    // needed = amount 1,000,000 + base 1,000,000 + 2 × 200,000 owner + fee 12 = 2,400,012
    const at = new ExactXrplFacilitator({
      connect: async () => view({
        getAccountState: async () => ({ xrpDrops: "2400012", ownerCount: 2, masterKeyDisabled: false, sequence: 1, iou: [] }),
      }),
    });
    expect((await at.verify(payload(signedXrpPayment()), requirements)).isValid).toBe(true);

    const below = new ExactXrplFacilitator({
      connect: async () => view({
        getAccountState: async () => ({ xrpDrops: "2400011", ownerCount: 2, masterKeyDisabled: false, sequence: 1, iou: [] }),
      }),
    });
    expect((await below.verify(payload(signedXrpPayment()), requirements)).invalidReason).toBe("insufficient_funds");
  });

  it("returns account_not_found when the payer account does not exist on ledger", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ getAccountState: async () => null }) });
    const res = await f.verify(payload(signedXrpPayment()), requirements);
    expect(res.invalidReason).toBe("account_not_found");
    // Master-key signature was verified, so attribution is cryptographically sound.
    expect(res.payer).toBe(payer.classicAddress);
  });

  it("passes the issuer as the trustline peer filter (pagination safety)", async () => {
    let seenPeer: string | undefined;
    const f = new ExactXrplFacilitator({
      connect: async () => view({
        getAccountState: async (_addr, iouPeer) => {
          seenPeer = iouPeer;
          return { xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1, iou: [{ currency: RLUSD, issuer: iouIssuer, value: "10" }] };
        },
      }),
    });
    await f.verify(iouPayload(signedIouPayment()), iouRequirements);
    expect(seenPeer).toBe(iouIssuer);
  });

  it("accepts an IOU payment from the issuer itself without a trustline", async () => {
    const issuerWallet = Wallet.generate();
    const req2: PaymentRequirements = {
      ...iouRequirements,
      extra: { invoiceId: "INV-IOU", sourceTag: 804681468, issuer: issuerWallet.classicAddress },
    };
    const blob = issuerWallet.sign({
      TransactionType: "Payment", Account: issuerWallet.classicAddress, Destination: payTo,
      Amount: { currency: RLUSD, issuer: issuerWallet.classicAddress, value: "1.5" },
      InvoiceID: invoiceIdHash("INV-IOU"), SourceTag: 804681468, Sequence: 1,
      LastLedgerSequence: 2000, Fee: "12", Flags: 0,
    } as unknown as Transaction).tx_blob;
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const res = await f.verify(
      { x402Version: 2, accepted: req2, payload: { signedTxBlob: blob, invoiceId: "INV-IOU" } },
      req2,
    );
    expect(res).toEqual({ isValid: true, payer: issuerWallet.classicAddress });
  });

  it("rejects a Sequence already consumed on-ledger", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({
      getAccountState: async () => ({ xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 5, iou: [] }),
    }) });
    const res = await f.verify(payload(signedXrpPayment({ Sequence: 1 })), requirements);
    expect(res.invalidReason).toBe("sequence_too_old");
    expect(res.payer).toBe(payer.classicAddress);
  });

  it("accepts a ticketed payment (Sequence 0 + TicketSequence) regardless of account sequence", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({
      getAccountState: async () => ({ xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 5, iou: [] }),
    }) });
    const blob = signedXrpPayment({ Sequence: 0, TicketSequence: 3 });
    expect(await f.verify(payload(blob), requirements)).toEqual({ isValid: true, payer: payer.classicAddress });
  });

  describe("IOU transfer fee (issuer TransferRate)", () => {
    // TransferRate 1,002,000,000 = 0.2% fee → required debit = 1.5 × 1.002 = 1.503
    const feeView = (overrides: Partial<XrplAccountView> = {}) =>
      view({
        getTransferRate: async () => 1_002_000_000,
        getAccountState: async () => ({
          xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1,
          iou: [{ currency: RLUSD, issuer: iouIssuer, value: "10" }],
        }),
        ...overrides,
      });

    it("rejects a fee-charging IOU payment without SendMax", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => feeView() });
      const res = await f.verify(iouPayload(signedIouPayment()), iouRequirements);
      expect(res.invalidReason).toBe("missing_send_max");
    });

    it("accepts when SendMax covers amount × rate", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => feeView() });
      const blob = signedIouPayment({ SendMax: { currency: RLUSD, issuer: iouIssuer, value: "1.503" } });
      expect(await f.verify(iouPayload(blob), iouRequirements)).toEqual({ isValid: true, payer: payer.classicAddress });
    });

    it("rejects when SendMax is below amount × rate", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => feeView() });
      const blob = signedIouPayment({ SendMax: { currency: RLUSD, issuer: iouIssuer, value: "1.5" } });
      expect((await f.verify(iouPayload(blob), iouRequirements)).invalidReason).toBe("insufficient_send_max");
    });

    it("rejects a SendMax in a different asset", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => feeView() });
      const OTHER = "5553444300000000000000000000000000000000"; // "USDC"
      const blob = signedIouPayment({ SendMax: { currency: OTHER, issuer: iouIssuer, value: "99" } });
      expect((await f.verify(iouPayload(blob), iouRequirements)).invalidReason).toBe("missing_send_max");
    });

    it("rejects when the trustline covers Amount but not the fee", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => feeView({
        getAccountState: async () => ({
          xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1,
          iou: [{ currency: RLUSD, issuer: iouIssuer, value: "1.5" }],
        }),
      }) });
      const blob = signedIouPayment({ SendMax: { currency: RLUSD, issuer: iouIssuer, value: "1.503" } });
      expect((await f.verify(iouPayload(blob), iouRequirements)).invalidReason).toBe("insufficient_funds");
    });

    it("accepts a redemption payment to the issuer without SendMax despite a TransferRate", async () => {
      // XRPL never applies the issuer's TransferRate when Destination IS the
      // issuer (redemption) — the trustline is simply extinguished for
      // exactly Amount, so no SendMax should be required and the trustline
      // requirement should not be inflated by the rate.
      const f = new ExactXrplFacilitator({
        connect: async () => feeView({
          getAccountState: async () => ({
            xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1,
            iou: [{ currency: RLUSD, issuer: iouIssuer, value: "1.5" }],
          }),
        }),
      });
      const req2: PaymentRequirements = { ...iouRequirements, payTo: iouIssuer };
      const blob = payer.sign({
        TransactionType: "Payment", Account: payer.classicAddress, Destination: iouIssuer,
        Amount: { currency: RLUSD, issuer: iouIssuer, value: "1.5" },
        InvoiceID: invoiceIdHash("INV-IOU"), SourceTag: 804681468, Sequence: 1,
        LastLedgerSequence: 2000, Fee: "12", Flags: 0,
      } as unknown as Transaction).tx_blob;
      const res = await f.verify(
        { x402Version: 2, accepted: req2, payload: { signedTxBlob: blob, invoiceId: "INV-IOU" } },
        req2,
      );
      expect(res).toEqual({ isValid: true, payer: payer.classicAddress });
    });

    it("accepts a TransferRate of exactly 1_000_000_000 (no-fee sentinel) without SendMax", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => feeView({ getTransferRate: async () => 1_000_000_000 }) });
      expect(await f.verify(iouPayload(signedIouPayment()), iouRequirements)).toEqual({ isValid: true, payer: payer.classicAddress });
    });

    it("rejects a string (XRP-typed) SendMax on a fee-charging IOU payment", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => feeView() });
      const blob = signedIouPayment({ SendMax: "1503000" });
      expect((await f.verify(iouPayload(blob), iouRequirements)).invalidReason).toBe("missing_send_max");
    });
  });

  describe("single-signature enforcement and payload hardening", () => {
    it("rejects a multi-signed payload", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => view() });
      const blob = payer.sign({
        TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo,
        Amount: "1000000", InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468,
        Sequence: 1, LastLedgerSequence: 2000, Fee: "12", Flags: 0,
      } as unknown as Transaction, true).tx_blob;
      const res = await f.verify(payload(blob), requirements);
      expect(res.invalidReason).toBe("invalid_signature");
      expect(res.payer).toBeUndefined();
    });

    it("rejects a single-signed blob that also carries a Signers array", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => view() });
      const tx = decode(signedXrpPayment()) as Record<string, unknown>;
      const other = Wallet.generate();
      tx.Signers = [{ Signer: { Account: other.classicAddress, SigningPubKey: other.publicKey, TxnSignature: "AA" } }];
      const res = await f.verify(payload(encode(tx as never)), requirements);
      expect(res.invalidReason).toBe("invalid_signature");
      expect(res.payer).toBeUndefined();
    });

    it("rejects a blob without a SigningPubKey", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => view() });
      const tx = decode(signedXrpPayment()) as Record<string, unknown>;
      delete tx.SigningPubKey;
      const res = await f.verify(payload(encode(tx as never)), requirements);
      expect(res.invalidReason).toBe("invalid_signature");
      expect(res.payer).toBeUndefined();
    });

    it("rejects a Payment without an Account field", async () => {
      const f = new ExactXrplFacilitator({ connect: async () => view() });
      const tx = decode(signedXrpPayment()) as Record<string, unknown>;
      delete tx.Account;
      const res = await f.verify(payload(encode(tx as never)), requirements);
      expect(res.invalidReason).toBe("invalid_payload");
      expect(res.payer).toBeUndefined();
    });

    it("does not attribute a payer on account_not_found when the signer is not the master key", async () => {
      const f = new ExactXrplFacilitator({
        connect: async () => view({ getAccountState: async () => null }),
      });
      const attacker = Wallet.generate();
      const victim = Wallet.generate().classicAddress;
      const blob = attacker.sign({
        TransactionType: "Payment", Account: victim, Destination: payTo,
        Amount: "1000000", InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468,
        Sequence: 1, LastLedgerSequence: 2000, Fee: "12", Flags: 0,
      } as unknown as Transaction).tx_blob;
      const res = await f.verify(payload(blob), requirements);
      expect(res.invalidReason).toBe("account_not_found");
      expect(res.payer).toBeUndefined();
    });
  });
});
