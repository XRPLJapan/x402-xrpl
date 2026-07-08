import { Wallet } from "xrpl";
import type { Transaction } from "xrpl";

export type { Transaction };

/** Abstraction over a key holder that can sign XRPL transactions. */
export interface XrplSigner {
  /** The signer's XRPL classic address (r...). */
  readonly address: string;
  /** Sign a (fully-populated) transaction, returning the signed blob and its hash. */
  sign(tx: Transaction): Promise<{ signedTxBlob: string; hash: string }>;
}

/** Default XrplSigner backed by an xrpl.js Wallet (family seed or Wallet instance). */
export class XrplWalletSigner implements XrplSigner {
  private readonly wallet: Wallet;

  constructor(seedOrWallet: string | Wallet) {
    this.wallet = typeof seedOrWallet === "string" ? Wallet.fromSeed(seedOrWallet) : seedOrWallet;
  }

  get address(): string {
    return this.wallet.classicAddress;
  }

  async sign(tx: Transaction): Promise<{ signedTxBlob: string; hash: string }> {
    const { tx_blob, hash } = this.wallet.sign(tx);
    return { signedTxBlob: tx_blob, hash };
  }
}
