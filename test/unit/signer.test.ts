import { describe, it, expect } from "vitest";
import { Wallet } from "xrpl";
import { XrplWalletSigner } from "../../src/signer";

describe("XrplWalletSigner", () => {
  const wallet = Wallet.generate();

  it("exposes the classic address", () => {
    const signer = new XrplWalletSigner(wallet);
    expect(signer.address).toBe(wallet.classicAddress);
  });

  it("accepts a family seed and signs a Payment into a blob + hash", async () => {
    const funded = Wallet.generate();
    const signer = new XrplWalletSigner(funded.seed!);
    const signed = await signer.sign({
      TransactionType: "Payment",
      Account: funded.classicAddress,
      Destination: Wallet.generate().classicAddress,
      Amount: "1000000",
      Sequence: 1,
      Fee: "12",
      LastLedgerSequence: 100,
      SigningPubKey: "",
    });
    expect(signed.signedTxBlob).toMatch(/^[0-9A-F]+$/i);
    expect(signed.hash).toMatch(/^[0-9A-F]{64}$/i);
  });
});
