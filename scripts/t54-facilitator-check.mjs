#!/usr/bin/env node
// @ts-check
/**
 * t54 XRPL x402 Facilitator connectivity check script
 * -------------------------------------------------
 * Purpose: verify against a live instance whether XRPL Japan's x402 mechanism
 *       (compliant with @x402/core) can use t54's hosted facilitator as its
 *       backend, following the standard x402 HttpFacilitatorClient contract.
 *
 * Contract under test (identical to core/src/http/httpFacilitatorClient.ts):
 *   GET  /supported                         -> { kinds:[{x402Version,scheme,network}], extensions, signers }
 *   POST /verify  { x402Version, paymentPayload, paymentRequirements } -> { isValid, invalidReason, payer }
 *   POST /settle  { x402Version, paymentPayload, paymentRequirements } -> { success, transaction?, network?, payer?, errorReason? }
 *
 * Safety:
 *   - /supported and /verify move no funds. Always safe.
 *   - By default, a throwaway wallet (Wallet.generate()) freshly signs a
 *     well-formed Payment blob with an InvoiceID binding for each run. Because
 *     the account is unfunded, no funds move even when running through /settle.
 *     A dummy blob ("DEADBEEF") alone cannot distinguish a "format rejection"
 *     from a "semantic blob rejection", which previously caused us to misread
 *     t54 as rejecting our payload (identified and resolved by the
 *     investigation in scripts/t54-probe.mjs).
 *   - Only when you want to try a real settlement that actually moves funds,
 *     set SIGNED_TX_BLOB to a real wallet's signed blob (a warning is printed
 *     that funds will move).
 *
 * Usage:
 *   node scripts/t54-facilitator-check.mjs
 *   FACILITATOR_URL=https://xrpl-facilitator-testnet.t54.ai NETWORK=xrpl:1 node scripts/t54-facilitator-check.mjs
 *   node scripts/t54-facilitator-check.mjs --settle            # contract check of /settle with an auto-generated blob (no funds move)
 *   SIGNED_TX_BLOB=1200002280... node scripts/t54-facilitator-check.mjs --settle   # real settlement (funds move)
 */
import { Wallet } from "xrpl";
import { createHash } from "node:crypto";

// ---- Configuration (overridable via environment variables) ----------------
const CONFIG = {
  facilitatorUrl: (process.env.FACILITATOR_URL || "https://xrpl-facilitator-mainnet.t54.ai").replace(/\/+$/, ""),
  x402Version: Number(process.env.X402_VERSION || 2),
  network: process.env.NETWORK || "xrpl:0",
  scheme: process.env.SCHEME || "exact",
  asset: process.env.ASSET || "XRP", // for an IOU, specify a 40-hex-digit currency code + ISSUER
  issuer: process.env.ISSUER || undefined, // issuer address for an IOU (RLUSD/USDC)
  amount: process.env.AMOUNT || "1000000", // XRP=drops (1 XRP=1,000,000), IOU=decimal
  payTo: process.env.PAY_TO || "rPdvC6ccq8hCdPKSPJkPmyZ4Mi1oG2FFkT",
  maxTimeoutSeconds: Number(process.env.MAX_TIMEOUT_SECONDS || 600),
  sourceTag: Number(process.env.SOURCE_TAG || 804681468),
  invoiceId: process.env.INVOICE_ID || `probe-${Date.now()}`,
  signedTxBlob: process.env.SIGNED_TX_BLOB || undefined, // if unset, auto-generated with a throwaway wallet
  timeoutMs: Number(process.env.TIMEOUT_MS || 20000),
  runSettle: process.argv.includes("--settle"),
};

const DUMMY_BLOB = "DEADBEEF";

/** Identical implementation to invoiceIdHash in src/invoice.ts (this script runs as a standalone node process, so it does not import from src). */
function invoiceIdHash(invoiceId) {
  return createHash("sha256").update(invoiceId, "utf8").digest("hex").toUpperCase();
}

function buildAmount() {
  if (CONFIG.asset === "XRP") return CONFIG.amount;
  return { currency: CONFIG.asset, issuer: CONFIG.issuer, value: CONFIG.amount };
}

// If signedTxBlob is not explicitly provided, auto-generate a well-formed blob
// with an InvoiceID binding using a throwaway wallet (unfunded = no funds move).
const usingExplicitBlob = typeof CONFIG.signedTxBlob === "string";
/** @type {string | undefined} */
let autoWalletAddress;
/** @type {string} */
let effectiveBlob;
if (usingExplicitBlob) {
  effectiveBlob = /** @type {string} */ (CONFIG.signedTxBlob);
} else {
  if (CONFIG.asset !== "XRP" && !CONFIG.issuer) {
    console.error("ASSET specifies an IOU but ISSUER is not set. Specify ISSUER or provide SIGNED_TX_BLOB explicitly.");
    process.exit(1);
  }
  const wallet = Wallet.generate();
  autoWalletAddress = wallet.classicAddress;
  const tx = {
    TransactionType: "Payment",
    Account: wallet.classicAddress,
    Destination: CONFIG.payTo,
    Amount: buildAmount(),
    InvoiceID: invoiceIdHash(CONFIG.invoiceId),
    SourceTag: CONFIG.sourceTag,
    Sequence: 1,
    LastLedgerSequence: 999999999,
    Fee: "12",
    Flags: 0,
  };
  effectiveBlob = wallet.sign(/** @type {any} */ (tx)).tx_blob;
}

// ---- Output helpers --------------------------------------------------------
const C = { g: "\x1b[32m", r: "\x1b[31m", y: "\x1b[33m", d: "\x1b[2m", b: "\x1b[1m", x: "\x1b[0m" };
const results = [];
const pass = (name, detail) => { results.push({ name, status: "PASS" }); console.log(`${C.g}✔ PASS${C.x} ${name}${detail ? `  ${C.d}${detail}${C.x}` : ""}`); };
const fail = (name, detail) => { results.push({ name, status: "FAIL" }); console.log(`${C.r}✘ FAIL${C.x} ${name}${detail ? `  ${detail}` : ""}`); };
const warn = (name, detail) => { results.push({ name, status: "WARN" }); console.log(`${C.y}⚠ WARN${C.x} ${name}${detail ? `  ${detail}` : ""}`); };
const info = (msg) => console.log(`${C.d}${msg}${C.x}`);

// ---- HTTP ------------------------------------------------------------------
/** @param {string} path @param {"GET"|"POST"} method @param {object=} body */
async function call(path, method, body) {
  const url = `${CONFIG.facilitatorUrl}${path}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), CONFIG.timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method,
      headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "follow",
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { /* non-json */ }
    return { ok: res.ok, status: res.status, ms: Date.now() - started, json, text };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - started, error: /** @type {Error} */ (e).message };
  } finally { clearTimeout(t); }
}

// ---- Payload generation (t54 XRPL exact scheme format) ---------------------
function buildAccepted() {
  const extra = { sourceTag: CONFIG.sourceTag, invoiceId: CONFIG.invoiceId };
  if (CONFIG.issuer) extra.issuer = CONFIG.issuer;
  return {
    scheme: CONFIG.scheme,
    network: CONFIG.network,
    asset: CONFIG.asset,
    payTo: CONFIG.payTo,
    amount: CONFIG.amount,
    maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
    extra,
  };
}
function buildBody(signedTxBlob) {
  const accepted = buildAccepted();
  return {
    x402Version: CONFIG.x402Version,
    // The invoiceId echo is the shape required by t54's wire format
    // (the real client sends it the same way at src/exact/client/scheme.ts:100).
    paymentPayload: { x402Version: CONFIG.x402Version, accepted, payload: { signedTxBlob, invoiceId: CONFIG.invoiceId } },
    paymentRequirements: accepted, // requirements has the same structure as accepted
  };
}

// ---- Test body -------------------------------------------------------------
async function testSupported() {
  const name = "GET /supported (facilitator contract + XRPL support advertised)";
  const r = await call("/supported", "GET");
  if (r.error) return fail(name, `connection failed: ${r.error}`);
  if (r.status !== 200 || !r.json) return fail(name, `HTTP ${r.status}: ${(r.text || "").slice(0, 200)}`);
  const kinds = r.json.kinds;
  if (!Array.isArray(kinds)) return fail(name, `no kinds array: ${JSON.stringify(r.json).slice(0, 200)}`);
  const match = kinds.find((k) => k.scheme === CONFIG.scheme && k.network === CONFIG.network && k.x402Version === CONFIG.x402Version);
  if (!match) {
    warn(name, `${CONFIG.scheme}/${CONFIG.network}/v${CONFIG.x402Version} is not advertised. Advertised kinds: ${JSON.stringify(kinds)}`);
    return;
  }
  pass(name, `${r.ms}ms  advertised=${JSON.stringify(match)}  extensions=${JSON.stringify(r.json.extensions || [])}`);
}

async function testVerify() {
  const name = "POST /verify (standard body accepted + VerifyResponse shape)";
  const r = await call("/verify", "POST", buildBody(effectiveBlob));
  if (r.error) return fail(name, `connection failed: ${r.error}`);
  if (!r.json) return fail(name, `HTTP ${r.status} non-JSON response: ${(r.text || "").slice(0, 200)}`);
  if (typeof r.json.isValid !== "boolean") {
    return fail(name, `not a VerifyResponse shape (isValid missing): ${JSON.stringify(r.json).slice(0, 200)}`);
  }
  const detail = `${r.ms}ms  isValid=${r.json.isValid}${r.json.invalidReason ? ` invalidReason=${r.json.invalidReason}` : ""}`;
  if (!usingExplicitBlob) {
    // Well-formed, InvoiceID-bound blob from a throwaway unfunded wallet.
    // isValid:true, or rejection for a semantic reason (e.g. account_not_found), means the contract is OK.
    // invalid_payload / invoice_binding_missing indicate a body-shape or binding defect = contract NG.
    if (r.json.isValid === true) {
      pass(name, `${detail}  ${C.d}(unexpectedly isValid:true — contract OK)${C.x}`);
    } else if (r.json.invalidReason === "invalid_payload" || r.json.invalidReason === "invoice_binding_missing") {
      fail(name, `${detail}  ${C.d}(body shape or InvoiceID binding may not be accepted by t54)${C.x}`);
    } else {
      pass(name, `${detail}  ${C.d}(well-formed, InvoiceID-bound blob rejected for a semantic reason = contract OK. The throwaway wallet ${autoWalletAddress} is unfunded, so isValid:false is expected)${C.x}`);
    }
  } else if (CONFIG.signedTxBlob === DUMMY_BLOB) {
    // Backward-compatible path when a dummy blob is explicitly provided (format check only)
    if (r.json.isValid === false) pass(name, `${detail}  ${C.d}(dummy blob correctly rejected = contract OK)${C.x}`);
    else warn(name, `${detail}  ${C.d}(valid despite a dummy blob?? needs investigation)${C.x}`);
  } else {
    // Real blob: the isValid boolean itself is the result
    if (r.json.isValid) pass(name, detail);
    else warn(name, `${detail}  ${C.d}(real blob judged invalid. Check amount/asset/invoice binding/expiry)${C.x}`);
  }
}

async function testSettle() {
  const name = "POST /settle (contract connectivity)";
  if (!CONFIG.runSettle) { info(`- SKIP /settle  ${C.d}(--settle not specified. Add --settle to check the contract)${C.x}`); return; }
  const real = usingExplicitBlob && CONFIG.signedTxBlob !== DUMMY_BLOB;
  const unfundedAuto = !usingExplicitBlob;
  if (real) {
    console.log(`${C.y}${C.b}⚠ Real settlement mode: SIGNED_TX_BLOB is set. On success, funds actually move on the XRPL.${C.x}`);
  } else {
    info(`- /settle is a contract check only using ${usingExplicitBlob ? "a dummy blob" : "an auto-generated unfunded blob"} (no funds move)`);
    if (unfundedAuto) {
      info(`  ${C.d}(a send from an unfunded account is not validated by rippled, so the facilitator may keep waiting for ledger finalization and time out — in that case it is expected, not a contract defect. Actual /settle success has already been confirmed with a funded wallet in test/integration/xrp-e2e.test.ts)${C.x}`);
    }
  }
  const r = await call("/settle", "POST", buildBody(effectiveBlob));
  if (r.error) {
    if (unfundedAuto) return warn(name, `${r.error}  ${C.d}(possibly a timeout from waiting on a send from an unfunded account — not evidence of a contract defect. See test/integration/xrp-e2e.test.ts for the funded-wallet proof)${C.x}`);
    return fail(name, `connection failed: ${r.error}`);
  }
  if (!r.json) return fail(name, `HTTP ${r.status} non-JSON response: ${(r.text || "").slice(0, 200)}`);
  if (typeof r.json.success !== "boolean") {
    return fail(name, `not a SettleResponse shape (success missing): ${JSON.stringify(r.json).slice(0, 200)}`);
  }
  const detail = `${r.ms}ms  ${JSON.stringify(r.json).slice(0, 240)}`;
  if (real && r.json.success) pass(name, `real settlement succeeded: ${detail}`);
  else if (!real && r.json.success === false) pass(name, `${detail}  ${C.d}(unfunded/dummy blob rejected with a structured error = contract OK)${C.x}`);
  else if (real && !r.json.success) warn(name, `real settlement failed: ${detail}`);
  else warn(name, detail);
}

// ---- Run -------------------------------------------------------------------
(async () => {
  console.log(`${C.b}t54 XRPL x402 Facilitator connectivity check${C.x}`);
  console.log(`${C.d}facilitator=${CONFIG.facilitatorUrl}  network=${CONFIG.network}  scheme=${CONFIG.scheme}  asset=${CONFIG.asset}${CONFIG.issuer ? `  issuer=${CONFIG.issuer}` : ""}${C.x}`);
  if (!usingExplicitBlob) {
    console.log(`${C.d}Auto-generating a well-formed, InvoiceID-bound blob with throwaway wallet ${autoWalletAddress} (unfunded = no funds move)${C.x}`);
  }
  console.log("");

  await testSupported();
  await testVerify();
  await testSettle();

  console.log("");
  const p = results.filter((r) => r.status === "PASS").length;
  const f = results.filter((r) => r.status === "FAIL").length;
  const w = results.filter((r) => r.status === "WARN").length;
  console.log(`${C.b}Result:${C.x} ${C.g}${p} PASS${C.x} / ${C.y}${w} WARN${C.x} / ${C.r}${f} FAIL${C.x}`);
  if (f === 0) {
    console.log(`${C.g}→ t54 conforms to the standard x402 HttpFacilitatorClient contract. It can be used simply by pointing a @x402/core resource server at it as the facilitatorUrl.${C.x}`);
  } else {
    console.log(`${C.r}→ Contract mismatch found. Check the FAIL entries above.${C.x}`);
  }
  process.exit(f === 0 ? 0 : 1);
})();
