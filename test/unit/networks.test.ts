import { describe, it, expect } from "vitest";
import { isXrplNetwork, getRpcUrl, ledgerBufferFromTimeout, XRPL_MAINNET_CAIP2, XRPL_TESTNET_CAIP2 } from "../../src/networks";

describe("networks", () => {
  it("recognizes XRPL CAIP-2 networks", () => {
    expect(isXrplNetwork(XRPL_MAINNET_CAIP2)).toBe(true);
    expect(isXrplNetwork(XRPL_TESTNET_CAIP2)).toBe(true);
    expect(isXrplNetwork("eip155:1")).toBe(false);
    expect(isXrplNetwork("xrpl:99")).toBe(false);
  });
  it("returns default rippled URL per network and honors override", () => {
    expect(getRpcUrl(XRPL_MAINNET_CAIP2)).toMatch(/^wss:\/\//);
    expect(getRpcUrl(XRPL_TESTNET_CAIP2)).toContain("altnet");
    expect(getRpcUrl(XRPL_MAINNET_CAIP2, { rpcUrl: "wss://custom" })).toBe("wss://custom");
  });
  it("throws on unknown network", () => {
    expect(() => getRpcUrl("xrpl:99" as never)).toThrow();
  });
  it("computes ledger buffer from timeout", () => {
    expect(ledgerBufferFromTimeout(4)).toBe(1);
    expect(ledgerBufferFromTimeout(600)).toBe(150);
    expect(ledgerBufferFromTimeout(1)).toBe(1);
  });
});
