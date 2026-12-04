/**
 * P039-T010 CLI tests — the offline CLI in-process (SPEC 1.0.0, plan §7.2).
 *
 * runCli is called directly (no child process, no built artifact), so
 * these tests cover argument parsing, exit codes, report contents and
 * both exports for every frozen outcome. The real built entry point
 * (node dist/cli/index.js) is covered separately in cli-built.test.ts.
 *
 * The book §8.1 worked example is the reference pair throughout
 * (examples/original.schema.json vs examples/converted.schema.json):
 * S2 drops "role" from required. The generator's representative
 * integer is 1 where the book's hand-written example uses 7 — same
 * witness shape (S1 rejects for the missing "role", S2 accepts) — and
 * the shrinker minimizes {"id":1} to {"id":0} (see the T008 worker
 * tests for the same expectation).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { executeWorkerRun } from "../../src/worker/protocol.js";
import {
  compareSchemas,
  type CompareInput,
  type CompareReport,
  type JsonValue,
} from "../../src/core/index.js";
import { runCli } from "../../src/cli/index.js";

const EXAMPLES = fileURLToPath(new URL("../../examples/", import.meta.url).href);
const example = (name: string): string => join(EXAMPLES, name);

function makeWriter(): {
  writer: { write(text: string): boolean };
  text: () => string;
} {
  let text = "";
  return {
    writer: {
      write(chunk: string): boolean {
        text += chunk;
        return true;
      },
    },
    text: () => text,
  };
}

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "schema-witness-cli-"));
}

function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

function readJsonReport(path: string): CompareReport {
  return JSON.parse(readFileSync(path, "utf8")) as CompareReport;
}

function readExample(name: string): JsonValue {
  return JSON.parse(readFileSync(example(name), "utf8")) as JsonValue;
}

const BOOK_LEFT = example("original.schema.json");
const BOOK_RIGHT = example("converted.schema.json");

function bookInput(caseCount = 2000): CompareInput {
  return {
    leftSchema: readExample("original.schema.json"),
    rightSchema: readExample("converted.schema.json"),
    dialect: "2020-12",
    seed: 39001,
    caseCount,
  };
}

/** The finite-corpus limitation sentence (frozen wording, types.ts). */
const FINITE_CORPUS_SENTENCE =
  "No difference found in a finite corpus does not prove the two schemas accept the same instances.";

/**
 * Phrasings that would word a result as a sameness claim about all
 * instances. No CLI output — stdout, JSON report or Markdown — may
 * contain them; the frozen limitation sentence (above) is the only
 * wording the CLI uses for a no-difference result.
 */
const SAMENESS_CLAIM =
  /proven?\s+(?:to\s+be\s+)?the\s+same\b|\bidentical\s+schemas\b/i;

describe("CLI — difference case (book §8.1 pair)", () => {
  it("exits 1 with a DIFFERENCE_FOUND report and a minimized witness", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const mdPath = join(dir, "report.md");
      const out = makeWriter();
      const err = makeWriter();
      const code = runCli(
        [
          "compare",
          "--left",
          BOOK_LEFT,
          "--right",
          BOOK_RIGHT,
          "--seed",
          "39001",
          "--cases",
          "2000",
          "--out",
          outPath,
          "--markdown",
          mdPath,
        ],
        out.writer,
        err.writer,
      );
      expect(code).toBe(1);
      expect(err.text()).toBe("");

      const report = readJsonReport(outPath);
      expect(report.schema).toBe("schema-witness.report/v1");
      expect(report.toolVersion).toBe("1.0.0");
      expect(report.status).toBe("DIFFERENCE_FOUND");
      expect(report.seed).toBe(39001);
      expect(report.requestedCases).toBe(2000);
      expect(report.evaluatedCases).toBe(2000);
      expect(report.mismatchCount).toBeGreaterThanOrEqual(1);
      expect(report.limitations).toContain(FINITE_CORPUS_SENTENCE);

      const known = report.witnesses.find(
        (w) => JSON.stringify(w.originalInstance) === '{"id":1}',
      );
      expect(known).toBeDefined();
      expect(known?.direction).toBe("RIGHT_ONLY");
      expect(known?.leftValid).toBe(false);
      expect(known?.rightValid).toBe(true);
      expect(known?.minimizedInstance).toEqual({ id: 0 });
      expect(known?.shrinkStatus).toBe("MINIMIZED");
      expect(known?.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");

      const markdown = readFileSync(mdPath, "utf8");
      expect(markdown).toContain("DIFFERENCE_FOUND");
      expect(markdown).toContain("## Witnesses");
      expect(markdown).toContain('"id": 0');
      expect(markdown).toContain("## Limitations");
      expect(markdown).toContain(FINITE_CORPUS_SENTENCE);

      expect(out.text()).toContain("status: DIFFERENCE_FOUND");
      expect(out.text()).toContain(`report: ${outPath}`);
      expect(out.text()).toContain(`markdown: ${mdPath}`);
      expect(out.text()).not.toMatch(SAMENESS_CLAIM);
    } finally {
      removeTempDir(dir);
    }
  });

  it("is deterministic: the same seed writes byte-identical reports", () => {
    const dir = makeTempDir();
    try {
      const args = (outPath: string): string[] => [
        "compare",
        "--left",
        BOOK_LEFT,
        "--right",
        BOOK_RIGHT,
        "--seed",
        "39001",
        "--cases",
        "2000",
        "--out",
        outPath,
      ];
      const first = join(dir, "first.json");
      const second = join(dir, "second.json");
      expect(runCli(args(first), makeWriter().writer, makeWriter().writer)).toBe(1);
      expect(runCli(args(second), makeWriter().writer, makeWriter().writer)).toBe(1);
      expect(readFileSync(first, "utf8")).toBe(readFileSync(second, "utf8"));
    } finally {
      removeTempDir(dir);
    }
  });

  it("writes the JSON report to stdout when --out is absent", () => {
    const out = makeWriter();
    const err = makeWriter();
    const code = runCli(
      ["compare", "--left", BOOK_LEFT, "--right", BOOK_RIGHT, "--cases", "20"],
      out.writer,
      err.writer,
    );
    expect(code).toBe(1);
    expect(err.text()).toBe("");
    const report = JSON.parse(out.text()) as CompareReport;
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.seed).toBe(39001);
  });
});

describe("CLI — no-difference case", () => {
  it("exits 0 with NO_DIFFERENCE_FOUND and the limitation text", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const mdPath = join(dir, "report.md");
      const out = makeWriter();
      const err = makeWriter();
      const code = runCli(
        [
          "compare",
          "--left",
          example("same-a.schema.json"),
          "--right",
          example("same-b.schema.json"),
          "--seed",
          "39001",
          "--cases",
          "2000",
          "--out",
          outPath,
          "--markdown",
          mdPath,
        ],
        out.writer,
        err.writer,
      );
      expect(code).toBe(0);
      expect(err.text()).toBe("");

      const report = readJsonReport(outPath);
      expect(report.status).toBe("NO_DIFFERENCE_FOUND");
      expect(report.evaluatedCases).toBe(2000);
      expect(report.mismatchCount).toBe(0);
      expect(report.witnesses).toEqual([]);
      expect(report.limitations).toContain(FINITE_CORPUS_SENTENCE);

      const markdown = readFileSync(mdPath, "utf8");
      expect(markdown).toContain("NO_DIFFERENCE_FOUND");
      expect(markdown).toContain(FINITE_CORPUS_SENTENCE);

      // The limitation wording is present on stdout, and nothing in
      // the CLI output words the result as a sameness claim.
      expect(out.text()).toContain("status: NO_DIFFERENCE_FOUND");
      expect(out.text()).toContain(FINITE_CORPUS_SENTENCE);
      expect(out.text()).not.toMatch(SAMENESS_CLAIM);
      expect(readFileSync(outPath, "utf8")).not.toMatch(SAMENESS_CLAIM);
      expect(markdown).not.toMatch(SAMENESS_CLAIM);
    } finally {
      removeTempDir(dir);
    }
  });
});

describe("CLI — unsupported / invalid / resource-limit cases", () => {
  it("exits 3 with an UNSUPPORTED report for a `format` schema", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const out = makeWriter();
      const err = makeWriter();
      const code = runCli(
        [
          "compare",
          "--left",
          example("unsupported.schema.json"),
          "--right",
          example("plain.schema.json"),
          "--cases",
          "20",
          "--out",
          outPath,
        ],
        out.writer,
        err.writer,
      );
      expect(code).toBe(3);
      expect(err.text()).toBe("");
      const report = readJsonReport(outPath);
      expect(report.status).toBe("UNSUPPORTED");
      expect(report.evaluatedCases).toBe(0);
      expect(report.witnesses).toEqual([]);
      expect(
        report.supportIssues.some((issue) => issue.keyword === "format"),
      ).toBe(true);
      expect(report.limitations).toContain(FINITE_CORPUS_SENTENCE);
      expect(out.text()).toContain("status: UNSUPPORTED");
    } finally {
      removeTempDir(dir);
    }
  });

  // FIX-R1-03: the GPT counterexample — two distinct const literals
  // that JSON.parse merges — must exit 3 UNSUPPORTED with the
  // offending literal in the report, never NO_DIFFERENCE_FOUND.
  it("exits 3 with an UNSUPPORTED report for out-of-domain number literals", () => {
    const dir = makeTempDir();
    try {
      const leftPath = join(dir, "left.json");
      const rightPath = join(dir, "right.json");
      const outPath = join(dir, "report.json");
      writeFileSync(leftPath, '{"const":9007199254740993}');
      writeFileSync(rightPath, '{"const":9007199254740992}');
      const out = makeWriter();
      const err = makeWriter();
      const code = runCli(
        [
          "compare",
          "--left",
          leftPath,
          "--right",
          rightPath,
          "--cases",
          "20",
          "--out",
          outPath,
        ],
        out.writer,
        err.writer,
      );
      expect(code).toBe(3);
      expect(err.text()).toBe("");
      const report = readJsonReport(outPath);
      expect(report.status).toBe("UNSUPPORTED");
      expect(report.evaluatedCases).toBe(0);
      expect(report.witnesses).toEqual([]);
      expect(
        report.supportIssues.some((issue) =>
          issue.reason.includes("9007199254740993"),
        ),
      ).toBe(true);
      expect(out.text()).toContain("status: UNSUPPORTED");
    } finally {
      removeTempDir(dir);
    }
  });

  // FIX-R2-01: the R2 counterexamples — lossy decimals that round to
  // a safe integer (1.00000000000000001 -> 1, 0.99999999999999999 -> 1,
  // 9007199254740990.9 -> 9007199254740991) used to scan clean because
  // the safe-integer branch returned before the lexical consistency
  // check. Each must now exit 3 UNSUPPORTED with the offending
  // literal in the report, never NO_DIFFERENCE_FOUND.
  it.each(["1.00000000000000001", "0.99999999999999999", "9007199254740990.9"])(
    "exits 3 with an UNSUPPORTED report for lossy decimal %s",
    (literal) => {
      const dir = makeTempDir();
      try {
        const leftPath = join(dir, "left.json");
        const rightPath = join(dir, "right.json");
        const outPath = join(dir, "report.json");
        writeFileSync(leftPath, '{"const":1}');
        writeFileSync(rightPath, `{"const":${literal}}`);
        const out = makeWriter();
        const err = makeWriter();
        const code = runCli(
          [
            "compare",
            "--left",
            leftPath,
            "--right",
            rightPath,
            "--cases",
            "20",
            "--out",
            outPath,
          ],
          out.writer,
          err.writer,
        );
        expect(code).toBe(3);
        expect(err.text()).toBe("");
        const report = readJsonReport(outPath);
        expect(report.status).toBe("UNSUPPORTED");
        expect(report.evaluatedCases).toBe(0);
        expect(report.witnesses).toEqual([]);
        expect(
          report.supportIssues.some((issue) =>
            issue.reason.includes(literal),
          ),
        ).toBe(true);
        expect(out.text()).toContain("status: UNSUPPORTED");
      } finally {
        removeTempDir(dir);
      }
    },
  );

  it("exits 2 with an INVALID_SCHEMA report for an invalid schema", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const code = runCli(
        [
          "compare",
          "--left",
          example("invalid-schema.schema.json"),
          "--right",
          BOOK_LEFT,
          "--cases",
          "20",
          "--out",
          outPath,
        ],
        makeWriter().writer,
        makeWriter().writer,
      );
      expect(code).toBe(2);
      const report = readJsonReport(outPath);
      expect(report.status).toBe("INVALID_SCHEMA");
      expect(report.evaluatedCases).toBe(0);
      expect(report.witnesses).toEqual([]);
    } finally {
      removeTempDir(dir);
    }
  });

  it("exits 2 with no report file for a malformed JSON file", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const err = makeWriter();
      const code = runCli(
        [
          "compare",
          "--left",
          example("invalid-json.schema.json"),
          "--right",
          BOOK_LEFT,
          "--out",
          outPath,
        ],
        makeWriter().writer,
        err.writer,
      );
      expect(code).toBe(2);
      expect(existsSync(outPath)).toBe(false);
      expect(err.text()).toContain("invalid-json.schema.json");
      expect(err.text()).toContain("not valid JSON");
    } finally {
      removeTempDir(dir);
    }
  });

  it("exits 2 for a missing input file", () => {
    const err = makeWriter();
    const code = runCli(
      ["compare", "--left", example("does-not-exist.schema.json"), "--right", BOOK_LEFT],
      makeWriter().writer,
      err.writer,
    );
    expect(code).toBe(2);
    expect(err.text()).toContain("cannot read --left");
  });

  it("exits 2 for an unwritable output path", () => {
    const dir = makeTempDir();
    try {
      const blocker = join(dir, "blocker");
      writeFileSync(blocker, "not a directory");
      const err = makeWriter();
      const code = runCli(
        [
          "compare",
          "--left",
          BOOK_LEFT,
          "--right",
          BOOK_RIGHT,
          "--cases",
          "20",
          "--out",
          join(blocker, "report.json"),
        ],
        makeWriter().writer,
        err.writer,
      );
      expect(code).toBe(2);
      expect(err.text()).toContain("cannot write output");
    } finally {
      removeTempDir(dir);
    }
  });

  it("exits 4 with a RESOURCE_LIMIT report for an over-cap case count", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const code = runCli(
        [
          "compare",
          "--left",
          BOOK_LEFT,
          "--right",
          BOOK_RIGHT,
          "--cases",
          "6000",
          "--out",
          outPath,
        ],
        makeWriter().writer,
        makeWriter().writer,
      );
      expect(code).toBe(4);
      const report = readJsonReport(outPath);
      expect(report.status).toBe("RESOURCE_LIMIT");
      expect(report.evaluatedCases).toBe(0);
      expect(report.requestedCases).toBe(6000);
      expect(report.supportIssues[0]?.reason).toContain("CASE_COUNT");
    } finally {
      removeTempDir(dir);
    }
  });

  it("exits 4 with a RESOURCE_LIMIT report for a zero time budget", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const code = runCli(
        [
          "compare",
          "--left",
          BOOK_LEFT,
          "--right",
          BOOK_RIGHT,
          "--cases",
          "2000",
          "--timeout-ms",
          "0",
          "--out",
          outPath,
        ],
        makeWriter().writer,
        makeWriter().writer,
      );
      expect(code).toBe(4);
      const report = readJsonReport(outPath);
      expect(report.status).toBe("RESOURCE_LIMIT");
      expect(report.evaluatedCases).toBe(0);
      expect(report.supportIssues[0]?.reason).toContain("TIMEOUT");
    } finally {
      removeTempDir(dir);
    }
  });

  it("exits 4 for a case count below 1 (the core's frozen boundary)", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const code = runCli(
        [
          "compare",
          "--left",
          BOOK_LEFT,
          "--right",
          BOOK_RIGHT,
          "--cases",
          "0",
          "--out",
          outPath,
        ],
        makeWriter().writer,
        makeWriter().writer,
      );
      expect(code).toBe(4);
      expect(readJsonReport(outPath).status).toBe("RESOURCE_LIMIT");
    } finally {
      removeTempDir(dir);
    }
  });
});

describe("CLI — argument handling", () => {
  it.each([
    [[], "no command"],
    [["bogus"], "unknown command"],
    [["compare", "--left", BOOK_LEFT], "missing --right"],
    [
      ["compare", "--left", BOOK_LEFT, "--right", BOOK_RIGHT, "--bogus", "1"],
      "unknown flag",
    ],
    [
      ["compare", "--left", BOOK_LEFT, "--right", BOOK_RIGHT, "--seed", "abc"],
      "non-numeric --seed",
    ],
    [
      [
        "compare",
        "--left",
        BOOK_LEFT,
        "--right",
        BOOK_RIGHT,
        "--timeout-ms",
        "-5",
      ],
      "negative --timeout-ms",
    ],
    [
      [
        "compare",
        "--left",
        BOOK_LEFT,
        "--left",
        BOOK_RIGHT,
        "--right",
        BOOK_RIGHT,
      ],
      "duplicate --left",
    ],
  ])("exits 2 for %s", (argv) => {
    const err = makeWriter();
    expect(runCli(argv, makeWriter().writer, err.writer)).toBe(2);
    expect(err.text()).toContain("Error:");
  });

  it("exits 0 for --help and prints usage", () => {
    const out = makeWriter();
    expect(runCli(["--help"], out.writer, makeWriter().writer)).toBe(0);
    expect(out.text()).toContain("compare --left");
    expect(out.text()).toContain("Exit codes");
    expect(out.text()).not.toMatch(SAMENESS_CLAIM);
  });

  it("exits 0 for --version and prints the frozen tool version", () => {
    const out = makeWriter();
    expect(runCli(["--version"], out.writer, makeWriter().writer)).toBe(0);
    expect(out.text().trim()).toBe("schema-witness 1.0.0");
  });

  it("accepts --flag=value form", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const code = runCli(
        [
          "compare",
          `--left=${BOOK_LEFT}`,
          `--right=${BOOK_RIGHT}`,
          "--cases=20",
          `--out=${outPath}`,
        ],
        makeWriter().writer,
        makeWriter().writer,
      );
      expect(code).toBe(1);
      expect(readJsonReport(outPath).status).toBe("DIFFERENCE_FOUND");
    } finally {
      removeTempDir(dir);
    }
  });
});

describe("CLI — same summary as the UI path and the core", () => {
  it("matches the worker (UI path) report exactly for the same input and seed", async () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const code = runCli(
        [
          "compare",
          "--left",
          BOOK_LEFT,
          "--right",
          BOOK_RIGHT,
          "--seed",
          "39001",
          "--cases",
          "2000",
          "--out",
          outPath,
        ],
        makeWriter().writer,
        makeWriter().writer,
      );
      expect(code).toBe(1);
      const cliReport = readJsonReport(outPath);

      const workerOutcome = await executeWorkerRun(bookInput(2000));
      expect(workerOutcome.outcome).toBe("completed");
      if (workerOutcome.outcome !== "completed") {
        return;
      }
      // Same core, same pipeline, same seed: the whole report — status,
      // counts, witnesses, support issues, limitations — is identical.
      expect(cliReport).toEqual(workerOutcome.report);
    } finally {
      removeTempDir(dir);
    }
  });

  it("matches the core compareSchemas summary counts for the same input and seed", () => {
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const code = runCli(
        [
          "compare",
          "--left",
          BOOK_LEFT,
          "--right",
          BOOK_RIGHT,
          "--seed",
          "39001",
          "--cases",
          "2000",
          "--out",
          outPath,
        ],
        makeWriter().writer,
        makeWriter().writer,
      );
      expect(code).toBe(1);
      const cliReport = readJsonReport(outPath);
      const coreReport = compareSchemas(
        readExample("original.schema.json"),
        readExample("converted.schema.json"),
        { seed: 39001, caseCount: 2000 },
      );
      for (const field of [
        "status",
        "seed",
        "requestedCases",
        "evaluatedCases",
        "leftValidCount",
        "rightValidCount",
        "mismatchCount",
      ] as const) {
        expect(cliReport[field]).toBe(coreReport[field]);
      }
    } finally {
      removeTempDir(dir);
    }
  });
});

describe("CLI — exit 5 (INTERNAL_ERROR) via a stubbed throwing validator (FIX-T011-06)", () => {
  // No production seam exists for a throwing validator, so the
  // forcing mechanism below is a test-only module stub — no
  // production file is changed for these tests:
  //
  // - runCli takes only (argv, out, err) (src/cli/index.ts); there is
  //   no validator or core-dependency parameter to inject through.
  // - runCompare is module-private (not exported), and compilePair /
  //   generateProbes / runDifferential are imported directly from
  //   ../core/index.js, so a test cannot substitute a validator
  //   through any exported CLI surface.
  // - No public input is known to reach these branches: Ajv does not
  //   throw on JSON probes in practice, compile failures are wrapped
  //   as SchemaCompileError before they can escape compilePair, and
  //   the frozen limits gate runs before any compile or probe.
  //
  // Each test therefore stubs the core module boundary with vi.doMock
  // (test-only, scoped to one freshly imported copy of the CLI) and
  // wraps the REAL compilePair. Everything downstream is the real
  // production code: the real runDifferential catch in
  // src/core/differential.ts turns the throw into an INTERNAL_ERROR
  // chunk report, the real CLI chunk mapping in src/cli/index.ts ends
  // the run with that status, and finish() maps it to exit 5 through
  // exitCodeForStatus. The stub only supplies the throw that no
  // public input produces; it does not fake the exit-5 mapping.
  //
  // The third test is the permanent negative control: the same input
  // through the normally imported runCli (real core, real Ajv
  // validators) exits 1, pinning the stub as the cause of exit 5.

  it("exits 5 with an INTERNAL_ERROR report when a validator throws", async () => {
    vi.resetModules();
    vi.doMock("../../src/core/index.js", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../src/core/index.js")>();
      return {
        ...actual,
        compilePair: (left: JsonValue, right: JsonValue) => {
          const pair = actual.compilePair(left, right);
          return {
            ...pair,
            validateLeft: (): never => {
              throw new Error("stub validator failure (FIX-T011-06)");
            },
          };
        },
      };
    });
    try {
      const { runCli: stubbedRunCli } = await import(
        "../../src/cli/index.js"
      );
      const dir = makeTempDir();
      try {
        const outPath = join(dir, "report.json");
        const out = makeWriter();
        const err = makeWriter();
        const code = stubbedRunCli(
          [
            "compare",
            "--left",
            BOOK_LEFT,
            "--right",
            BOOK_RIGHT,
            "--cases",
            "20",
            "--out",
            outPath,
          ],
          out.writer,
          err.writer,
        );
        expect(code).toBe(5);
        expect(err.text()).toBe("");

        const report = readJsonReport(outPath);
        expect(report.status).toBe("INTERNAL_ERROR");
        expect(report.seed).toBe(39001);
        expect(report.requestedCases).toBe(20);
        // The throw lands on the first probe of the first chunk, so
        // no probe was counted as evaluated and no witness exists.
        expect(report.evaluatedCases).toBe(0);
        expect(report.mismatchCount).toBe(0);
        expect(report.witnesses).toEqual([]);
        expect(report.limitations).toContain(FINITE_CORPUS_SENTENCE);
        expect(out.text()).toContain("status: INTERNAL_ERROR");
      } finally {
        removeTempDir(dir);
      }
    } finally {
      vi.doUnmock("../../src/core/index.js");
      vi.resetModules();
    }
  });

  it("exits 5 with an INTERNAL_ERROR report when compile throws outside SchemaCompileError", async () => {
    // Second exit-5 branch in runCompare: a non-SchemaCompileError
    // throw from compilePair falls through to reportFromInternalError
    // instead of a terminal compile report. Same stubbing shape as
    // the validator test above; the report and mapping are the real
    // production code.
    vi.resetModules();
    vi.doMock("../../src/core/index.js", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../src/core/index.js")>();
      return {
        ...actual,
        compilePair: (): never => {
          throw new Error("stub compile failure (FIX-T011-06)");
        },
      };
    });
    try {
      const { runCli: stubbedRunCli } = await import(
        "../../src/cli/index.js"
      );
      const dir = makeTempDir();
      try {
        const outPath = join(dir, "report.json");
        const out = makeWriter();
        const err = makeWriter();
        const code = stubbedRunCli(
          [
            "compare",
            "--left",
            BOOK_LEFT,
            "--right",
            BOOK_RIGHT,
            "--cases",
            "20",
            "--out",
            outPath,
          ],
          out.writer,
          err.writer,
        );
        expect(code).toBe(5);
        expect(err.text()).toBe("");

        const report = readJsonReport(outPath);
        expect(report.status).toBe("INTERNAL_ERROR");
        expect(report.seed).toBe(39001);
        expect(report.requestedCases).toBe(20);
        expect(report.evaluatedCases).toBe(0);
        expect(report.mismatchCount).toBe(0);
        expect(report.witnesses).toEqual([]);
        expect(report.limitations).toContain(FINITE_CORPUS_SENTENCE);
        expect(out.text()).toContain("status: INTERNAL_ERROR");
      } finally {
        removeTempDir(dir);
      }
    } finally {
      vi.doUnmock("../../src/core/index.js");
      vi.resetModules();
    }
  });

  it("exits 1 for the same input without the stub (negative control)", () => {
    // Same argv through the normally imported runCli (real core, real
    // Ajv validators): the book pair differs, so the run completes
    // with DIFFERENCE_FOUND. Without the stub, this input never
    // yields exit 5 — the stub is what forces the exit-5 path above.
    const dir = makeTempDir();
    try {
      const outPath = join(dir, "report.json");
      const code = runCli(
        [
          "compare",
          "--left",
          BOOK_LEFT,
          "--right",
          BOOK_RIGHT,
          "--cases",
          "20",
          "--out",
          outPath,
        ],
        makeWriter().writer,
        makeWriter().writer,
      );
      expect(code).toBe(1);
      expect(readJsonReport(outPath).status).toBe("DIFFERENCE_FOUND");
    } finally {
      removeTempDir(dir);
    }
  });
});
