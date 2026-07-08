import type {
  AssetAmount,
  Network,
  PaymentRequirements,
  Price,
  SchemeNetworkServer,
  SupportedKind,
} from "@x402/core/types";
import { isXrpAsset } from "../../asset";
import { isXrplNetwork } from "../../networks";

const DEFAULT_SOURCE_TAG = 804681468;

export interface ExactXrplServerOptions {
  /** Default USD-pegged IOU used to resolve dollar-string pricing 1:1. */
  defaultUsdIou?: { asset: string; issuer: string };
  /** SourceTag stamped on requirements. Default 804681468. */
  sourceTag?: number;
  /** Invoice id generator. Default: random UUID. */
  generateInvoiceId?: () => string;
}

export class ExactXrplServerScheme implements SchemeNetworkServer {
  readonly scheme = "exact";
  private readonly opts: Required<Pick<ExactXrplServerOptions, "sourceTag" | "generateInvoiceId">> &
    Pick<ExactXrplServerOptions, "defaultUsdIou">;

  constructor(opts: ExactXrplServerOptions) {
    this.opts = {
      defaultUsdIou: opts.defaultUsdIou,
      sourceTag: opts.sourceTag ?? DEFAULT_SOURCE_TAG,
      generateInvoiceId: opts.generateInvoiceId ?? (() => crypto.randomUUID()),
    };
  }

  async parsePrice(price: Price, _network: Network): Promise<AssetAmount> {
    if (typeof price === "object") return price;
    // Money (string like "$0.10" or number) -> default USD IOU, 1:1.
    if (!this.opts.defaultUsdIou) {
      throw new Error("Dollar pricing requires defaultUsdIou to be configured");
    }
    const amount = String(price).replace(/^\$/, "");
    return { asset: this.opts.defaultUsdIou.asset, amount, extra: { issuer: this.opts.defaultUsdIou.issuer } };
  }

  getAssetDecimals(asset: string, _network: Network): number {
    return isXrpAsset(asset) ? 6 : 15;
  }

  async enhancePaymentRequirements(
    req: PaymentRequirements,
    _kind: SupportedKind,
    _facilitatorExtensions: string[],
  ): Promise<PaymentRequirements> {
    const { issuer, ...restExtra } = req.extra as { issuer?: string };
    const extra: Record<string, unknown> = {
      ...restExtra,
      invoiceId: (req.extra as { invoiceId?: string }).invoiceId ?? this.opts.generateInvoiceId(),
      sourceTag: (req.extra as { sourceTag?: number }).sourceTag ?? this.opts.sourceTag,
    };
    if (!isXrpAsset(req.asset) && issuer) extra.issuer = issuer;
    return { ...req, extra };
  }

  validateFacilitatorSupport(network: Network, kind: SupportedKind, _exts: string[]): string | void {
    if (!isXrplNetwork(network)) return `Network ${network} is not an XRPL network`;
    if (kind.scheme !== "exact") return `Facilitator scheme ${kind.scheme} is not "exact"`;
    if (kind.network !== network) return `Facilitator network ${kind.network} does not match ${network}`;
  }
}
