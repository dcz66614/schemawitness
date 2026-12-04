/**
 * P039-T010 — additional minimal Node.js typings for the CLI tests.
 *
 * Same rationale as tests/shims.d.ts: `@types/node` is not a project
 * dependency (T001 owns `package.json`) and the project's
 * `tsconfig.json` has no Node type library, so the CLI tests declare
 * just enough surface for what they use — temp directories, file
 * stats, and spawning the built CLI as a child process. At runtime
 * Vitest resolves the real Node builtins. These declarations augment
 * (never replace) tests/shims.d.ts; every member added here is absent
 * there. If `@types/node` is ever added by T001, this file should be
 * deleted along with tests/shims.d.ts.
 */

declare module "node:fs" {
  export function mkdtempSync(prefix: string): string;
  export function rmSync(
    path: string,
    options?: { recursive?: boolean; force?: boolean },
  ): void;
  export function statSync(path: string): { mtimeMs: number };
}

declare module "node:os" {
  export function tmpdir(): string;
}

declare module "node:child_process" {
  export type SpawnSyncReturns<T> = {
    status: number | null;
    stdout: T;
    stderr: T;
    error?: Error;
  };
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: { encoding: "utf8"; timeout?: number; cwd?: string },
  ): SpawnSyncReturns<string>;
}
