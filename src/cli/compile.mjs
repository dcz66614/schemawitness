#!/usr/bin/env node
/**
 * P039-T010 — compile the CLI entry point (build wiring owned by T010).
 *
 * Role: standalone fallback for the wired build. Since FIX-T011-03,
 * the plain `npm run build` emits the CLI itself (`tsc -b && vite
 * build && npm run build:cli`, via `tsconfig.cli.json`); this script
 * remains as the standalone path the built-CLI tests self-rebuild
 * through, and its output is byte-identical to the wired path
 * (verified by FIX-T011-03: same SHA-256 for `dist/cli/index.js`).
 *
 * What this script does: it invokes the project's own TypeScript
 * compiler with explicit command-line flags (no config file is read
 * or changed) to compile `src/cli/index.ts` — and the core modules
 * it imports — into `dist/cli/index.js` (+ `dist/core/`), the
 * runnable entry the target command uses. The CLI's Node builtin
 * typings travel with it as `src/cli/node-shims.d.ts` (a second `tsc`
 * input), because a file-argument compile does not load the shared
 * tests/shims.d.ts.
 *
 *   node dist/cli/index.js compare --left ... --right ... --out ...
 *
 * Usage:
 *   node src/cli/compile.mjs        # requires node_modules (npm ci)
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");
const entry = path.join(root, "src", "cli", "index.ts");
const shims = path.join(root, "src", "cli", "node-shims.d.ts");
const outDir = path.join(root, "dist");
const srcDir = path.join(root, "src");

if (!existsSync(tscBin)) {
  console.error(
    "compile.mjs: TypeScript compiler not found. Run `npm ci` first.",
  );
  process.exit(1);
}
if (!existsSync(entry)) {
  console.error(`compile.mjs: CLI entry not found at ${entry}.`);
  process.exit(1);
}
if (!existsSync(shims)) {
  console.error(`compile.mjs: CLI Node shims not found at ${shims}.`);
  process.exit(1);
}

// Command-line flags override everything: no tsconfig is loaded when
// file arguments are given, so the root "noEmit": true does not apply.
// --module esnext / --moduleResolution bundler match the project's own
// tsconfig (the Ajv default import in the core only resolves under
// bundler resolution); --rootDir src keeps the output layout
// dist/cli/index.js + dist/core/*.js.
const args = [
  tscBin,
  entry,
  shims,
  "--outDir",
  outDir,
  "--rootDir",
  srcDir,
  "--module",
  "esnext",
  "--moduleResolution",
  "bundler",
  "--target",
  "es2022",
  "--lib",
  "es2022,dom",
  "--strict",
  "--skipLibCheck",
  "--declaration",
  "false",
  "--sourceMap",
  "false",
];

const result = spawnSync(process.execPath, args, {
  stdio: "inherit",
  cwd: root,
});
if (result.error) {
  console.error(`compile.mjs: failed to start tsc: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`compile.mjs: tsc exited with code ${result.status}.`);
  process.exit(result.status ?? 1);
}
console.log("compile.mjs: CLI compiled to dist/cli/index.js");
