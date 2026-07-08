import { describe, it, expect } from "vitest";
import { isXrpAsset, encodeCurrencyCode, decodeCurrencyCode, buildXrplAmount, amountMatches } from "../../src/asset";

const RLUSD_HEX = "524C555344000000000000000000000000000000";

describe("asset", () => {
  it("detects XRP asset", () => {
    expect(isXrpAsset("XRP")).toBe(true);
    expect(isXrpAsset(RLUSD_HEX)).toBe(false);
  });
  it("encodes/decodes non-standard currency codes to 40-hex", () => {
    expect(encodeCurrencyCode("RLUSD")).toBe(RLUSD_HEX);
    expect(decodeCurrencyCode(RLUSD_HEX)).toBe("RLUSD");
  });
  it("passes through standard 3-char codes", () => {
    expect(encodeCurrencyCode("USD")).toBe("USD");
    expect(decodeCurrencyCode("USD")).toBe("USD");
  });
  it("builds XRP amount as drops string", () => {
    expect(buildXrplAmount({ asset: "XRP", amount: "1000000" })).toBe("1000000");
  });
  it("builds IOU amount as object", () => {
    expect(buildXrplAmount({ asset: RLUSD_HEX, amount: "0.01", issuer: "rIssuer" })).toEqual({
      currency: RLUSD_HEX, issuer: "rIssuer", value: "0.01",
    });
  });
  it("throws when an IOU asset has no issuer", () => {
    expect(() => buildXrplAmount({ asset: RLUSD_HEX, amount: "0.01" })).toThrow(/issuer/);
  });
  it("matches XRP amount exactly", () => {
    expect(amountMatches("1000000", { asset: "XRP", amount: "1000000" })).toBe(true);
    expect(amountMatches("999999", { asset: "XRP", amount: "1000000" })).toBe(false);
  });
  it("matches IOU amount by currency+issuer+value", () => {
    const tx = { currency: RLUSD_HEX, issuer: "rIssuer", value: "0.010" };
    expect(amountMatches(tx, { asset: RLUSD_HEX, amount: "0.01", issuer: "rIssuer" })).toBe(true);
    expect(amountMatches(tx, { asset: RLUSD_HEX, amount: "0.02", issuer: "rIssuer" })).toBe(false);
    expect(amountMatches(tx, { asset: RLUSD_HEX, amount: "0.01", issuer: "rOther" })).toBe(false);
  });
  it("rejects IOU tx amount when XRP expected", () => {
    expect(amountMatches({ currency: RLUSD_HEX, issuer: "r", value: "1" }, { asset: "XRP", amount: "1" })).toBe(false);
  });
});

describe("currency code normalization", () => {
  const issuer = "rExampleIssuerAddress";

  it("matches 40-hex currency codes case-insensitively", () => {
    expect(
      amountMatches(
        { currency: RLUSD_HEX, issuer, value: "1" },
        { asset: RLUSD_HEX.toLowerCase(), amount: "1", issuer },
      ),
    ).toBe(true);
  });

  it("keeps 3-char ISO codes case-sensitive (usd and USD are different XRPL currencies)", () => {
    expect(
      amountMatches(
        { currency: "USD", issuer, value: "1" },
        { asset: "usd", amount: "1", issuer },
      ),
    ).toBe(false);
  });
});
