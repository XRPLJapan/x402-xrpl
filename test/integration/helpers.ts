import { Client, Wallet } from "xrpl";

export const TESTNET_WSS = "wss://s.altnet.rippletest.net:51233";
export const T54_TESTNET_FACILITATOR = "https://xrpl-facilitator-testnet.t54.ai";

/** Connect to testnet and fund a fresh wallet via the faucet. */
export async function fundedWallet(client: Client): Promise<Wallet> {
  const { wallet } = await client.fundWallet();
  return wallet;
}

/** POST to a t54-style facilitator endpoint with the standard body. */
export async function facilitatorPost(
  baseUrl: string,
  path: "/verify" | "/settle",
  body: { x402Version: number; paymentPayload: unknown; paymentRequirements: unknown },
): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
