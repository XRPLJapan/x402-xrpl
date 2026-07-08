import { defineConfig } from "tsup";

const entry = [
  "src/index.ts",
  "src/exact/client/index.ts",
  "src/exact/server/index.ts",
  "src/exact/facilitator/index.ts",
];

// Emit ESM into dist/esm and CJS into dist/cjs, each with matching .d.ts
// declaration files, so the built paths line up 1:1 with package.json
// "exports" (dist/esm/**/index.d.mts + dist/cjs/**/index.d.ts).
//
// Note: tsup runs `dts` generation in a worker thread and explicitly strips
// `outExtension` from the options it hands to that worker (functions can't
// be structured-cloned), so the `.d.ts` filenames below are always derived
// from format + package.json "type" and can't be overridden here. Since
// this package.json sets "type": "module", tsup's defaults land on
// dist/esm/*.d.ts and dist/cjs/*.d.cts. scripts/fix-dts-extensions.mjs runs
// after `tsup` (see the "build" script in package.json) to rename those to
// dist/esm/*.d.mts and dist/cjs/*.d.ts.
export default defineConfig([
  {
    entry,
    format: ["esm"],
    dts: true,
    clean: true,
    outDir: "dist/esm",
    outExtension: () => ({ js: ".mjs" }),
  },
  {
    entry,
    format: ["cjs"],
    dts: true,
    clean: false,
    outDir: "dist/cjs",
    outExtension: () => ({ js: ".js" }),
  },
]);
