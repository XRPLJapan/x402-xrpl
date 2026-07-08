import { Client, decode, deriveAddress, verifySignature, RippledError } from "xrpl";
import BigNumber from "bignumber.js";
import type {
  Network,
  PaymentPayload,
  PaymentRequirements,
  SchemeNetworkFacilitator,
  SettleResponse,
  VerifyResponse,
} from "@x402/core/types";
import type { XrplExactPayload, XrplExtra, XrplRpcConfig } from "../../types";
import { getRpcUrl, isXrplNetwork, XRPL_WILDCARD_CAIP2 } from "../../networks";
import { amountMatches, isXrpAsset, normalizeCurrencyCode, type XrplAmount } from "../../asset";
import { verifyInvoiceBinding } from "../../invoice";

export const PARTIAL_PAYMENT_FLAG = 0x00020000;

/** AccountRoot lsfDisableMaster flag: the master key can no longer sign. */
const LSF_DISABLE_MASTER = 0x00100000;

export interface XrplAccountState {
  xrpDrops: string;
  /** AccountRoot OwnerCount — number of owned ledger objects, drives the owner reserve. */
  ownerCount: number;
  /** AccountRoot Sequence — the next valid sequence number for this account. */
  sequence: number;
  /** Classic address derived from the account's RegularKey, if one is set. */
  regularKey?: string;
  /** True when the account has disabled its master key (lsfDisableMaster). */
  masterKeyDisabled: boolean;
  iou: Array<{ currency: string; issuer: string; value: string }>;
}

/** Ledger reserve requirements, in drops (from the server_state RPC). */
export interface XrplReserves {
  baseDrops: string;
  ownerIncrementDrops: string;
}

export interface XrplAccountView {
  getLedgerIndex(): Promise<number>;
  /**
   * Fetch account state, or null if the account does not exist on ledger.
   * When iouPeer is given, `iou` holds only trustlines with that counterparty
   * (server-side peer filter — immune to account_lines pagination); when
   * omitted, `iou` is empty.
   */
  getAccountState(address: string, iouPeer?: string): Promise<XrplAccountState | null>;
  getReserves(): Promise<XrplReserves>;
  /** The issuer account's TransferRate, or undefined when none is set (no fee). */
  getTransferRate(issuer: string): Promise<number | undefined>;
  submitBlob(blob: string): Promise<{ engineResult: string; validated: boolean; txHash: string }>;
  /**
   * True while the underlying connection is usable. Pooled views are
   * replaced when this returns false. Absent means always alive.
   */
  isAlive?(): boolean;
  disconnect(): Promise<void>;
}

async function defaultConnect(url: string): Promise<XrplAccountView> {
  const client = new Client(url);
  // Without a listener, a transient WSS error re-emitted on the Client
  // EventEmitter crashes the process; request-level failures still surface
  // through the awaited calls below.
  client.on("error", () => {});
  await client.connect();
  return {
    getLedgerIndex: () => client.getLedgerIndex(),
    getAccountState: async (address, iouPeer) => {
      let info;
      try {
        info = await client.request({ command: "account_info", account: address, ledger_index: "current" });
      } catch (err) {
        if (err instanceof RippledError && (err.data as { error?: string } | undefined)?.error === "actNotFound") return null;
        throw err;
      }
      const iou: XrplAccountState["iou"] = [];
      if (iouPeer) {
        const lines = await client.request({ command: "account_lines", account: address, peer: iouPeer, ledger_index: "current" });
        for (const l of lines.result.lines) iou.push({ currency: l.currency, issuer: l.account, value: l.balance });
      }
      return {
        xrpDrops: info.result.account_data.Balance,
        ownerCount: info.result.account_data.OwnerCount,
        sequence: info.result.account_data.Sequence,
        regularKey: info.result.account_data.RegularKey,
        masterKeyDisabled: ((info.result.account_data.Flags ?? 0) & LSF_DISABLE_MASTER) !== 0,
        iou,
      };
    },
    getReserves: async () => {
      const r = await client.request({ command: "server_state" });
      const v = r.result.state.validated_ledger;
      if (!v) throw new Error("server_state response missing validated_ledger");
      return { baseDrops: String(v.reserve_base), ownerIncrementDrops: String(v.reserve_inc) };
    },
    getTransferRate: async (issuer) => {
      const info = await client.request({ command: "account_info", account: issuer, ledger_index: "current" });
      return info.result.account_data.TransferRate;
    },
    submitBlob: async (blob) => {
      const r = await client.submitAndWait(blob);
      const meta = r.result.meta;
      const engineResult = typeof meta === "object" && meta ? meta.TransactionResult : "unknown";
      return { engineResult, validated: r.result.validated ?? false, txHash: r.result.hash };
    },
    isAlive: () => client.isConnected(),
    disconnect: () => client.disconnect(),
  };
}

function fail(reason: string, payer?: string): VerifyResponse {
  return { isValid: false, invalidReason: reason, payer };
}

/**
 * Cryptographically verify the single signature on the blob and return the
 * classic address derived from the signing key, or null if invalid.
 * Multi-signed payloads are rejected — the no-custody flow expects a single
 * presigned transaction. Whether the signer is *authorized* for `Account`
 * (master key or regular key) is checked later against on-ledger state.
 */
function verifiedSignerAddress(tx: Record<string, unknown>, blob: string): string | null {
  const signingPubKey = tx.SigningPubKey;
  if (typeof signingPubKey !== "string" || signingPubKey.length === 0) return null;
  if (Array.isArray(tx.Signers)) return null;
  try {
    if (!verifySignature(blob, signingPubKey)) return null;
    return deriveAddress(signingPubKey);
  } catch {
    return null;
  }
}

/** The signer must be the account's master key (unless disabled) or its regular key. */
function signerAuthorized(signerAddress: string, account: string, state: XrplAccountState): boolean {
  if (signerAddress === account && !state.masterKeyDisabled) return true;
  return state.regularKey !== undefined && signerAddress === state.regularKey;
}

export class ExactXrplFacilitator implements SchemeNetworkFacilitator {
  readonly scheme = "exact";
  readonly caipFamily = XRPL_WILDCARD_CAIP2;

  constructor(
    private readonly opts: { rpcConfig?: XrplRpcConfig; connect?: (url: string) => Promise<XrplAccountView> } = {},
  ) {}

  /** One shared connection per rippled URL; the Promise is stored so concurrent callers share an in-flight connect. */
  private readonly pool = new Map<string, Promise<XrplAccountView>>();

  private async acquireView(url: string): Promise<XrplAccountView> {
    for (let attempt = 0; attempt < 2; attempt++) {
      let entry = this.pool.get(url);
      if (!entry) {
        entry = (this.opts.connect ?? defaultConnect)(url);
        this.pool.set(url, entry);
      }
      let view: XrplAccountView;
      try {
        view = await entry;
      } catch (err) {
        // Never cache a failed connect — the next call must retry.
        if (this.pool.get(url) === entry) this.pool.delete(url);
        throw err;
      }
      if (view.isAlive?.() ?? true) return view;
      // Stale connection: drop it (best effort, exactly once) and retry with a fresh one.
      if (this.pool.get(url) === entry) {
        this.pool.delete(url);
        void view.disconnect().catch(() => {});
      }
    }
    throw new Error(`xrpl connection to ${url} is unavailable`);
  }

  /** Disconnect every pooled connection. Call on shutdown; later verify/settle calls reconnect. */
  async close(): Promise<void> {
    const entries = [...this.pool.values()];
    this.pool.clear();
    await Promise.all(entries.map((p) => p.then((v) => v.disconnect()).catch(() => {})));
  }

  getExtra(_network: Network): Record<string, unknown> | undefined {
    return undefined;
  }

  getSigners(_network: string): string[] {
    return [];
  }

  async verify(payload: PaymentPayload, req: PaymentRequirements): Promise<VerifyResponse> {
    if (payload.x402Version !== 2) return fail("invalid_x402_version");
    if (payload.accepted.scheme !== "exact" || req.scheme !== "exact") return fail("unsupported_scheme");
    if (req.network !== payload.accepted.network) return fail("network_mismatch");
    if (!isXrplNetwork(req.network)) return fail("invalid_network");

    const extra = req.extra as unknown as XrplExtra | undefined;
    if (!extra || typeof extra.invoiceId !== "string") return fail("invalid_requirements");

    const p = payload.payload as Partial<XrplExactPayload>;
    const blob = p.signedTxBlob;
    if (typeof blob !== "string") return fail("invalid_payload");
    if (p.invoiceId !== extra.invoiceId) return fail("invalid_payload");

    let tx: Record<string, unknown>;
    try {
      tx = decode(blob) as Record<string, unknown>;
    } catch {
      return fail("invalid_payload");
    }

    if (tx.TransactionType !== "Payment") return fail("invalid_payload");
    const payer = tx.Account as string | undefined;
    if (!payer) return fail("invalid_payload");
    if (tx.Destination !== req.payTo) return fail("invalid_payload", payer);
    if (((tx.Flags as number) ?? 0) & PARTIAL_PAYMENT_FLAG) return fail("partial_payment_forbidden", payer);

    // xrpl.js submitAndWait refuses txs without LastLedgerSequence (no reliable
    // submission), and an LLS-less tx never expires — require it up front.
    if (typeof tx.LastLedgerSequence !== "number") return fail("missing_last_ledger_sequence", payer);

    if (extra.destinationTag !== undefined && tx.DestinationTag !== extra.destinationTag) {
      return fail("destination_tag_mismatch", payer);
    }
    if (!amountMatches(tx.Amount as XrplAmount, { asset: req.asset, amount: req.amount, issuer: extra.issuer })) {
      // Distinguish asset vs amount mismatch for clearer diagnostics.
      const txIsXrp = typeof tx.Amount === "string";
      if (txIsXrp !== isXrpAsset(req.asset)) return fail("asset_mismatch", payer);
      return fail("amount_mismatch", payer);
    }

    if (!verifyInvoiceBinding(tx as never, extra.invoiceId)) return fail("invoice_binding_missing", payer);

    // `payer` is deliberately omitted on signature failures: until the signer
    // is authenticated, the blob's `Account` field is attacker-controlled and
    // must not be attributed in responses/logs.
    const signerAddress = verifiedSignerAddress(tx, blob);
    if (signerAddress === null) return fail("invalid_signature");

    const view = await this.acquireView(getRpcUrl(req.network, this.opts.rpcConfig));
    const iouPeer = isXrpAsset(req.asset) ? undefined : extra.issuer;
    const state = await view.getAccountState(payer, iouPeer);
    if (state === null) {
      // An unfunded account cannot pay. Attribute the payer only when the
      // master key signed — with no on-ledger state there is no RegularKey
      // to authorize any other signer.
      return fail("account_not_found", signerAddress === payer ? payer : undefined);
    }
    if (!signerAuthorized(signerAddress, payer, state)) return fail("invalid_signature");

    const currentIndex = await view.getLedgerIndex();
    if ((tx.LastLedgerSequence as number) <= currentIndex) {
      return fail("expired", payer);
    }
    // A consumed Sequence can only fail at submit time (tefPAST_SEQ) —
    // reject it up front. Sequence 0 with a TicketSequence is a ticketed
    // tx and does not consume the account sequence. Future sequences are
    // left alone: rippled may queue them.
    const txSequence = tx.Sequence as number | undefined;
    const usesTicket = txSequence === 0 && typeof tx.TicketSequence === "number";
    if (typeof txSequence === "number" && !usesTicket && txSequence < state.sequence) {
      return fail("sequence_too_old", payer);
    }
    if (isXrpAsset(req.asset)) {
      const reserves = await view.getReserves();
      const reserved = BigInt(reserves.baseDrops) + BigInt(reserves.ownerIncrementDrops) * BigInt(state.ownerCount);
      const fee = BigInt(String(tx.Fee ?? "0"));
      const available = BigInt(state.xrpDrops) - reserved - fee;
      if (available < BigInt(req.amount)) return fail("insufficient_funds", payer);
    } else if (payer !== extra.issuer) {
      // The issuer itself needs no trustline — issuing IS the payment.
      const line = state.iou.find(
        (l) => normalizeCurrencyCode(l.currency) === normalizeCurrencyCode(req.asset) && l.issuer === extra.issuer,
      );
      if (!line) return fail("no_trustline", payer);

      // Issuers with a TransferRate take a cut on top of Amount. Without a
      // covering SendMax rippled fails the payment with tecPATH_PARTIAL at
      // settle time, so require it up front; the trustline must also cover
      // the fee-inclusive debit, not just Amount.
      //
      // Exception: XRPL never applies the TransferRate when the payment's
      // destination IS the issuer (redemption) — the trustline is simply
      // extinguished for exactly Amount, so a covering SendMax is neither
      // needed nor required in that case.
      let requiredDebit = new BigNumber(req.amount);
      if (req.payTo !== extra.issuer) {
        const transferRate = await view.getTransferRate(extra.issuer as string);
        if (transferRate !== undefined && transferRate > 1_000_000_000) {
          requiredDebit = requiredDebit.times(transferRate).shiftedBy(-9);
          const sendMax = tx.SendMax as XrplAmount | undefined;
          if (
            typeof sendMax !== "object" || sendMax === null ||
            normalizeCurrencyCode(sendMax.currency) !== normalizeCurrencyCode(req.asset) ||
            sendMax.issuer !== extra.issuer
          ) {
            return fail("missing_send_max", payer);
          }
          if (new BigNumber(sendMax.value).lt(requiredDebit)) return fail("insufficient_send_max", payer);
        }
      }
      if (new BigNumber(line.value).lt(requiredDebit)) return fail("insufficient_funds", payer);
    }
    return { isValid: true, payer };
  }

  async settle(payload: PaymentPayload, req: PaymentRequirements): Promise<SettleResponse> {
    const verifyResult = await this.verify(payload, req);
    if (!verifyResult.isValid) {
      return {
        success: false,
        errorReason: `verify_failed:${verifyResult.invalidReason ?? "unknown"}`,
        transaction: "",
        network: req.network,
        payer: verifyResult.payer,
      };
    }

    const blob = (payload.payload as Partial<XrplExactPayload>).signedTxBlob as string;
    const view = await this.acquireView(getRpcUrl(req.network, this.opts.rpcConfig));
    let result: { engineResult: string; validated: boolean; txHash: string };
    try {
      result = await view.submitBlob(blob);
    } catch (err) {
      // submitAndWait throws on tem/tef preliminary results and on expiry
      // before validation — report, don't leak.
      const message = err instanceof Error ? err.message : String(err);
      return { success: false, errorReason: `submit_error:${message}`, transaction: "", network: req.network, payer: verifyResult.payer };
    }
    if (result.engineResult !== "tesSUCCESS") {
      return { success: false, errorReason: `submit_failed:${result.engineResult}`, transaction: result.txHash, network: req.network, payer: verifyResult.payer };
    }
    if (!result.validated) {
      return { success: false, errorReason: "not_validated", transaction: result.txHash, network: req.network, payer: verifyResult.payer };
    }
    return { success: true, transaction: result.txHash, network: req.network, payer: verifyResult.payer };
  }
}
