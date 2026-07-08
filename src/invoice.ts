import { createHash } from "node:crypto";

export function invoiceIdHash(invoiceId: string): string {
  return createHash("sha256").update(invoiceId, "utf8").digest("hex").toUpperCase();
}

export function buildInvoiceMemo(invoiceId: string): { Memo: { MemoData: string } } {
  return { Memo: { MemoData: Buffer.from(invoiceId, "utf8").toString("hex").toUpperCase() } };
}

export function verifyInvoiceBinding(
  tx: { InvoiceID?: string; Memos?: Array<{ Memo: { MemoData?: string } }> },
  invoiceId: string,
): boolean {
  if (tx.InvoiceID && tx.InvoiceID.toUpperCase() === invoiceIdHash(invoiceId)) return true;
  const wantMemo = Buffer.from(invoiceId, "utf8").toString("hex").toUpperCase();
  if (tx.Memos?.some((m) => (m.Memo.MemoData ?? "").toUpperCase() === wantMemo)) return true;
  return false;
}
