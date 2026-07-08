import { config as loadDotenv } from "dotenv";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const RLUSD_CURRENCY_HEX = "524C555344000000000000000000000000000000";
export const RLUSD_TESTNET_ISSUER = "rQhWct2fv4Vc4KRjRgMrxa8xPN9Zx9iLKV";

export const XRPL_TESTNET_WSS = "wss://s.altnet.rippletest.net:51233";
export const EVM_FACILITATOR_URL = "https://x402.org/facilitator";

export const FACILITATOR_PORT = 8402;
export const SERVER_PORT = 4021;

export const XRPL_NETWORK = "xrpl:1";
export const EVM_NETWORK = "eip155:84532";

export interface Env {
  clientXrplSeed: string;
  clientEvmPrivateKey: string;
  serverXrplAddress: string;
  serverEvmAddress: string;
}

const exampleRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const ENV_PATH = path.join(exampleRoot, ".env");

export function loadEnv(): Env {
  loadDotenv({ path: ENV_PATH });
  const env = {
    clientXrplSeed: process.env.CLIENT_XRPL_SEED,
    clientEvmPrivateKey: process.env.CLIENT_EVM_PRIVATE_KEY,
    serverXrplAddress: process.env.SERVER_XRPL_ADDRESS,
    serverEvmAddress: process.env.SERVER_EVM_ADDRESS,
  };
  const missing = Object.entries(env)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length > 0) {
    throw new Error(
      `Missing ${missing.join(", ")} — run \`pnpm setup\` in examples/multichain first.`,
    );
  }
  return env as Env;
}
