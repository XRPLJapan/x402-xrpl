import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import type { PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import { privateKeyToAccount } from "viem/accounts";
import { ExactXrplClientScheme, XrplWalletSigner } from "@xrpljapan/x402-xrpl";
import {
  EVM_NETWORK,
  RLUSD_CURRENCY_HEX,
  SERVER_PORT,
  XRPL_NETWORK,
  loadEnv,
} from "./config.js";

type Rail = "xrp" | "rlusd" | "usdc";
const RAILS: Rail[] = ["xrp", "rlusd", "usdc"];

function matchesRail(req: PaymentRequirements, rail: Rail): boolean {
  switch (rail) {
    case "xrp":
      return req.network === XRPL_NETWORK && req.asset === "XRP";
    case "rlusd":
      return req.network === XRPL_NETWORK && req.asset === RLUSD_CURRENCY_HEX;
    case "usdc":
      return req.network === EVM_NETWORK;
  }
}

async function payWithRail(rail: Rail, env: ReturnType<typeof loadEnv>): Promise<void> {
  const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [
      {
        network: XRPL_NETWORK,
        client: new ExactXrplClientScheme(new XrplWalletSigner(env.clientXrplSeed)),
      },
      {
        network: EVM_NETWORK,
        client: new ExactEvmScheme(
          toClientEvmSigner(privateKeyToAccount(env.clientEvmPrivateKey as `0x${string}`)),
        ),
      },
    ],
    paymentRequirementsSelector: (_version, reqs) => {
      const match = reqs.find((r) => matchesRail(r, rail));
      if (!match) throw new Error(`No accepts entry offered for rail "${rail}"`);
      return match;
    },
  });

  const res = await fetchWithPayment(`http://localhost:${SERVER_PORT}/premium`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`);
  }
  const body = await res.json();
  const settlementHeader = res.headers.get("payment-response");
  const settlement = settlementHeader ? decodePaymentResponseHeader(settlementHeader) : undefined;
  console.log(`RAIL ${rail}: OK`);
  console.log(`  content:    ${JSON.stringify(body)}`);
  if (settlement) {
    console.log(`  network:    ${settlement.network}`);
    console.log(`  transaction: ${settlement.transaction}`);
  }
}

async function main(): Promise<void> {
  const arg = (process.argv[2] ?? "all") as Rail | "all";
  const rails = arg === "all" ? RAILS : [arg];
  if (!rails.every((r) => RAILS.includes(r))) {
    console.error(`Usage: pnpm client [xrp|rlusd|usdc|all]`);
    process.exit(2);
  }
  const env = loadEnv();
  let failures = 0;
  for (const rail of rails) {
    try {
      await payWithRail(rail, env);
    } catch (err) {
      failures += 1;
      console.log(`RAIL ${rail}: FAILED — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
