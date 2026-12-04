/**
 * P039 SchemaWitness — differential runner (SPEC 1.0.0, T005).
 *
 * Authority: PROJECT_BOOK.md §6.4 (difference判定), §7 (CompareReport /
 * Witness interfaces), §8.1 (worked example); docs/CONTRACTS.md §2/§6;
 * docs/ADR-001.md.
 *
 * This is the first real end-to-end wiring: compilePair (T003) ->
 * generateProbes (T004) -> runDifferential (this module). For each probe
 * the same instance is run through both compiled validators, the two
 * validity booleans are compared, and every disagreement is recorded as
 * a witness carrying the failing side's Ajv errors (instancePath,
 * schemaPath, keyword, message).
 *
 * Status semantics (fail-closed, book §6.4):
 *   - DIFFERENCE_FOUND iff at least one probe disagrees.
 *   - NO_DIFFERENCE_FOUND iff every evaluated probe agrees. This means
 *     only "no witness was found in the finite probe corpus" — it is
 *     never a claim about all instances, and no wording here says
 *     otherwise.
 *   - UNSUPPORTED / INVALID_SCHEMA / RESOURCE_LIMIT are terminal run
 *     statuses and are NEVER reported as DIFFERENCE_FOUND or
 *     NO_DIFFERENCE_FOUND. A run that hits a limit reports
 *     RESOURCE_LIMIT with evaluatedCases recorded honestly (only probes
 *     actually validated on both sides count).
 *
 * Instance limits (book §5.3) are enforced HERE, before validation:
 * T003's note is explicit that validateLeft / validateRight do not
 * enforce them. The frozen helper checkInstanceLimits (support-profile)
 * is reused, not re-implemented: one probe over 64 KiB or deeper than
 * 64 stops the run with RESOURCE_LIMIT. The over-limit probe itself is
 * never validated and never counted in evaluatedCases; counts and
 * witnesses cover only the probes validated before it.
 *
 * The instance limit is side-neutral (it applies to the probe, not to
 * either schema), but SupportIssue requires a `side`. When an
 * over-limit probe stops a run, the recorded "$resource" issue uses
 * side "LEFT" only because the field is mandatory; its reason text
 * states explicitly that the limit applies to both sides, so the side
 * value carries no side meaning there.
 *
 * Witnesses at this stage are UNSHRUNK: minimizeWitness is T006's work,
 * so minimizedInstance is the original instance, shrinkStatus is
 * "UNCHANGED", shrinkEvaluations is 0 and minimality is "NOT_MINIMIZED".
 * Reporting any of those as a shrink result would be false. T006 will
 * fill them in; runDifferential must not pretend shrinking happened.
 *
 * Direction is determined by the validity booleans ONLY (book §6.4):
 * left valid + right invalid -> LEFT_ONLY; left invalid + right valid
 * -> RIGHT_ONLY. The failing side's errors are recorded; the passing
 * side contributes no errors, even if a validator ever returned errors
 * alongside valid=true (those are ignored by design).
 *
 * compilePair failures never reach runDifferential (it takes an already
 * compiled pair). The passthrough for them lives in
 * reportFromCompileError / compareSchemas below: a SchemaCompileError is
 * turned into a report carrying its own status (UNSUPPORTED /
 * INVALID_SCHEMA / RESOURCE_LIMIT), its issues, evaluatedCases 0 and no
 * witnesses — never NO_DIFFERENCE_FOUND.
 */

import {
  checkInstanceLimits,
  DEFAULT_CASE_COUNT,
  DEFAULT_SEED,
  limitViolationToSupportIssue,
} from "./support-profile.js";
import type {
  CompareReport,
  CompiledPair,
  JsonValue,
  RunStatus,
  SupportIssue,
  ValidationError,
  Witness,
} from "./types.js";
import {
  REPORT_LIMITATIONS,
  REPORT_SCHEMA_ID,
  TOOL_VERSION,
} from "./types.js";
import { compilePair, SchemaCompileError } from "./validator.js";
import { generateProbes } from "./generator.js";

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/**
 * Options for runDifferential. All optional so the frozen two-argument
 * form runDifferential(pair, probes) keeps working: seed defaults to
 * the frozen default (39001), requestedCases defaults to the number of
 * probes handed in, supportIssues defaults to [] (schema-level issues
 * are normally carried by the compile step instead; callers that ran a
 * pre-check may pass them through for the report).
 */
export type DifferentialOptions = {
  seed?: number;
  requestedCases?: number;
  supportIssues?: SupportIssue[];
};

/** Options for the end-to-end compareSchemas entry point. */
export type CompareOptions = {
  seed?: number;
  caseCount?: number;
};

// ---------------------------------------------------------------------------
// Report construction helpers
// ---------------------------------------------------------------------------

function baseReport(
  status: RunStatus,
  seed: number,
  requestedCases: number,
  supportIssues: SupportIssue[],
): CompareReport {
  return {
    schema: REPORT_SCHEMA_ID,
    toolVersion: TOOL_VERSION,
    status,
    seed,
    requestedCases,
    evaluatedCases: 0,
    leftValidCount: 0,
    rightValidCount: 0,
    mismatchCount: 0,
    supportIssues: [...supportIssues],
    witnesses: [],
    // The limitations block is mandatory in EVERY report, including
    // terminal UNSUPPORTED / INVALID_SCHEMA / RESOURCE_LIMIT ones.
    limitations: [...REPORT_LIMITATIONS],
  };
}

/** Build one unshrunk witness from a mismatching probe (see header). */
function buildWitness(
  probe: JsonValue,
  leftValid: boolean,
  rightValid: boolean,
  failingSideErrors: ValidationError[],
): Witness {
  return {
    // Direction names the side that ALONE accepts the instance
    // (book §8.1: S1 invalid + S2 valid -> RIGHT_ONLY; T004's
    // benchmark uses the same convention): left valid + right invalid
    // -> LEFT_ONLY, left invalid + right valid -> RIGHT_ONLY.
    direction: leftValid ? "LEFT_ONLY" : "RIGHT_ONLY",
    originalInstance: probe,
    minimizedInstance: probe,
    shrinkStatus: "UNCHANGED",
    shrinkEvaluations: 0,
    minimality: "NOT_MINIMIZED",
    leftValid,
    rightValid,
    // Copy the errors: the validators reuse their error arrays across
    // calls, so a witness must never alias them.
    failingSideErrors: failingSideErrors.map((error) => ({ ...error })),
  };
}

// ---------------------------------------------------------------------------
// runDifferential — book §7.3
// ---------------------------------------------------------------------------

/**
 * Run both compiled validators over the same probe instances and build
 * the comparison report (book §6.4, §7.2).
 *
 * - Probes are evaluated in order. An over-limit probe stops the run:
 *   status RESOURCE_LIMIT, evaluatedCases counts only the probes
 *   validated before it.
 * - A validator that throws on a probe (not expected for JSON probes
 *   under Ajv, but never assumed away) stops the run with
 *   INTERNAL_ERROR and the same honest evaluatedCases accounting.
 * - Otherwise the status is DIFFERENCE_FOUND iff at least one probe
 *   disagreed, else NO_DIFFERENCE_FOUND.
 */
export function runDifferential(
  pair: CompiledPair,
  probes: JsonValue[],
  options: DifferentialOptions = {},
): CompareReport {
  const seed = options.seed ?? DEFAULT_SEED;
  const requestedCases = options.requestedCases ?? probes.length;
  const supportIssues = options.supportIssues ?? [];
  const report = baseReport(
    "NO_DIFFERENCE_FOUND",
    seed,
    requestedCases,
    supportIssues,
  );

  for (let index = 0; index < probes.length; index += 1) {
    const probe = probes[index];

    // Instance limits BEFORE validation (book §5.3; T003's note).
    const violations = checkInstanceLimits(probe);
    if (violations.length > 0) {
      report.status = "RESOURCE_LIMIT";
      for (const violation of violations) {
        report.supportIssues.push(
          limitViolationToSupportIssue(
            {
              ...violation,
              detail: `Probe ${index} exceeds the instance limit — ${violation.detail} Applies to both sides; the probe was not validated.`,
            },
            "LEFT",
          ),
        );
      }
      return report;
    }

    let leftValid: boolean;
    let rightValid: boolean;
    let failingSideErrors: ValidationError[];
    try {
      const left = pair.validateLeft(probe);
      const right = pair.validateRight(probe);
      leftValid = left.valid;
      rightValid = right.valid;
      failingSideErrors = leftValid ? right.errors : left.errors;
    } catch {
      // A validator failure is an internal failure, not a comparison
      // result: no conclusion may be drawn from this run.
      report.status = "INTERNAL_ERROR";
      return report;
    }

    report.evaluatedCases += 1;
    if (leftValid) {
      report.leftValidCount += 1;
    }
    if (rightValid) {
      report.rightValidCount += 1;
    }
    if (leftValid !== rightValid) {
      report.mismatchCount += 1;
      report.witnesses.push(
        buildWitness(probe, leftValid, rightValid, failingSideErrors),
      );
    }
  }

  report.status =
    report.mismatchCount > 0 ? "DIFFERENCE_FOUND" : "NO_DIFFERENCE_FOUND";
  return report;
}

// ---------------------------------------------------------------------------
// Compile-failure passthrough
// ---------------------------------------------------------------------------

/**
 * Turn a SchemaCompileError from compilePair into a report carrying the
 * error's own terminal status (UNSUPPORTED / INVALID_SCHEMA /
 * RESOURCE_LIMIT), its support issues, evaluatedCases 0 and no
 * witnesses. A failed compile is never re-reported as
 * NO_DIFFERENCE_FOUND: no probe was ever run.
 */
export function reportFromCompileError(
  error: SchemaCompileError,
  options: DifferentialOptions = {},
): CompareReport {
  const seed = options.seed ?? DEFAULT_SEED;
  const requestedCases = options.requestedCases ?? 0;
  return baseReport(error.status, seed, requestedCases, error.issues);
}

/**
 * Turn an unexpected (non-compile) failure into an INTERNAL_ERROR
 * report with evaluatedCases 0. Used only by compareSchemas for
 * failures outside the differential loop itself.
 */
export function reportFromInternalError(
  options: DifferentialOptions = {},
): CompareReport {
  const seed = options.seed ?? DEFAULT_SEED;
  const requestedCases = options.requestedCases ?? 0;
  return baseReport("INTERNAL_ERROR", seed, requestedCases, []);
}

// ---------------------------------------------------------------------------
// End-to-end entry point: compilePair -> generateProbes -> runDifferential
// ---------------------------------------------------------------------------

/**
 * Compare two schemas end to end: compile both sides, generate the
 * deterministic probe corpus for the requested seed / case count, and
 * run the differential. Compile failures surface as reports with the
 * compile status (see reportFromCompileError); an out-of-range case
 * count surfaces as RESOURCE_LIMIT; anything else unexpected surfaces
 * as INTERNAL_ERROR. No failure path returns DIFFERENCE_FOUND or
 * NO_DIFFERENCE_FOUND.
 */
export function compareSchemas(
  left: JsonValue,
  right: JsonValue,
  options: CompareOptions = {},
): CompareReport {
  const seed = options.seed ?? DEFAULT_SEED;
  const caseCount = options.caseCount ?? DEFAULT_CASE_COUNT;
  try {
    const pair = compilePair(left, right);
    const probes = generateProbes(pair, seed, caseCount);
    return runDifferential(pair, probes, {
      seed,
      requestedCases: caseCount,
    });
  } catch (error) {
    if (error instanceof SchemaCompileError) {
      return reportFromCompileError(error, {
        seed,
        requestedCases: caseCount,
      });
    }
    if (error instanceof RangeError) {
      // generateProbes rejects an out-of-range count (or a non-finite
      // seed) with RangeError: that is a resource-boundary failure.
      const report = baseReport("RESOURCE_LIMIT", seed, caseCount, [
        {
          side: "LEFT",
          schemaPointer: "",
          keyword: "$resource",
          reason: `RESOURCE_LIMIT: CASE_COUNT — ${error.message}`,
        },
      ]);
      return report;
    }
    return reportFromInternalError({ seed, requestedCases: caseCount });
  }
}
