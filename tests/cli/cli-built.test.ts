/**
 * P039-T010 CLI tests — the real built entry point (SPEC 1.0.0, plan §7.2).
 *
 * These tests execute `node dist/cli/index.js` as a child process — the
 * exact target command — and assert on its real exit code and on the
 * report files it writes. The in-process behaviour (every exit code,
 * both exports, CLI/UI summary match) is covered in cli.test.ts.
 *
 * Build dependency: the test file rebuilds the CLI first (via the
 * T010-owned src/cli/compile.mjs) when dist/cli/index.js is missing
 * or older than the CLI/core sources, so `npm run test:cli` stays
 * green on a fresh checkout. A rebuild is a build of the artifact
 * under test, not a weakening of any assertion.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { CompareReport } from "../../src/core/index.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url).href);
const CLI_PATH = join(ROOT, "dist", "cli", "index.js");
const COMPILE_SCRIPT = join(ROOT, "src", "cli", "compile.mjs");
const EXAMPLES = join(ROOT, "examples");

function sourceMtime(path: string): number {
  return statSync(path).mtimeMs;
}

function ensureBuiltCli(): void {
  const cliSources = [
    join(ROOT, "src", "cli", "index.ts"),
    ...["index", "types", "support-profile", "validator", "generator", "differential", "report", "shrinker", "schema-diff"].map(
      (name) => join(ROOT, "src", "core", `${name}.ts`),
    ),
  ];
  const needsBuild =
    !existsSync(CLI_PATH) ||
    cliSources.some((src) => sourceMtime(src) > sourceMtime(CLI_PATH));
  if (!needsBuild) {
    return;
  }
  const result = spawnSync("node", [COMPILE_SCRIPT], {
    encoding: "utf8",
    timeout: 120_000,
  });
  if (result.status !== 0) {
    throw new Error(
      `Building the CLI failed (node src/cli/compile.mjs exited ${String(result.status)}):\n${result.stderr ?? ""}`,
    );
  }
  expect(existsSync(CLI_PATH)).toBe(true);
}

function runBuiltCli(args: string[]): {
  code: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync("node", [CLI_PATH, ...args], {
    encoding: "utf8",
    timeout: 120_000,
  });
  return {
    code: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "schema-witness-built-cli-"));
}

beforeAll(() => {
  ensureBuiltCli();
}, 120_000);

describe("built CLI — node dist/cli/index.js", () => {
  it(
    "runs the plan §7.2 target command: exit 1 + JSON and Markdown reports",
    () => {
      const dir = makeTempDir();
      try {
        const outPath = join(dir, "report.json");
        const mdPath = join(dir, "report.md");
        const { code, stdout, stderr } = runBuiltCli([
          "compare",
          "--left",
          join(EXAMPLES, "original.schema.json"),
          "--right",
          join(EXAMPLES, "converted.schema.json"),
          "--seed",
          "39001",
          "--cases",
          "2000",
          "--out",
          outPath,
          "--markdown",
          mdPath,
        ]);
        expect(stderr).toBe("");
        expect(code).toBe(1);
        const report = JSON.parse(
          readFileSync(outPath, "utf8"),
        ) as CompareReport;
        expect(report.status).toBe("DIFFERENCE_FOUND");
        expect(report.seed).toBe(39001);
        expect(report.requestedCases).toBe(2000);
        expect(report.evaluatedCases).toBe(2000);
        const known = report.witnesses.find(
          (w) => JSON.stringify(w.minimizedInstance) === '{"id":0}',
        );
        expect(known?.direction).toBe("RIGHT_ONLY");
        const markdown = readFileSync(mdPath, "utf8");
        expect(markdown).toContain("DIFFERENCE_FOUND");
        expect(markdown).toContain("## Limitations");
        expect(stdout).toContain("status: DIFFERENCE_FOUND");
        expect(stdout).toContain(`report: ${outPath}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("exits 0 for the no-difference example pair", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const { code } = runBuiltCli([
        "compare",
        "--left",
        join(EXAMPLES, "same-a.schema.json"),
        "--right",
        join(EXAMPLES, "same-b.schema.json"),
        "--cases",
        "2000",
        "--out",
        outPath,
      ]);
      expect(code).toBe(0);
      const report = JSON.parse(readFileSync(outPath, "utf8")) as CompareReport;
      expect(report.status).toBe("NO_DIFFERENCE_FOUND");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits 3 for the unsupported example pair", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const { code } = runBuiltCli([
        "compare",
        "--left",
        join(EXAMPLES, "unsupported.schema.json"),
        "--right",
        join(EXAMPLES, "plain.schema.json"),
        "--cases",
        "20",
        "--out",
        outPath,
      ]);
      expect(code).toBe(3);
      const report = JSON.parse(readFileSync(outPath, "utf8")) as CompareReport;
      expect(report.status).toBe("UNSUPPORTED");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits 4 for an over-cap case count", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const { code } = runBuiltCli([
        "compare",
        "--left",
        join(EXAMPLES, "original.schema.json"),
        "--right",
        join(EXAMPLES, "converted.schema.json"),
        "--cases",
        "6000",
        "--out",
        outPath,
      ]);
      expect(code).toBe(4);
      const report = JSON.parse(readFileSync(outPath, "utf8")) as CompareReport;
      expect(report.status).toBe("RESOURCE_LIMIT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits 0 for --help", () => {
    const { code, stdout } = runBuiltCli(["--help"]);
    expect(code).toBe(0);
    expect(stdout).toContain("compare --left");
  });
});
