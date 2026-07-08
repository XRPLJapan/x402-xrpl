/**
 * 40-hex currency codes are case-insensitive representations of the same
 * 160-bit value; 3-char ISO codes are case-SENSITIVE distinct currencies.
 */
export function normalizeCurrencyCode(code: string): string {
  return /^[0-9a-fA-F]{40}$/.test(code) ? code.toUpperCase() : code;
}

export function isXrpAsset(asset: string): boolean {
  return asset === "XRP";
}

/** Standard 3-char ISO codes pass through; longer symbols become a 160-bit (40-hex) code. */
export function encodeCurrencyCode(symbol: string): string {
  if (symbol.length <= 3) return symbol.toUpperCase();
  const hex = Buffer.from(symbol, "ascii").toString("hex").toUpperCase();
  return hex.padEnd(40, "0");
}

export function decodeCurrencyCode(code: string): string {
  if (code.length <= 3) return code.toUpperCase();
  const trimmed = code.replace(/0+$/, "");
  const bytes = Buffer.from(trimmed.length % 2 ? trimmed + "0" : trimmed, "hex");
  return bytes.toString("ascii").replace(/\0+$/, "");
}

import BigNumber from "bignumber.js";

export type XrplAmount = string | { currency: string; issuer: string; value: string };

export function buildXrplAmount(req: { asset: string; amount: string; issuer?: string }): XrplAmount {
  if (isXrpAsset(req.asset)) return req.amount;
  if (!req.issuer) throw new Error("IOU asset requires an issuer");
  return { currency: req.asset, issuer: req.issuer, value: req.amount };
}

/** Compare a decoded tx Amount against requirements. IOU values compared as exact decimals. */
export function amountMatches(txAmount: XrplAmount, req: { asset: string; amount: string; issuer?: string }): boolean {
  if (isXrpAsset(req.asset)) {
    return typeof txAmount === "string" && txAmount === req.amount;
  }
  if (typeof txAmount === "string") return false;
  return (
    normalizeCurrencyCode(txAmount.currency) === normalizeCurrencyCode(req.asset) &&
    txAmount.issuer === req.issuer &&
    new BigNumber(txAmount.value).eq(req.amount)
  );
}
