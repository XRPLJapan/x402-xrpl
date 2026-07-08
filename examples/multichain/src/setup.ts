import { Client, Wallet, type TrustSet } from "xrpl";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { config as loadDotenv } from "dotenv";
import { writeFileSync } from "node:fs";
import {
  ENV_PATH,
  RLUSD_CURRENCY_HEX,
  RLUSD_TESTNET_ISSUER,
  XRPL_TESTNET_WSS,
} from "./config.js";

async function ensureTrustline(client: Client, wallet: Wallet): Promise<void> {
  const tx: TrustSet = {
    TransactionType: "TrustSet",
    Account: wallet.classicAddress,
    LimitAmount: {
      currency: RLUSD_CURRENCY_HEX,
      issuer: RLUSD_TESTNET_ISSUER,
      value: "1000000",
    },
  };
  const result = await client.submitAndWait(tx, { wallet, autofill: true });
  const code = (result.result.meta as { TransactionResult?: string })?.TransactionResult;
  if (code !== "tesSUCCESS") throw new Error(`TrustSet failed for ${wallet.classicAddress}: ${code}`);
  console.log(`RLUSD trustline set for ${wallet.classicAddress}`);
}

async function main(): Promise<void> {
  loadDotenv({ path: ENV_PATH });
  const client = new Client(XRPL_TESTNET_WSS);
  await client.connect();

  // Client-side XRPL wallet (pays). Reuse if present.
  let clientWallet: Wallet;
  if (process.env.CLIENT_XRPL_SEED) {
    clientWallet = Wallet.fromSeed(process.env.CLIENT_XRPL_SEED);
    console.log(`Reusing client XRPL wallet ${clientWallet.classicAddress}`);
  } else {
    ({ wallet: clientWallet } = await client.fundWallet());
    console.log(`Funded client XRPL wallet ${clientWallet.classicAddress}`);
  }

  // Server-side XRPL wallet (receives). We only need the address, but fund a
  // real account so Payments to it succeed, and set a trustline so it can
  // hold RLUSD.
  let serverWallet: Wallet | undefined;
  let serverXrplAddress = process.env.SERVER_XRPL_ADDRESS;
  if (serverXrplAddress) {
    console.log(`Reusing server XRPL address ${serverXrplAddress}`);
  } else {
    ({ wallet: serverWallet } = await client.fundWallet());
    serverXrplAddress = serverWallet.classicAddress;
    console.log(`Funded server XRPL wallet ${serverXrplAddress}`);
  }

  await ensureTrustline(client, clientWallet);
  if (serverWallet) await ensureTrustline(client, serverWallet);

  await client.disconnect();

  // EVM keys: payer key + receiving address.
  const clientEvmPrivateKey =
    (process.env.CLIENT_EVM_PRIVATE_KEY as `0x${string}` | undefined) ?? generatePrivateKey();
  const clientEvmAddress = privateKeyToAccount(clientEvmPrivateKey).address;
  const serverEvmAddress =
    process.env.SERVER_EVM_ADDRESS ?? privateKeyToAccount(generatePrivateKey()).address;

  writeFileSync(
    ENV_PATH,
    [
      `CLIENT_XRPL_SEED=${clientWallet.seed}`,
      `CLIENT_EVM_PRIVATE_KEY=${clientEvmPrivateKey}`,
      `SERVER_XRPL_ADDRESS=${serverXrplAddress}`,
      `SERVER_EVM_ADDRESS=${serverEvmAddress}`,
      "",
    ].join("\n"),
  );
  console.log(`Wrote ${ENV_PATH}`);

  console.log(`
Next steps:
  1. XRP rail: ready now — no manual funding needed.
  2. RLUSD rail: get testnet RLUSD for ${clientWallet.classicAddress}
     at https://tryrlusd.com (select XRPL Testnet).
  3. USDC rail: get Base Sepolia USDC for ${clientEvmAddress}
     at https://faucet.circle.com (select Base Sepolia).
`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
