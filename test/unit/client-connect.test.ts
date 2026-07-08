import { describe, it, expect, vi, beforeEach } from "vitest";
import { Wallet, decode } from "xrpl";
import { ExactXrplClientScheme } from "../../src/exact/client/scheme";
import { XrplWalletSigner } from "../../src/signer";
import type { PaymentRequirements } from "@x402/core/types";

/**
 * Exercises the client's real defaultConnect adapter (the code path used when
 * no `connect` override is given) against a mocked xrpl Client.
 */

const mocks = vi.hoisted(() => ({
  ledgerIndex: 1000,
  sequence: 7,
  clients: [] as Array<{
    url: string;
    disconnected: boolean;
    emit(event: string, ...args: unknown[]): boolean;
  }>,
}));

vi.mock("xrpl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("xrpl")>();
  const { EventEmitter } = await import("node:events");
  class MockClient extends EventEmitter {
    disconnected = false;
    constructor(public url: string) {
      super();
      mocks.clients.push(this);
    }
    async connect() {}
    async disconnect() {
      this.disconnected = true;
    }
    async getLedgerIndex() {
      return mocks.ledgerIndex;
    }
    async request(r: { command: string }) {
      if (r.command === "account_info") {
        return { result: { account_data: { Sequence: mocks.sequence } } };
      }
      throw new Error(`unexpected command ${r.command}`);
    }
  }
  return { ...actual, Client: MockClient };
});

const signer = new XrplWalletSigner(Wallet.generate());
const requirements: PaymentRequirements = {
  scheme: "exact", network: "xrpl:1", asset: "XRP", amount: "1000000",
  payTo: Wallet.generate().classicAddress, maxTimeoutSeconds: 600,
  extra: { invoiceId: "INV-1", sourceTag: 804681468 },
};

beforeEach(() => {
  mocks.clients.length = 0;
});

describe("client defaultConnect adapter", () => {
  it("builds a signed payload through the real Client adapter and disconnects", async () => {
    const scheme = new ExactXrplClientScheme(signer);
    const res = await scheme.createPaymentPayload(2, requirements);
    const tx = decode((res.payload as { signedTxBlob: string }).signedTxBlob);
    expect(tx.Sequence).toBe(mocks.sequence);
    expect(tx.LastLedgerSequence).toBe(mocks.ledgerIndex + 150);
    expect(mocks.clients).toHaveLength(1);
    expect(mocks.clients[0].url).toBe("wss://s.altnet.rippletest.net:51233");
    expect(mocks.clients[0].disconnected).toBe(true);
  });

  it("attaches an error listener so a transient WSS error cannot crash the process", async () => {
    const scheme = new ExactXrplClientScheme(signer);
    await scheme.createPaymentPayload(2, requirements);
    // Node throws ERR_UNHANDLED_ERROR on 'error' emit without a listener.
    expect(() => mocks.clients[0].emit("error", new Error("websocket closed"))).not.toThrow();
  });
});
