// Packs the real tarball, installs it into a throwaway project, and imports
// every public entry point from both module systems. Catches exports-map or
// bundling regressions that unit tests (which import from src/) cannot see.
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const dir = mkdtempSync(join(tmpdir(), "x402-xrpl-pack-"));
const sh = (cmd, cwd) => execSync(cmd, { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString().trim();

try {
  const tarball = sh(`npm pack --pack-destination "${dir}"`, root).split("\n").pop();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "smoke", private: true }));
  sh(`npm install --no-save "${join(dir, tarball)}" @x402/core`, dir);

  writeFileSync(
    join(dir, "smoke.cjs"),
    `const root = require("@xrpljapan/x402-xrpl");
const client = require("@xrpljapan/x402-xrpl/exact/client");
const server = require("@xrpljapan/x402-xrpl/exact/server");
const facilitator = require("@xrpljapan/x402-xrpl/exact/facilitator");
for (const [name, mod] of [["root", root], ["client", client], ["server", server], ["facilitator", facilitator]]) {
  if (!mod || Object.keys(mod).length === 0) throw new Error("CJS entry empty: " + name);
}
if (typeof facilitator.ExactXrplFacilitator !== "function") throw new Error("CJS ExactXrplFacilitator missing");
if (typeof client.ExactXrplClientScheme !== "function") throw new Error("CJS ExactXrplClientScheme missing");
console.log("CJS OK");
`,
  );
  writeFileSync(
    join(dir, "smoke.mjs"),
    `import * as root from "@xrpljapan/x402-xrpl";
import { ExactXrplClientScheme } from "@xrpljapan/x402-xrpl/exact/client";
import * as server from "@xrpljapan/x402-xrpl/exact/server";
import { ExactXrplFacilitator } from "@xrpljapan/x402-xrpl/exact/facilitator";
if (Object.keys(root).length === 0) throw new Error("ESM root entry empty");
if (typeof ExactXrplFacilitator !== "function") throw new Error("ESM ExactXrplFacilitator missing");
if (typeof ExactXrplClientScheme !== "function") throw new Error("ESM ExactXrplClientScheme missing");
console.log("ESM OK");
`,
  );
  console.log(sh("node smoke.cjs", dir));
  console.log(sh("node smoke.mjs", dir));
  console.log("pack smoke: OK");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
