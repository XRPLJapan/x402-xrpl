import { describe, it, expect, vi, beforeEach } from "vitest";
import { Wallet, RippledError, type Transaction } from "xrpl";
import { ExactXrplFacilitator } from "../../src/exact/facilitator/scheme";
import { invoiceIdHash } from "../../src/invoice";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";

/**
 * Exercises the real defaultConnect adapter (the code path used when no
 * `connect` override is given) against a mocked xrpl Client: RPC response
 * mapping, actNotFound handling, and disconnect-on-failure.
 */

const mocks = vi.hoisted(() => ({
  request: undefined as ((r: { command: string; account?: string; peer?: string }) => unknown) | undefined,
  submitAndWait: undefined as ((blob: string) => unknown) | undefined,
  ledgerIndex: 1000,
  clients: [] as Array<{
    url: string;
    connected: boolean;
    disconnected: boolean;
    emit(event: string, ...args: unknown[]): boolean;
  }>,
}));

vi.mock("xrpl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("xrpl")>();
  const { EventEmitter } = await import("node:events");
  class MockClient extends EventEmitter {
    connected = false;
    disconnected = false;
    constructor(public url: string) {
      super();
      mocks.clients.push(this);
    }
    async connect() {
      this.connected = true;
    }
    async disconnect() {
      this.disconnected = true;
    }
    isConnected() {
      return this.connected && !this.disconnected;
    }
    async getLedgerIndex() {
      return mocks.ledgerIndex;
    }
    async request(r: { command: string }) {
      return mocks.request!(r);
    }
    async submitAndWait(blob: string) {
      return mocks.submitAndWait!(blob);
    }
  }
  return { ...actual, Client: MockClient };
});

const payer = Wallet.generate();
const payTo = Wallet.generate().classicAddress;

function signedXrpPayment(fields: Record<string, unknown> = {}): string {
  const tx = {
    TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo,
    Amount: "1000000", InvoiceID: invoiceIdHash("INV-1"), SourceTag: 804681468,
    Sequence: 1, LastLedgerSequence: 2000, Fee: "12", Flags: 0, ...fields,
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

function accountInfo(fields: Record<string, unknown> = {}) {
  return { result: { account_data: { Balance: "100000000", OwnerCount: 0, Sequence: 1, Flags: 0, ...fields } } };
}
const serverState = { result: { state: { validated_ledger: { reserve_base: 1000000, reserve_inc: 200000 } } } };

beforeEach(() => {
  mocks.clients.length = 0;
  mocks.ledgerIndex = 1000;
  mocks.request = undefined;
  mocks.submitAndWait = undefined;
});

describe("defaultConnect adapter", () => {
  it("verifies through the real Client adapter and reuses the pooled connection", async () => {
    mocks.request = (r) => {
      if (r.command === "account_info") return accountInfo();
      if (r.command === "server_state") return serverState;
      throw new Error(`unexpected command ${r.command}`);
    };
    const f = new ExactXrplFacilitator();
    const res = await f.verify(payload(signedXrpPayment()), requirements);
    expect(res).toEqual({ isValid: true, payer: payer.classicAddress });
    const res2 = await f.verify(payload(signedXrpPayment()), requirements);
    expect(res2.isValid).toBe(true);
    expect(mocks.clients).toHaveLength(1);
    expect(mocks.clients[0].url).toBe("wss://s.altnet.rippletest.net:51233");
    expect(mocks.clients[0].disconnected).toBe(false);
  });

  it("maps an actNotFound RPC error to account_not_found", async () => {
    mocks.request = (r) => {
      if (r.command === "account_info") throw new RippledError("Account not found.", { error: "actNotFound" });
      throw new Error(`unexpected command ${r.command}`);
    };
    const f = new ExactXrplFacilitator();
    const res = await f.verify(payload(signedXrpPayment()), requirements);
    expect(res.invalidReason).toBe("account_not_found");
    expect(res.payer).toBe(payer.classicAddress);
  });

  it("propagates non-actNotFound RPC errors without dropping the pooled connection", async () => {
    mocks.request = () => {
      throw new Error("connection dropped");
    };
    const f = new ExactXrplFacilitator();
    await expect(f.verify(payload(signedXrpPayment()), requirements)).rejects.toThrow("connection dropped");
    expect(mocks.clients[0].disconnected).toBe(false);
  });

  it("throws when server_state lacks a validated_ledger", async () => {
    mocks.request = (r) => {
      if (r.command === "account_info") return accountInfo();
      if (r.command === "server_state") return { result: { state: {} } };
      throw new Error(`unexpected command ${r.command}`);
    };
    const f = new ExactXrplFacilitator();
    await expect(f.verify(payload(signedXrpPayment()), requirements)).rejects.toThrow(
      "server_state response missing validated_ledger",
    );
    expect(mocks.clients[0].disconnected).toBe(false);
  });

  it("settles by mapping the submitAndWait result", async () => {
    mocks.request = (r) => {
      if (r.command === "account_info") return accountInfo();
      if (r.command === "server_state") return serverState;
      throw new Error(`unexpected command ${r.command}`);
    };
    mocks.submitAndWait = () => ({
      result: { meta: { TransactionResult: "tesSUCCESS" }, validated: true, hash: "CAFE1234" },
    });
    const f = new ExactXrplFacilitator();
    const res = await f.settle(payload(signedXrpPayment()), requirements);
    expect(res).toEqual({ success: true, transaction: "CAFE1234", network: "xrpl:1", payer: payer.classicAddress });
  });

  it("reports an unknown engine result when submitAndWait returns a non-object meta", async () => {
    mocks.request = (r) => {
      if (r.command === "account_info") return accountInfo();
      if (r.command === "server_state") return serverState;
      throw new Error(`unexpected command ${r.command}`);
    };
    mocks.submitAndWait = () => ({ result: { meta: "unavailable", validated: true, hash: "CAFE1234" } });
    const f = new ExactXrplFacilitator();
    const res = await f.settle(payload(signedXrpPayment()), requirements);
    expect(res.success).toBe(false);
    expect(res.errorReason).toBe("submit_failed:unknown");
  });

  it("fetches IOU trustlines with the issuer peer filter and the issuer TransferRate", async () => {
    const RLUSD = "524C555344000000000000000000000000000000";
    const issuer = Wallet.generate().classicAddress;
    const iouReq: PaymentRequirements = {
      scheme: "exact", network: "xrpl:1", asset: RLUSD, amount: "1.5",
      payTo, maxTimeoutSeconds: 600, extra: { invoiceId: "INV-IOU", sourceTag: 804681468, issuer },
    };
    const blob = payer.sign({
      TransactionType: "Payment", Account: payer.classicAddress, Destination: payTo,
      Amount: { currency: RLUSD, issuer, value: "1.5" },
      SendMax: { currency: RLUSD, issuer, value: "1.51" },
      InvoiceID: invoiceIdHash("INV-IOU"), SourceTag: 804681468, Sequence: 1,
      LastLedgerSequence: 2000, Fee: "12", Flags: 0,
    } as unknown as Transaction).tx_blob;

    let linesPeer: string | undefined;
    mocks.request = (r) => {
      if (r.command === "account_info" && r.account === payer.classicAddress) return accountInfo();
      if (r.command === "account_info" && r.account === issuer) return accountInfo({ TransferRate: 1_005_000_000 });
      if (r.command === "account_lines") {
        linesPeer = r.peer;
        return { result: { lines: [{ currency: RLUSD, account: issuer, balance: "10" }] } };
      }
      throw new Error(`unexpected command ${r.command}`);
    };
    const f = new ExactXrplFacilitator();
    const res = await f.verify(
      { x402Version: 2, accepted: iouReq, payload: { signedTxBlob: blob, invoiceId: "INV-IOU" } },
      iouReq,
    );
    expect(res).toEqual({ isValid: true, payer: payer.classicAddress });
    expect(linesPeer).toBe(issuer);
  });

  it("attaches an error listener so a transient WSS error cannot crash the process", async () => {
    mocks.request = (r) => {
      if (r.command === "account_info") return accountInfo();
      if (r.command === "server_state") return serverState;
      throw new Error(`unexpected command ${r.command}`);
    };
    const f = new ExactXrplFacilitator();
    await f.verify(payload(signedXrpPayment()), requirements);
    // Node throws ERR_UNHANDLED_ERROR on 'error' emit without a listener.
    expect(() => mocks.clients[0].emit("error", new Error("websocket closed"))).not.toThrow();
  });

  it("propagates a verify-time connection failure", async () => {
    const f = new ExactXrplFacilitator({
      connect: async () => { throw new Error("no route to host"); },
    });
    await expect(f.verify(payload(signedXrpPayment()), requirements)).rejects.toThrow("no route to host");
  });

  it("propagates a connection failure when the pooled connection dies and reconnect fails", async () => {
    let connects = 0;
    const f = new ExactXrplFacilitator({
      connect: async () => {
        connects += 1;
        if (connects === 2) throw new Error("facilitator lost connectivity");
        return {
          getLedgerIndex: async () => 1000,
          getAccountState: async () => ({ xrpDrops: "100000000", ownerCount: 0, masterKeyDisabled: false, sequence: 1, iou: [] }),
          getReserves: async () => ({ baseDrops: "1000000", ownerIncrementDrops: "200000" }),
          getTransferRate: async () => undefined,
          submitBlob: async () => ({ engineResult: "tesSUCCESS", validated: true, txHash: "X" }),
          disconnect: async () => {},
          isAlive: () => false, // dies immediately after first use
        };
      },
    });
    // First verify succeeds on attempt 1's fresh view (isAlive is only
    // consulted on pool reuse); the next call sees a dead view, drops it,
    // and the reconnect attempt fails.
    await expect(f.settle(payload(signedXrpPayment()), requirements)).rejects.toThrow("facilitator lost connectivity");
  });
});
