#!/usr/bin/env node
// @ts-check
/**
 * t54 /verify wire-format probe.
 * Sends a well-formed, really-signed blob (unfunded wallet = no funds move) across
 * body-shape variants to distinguish invalid_payload (shape rejected) from semantic
 * rejection reasons (e.g. account_not_found = shape accepted).
 */
import { Wallet } from "xrpl";

const URL_BASE = (process.env.FACILITATOR_URL || "https://xrpl-facilitator-testnet.t54.ai").replace(/\/+$/, "");
const NETWORK = process.env.NETWORK || "xrpl:1";
const PAY_TO = "rPdvC6ccq8hCdPKSPJkPmyZ4Mi1oG2FFkT";
const INVOICE_ID = `probe-${Date.now()}`;

// Sign a well-formed Payment with an unfunded random wallet (never submitted, only sent to /verify)
const wallet = Wallet.generate();
const { tx_blob: blob } = wallet.sign(/** @type {any} */ ({
  TransactionType: "Payment",
  Account: wallet.classicAddress,
  Destination: PAY_TO,
  Amount: "1000000",
  Sequence: 1,
  LastLedgerSequence: 999999999,
  Fee: "12",
  Flags: 0,
  SourceTag: 804681468,
}));

const accepted = {
  scheme: "exact", network: NETWORK, asset: "XRP", amount: "1000000",
  payTo: PAY_TO, maxTimeoutSeconds: 600,
  extra: { invoiceId: INVOICE_ID, sourceTag: 804681468 },
};

/** @type {Array<[string, object]>} body-shape variants */
const variants = [
  ["A baseline (payload={signedTxBlob})", {
    x402Version: 2,
    paymentPayload: { x402Version: 2, accepted, payload: { signedTxBlob: blob } },
    paymentRequirements: accepted,
  }],
  ["B invoiceId echo in payload (our client's shape)", {
    x402Version: 2,
    paymentPayload: { x402Version: 2, accepted, payload: { signedTxBlob: blob, invoiceId: INVOICE_ID } },
    paymentRequirements: accepted,
  }],
  ["C no inner x402Version", {
    x402Version: 2,
    paymentPayload: { accepted, payload: { signedTxBlob: blob, invoiceId: INVOICE_ID } },
    paymentRequirements: accepted,
  }],
  ["D payload key 'transaction'", {
    x402Version: 2,
    paymentPayload: { x402Version: 2, accepted, payload: { transaction: blob, invoiceId: INVOICE_ID } },
    paymentRequirements: accepted,
  }],
  ["E snake_case body keys", {
    x402_version: 2,
    payment_payload: { x402_version: 2, accepted, payload: { signedTxBlob: blob, invoiceId: INVOICE_ID } },
    payment_requirements: accepted,
  }],
  ["F blob at payload top level (payload=signedTxBlob string)", {
    x402Version: 2,
    paymentPayload: { x402Version: 2, accepted, payload: blob },
    paymentRequirements: accepted,
  }],
];

for (const [name, body] of variants) {
  let out;
  try {
    const res = await fetch(`${URL_BASE}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    out = `HTTP ${res.status}  ${text.slice(0, 200)}`;
  } catch (e) {
    out = `ERROR ${/** @type {Error} */ (e).message}`;
  }
  console.log(`${name}\n  → ${out}\n`);
}
console.log("Verdict: the variant whose invalidReason changes away from invalid_payload (e.g. account_not_found) is the shape t54 expects.");
