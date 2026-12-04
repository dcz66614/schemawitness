/**
 * Minimal local typing for `node:crypto` hashing used by the regression
 * suite (P039-T004).
 *
 * `@types/node` is not a project dependency (T001 owns `package.json`
 * and the lockfile; this task must not add dependencies), and the
 * project's `tsconfig.json` has no Node type library. This shim gives
 * `tsc --noEmit` just enough surface for `createHash("sha256")` as used
 * in `tests/regression/synthetic-benchmark.test.ts`; at runtime Vitest
 * resolves the real Node builtin. If `@types/node` is ever added by
 * T001, this file should be deleted.
 */
declare module "node:crypto" {
  export interface Hash {
    update(data: string): Hash;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: string): Hash;
}

declare module "node:fs" {
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function writeFileSync(path: string, data: string): void;
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function existsSync(path: string): boolean;
  export function readdirSync(path: string): string[];
}

declare module "node:path" {
  export function join(...parts: string[]): string;
  export function dirname(path: string): string;
}

declare module "node:url" {
  export function fileURLToPath(url: string): string;
}
