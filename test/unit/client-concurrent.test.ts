import { describe, it, expect } from "vitest";
import { decode, Wallet } from "xrpl";
import { ExactXrplClientScheme, type XrplLedgerClient } from "../../src/exact/client/scheme";
import { XrplWalletSigner } from "../../src/signer";

/**
 * Concurrent same-wallet payments — characterizing the Sequence boundary.
 *
 * `createPaymentPayload` stamps the account's *current* Sequence (read via
 * `getSequence`) onto the Payment; it does not reserve or advance it. XRPL only
 * advances an account's Sequence when a transaction is validated. So if a client
 * fires several `/premium` fetches from ONE wallet concurrently, every payload is
 * built before any of them settles — they all read the same Sequence and produce
 * txns with identical Sequence. On-ledger only the first to validate can win; the
 * rest fail with tefPAST_SEQ.
 *
 * These tests pin that behavior so the limitation is explicit: the library does
 * no sequence management, and concurrent same-wallet payments are unsupported.
 * Sequential pay-then-next (as the example client does) is the safe pattern.
 */

const req = {
  scheme: "exact" as const,
  network: "xrpl:1" as const,
  asset: "XRP",
  amount: "1000000",
  maxTimeoutSeconds: 600,
};

function seqOf(blob: string): number {
  return (decode(blob) as Record<string, unknown>).Sequence as number;
}

describe("ExactXrplClientScheme concurrent same-wallet payments", () => {
  const wallet = Wallet.generate();
  const signer = new XrplWalletSigner(wallet);
  const payTo = Wallet.generate().classicAddress;

  it("stamps the SAME Sequence on concurrent payloads (collision, only one is settleable)", async () => {
    // A ledger whose Sequence never advances mid-flight — realistic, because
    // nothing has settled yet while these payloads are being built.
    let sequenceReads = 0;
    const ledger: XrplLedgerClient = {
      getLedgerIndex: async () => 1000,
      getSequence: async () => {
        sequenceReads += 1;
        return 42;
      },
      getTransferRate: async () => undefined,
      disconnect: async () => {},
    };
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => ledger });

    const N = 10;
    const payloads = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        scheme.createPaymentPayload(2, {
          ...req,
          payTo,
          extra: { invoiceId: `INV-${i}`, sourceTag: 804681468 },
        }),
      ),
    );

    const sequences = payloads.map((p) => seqOf((p.payload as { signedTxBlob: string }).signedTxBlob));
    // Every concurrent payload read and stamped the same Sequence...
    expect(sequences).toEqual(Array(N).fill(42));
    // ...and the account was queried once per payload (no shared reservation).
    expect(sequenceReads).toBe(N);
    // Distinct signed blobs (invoiceId differs) but a single usable Sequence:
    // exactly one of these could ever validate on-ledger.
    expect(new Set(sequences).size).toBe(1);
  });

  it("stamps distinct Sequences when payments are made sequentially (the safe pattern)", async () => {
    // Sequential pay-then-next: each settled tx advances the account Sequence
    // before the next payload is built. Modeled by advancing on each read.
    let sequence = 42;
    const ledger: XrplLedgerClient = {
      getLedgerIndex: async () => 1000,
      getSequence: async () => sequence++,
      getTransferRate: async () => undefined,
      disconnect: async () => {},
    };
    const scheme = new ExactXrplClientScheme(signer, undefined, { connect: async () => ledger });

    const sequences: number[] = [];
    for (let i = 0; i < 5; i++) {
      const p = await scheme.createPaymentPayload(2, {
        ...req,
        payTo,
        extra: { invoiceId: `INV-${i}`, sourceTag: 804681468 },
      });
      sequences.push(seqOf((p.payload as { signedTxBlob: string }).signedTxBlob));
    }

    expect(sequences).toEqual([42, 43, 44, 45, 46]);
    expect(new Set(sequences).size).toBe(5);
  });
});
