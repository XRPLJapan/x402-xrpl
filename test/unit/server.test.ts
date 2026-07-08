import { describe, it, expect } from "vitest";
import { ExactXrplServerScheme } from "../../src/exact/server/scheme";

const RLUSD_HEX = "524C555344000000000000000000000000000000";
const iou = { asset: RLUSD_HEX, issuer: "rIssuer" };

describe("ExactXrplServerScheme", () => {
  it("resolves a dollar price to the default USD IOU 1:1", async () => {
    const s = new ExactXrplServerScheme({ defaultUsdIou: iou });
    await expect(s.parsePrice("$0.10", "xrpl:1")).resolves.toEqual({ asset: RLUSD_HEX, amount: "0.10", extra: { issuer: "rIssuer" } });
    await expect(s.parsePrice(0.1, "xrpl:1")).resolves.toEqual({ asset: RLUSD_HEX, amount: "0.1", extra: { issuer: "rIssuer" } });
  });

  it("passes an explicit AssetAmount through", async () => {
    const s = new ExactXrplServerScheme({});
    await expect(s.parsePrice({ asset: "XRP", amount: "1000000" }, "xrpl:1")).resolves.toEqual({ asset: "XRP", amount: "1000000" });
  });

  it("throws on a dollar price with no default IOU configured", async () => {
    const s = new ExactXrplServerScheme({});
    await expect(s.parsePrice("$1", "xrpl:1")).rejects.toThrow(/defaultUsdIou/);
  });

  it("reports asset decimals", () => {
    const s = new ExactXrplServerScheme({});
    expect(s.getAssetDecimals("XRP", "xrpl:1")).toBe(6);
    expect(s.getAssetDecimals(RLUSD_HEX, "xrpl:1")).toBe(15);
  });

  it("enhances requirements with invoiceId, sourceTag and issuer", async () => {
    const s = new ExactXrplServerScheme({ sourceTag: 999, generateInvoiceId: () => "INV-X", defaultUsdIou: iou });
    const out = await s.enhancePaymentRequirements(
      { scheme: "exact", network: "xrpl:1", asset: RLUSD_HEX, amount: "0.01", payTo: "rDest", maxTimeoutSeconds: 60, extra: { issuer: "rIssuer" } },
      { x402Version: 2, scheme: "exact", network: "xrpl:1" },
      [],
    );
    expect(out.extra).toMatchObject({ invoiceId: "INV-X", sourceTag: 999, issuer: "rIssuer" });
  });

  it("preserves caller-provided invoiceId and sourceTag", async () => {
    const s = new ExactXrplServerScheme({ sourceTag: 999, generateInvoiceId: () => "INV-X", defaultUsdIou: iou });
    const out = await s.enhancePaymentRequirements(
      { scheme: "exact", network: "xrpl:1", asset: RLUSD_HEX, amount: "0.01", payTo: "rDest", maxTimeoutSeconds: 60, extra: { invoiceId: "CALLER-INV", sourceTag: 42, issuer: "rIssuer" } },
      { x402Version: 2, scheme: "exact", network: "xrpl:1" },
      [],
    );
    expect(out.extra).toMatchObject({ invoiceId: "CALLER-INV", sourceTag: 42, issuer: "rIssuer" });
  });

  it("does not inject issuer for an XRP asset", async () => {
    const s = new ExactXrplServerScheme({ generateInvoiceId: () => "INV-X" });
    const out = await s.enhancePaymentRequirements(
      { scheme: "exact", network: "xrpl:1", asset: "XRP", amount: "1000000", payTo: "rDest", maxTimeoutSeconds: 60, extra: { issuer: "rStray" } },
      { x402Version: 2, scheme: "exact", network: "xrpl:1" },
      [],
    );
    expect((out.extra as { issuer?: string }).issuer).toBeUndefined();
  });

  it("flags facilitator network mismatch", () => {
    const s = new ExactXrplServerScheme({});
    expect(s.validateFacilitatorSupport?.("xrpl:1", { x402Version: 2, scheme: "exact", network: "xrpl:0" }, [])).toBeTruthy();
    expect(s.validateFacilitatorSupport?.("xrpl:1", { x402Version: 2, scheme: "exact", network: "xrpl:1" }, [])).toBeFalsy();
  });

  it("flags facilitator scheme mismatch", () => {
    const s = new ExactXrplServerScheme({});
    expect(s.validateFacilitatorSupport?.("xrpl:1", { x402Version: 2, scheme: "upto", network: "xrpl:1" }, [])).toBeTruthy();
  });

  it("flags a non-XRPL network", () => {
    const s = new ExactXrplServerScheme({});
    expect(s.validateFacilitatorSupport?.("eip155:1", { x402Version: 2, scheme: "exact", network: "eip155:1" }, [])).toBeTruthy();
  });
});
