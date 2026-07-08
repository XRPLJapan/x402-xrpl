import { describe, it, expect } from "vitest";
import * as pkg from "../../src/index";

describe("root exports", () => {
  it("exposes the three scheme classes, signer, and helpers", () => {
    expect(typeof pkg.ExactXrplClientScheme).toBe("function");
    expect(typeof pkg.ExactXrplServerScheme).toBe("function");
    expect(typeof pkg.ExactXrplFacilitator).toBe("function");
    expect(typeof pkg.XrplWalletSigner).toBe("function");
    expect(pkg.XRPL_MAINNET_CAIP2).toBe("xrpl:0");
    expect(pkg.XRPL_TESTNET_CAIP2).toBe("xrpl:1");
  });
});
