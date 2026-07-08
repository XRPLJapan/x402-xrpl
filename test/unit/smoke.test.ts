import { describe, it, expect } from "vitest";
import type { XrplExactPayload } from "../../src/types";

describe("package scaffold", () => {
  it("exposes XrplExactPayload shape", () => {
    const p: XrplExactPayload = { signedTxBlob: "AB", invoiceId: "INV-1" };
    expect(p.signedTxBlob).toBe("AB");
    expect(p.invoiceId).toBe("INV-1");
  });
});
