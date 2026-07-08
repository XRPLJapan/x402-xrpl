import { Client, Wallet } from "xrpl";

export const STANDALONE_WSS = process.env.XRPL_STANDALONE_WSS ?? "ws://localhost:6006";

// Well-known rippled standalone genesis seed (public constant, not a secret).
const GENESIS_SEED = "snoPBrXtMeMyMHUVTgbuqAfg1SUTb";

export function genesisWallet(): Wallet {
  return Wallet.fromSeed(GENESIS_SEED);
}

/**
 * Standalone rippled never closes ledgers on its own; submitAndWait would
 * block forever. Tick ledger_accept until stopped.
 */
export function startLedgerTicker(client: Client, intervalMs = 500): () => void {
  // ledger_accept is admin-only: if the connected port isn't the admin
  // WebSocket (or rippled rejects the command), every tick fails silently
  // and submitAndWait would hang forever with zero diagnostics. Warn once,
  // loudly, if failures look systematic rather than transient boot noise.
  let consecutiveFailures = 0;
  let hasWarned = false;
  const FAILURE_THRESHOLD = 6; // ~3s at the default 500ms interval

  const timer = setInterval(() => {
    void client
      .request({ command: "ledger_accept" } as never)
      .then(() => {
        consecutiveFailures = 0;
      })
      .catch((err: unknown) => {
        consecutiveFailures += 1;
        if (!hasWarned && consecutiveFailures >= FAILURE_THRESHOLD) {
          hasWarned = true;
          const message = err instanceof Error ? err.message : String(err);
          console.warn(
            `ledger_accept has failed ${consecutiveFailures} consecutive times (${message}) — is ${STANDALONE_WSS} the ADMIN WebSocket port? Standalone tests will hang without it.`,
          );
        }
      });
  }, intervalMs);
  return () => clearInterval(timer);
}

/** Fund a fresh wallet from the genesis account (default 1,000 XRP). */
export async function fundFromGenesis(client: Client, drops = "1000000000"): Promise<Wallet> {
  const genesis = genesisWallet();
  const w = Wallet.generate();
  const tx = await client.autofill({
    TransactionType: "Payment",
    Account: genesis.classicAddress,
    Destination: w.classicAddress,
    Amount: drops,
  });
  await client.submitAndWait(genesis.sign(tx).tx_blob);
  return w;
}
