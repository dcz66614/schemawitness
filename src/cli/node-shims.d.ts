/**
 * P039-T010 — Node.js builtin typings for the CLI entry point.
 *
 * The project has no @types/node (see tests/shims.d.ts), so the CLI
 * source cannot rely on ambient Node typings. This file declares the
 * small surface the CLI uses — `node:fs`, `node:path` (including
 * `resolve`, which the shared shim does not declare) and `node:url`.
 *
 * It exists as its own file, rather than as `declare module`
 * augmentations inside index.ts, because the standalone CLI compile
 * (src/cli/compile.mjs) passes file arguments to `tsc` and therefore
 * does not load the tsconfig or the shared tests/shims.d.ts: an
 * augmentation is invalid when the augmented module is not otherwise
 * in the program, while this declaration file can be passed to `tsc`
 * as an input. The signatures intentionally match tests/shims.d.ts
 * where they overlap, so the two declarations merge as the same
 * overloads under the project typecheck. If `@types/node` is ever
 * added by T001, this file should be deleted along with
 * tests/shims.d.ts.
 */

declare module "node:fs" {
  export function mkdirSync(
    path: string,
    options?: { recursive?: boolean },
  ): void;
  export function writeFileSync(path: string, data: string): void;
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function existsSync(path: string): boolean;
  export function readdirSync(path: string): string[];
}

declare module "node:path" {
  export function join(...parts: string[]): string;
  export function dirname(path: string): string;
  export function resolve(...parts: string[]): string;
}

declare module "node:url" {
  export function fileURLToPath(url: string): string;
}
