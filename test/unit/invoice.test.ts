import { describe, it, expect } from "vitest";
import { invoiceIdHash, buildInvoiceMemo, verifyInvoiceBinding } from "../../src/invoice";

describe("invoice binding", () => {
  it("hashes invoiceId to uppercase 64-char hex", () => {
    const h = invoiceIdHash("INV-abc123");
    expect(h).toMatch(/^[0-9A-F]{64}$/);
    expect(invoiceIdHash("INV-abc123")).toBe(h); // deterministic
    expect(invoiceIdHash("other")).not.toBe(h);
  });
  it("builds a MemoData memo with hex(utf-8(invoiceId))", () => {
    const memo = buildInvoiceMemo("INV-1");
    expect(memo.Memo.MemoData).toBe(Buffer.from("INV-1", "utf8").toString("hex").toUpperCase());
  });
  it("verifies binding via InvoiceID field", () => {
    const tx = { InvoiceID: invoiceIdHash("INV-1") };
    expect(verifyInvoiceBinding(tx, "INV-1")).toBe(true);
    expect(verifyInvoiceBinding(tx, "INV-2")).toBe(false);
  });
  it("verifies binding via MemoData", () => {
    const tx = { Memos: [buildInvoiceMemo("INV-1")] };
    expect(verifyInvoiceBinding(tx, "INV-1")).toBe(true);
    expect(verifyInvoiceBinding(tx, "INV-2")).toBe(false);
  });
  it("returns false when no binding present", () => {
    expect(verifyInvoiceBinding({}, "INV-1")).toBe(false);
  });
  it("matches case-insensitively for InvoiceID and MemoData", () => {
    expect(verifyInvoiceBinding({ InvoiceID: invoiceIdHash("INV-1").toLowerCase() }, "INV-1")).toBe(true);
    const memo = buildInvoiceMemo("INV-1");
    memo.Memo.MemoData = memo.Memo.MemoData.toLowerCase();
    expect(verifyInvoiceBinding({ Memos: [memo] }, "INV-1")).toBe(true);
  });
});
