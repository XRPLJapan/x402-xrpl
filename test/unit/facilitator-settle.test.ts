import { describe, it, expect } from "vitest";
import type { Transaction } from "xrpl";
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
    submitBlob: async () => ({ engineResult: "tesSUCCESS", validated: true, txHash: "ABC123" }),
    disconnect: async () => {},
    ...overrides,
  };
}
function blob(): string {
  const tx = {
    TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo, Amount: "1000000",
    InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468, Sequence: 1, LastLedgerSequence: 2000,
    Fee: "12", Flags: 0,
  };
  return payer.sign(tx as unknown as Transaction).tx_blob;
}
const req: PaymentRequirements = {
  scheme: "exact", network: "xrpl:1", asset: "XRP", amount: "1000000", payTo,
  maxTimeoutSeconds: 600, extra: { invoiceId: "INV-1", sourceTag: 804681468 },
};
const payload: PaymentPayload = { x402Version: 2, accepted: req, payload: { signedTxBlob: blob(), invoiceId: "INV-1" } };

describe("ExactXrplFacilitator.settle", () => {
  it("submits and returns success with tx hash", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const res = await f.settle(payload, req);
    expect(res).toEqual({ success: true, transaction: "ABC123", network: "xrpl:1", payer: payer.classicAddress });
  });

  it("fails when verify fails", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view() });
    const bad = { ...payload, x402Version: 1 };
    const res = await f.settle(bad, req);
    expect(res.success).toBe(false);
    expect(res.errorReason).toBe("verify_failed:invalid_x402_version");
  });

  it("fails on non-tesSUCCESS engine result", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ submitBlob: async () => ({ engineResult: "tecUNFUNDED_PAYMENT", validated: true, txHash: "X" }) }) });
    const res = await f.settle(payload, req);
    expect(res.success).toBe(false);
    expect(res.errorReason).toBe("submit_failed:tecUNFUNDED_PAYMENT");
  });

  it("fails when not validated", async () => {
    const f = new ExactXrplFacilitator({ connect: async () => view({ submitBlob: async () => ({ engineResult: "tesSUCCESS", validated: false, txHash: "X" }) }) });
    const res = await f.settle(payload, req);
    expect(res.success).toBe(false);
    expect(res.errorReason).toBe("not_validated");
  });

  it("returns a failed SettleResponse when submission throws (expired before validation)", async () => {
    const f = new ExactXrplFacilitator({
      connect: async () => view({
        submitBlob: async () => {
          throw new Error("The latest ledger sequence surpassed the transaction's LastLedgerSequence");
        },
      }),
    });
    const res = await f.settle(payload, req);
    expect(res.success).toBe(false);
    expect(res.errorReason).toMatch(/^submit_error:/);
    expect(res.payer).toBe(payer.classicAddress);
  });

  it("rejects a replayed blob on a second settle once the sequence is consumed", async () => {
    // After the first successful submit the account sequence advances on
    // ledger; the pre-submit verify must catch the replay as sequence_too_old.
    let onLedgerSequence = 1;
    const v = view({
      getAccountState: async () => ({
        xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: onLedgerSequence, iou: [],
      }),
      submitBlob: async () => {
        onLedgerSequence = 2;
        return { engineResult: "tesSUCCESS", validated: true, txHash: "ABC123" };
      },
    });
    const f = new ExactXrplFacilitator({ connect: async () => v });

    const first = await f.settle(payload, req);
    expect(first.success).toBe(true);

    const second = await f.settle(payload, req);
    expect(second.success).toBe(false);
    expect(second.errorReason).toBe("verify_failed:sequence_too_old");
  });
});
