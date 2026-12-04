#!/usr/bin/env node
/**
 * P039 SchemaWitness — offline CLI (SPEC 1.0.0, T010).
 *
 * Authority: PROJECT_BOOK.md §7.2 (result interface), §8.1 (worked
 * example), §10.2 (CLI calls the same core directly), §11.3 (target
 * command); IMPLEMENTATION_PLAN.md §7.2 (target command + frozen exit
 * codes); docs/CONTRACTS.md §8 (exit-code table).
 *
 * The CLI is a thin shell over the shared core (src/core/index.ts):
 * compilePair -> generateProbes -> runDifferential -> minimizeWitness,
 * with exportJson / exportMarkdown for the report files. It contains
 * no differential, generation, shrinking or explanation logic of its
 * own. The pipeline below mirrors the worker's executeWorkerRun
 * (src/worker/protocol.ts) chunk for chunk — same chunk size, same
 * merge rules, same shrink budget — so the CLI and the UI (which runs
 * through the worker) produce the same report for the same input,
 * seed and version. The CLI does NOT import the worker: the brief is
 * that the CLI calls the shared core directly.
 *
 * Exit codes come from the frozen STATUS_EXIT_CODES table in
 * src/core/types.ts (exitCodeForStatus), never from numbers written
 * here: 0 NO_DIFFERENCE_FOUND, 1 DIFFERENCE_FOUND, 2 INVALID_SCHEMA
 * (and CLI-level invalid input: unreadable file, malformed JSON, bad
 * flags, unwritable output), 3 UNSUPPORTED, 4 RESOURCE_LIMIT,
 * 5 INTERNAL_ERROR.
 *
 * Honesty rule (book §3.3, plan §0 rule 2): NO_DIFFERENCE_FOUND means
 * only "no witness was found in the finite probe corpus". Nothing in
 * this file — usage text, stdout summary or report — words it as a
 * claim that the two schemas accept the same instances in all cases.
 *
 * Offline only: the CLI reads only the two schema paths the user
 * gives it (plus nothing else) and writes only the output paths the
 * user gives it. No network, no remote $ref resolution (the core
 * rejects remote references as UNSUPPORTED), no telemetry.
 *
 * Synthetic data only: the bundled examples are the book's worked
 * example and trivial synthetic schemas, not real schemas.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scanJsonNumberLiterals } from "../core/json-numbers.js";
import {
  DEFAULT_CASE_COUNT,
  DEFAULT_SEED,
  REPORT_LIMITATIONS,
  REPORT_SCHEMA_ID,
  TOOL_VERSION,
  compilePair,
  exitCodeForStatus,
  explainWitness,
  exportJson,
  exportMarkdown,
  generateProbes,
  minimizeWitness,
  reportFromCompileError,
  reportFromInternalError,
  runDifferential,
  SchemaCompileError,
  type CompareReport,
  type CompiledPair,
  type JsonValue,
  type SupportIssue,
} from "../core/index.js";

// ---------------------------------------------------------------------------
// Tunables (T010-chosen, not frozen by the book)
// ---------------------------------------------------------------------------

/** Probes evaluated per chunk between deadline checks. Same value as
 *  the worker default (DEFAULT_WORKER_CHUNK_SIZE): chunking does not
 *  change the result, it only gives the timeout a place to stop the
 *  run (see the worker protocol header). */
export const CLI_CHUNK_SIZE = 100 as const;

/** Default wall-clock budget for one run (differential + shrink).
 *  Same value as the worker default (DEFAULT_WORKER_TIMEOUT_MS). */
export const CLI_DEFAULT_TIMEOUT_MS = 30_000 as const;

/** Global wall-clock budget for the shrink phase of one run. Same
 *  value as the worker default (DEFAULT_WORKER_SHRINK_BUDGET_MS).
 *  When it is hit, the remaining witnesses stay exactly as
 *  runDifferential produced them (honest unshrunk witnesses). */
export const CLI_SHRINK_BUDGET_MS = 10_000 as const;

// ---------------------------------------------------------------------------
// Output plumbing (kept injectable so tests can capture stdout/stderr)
// ---------------------------------------------------------------------------

/** Minimal write-only sink; process.stdout / process.stderr satisfy it. */
export type LineWriter = {
  write(text: string): unknown;
};

/**
 * Minimal typing for the Node.js `process` global used by this CLI.
 * Module-scoped (not global), so it cannot clash with any typing
 * another task adds later; it covers only what the CLI uses.
 */
declare const process: {
  argv: string[];
  stdout: LineWriter;
  stderr: LineWriter;
  exitCode: number | undefined;
};

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

export type CliOptions = {
  leftPath: string;
  rightPath: string;
  seed: number;
  caseCount: number;
  outPath: string | null;
  markdownPath: string | null;
  timeoutMs: number;
};

const COMPARE_FLAGS = [
  "--left",
  "--right",
  "--seed",
  "--cases",
  "--out",
  "--markdown",
  "--timeout-ms",
] as const;

type ParseResult =
  | { ok: true; options: CliOptions }
  | { ok: false; message: string };

function parseFailure(message: string): ParseResult {
  return { ok: false, message };
}

/**
 * Parse the arguments after `compare`. Both `--flag value` and
 * `--flag=value` are accepted. Unknown flags, positional arguments,
 * duplicates and missing values are invalid input (exit 2).
 *
 * --seed / --cases are passed to the core as parsed numbers: a value
 * that is not a number at all is a CLI error, but an out-of-range or
 * non-integer count is the core's call — generateProbes rejects it
 * with RangeError and the run reports RESOURCE_LIMIT (exit 4), exactly
 * as the core defines it. The CLI does not second-guess the core.
 * --timeout-ms is the CLI's own option, so a non-integer or negative
 * value is a CLI error.
 */
function parseCompareArgs(args: string[]): ParseResult {
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    let flag: string;
    let value: string | undefined;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 2) {
      flag = arg.slice(0, eq);
      value = arg.slice(eq + 1);
    } else {
      flag = arg;
    }
    if (!(COMPARE_FLAGS as readonly string[]).includes(flag)) {
      return parseFailure(`Unknown argument "${arg}".`);
    }
    if (seen.has(flag)) {
      return parseFailure(`Duplicate argument "${flag}".`);
    }
    seen.add(flag);
    if (value === undefined) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) {
        return parseFailure(`Missing value for "${flag}".`);
      }
      value = next;
      i += 1;
    }
    if (value === "") {
      return parseFailure(`Empty value for "${flag}".`);
    }
    values.set(flag, value);
  }

  const leftPath = values.get("--left");
  const rightPath = values.get("--right");
  if (leftPath === undefined || rightPath === undefined) {
    const missing = [
      leftPath === undefined ? "--left" : null,
      rightPath === undefined ? "--right" : null,
    ]
      .filter((flag): flag is string => flag !== null)
      .join(" and ");
    return parseFailure(`Missing required ${missing} <path>.`);
  }

  const seedText = values.get("--seed");
  let seed: number = DEFAULT_SEED;
  if (seedText !== undefined) {
    seed = Number(seedText);
    if (Number.isNaN(seed)) {
      return parseFailure(`--seed must be a number; got "${seedText}".`);
    }
  }

  const casesText = values.get("--cases");
  let caseCount: number = DEFAULT_CASE_COUNT;
  if (casesText !== undefined) {
    caseCount = Number(casesText);
    if (Number.isNaN(caseCount)) {
      return parseFailure(`--cases must be a number; got "${casesText}".`);
    }
  }

  const timeoutText = values.get("--timeout-ms");
  let timeoutMs: number = CLI_DEFAULT_TIMEOUT_MS;
  if (timeoutText !== undefined) {
    timeoutMs = Number(timeoutText);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0) {
      return parseFailure(
        `--timeout-ms must be a non-negative integer; got "${timeoutText}".`,
      );
    }
  }

  return {
    ok: true,
    options: {
      leftPath,
      rightPath,
      seed,
      caseCount,
      outPath: values.get("--out") ?? null,
      markdownPath: values.get("--markdown") ?? null,
      timeoutMs,
    },
  };
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

export const CLI_USAGE = `SchemaWitness ${TOOL_VERSION} — offline differential testing of two Draft 2020-12 JSON Schemas.

Usage:
  schema-witness compare --left <path> --right <path> [--seed N] [--cases N]
                         [--out <path>] [--markdown <path>] [--timeout-ms N]
  schema-witness --help
  schema-witness --version

Options:
  --left <path>       Left schema file (JSON). Required.
  --right <path>      Right schema file (JSON). Required.
  --seed N            Probe seed (default ${DEFAULT_SEED}).
  --cases N           Probe count, 1..5000 (default ${DEFAULT_CASE_COUNT}).
                      A count outside the frozen range reports RESOURCE_LIMIT.
  --out <path>        Write the JSON report (schema-witness.report/v1) here.
                      Without --out the JSON report goes to stdout.
  --markdown <path>   Also write the Markdown rendering of the report here.
  --timeout-ms N      Wall-clock budget for the run in ms (default ${CLI_DEFAULT_TIMEOUT_MS}).
                      A run that exceeds it reports RESOURCE_LIMIT.

Exit codes (frozen, plan §7.2):
  0  NO_DIFFERENCE_FOUND — no witness in the finite probe corpus
  1  DIFFERENCE_FOUND — at least one minimized witness in the report
  2  Invalid input / invalid schema (bad flags, unreadable file,
     malformed JSON, invalid schema, unwritable output path)
  3  UNSUPPORTED — a keyword or construct outside the frozen subset
  4  RESOURCE_LIMIT — a frozen limit or the time budget was exceeded
  5  INTERNAL_ERROR — an unexpected internal failure

NO_DIFFERENCE_FOUND means only that no probe in the finite corpus
differed between the two schemas. It does not prove the two schemas
accept the same instances. The CLI reads only the paths above and
writes only the output paths above; it makes no network requests.
`;

function printUsage(writer: LineWriter): void {
  writer.write(CLI_USAGE);
}

// ---------------------------------------------------------------------------
// Report construction for CLI-level terminal conditions
// ---------------------------------------------------------------------------

/**
 * Build a RESOURCE_LIMIT report. Same shape as the report
 * compareSchemas builds for a RangeError from generateProbes and the
 * one the worker builds for the same failure (same "$resource" issue
 * shape, evaluatedCases 0, no witnesses): the reason text names the
 * limit that was hit.
 */
function resourceLimitReport(
  seed: number,
  requestedCases: number,
  reason: string,
): CompareReport {
  return {
    schema: REPORT_SCHEMA_ID,
    toolVersion: TOOL_VERSION,
    status: "RESOURCE_LIMIT",
    seed,
    requestedCases,
    evaluatedCases: 0,
    leftValidCount: 0,
    rightValidCount: 0,
    mismatchCount: 0,
    supportIssues: [
      {
        side: "LEFT",
        schemaPointer: "",
        keyword: "$resource",
        reason,
      },
    ],
    witnesses: [],
    limitations: [...REPORT_LIMITATIONS],
  };
}

/** A "$resource" issue recording that the run's time budget expired. */
function timeoutIssue(
  timeoutMs: number,
  evaluated: number,
  total: number,
): SupportIssue {
  return {
    side: "LEFT",
    schemaPointer: "",
    keyword: "$resource",
    reason: `RESOURCE_LIMIT: TIMEOUT — Run exceeded the CLI time budget of ${timeoutMs} ms after evaluating ${evaluated} of ${total} probes.`,
  };
}

// ---------------------------------------------------------------------------
// Finishing a run: write the exports, print the summary, map the exit code
// ---------------------------------------------------------------------------

/**
 * Write the report exports and print the one-line summary. Returns the
 * frozen exit code for the report status.
 *
 * - The JSON report is always written (to --out, or to stdout when no
 *   --out is given). The Markdown rendering is written only when
 *   --markdown is given. Parent directories are created.
 * - When the JSON report goes to stdout, no summary lines are printed
 *   there, so stdout stays parseable JSON.
 * - A failure to render the report is an internal failure (exit 5);
 *   a failure to write a user-given output path is invalid input
 *   (exit 2: the path itself is unusable).
 * - `pair` is only needed to explain the first witness's structural
 *   hints on stdout; the report files themselves carry no hints (the
 *   frozen CompareReport shape has no hints field).
 */
function finish(
  report: CompareReport,
  options: CliOptions,
  out: LineWriter,
  err: LineWriter,
  pair?: CompiledPair,
): number {
  let json: string;
  let markdown: string | null = null;
  try {
    json = exportJson(report);
    if (options.markdownPath !== null) {
      markdown = exportMarkdown(report);
    }
  } catch {
    err.write("Error: failed to render the report (internal error).\n");
    return 5;
  }

  try {
    if (options.outPath !== null) {
      const outPath = resolve(options.outPath);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, json);
    } else {
      out.write(json);
    }
    if (options.markdownPath !== null && markdown !== null) {
      const mdPath = resolve(options.markdownPath);
      mkdirSync(dirname(mdPath), { recursive: true });
      writeFileSync(mdPath, markdown);
    }
  } catch {
    const badPath = options.outPath ?? options.markdownPath ?? "";
    err.write(`Error: cannot write output to "${badPath}".\n`);
    return 2;
  }

  // Summary lines only when the report went to files, so a stdout
  // JSON report stays machine-parseable.
  if (options.outPath !== null || options.markdownPath !== null) {
    out.write(`status: ${report.status}\n`);
    out.write(
      `seed: ${report.seed}  requested: ${report.requestedCases}  evaluated: ${report.evaluatedCases}  mismatches: ${report.mismatchCount}\n`,
    );
    if (report.status === "NO_DIFFERENCE_FOUND") {
      // The frozen finite-corpus limitation, verbatim — never a
      // rewording that could drift into a sameness claim.
      out.write(`${REPORT_LIMITATIONS[1]}\n`);
    }
    if (report.witnesses.length > 0) {
      const first = report.witnesses[0];
      out.write(
        `witnesses: ${report.witnesses.length} (first, ${first.direction}): ${JSON.stringify(first.minimizedInstance)}\n`,
      );
      if (pair !== undefined) {
        for (const hint of explainWitness(pair, first)) {
          out.write(
            `hint: ${hint.keyword} at ${hint.instancePath || "/"} — ${hint.note}\n`,
          );
        }
      }
    }
    if (options.outPath !== null) {
      out.write(`report: ${options.outPath}\n`);
    }
    if (options.markdownPath !== null) {
      out.write(`markdown: ${options.markdownPath}\n`);
    }
  }
  return exitCodeForStatus(report.status);
}

// ---------------------------------------------------------------------------
// The comparison run (mirrors executeWorkerRun's pipeline)
// ---------------------------------------------------------------------------

/**
 * Read and parse one schema file. Returns null (after writing the
 * error) for an unreadable file or malformed JSON (exit 2). A parsed
 * schema is returned with its lexical precision issues, if any
 * (FIX-R1-03): the raw text is scanned with the shared helper in
 * src/core/json-numbers.ts AFTER a successful parse, so a malformed
 * file still reports as malformed JSON; the caller turns lexical
 * issues into an UNSUPPORTED report (exit 3) before any comparison
 * runs, because JSON.parse has already discarded the literals.
 */
function readSchemaFile(
  path: string,
  flag: "--left" | "--right",
  err: LineWriter,
): { schema: JsonValue; lexicalIssues: SupportIssue[] } | null {
  let text: string;
  try {
    text = readFileSync(resolve(path), "utf8");
  } catch {
    err.write(`Error: cannot read ${flag} file "${path}".\n`);
    return null;
  }
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(text) as JsonValue;
  } catch {
    err.write(`Error: ${flag} file "${path}" is not valid JSON.\n`);
    return null;
  }
  const side = flag === "--left" ? "LEFT" : "RIGHT";
  return {
    schema: parsed,
    lexicalIssues: scanJsonNumberLiterals(text).map((hit) => ({
      side,
      schemaPointer: hit.pointer,
      keyword:
        hit.pointer === ""
          ? "$schema"
          : (hit.pointer.split("/").pop() ?? "$schema"),
      reason: hit.reason,
    })),
  };
}

/** Fail closed on lexical precision issues: UNSUPPORTED report, exit 3. */
function unsupportedFromLexical(
  issues: SupportIssue[],
  side: "LEFT" | "RIGHT",
  options: CliOptions,
  out: LineWriter,
  err: LineWriter,
): number {
  return finish(
    reportFromCompileError(
      new SchemaCompileError(
        "UNSUPPORTED",
        issues,
        `${side} schema cannot be compiled (UNSUPPORTED): ${issues[0]?.reason ?? "no detail"}`,
        side,
      ),
      { seed: options.seed, requestedCases: options.caseCount },
    ),
    options,
    out,
    err,
  );
}

function runCompare(
  options: CliOptions,
  startedAt: number,
  out: LineWriter,
  err: LineWriter,
): number {
  const seed = options.seed;
  const caseCount = options.caseCount;
  const timeoutMs = options.timeoutMs;
  const deadline = startedAt + timeoutMs;
  const timedOut = (): boolean => Date.now() >= deadline;

  // --- Read the two input files (the only reads this CLI performs).
  const leftRead = readSchemaFile(options.leftPath, "--left", err);
  if (leftRead === null) {
    return 2;
  }
  if (leftRead.lexicalIssues.length > 0) {
    return unsupportedFromLexical(
      leftRead.lexicalIssues,
      "LEFT",
      options,
      out,
      err,
    );
  }
  const leftSchema = leftRead.schema;
  const rightRead = readSchemaFile(options.rightPath, "--right", err);
  if (rightRead === null) {
    return 2;
  }
  if (rightRead.lexicalIssues.length > 0) {
    return unsupportedFromLexical(
      rightRead.lexicalIssues,
      "RIGHT",
      options,
      out,
      err,
    );
  }
  const rightSchema = rightRead.schema;

  // --- A budget already spent before any work started is a resource
  // --- limit, not a comparison result (e.g. --timeout-ms 0).
  if (timedOut()) {
    return finish(
      resourceLimitReport(
        seed,
        caseCount,
        `RESOURCE_LIMIT: TIMEOUT — Run exceeded the CLI time budget of ${timeoutMs} ms before evaluating any probe.`,
      ),
      options,
      out,
      err,
    );
  }

  // --- Compile (fail-closed: UNSUPPORTED / INVALID_SCHEMA /
  // --- RESOURCE_LIMIT surface as reports, never as a comparison result).
  let pair: CompiledPair;
  try {
    pair = compilePair(leftSchema, rightSchema);
  } catch (error) {
    if (error instanceof SchemaCompileError) {
      return finish(
        reportFromCompileError(error, { seed, requestedCases: caseCount }),
        options,
        out,
        err,
      );
    }
    return finish(
      reportFromInternalError({ seed, requestedCases: caseCount }),
      options,
      out,
      err,
    );
  }

  // --- Generate the deterministic probe corpus.
  let probes: JsonValue[];
  try {
    probes = generateProbes(pair, seed, caseCount);
  } catch (error) {
    if (error instanceof RangeError) {
      return finish(
        resourceLimitReport(
          seed,
          caseCount,
          `RESOURCE_LIMIT: CASE_COUNT — ${error.message}`,
        ),
        options,
        out,
        err,
      );
    }
    return finish(
      reportFromInternalError({ seed, requestedCases: caseCount }),
      options,
      out,
      err,
    );
  }
  const total = probes.length;

  // --- Evaluate in chunks. Merged report: seeded from an empty
  // --- runDifferential so the shape, status default and mandatory
  // --- limitations are the core's own (same as the worker).
  const merged = runDifferential(pair, [], { seed, requestedCases: caseCount });
  for (let offset = 0; offset < probes.length; offset += CLI_CHUNK_SIZE) {
    if (timedOut()) {
      merged.status = "RESOURCE_LIMIT";
      merged.supportIssues.push(
        timeoutIssue(timeoutMs, merged.evaluatedCases, total),
      );
      return finish(merged, options, out, err, pair);
    }
    const chunk = probes.slice(offset, offset + CLI_CHUNK_SIZE);
    const chunkReport = runDifferential(pair, chunk, {
      seed,
      requestedCases: caseCount,
    });
    merged.evaluatedCases += chunkReport.evaluatedCases;
    merged.leftValidCount += chunkReport.leftValidCount;
    merged.rightValidCount += chunkReport.rightValidCount;
    merged.mismatchCount += chunkReport.mismatchCount;
    merged.witnesses.push(...chunkReport.witnesses);
    merged.supportIssues.push(...chunkReport.supportIssues);
    if (
      chunkReport.status === "RESOURCE_LIMIT" ||
      chunkReport.status === "INTERNAL_ERROR"
    ) {
      // A limit / internal failure inside a chunk ends the run with
      // that status and honest counts; it is a completed report, not a
      // comparison result.
      merged.status = chunkReport.status;
      return finish(merged, options, out, err, pair);
    }
    merged.status =
      merged.mismatchCount > 0 ? "DIFFERENCE_FOUND" : "NO_DIFFERENCE_FOUND";
  }

  // --- Shrink every witness with the shared shrinker (same code the
  // --- worker uses). A global shrink deadline bounds the phase; when
  // --- it is hit, the remaining witnesses stay unshrunk (honest
  // --- UNCHANGED / NOT_MINIMIZED), and the run still completes with
  // --- its differential result.
  const shrinkDeadline = Math.min(Date.now() + CLI_SHRINK_BUDGET_MS, deadline);
  for (let index = 0; index < merged.witnesses.length; index += 1) {
    if (Date.now() >= shrinkDeadline) {
      break;
    }
    merged.witnesses[index] = minimizeWitness(pair, merged.witnesses[index]);
  }
  merged.status =
    merged.mismatchCount > 0 ? "DIFFERENCE_FOUND" : "NO_DIFFERENCE_FOUND";
  return finish(merged, options, out, err, pair);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Run the CLI with the given arguments (excluding the node binary and
 * script path). Returns the process exit code; never calls
 * process.exit itself, so tests can call it in-process. `out`/`err`
 * default to the real process streams.
 */
export function runCli(
  argv: string[],
  out: LineWriter = process.stdout,
  err: LineWriter = process.stderr,
): number {
  const startedAt = Date.now();

  if (argv.length === 0) {
    err.write("Error: no command given.\n");
    printUsage(err);
    return 2;
  }
  const [command, ...rest] = argv;
  if (command === "--help" || command === "-h" || command === "help") {
    printUsage(out);
    return 0;
  }
  if (
    command === "--version" ||
    command === "-V" ||
    command === "version"
  ) {
    out.write(`schema-witness ${TOOL_VERSION}\n`);
    return 0;
  }
  if (command !== "compare") {
    err.write(`Error: unknown command "${command}".\n`);
    printUsage(err);
    return 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    printUsage(out);
    return 0;
  }
  const parsed = parseCompareArgs(rest);
  if (!parsed.ok) {
    err.write(`Error: ${parsed.message}\n`);
    printUsage(err);
    return 2;
  }
  return runCompare(parsed.options, startedAt, out, err);
}

// Run only when executed as a script (node dist/cli/index.js ...),
// not when imported by tests.
const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (entryPath !== "" && entryPath === fileURLToPath(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
