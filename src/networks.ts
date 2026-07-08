import type { Network } from "@x402/core/types";
import type { XrplRpcConfig } from "./types";

export const XRPL_MAINNET_CAIP2 = "xrpl:0";
export const XRPL_TESTNET_CAIP2 = "xrpl:1";
export const XRPL_WILDCARD_CAIP2 = "xrpl:*";

/** Average XRPL ledger close time; used to convert seconds -> LastLedgerSequence buffer. */
export const AVG_LEDGER_CLOSE_SECONDS = 4;

const DEFAULT_RPC_URLS: ReadonlyMap<string, string> = new Map([
  [XRPL_MAINNET_CAIP2, "wss://xrplcluster.com"],
  [XRPL_TESTNET_CAIP2, "wss://s.altnet.rippletest.net:51233"],
]);

export function isXrplNetwork(network: string): boolean {
  return DEFAULT_RPC_URLS.has(network);
}

export function getRpcUrl(network: Network, config?: XrplRpcConfig): string {
  if (config?.rpcUrl) return config.rpcUrl;
  const url = DEFAULT_RPC_URLS.get(network);
  if (!url) throw new Error(`Unsupported XRPL network: ${network}`);
  return url;
}

/** Number of ledgers to add to the current index to honor maxTimeoutSeconds. */
export function ledgerBufferFromTimeout(maxTimeoutSeconds: number): number {
  return Math.max(1, Math.ceil(maxTimeoutSeconds / AVG_LEDGER_CLOSE_SECONDS));
}
