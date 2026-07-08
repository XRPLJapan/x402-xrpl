/** The x402 `payload` object for the XRPL exact scheme. */
export interface XrplExactPayload {
  /** Signed XRPL Payment transaction as a hex blob. */
  signedTxBlob: string;
  /**
   * Invoice identifier echoed alongside the blob.
   * Required by the t54 facilitator wire format; the binding inside the
   * signed transaction (InvoiceID/Memo) remains the source of truth.
   */
  invoiceId: string;
}

/** The `extra` object carried in PaymentRequirements for the XRPL exact scheme. */
export interface XrplExtra {
  /** Unique invoice identifier the signed tx must commit to (replay protection). */
  invoiceId: string;
  /** XRPL SourceTag stamped on the Payment. Default 804681468. */
  sourceTag: number;
  /** IOU issuer classic address. Present only for IOU assets. */
  issuer?: string;
  /** Optional XRPL DestinationTag. */
  destinationTag?: number;
}

/** RPC configuration for connecting to a rippled node. */
export interface XrplRpcConfig {
  /** Override the default rippled WebSocket URL for the network. */
  rpcUrl?: string;
}
