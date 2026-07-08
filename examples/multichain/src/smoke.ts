import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { FACILITATOR_PORT, SERVER_PORT } from "./config.js";

const children: ChildProcess[] = [];

function run(script: string): ChildProcess {
  // Spawn tsx directly with the script path
  const child = spawn("tsx", [`src/${script}.ts`], { stdio: ["ignore", "inherit", "inherit"] });
  child.on("error", (err) => {
    console.error(`Failed to start ${script}: ${err.message}`);
    shutdown();
    process.exit(1);
  });
  children.push(child);
  return child;
}

async function waitForHttp(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function shutdown(): void {
  for (const child of children) child.kill("SIGTERM");
}

async function main(): Promise<void> {
  run("facilitator");
  await waitForHttp(`http://localhost:${FACILITATOR_PORT}/supported`, 15_000);
  run("server");
  await waitForHttp(`http://localhost:${SERVER_PORT}/premium`, 30_000);

  const exitCode = await new Promise<number>((resolve, reject) => {
    const client = spawn("tsx", ["src/client.ts", "xrp"], { stdio: ["ignore", "inherit", "inherit"] });
    children.push(client);
    let timeout: NodeJS.Timeout;
    client.on("exit", (code) => {
      clearTimeout(timeout);
      resolve(code ?? 1);
    });
    client.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    timeout = setTimeout(() => {
      client.kill("SIGTERM");
      reject(new Error("client xrp timed out after 180s"));
    }, 180_000);
  });

  if (exitCode !== 0) throw new Error(`client xrp exited with ${exitCode}`);
  console.log("SMOKE: XRP rail end-to-end PASS");
}

main()
  .then(() => {
    shutdown();
    process.exit(0);
  })
  .catch((err) => {
    console.error(`SMOKE: FAIL — ${err instanceof Error ? err.message : String(err)}`);
    shutdown();
    process.exit(1);
  });
