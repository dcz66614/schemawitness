/**
 * P039-T009 — dual-runner guard for E2E specs.
 *
 * Problem: the root vitest.config.ts has no exclude for tests/e2e (and
 * configs are outside this task's scope), so `npm test -- --run`
 * collects every tests/e2e/*.spec.ts. Under Vitest, Playwright's
 * test() throws at registration time, and a file with zero tests fails
 * collection. Conversely a static `import ... from "vitest"` throws at
 * load time under the Playwright runner.
 *
 * Fix: each spec file calls `await e2eOnly()` at the top level. Under
 * Vitest it lazily imports "vitest" (dynamic import only — never a
 * static import, which is what breaks the Playwright runner) and
 * registers one trivial shim test so the file passes under `npm test`;
 * it returns false so the Playwright suite is not registered. Under
 * the Playwright runner it returns true and the real suite registers.
 */
/**
 * True when this module is executing under the Vitest runner
 * (VITEST=true). Read through globalThis so no Node type definitions
 * are needed (the project tsconfig has no @types/node).
 */
export function isVitest(): boolean {
  const proc = (
    globalThis as unknown as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process;
  return proc?.env?.VITEST === "true";
}

export async function e2eOnly(): Promise<boolean> {
  if (!isVitest()) {
    return true;
  }
  const vt = await import("vitest");
  vt.test(
    "e2e spec file is vitest-safe (real tests run under Playwright)",
    () => {
      vt.expect(true).toBe(true);
    },
  );
  return false;
}
