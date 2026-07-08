// tsup's dts-generation worker always names declaration files based on
// package.json's "type" field + build format (see tsup/dist/index.js,
// which explicitly strips the `outExtension` option before handing options
// to the dts worker because functions can't be structured-cloned). With
// "type": "module" in this package's package.json, that means tsup emits:
//   dist/esm/*.d.ts   (should be *.d.mts to match package.json "exports")
//   dist/cjs/*.d.cts  (should be *.d.ts  to match package.json "exports")
//
// This script runs after `tsup` and renames the declaration files in place
// so the on-disk paths match the "exports" map exactly. It does not touch
// the .mjs/.js files, whose extensions tsup.config.ts already sets
// correctly via `outExtension` (that path isn't routed through the worker).
//
// Renaming the files is not enough on its own: tsup's dts bundler splits
// shared types into sibling "chunk" files (e.g. types-B3pg6V75) and emits
// relative import/export specifiers inside the .d.ts/.d.mts content that
// assume the *pre-rename* extension pairing (`.cjs` specifier -> `.d.cts`
// file, `.js` specifier -> `.d.ts` file). After we rename the files on
// disk, those specifiers point at extensions that no longer exist, which
// breaks TS's module resolution for consumers (surfaced by
// `attw --pack .` as "Internal resolution error" / "Resolution failed" on
// every entry point, not just the node10 profile). So after renaming we
// also rewrite the relative specifiers in-place to match the new,
// correct extension pairing: `.cjs` -> `.js` in dist/cjs (whose renamed
// declarations are `.d.ts`, resolved via the plain `.js` convention, and
// whose real runtime siblings are `.js`), and `.js` -> `.mjs` in dist/esm
// (whose renamed declarations are `.d.mts`, resolved via the `.mjs`
// convention, matching the real `.mjs` runtime siblings).
//
// It also writes dist/cjs/package.json with { "type": "commonjs" }. Without
// it, dist/cjs/*.js inherits "type": "module" from the root package.json,
// so Node treats those .js files as ambiguous/ESM: `require()` still
// "succeeds" (Node 22's require(esm) support kicks in) but silently returns
// an empty namespace object instead of the real CJS exports, because
// cjs-module-lexer can't statically detect named exports through tsup's
// `module.exports = __toCommonJS(...)` helper-call pattern. Marking
// dist/cjs as commonjs makes Node load those files as genuine CJS, so
// require() returns the real, fully-populated module.exports.
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

function renameExtRecursive(dir, fromExt, toExt) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      renameExtRecursive(full, fromExt, toExt);
    } else if (entry.endsWith(fromExt)) {
      renameSync(full, full.slice(0, -fromExt.length) + toExt);
    }
  }
}

// Rewrites relative import/export specifiers ending in `fromExt` to `toExt`
// inside every file matching `declExt` under `dir`. Only touches quoted
// relative specifiers (starting with `.`) so bare package specifiers like
// '@x402/core/types' or 'xrpl' are left untouched.
function rewriteRelativeSpecifiers(dir, declExt, fromExt, toExt) {
  const pattern = new RegExp(`(['"])(\\.[^'"]+)\\${fromExt}\\1`, "g");
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      rewriteRelativeSpecifiers(full, declExt, fromExt, toExt);
    } else if (entry.endsWith(declExt)) {
      const content = readFileSync(full, "utf8");
      const rewritten = content.replace(pattern, (_match, quote, specifier) => `${quote}${specifier}${toExt}${quote}`);
      if (rewritten !== content) writeFileSync(full, rewritten);
    }
  }
}

renameExtRecursive("dist/esm", ".d.ts", ".d.mts");
renameExtRecursive("dist/cjs", ".d.cts", ".d.ts");

rewriteRelativeSpecifiers("dist/esm", ".d.mts", ".js", ".mjs");
rewriteRelativeSpecifiers("dist/cjs", ".d.ts", ".cjs", ".js");

writeFileSync("dist/cjs/package.json", JSON.stringify({ type: "commonjs" }, null, 2) + "\n");

// Post-build sanity: the CJS bundle must expose named exports (guards the
// dist/cjs/package.json {"type":"commonjs"} interop fix against regressions).
const require = createRequire(import.meta.url);
const entries = [
  "../dist/cjs/index.js",
  "../dist/cjs/exact/client/index.js",
  "../dist/cjs/exact/server/index.js",
  "../dist/cjs/exact/facilitator/index.js",
];
for (const rel of entries) {
  const mod = require(rel);
  if (!mod || Object.keys(mod).length === 0) {
    console.error(`[fix-dts] CJS export check FAILED: ${rel} has no named exports`);
    process.exit(1);
  }
}
console.log("[fix-dts] CJS export check passed (" + entries.length + " entries)");
