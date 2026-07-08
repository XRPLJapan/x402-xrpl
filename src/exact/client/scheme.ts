import BigNumber from "bignumber.js";
import { Client } from "xrpl";
import type { Payment, Transaction } from "xrpl";
import type {
  PaymentRequirements,
  PaymentPayloadResult,
  SchemeNetworkClient,
} from "@x402/core/types";
import type { XrplExtra, XrplRpcConfig } from "../../types";
import type { XrplSigner } from "../../signer";
import { getRpcUrl, isXrplNetwork, ledgerBufferFromTimeout } from "../../networks";
import { buildXrplAmount, isXrpAsset } from "../../asset";
import { invoiceIdHash } from "../../invoice";

/** Minimal ledger interface used by the client (injectable for tests). */
export interface XrplLedgerClient {
  getLedgerIndex(): Promise<number>;
  getSequence(address: string): Promise<number>;
  /** The issuer account's TransferRate, or undefined when none is set (no fee). */
  getTransferRate(issuer: string): Promise<number | undefined>;
  disconnect(): Promise<void>;
}

async function defaultConnect(url: string): Promise<XrplLedgerClient> {
  const client = new Client(url);
  // Without a listener, a transient WSS error re-emitted on the Client
  // EventEmitter crashes the process; request-level failures still surface
  // through the awaited calls below.
  client.on("error", () => {});
  await client.connect();
  return {
    getLedgerIndex: () => client.getLedgerIndex(),
    getSequence: async (address) => {
      const info = await client.request({ command: "account_info", account: address, ledger_index: "current" });
      return info.result.account_data.Sequence;
    },
    getTransferRate: async (issuer) => {
      const info = await client.request({ command: "account_info", account: issuer, ledger_index: "current" });
      return info.result.account_data.TransferRate;
    },
    disconnect: () => client.disconnect(),
  };
}

export class ExactXrplClientScheme implements SchemeNetworkClient {
  readonly scheme = "exact";

  constructor(
    private readonly signer: XrplSigner,
    private readonly rpcConfig?: XrplRpcConfig,
    private readonly deps: { connect: (url: string) => Promise<XrplLedgerClient> } = { connect: defaultConnect },
  ) {}

  async createPaymentPayload(
    x402Version: number,
    req: PaymentRequirements,
  ): Promise<PaymentPayloadResult> {
    if (!isXrplNetwork(req.network)) throw new Error(`Unsupported XRPL network: ${req.network}`);
    if (req.scheme !== "exact") throw new Error(`Unsupported scheme: ${req.scheme}`);
    const extra = req.extra as unknown as XrplExtra;
    if (!isXrpAsset(req.asset) && !extra.issuer) throw new Error("IOU asset requires an issuer");

    const ledger = await this.deps.connect(getRpcUrl(req.network, this.rpcConfig));
    try {
      const isIou = !isXrpAsset(req.asset);
      const [currentIndex, sequence, transferRate] = await Promise.all([
        ledger.getLedgerIndex(),
        ledger.getSequence(this.signer.address),
        isIou ? ledger.getTransferRate(extra.issuer as string) : Promise.resolve(undefined),
      ]);
      const lastLedgerSequence = currentIndex + ledgerBufferFromTimeout(req.maxTimeoutSeconds);

      const payment: Payment = {
        TransactionType: "Payment",
        Account: this.signer.address,
        Destination: req.payTo,
        Amount: buildXrplAmount({ asset: req.asset, amount: req.amount, issuer: extra.issuer }),
        InvoiceID: invoiceIdHash(extra.invoiceId),
        SourceTag: extra.sourceTag,
        Sequence: sequence,
        LastLedgerSequence: lastLedgerSequence,
        Fee: "12",
        Flags: 0,
      };
      if (extra.destinationTag !== undefined) payment.DestinationTag = extra.destinationTag;

      // TransferRate 1e9 = no fee; above that the issuer takes a cut on top of
      // Amount, so SendMax must cover amount × rate or rippled fails the
      // payment with tecPATH_PARTIAL.
      if (isIou && transferRate !== undefined && transferRate > 1_000_000_000) {
        payment.SendMax = {
          currency: req.asset,
          issuer: extra.issuer as string,
          value: new BigNumber(req.amount)
            .times(transferRate)
            .shiftedBy(-9)
            .precision(15, BigNumber.ROUND_UP)
            .toFixed(),
        };
      }

      const { signedTxBlob } = await this.signer.sign(payment as Transaction);
      // t54's wire format requires invoiceId alongside the blob in the payload.
      return { x402Version, payload: { signedTxBlob, invoiceId: extra.invoiceId } };
    } finally {
      await ledger.disconnect();
    }
  }
}
