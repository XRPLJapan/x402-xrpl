import { describe, it, expect } from "vitest";
import { Wallet, type Transaction } from "xrpl";
import { ExactXrplFacilitator, type XrplAccountView } from "../../src/exact/facilitator/scheme";
import { invoiceIdHash } from "../../src/invoice";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";

/**
 * Connection-pool behavior: one shared connection per URL, in-flight connect
 * sharing, no caching of failed connects, dead-connection replacement, and
 * close()/reconnect. Uses only the injected `connect` seam.
 */

const payer = Wallet.generate();
const payTo = Wallet.generate().classicAddress;

function signedXrpPayment(): string {
  const tx = {
    TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo,
    Amount: "1000000", InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468,
    Sequence: 1, LastLedgerSequence: 2000, Fee: "12", Flags: 0,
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

describe("ExactXrplFacilitator connection pool", () => {
  it("reuses one connection across sequential verify calls", async () => {
    let connects = 0;
    const f = new ExactXrplFacilitator({
      connect: async () => { connects += 1; return view(); },
    });
    expect((await f.verify(payload(signedXrpPayment()), requirements)).isValid).toBe(true);
    expect((await f.verify(payload(signedXrpPayment()), requirements)).isValid).toBe(true);
    expect(connects).toBe(1);
  });

  it("shares a single in-flight connect across concurrent verifies", async () => {
    let connects = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = new ExactXrplFacilitator({
      connect: async () => { connects += 1; await gate; return view(); },
    });
    const p1 = f.verify(payload(signedXrpPayment()), requirements);
    const p2 = f.verify(payload(signedXrpPayment()), requirements);
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.isValid).toBe(true);
    expect(r2.isValid).toBe(true);
    expect(connects).toBe(1);
  });

  it("settle reuses the connection opened by its internal verify", async () => {
    let connects = 0;
    const f = new ExactXrplFacilitator({
      connect: async () => { connects += 1; return view(); },
    });
    const res = await f.settle(payload(signedXrpPayment()), requirements);
    expect(res.success).toBe(true);
    expect(connects).toBe(1);
  });

  it("does not cache a failed connect and retries on the next call", async () => {
    let connects = 0;
    const f = new ExactXrplFacilitator({
      connect: async () => {
        connects += 1;
        if (connects === 1) throw new Error("no route to host");
        return view();
      },
    });
    await expect(f.verify(payload(signedXrpPayment()), requirements)).rejects.toThrow("no route to host");
    const second = await f.verify(payload(signedXrpPayment()), requirements);
    expect(second.isValid).toBe(true);
    expect(connects).toBe(2);
  });

  it("replaces a dead connection and disposes the old one", async () => {
    let connects = 0;
    let alive = true;
    let disconnects = 0;
    const f = new ExactXrplFacilitator({
      connect: async () => {
        connects += 1;
        return view({
          isAlive: () => (connects === 1 ? alive : true),
          disconnect: async () => { disconnects += 1; },
        });
      },
    });
    expect((await f.verify(payload(signedXrpPayment()), requirements)).isValid).toBe(true);
    alive = false;
    expect((await f.verify(payload(signedXrpPayment()), requirements)).isValid).toBe(true);
    expect(connects).toBe(2);
    expect(disconnects).toBe(1);
  });

  it("close() disconnects pooled connections and a later verify reconnects", async () => {
    let connects = 0;
    let disconnects = 0;
    const f = new ExactXrplFacilitator({
      connect: async () => {
        connects += 1;
        return view({ disconnect: async () => { disconnects += 1; } });
      },
    });
    expect((await f.verify(payload(signedXrpPayment()), requirements)).isValid).toBe(true);
    await f.close();
    expect(disconnects).toBe(1);
    await f.close(); // idempotent
    expect(disconnects).toBe(1);
    expect((await f.verify(payload(signedXrpPayment()), requirements)).isValid).toBe(true);
    expect(connects).toBe(2);
  });
});
