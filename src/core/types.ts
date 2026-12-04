/**
 * P039 SchemaWitness — frozen core contract (SPEC 1.0.0, T002).
 *
 * This module is the single definition point for every input/output type,
 * result status, lifecycle phase, report identifier, CLI exit code and
 * JSON Pointer convention in the project. Later tasks (T003–T010) must
 * import from here; they must NOT define their own result states,
 * report schema ids, exit codes or pointer rules.
 *
 * Authority: PROJECT_BOOK.md §5–§7 and IMPLEMENTATION_PLAN.md §0, §7.2–§7.3.
 * Interpretive decisions that go beyond the literal book text are recorded
 * in docs/ADR-001.md, not hidden in this file.
 *
 * Honesty rule (book §3.3, plan §0 rule 2): NO_DIFFERENCE_FOUND means only
 * "no witness was found in the finite probe corpus". It is never a claim
 * that the two schemas accept the same instances. No status, type, comment
 * or document in this project may word it as a proof of sameness.
 */

// ---------------------------------------------------------------------------
// JSON values
// ---------------------------------------------------------------------------

/** Any JSON value. Schemas and probe instances are both JsonValues. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/** Which side of a comparison a schema, issue or error belongs to. */
export type SchemaSide = "LEFT" | "RIGHT";

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/**
 * Input to one comparison run (book §7.1).
 *
 * - `dialect` is frozen to "2020-12": any other dialect is UNSUPPORTED.
 * - `seed` defaults to DEFAULT_SEED (39001); `caseCount` defaults to
 *   DEFAULT_CASE_COUNT (2000) and must not exceed MAX_CASE_COUNT (5000).
 *   Both defaults live in support-profile.ts (book §5.3 limits).
 */
export type CompareInput = {
  leftSchema: JsonValue;
  rightSchema: JsonValue;
  dialect: "2020-12";
  seed: number;
  caseCount: number;
};

/** One fail-closed support problem found by the pre-check (book §7.1). */
export type SupportIssue = {
  side: SchemaSide;
  /** JSON Pointer (see pointer conventions below) to the offending node. */
  schemaPointer: string;
  /** The offending keyword, or the synthetic marker "$resource" for a
   *  resource-boundary violation (see support-profile.ts). */
  keyword: string;
  reason: string;
};

// ---------------------------------------------------------------------------
// Result statuses — exactly six, no others may be invented.
// ---------------------------------------------------------------------------

export type RunStatus =
  | "DIFFERENCE_FOUND"
  | "NO_DIFFERENCE_FOUND"
  | "UNSUPPORTED"
  | "INVALID_SCHEMA"
  | "RESOURCE_LIMIT"
  | "INTERNAL_ERROR";

/** The six statuses, in book order. Use this — never a hand-written list. */
export const RUN_STATUSES: readonly RunStatus[] = [
  "DIFFERENCE_FOUND",
  "NO_DIFFERENCE_FOUND",
  "UNSUPPORTED",
  "INVALID_SCHEMA",
  "RESOURCE_LIMIT",
  "INTERNAL_ERROR",
] as const;

export function isRunStatus(value: unknown): value is RunStatus {
  return (
    typeof value === "string" &&
    (RUN_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * What each status means. NO_DIFFERENCE_FOUND is worded exactly as the
 * book requires: a finite-corpus observation, never a sameness claim.
 */
export const RUN_STATUS_MEANINGS: Readonly<Record<RunStatus, string>> = {
  DIFFERENCE_FOUND:
    "At least one probe instance was accepted by one schema and rejected by the other.",
  NO_DIFFERENCE_FOUND:
    "No probe instance in the finite corpus differed between the two schemas. This does not prove the two schemas accept the same instances.",
  UNSUPPORTED:
    "A keyword, dialect, reference or construct outside the frozen supported subset was found; the comparison was not run.",
  INVALID_SCHEMA:
    "A schema is not a valid JSON Schema in the supported subset (malformed JSON, invalid keyword value, or a compile failure).",
  RESOURCE_LIMIT:
    "A frozen resource limit was exceeded (schema/instance size, depth, node count, case count, regex length, worker budget or shrink budget).",
  INTERNAL_ERROR:
    "An unexpected internal failure occurred; no comparison conclusion may be drawn from this run.",
};

/** Every RunStatus is a terminal outcome of a run: none transitions onward. */
export function isTerminalStatus(status: RunStatus): boolean {
  return RUN_STATUSES.includes(status);
}

// ---------------------------------------------------------------------------
// Witnesses
// ---------------------------------------------------------------------------

export type WitnessDirection = "LEFT_ONLY" | "RIGHT_ONLY";

/** One Ajv validation error on the failing side (book §7.2). */
export type ValidationError = {
  instancePath: string;
  schemaPath: string;
  keyword: string;
  message?: string;
};

/** Outcome of running one validator over one instance. */
export type ValidationResult = {
  valid: boolean;
  errors: ValidationError[];
};

export type ShrinkStatus = "MINIMIZED" | "BUDGET_REACHED" | "UNCHANGED";

export type Minimality =
  | "1_MINIMAL_IN_SUPPORTED_OPERATORS"
  | "NOT_MINIMIZED";

/**
 * A verified difference witness (book §7.2).
 * `minimality` may only claim 1-minimality inside the implemented shrink
 * operators; it must never be worded as a globally smallest JSON value.
 */
export type Witness = {
  direction: WitnessDirection;
  originalInstance: JsonValue;
  minimizedInstance: JsonValue;
  shrinkStatus: ShrinkStatus;
  shrinkEvaluations: number;
  minimality: Minimality;
  leftValid: boolean;
  rightValid: boolean;
  failingSideErrors: ValidationError[];
};

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

/** Frozen report schema identifier (book §7.2, §10.1; plan §1.2). */
export const REPORT_SCHEMA_ID = "schema-witness.report/v1" as const;

/** Frozen tool version reported in every CompareReport (SPEC 1.0.0). */
export const TOOL_VERSION = "1.0.0" as const;

/**
 * Mandatory limitation strings carried by every report. The second string
 * is the book §8.2 limitation, reworded without any sameness-claim wording:
 * a finite corpus with no witness is not a proof about all instances.
 */
export const REPORT_LIMITATIONS: readonly string[] = [
  "A found witness proves a difference for this instance.",
  "No difference found in a finite corpus does not prove the two schemas accept the same instances.",
  "Related schema changes are clues, not a proof of cause.",
] as const;

/** Auditable comparison report (book §7.2). */
export type CompareReport = {
  schema: typeof REPORT_SCHEMA_ID;
  toolVersion: string;
  status: RunStatus;
  seed: number;
  requestedCases: number;
  evaluatedCases: number;
  leftValidCount: number;
  rightValidCount: number;
  mismatchCount: number;
  supportIssues: SupportIssue[];
  witnesses: Witness[];
  limitations: string[];
};

// ---------------------------------------------------------------------------
// Compiled pair (book §7.3: compilePair output)
// ---------------------------------------------------------------------------

/**
 * The two schemas compiled into isolated validators (book §6.2).
 * The validators must be independent Ajv 2020-12 instances with identical
 * options: coerceTypes=false, useDefaults=false, removeAdditional=false,
 * no custom formats, no custom keywords. T003 owns the implementation;
 * this type only freezes the shape T004–T007 may rely on.
 */
export type CompiledPair = {
  leftSchema: JsonValue;
  rightSchema: JsonValue;
  dialect: "2020-12";
  validateLeft: (instance: JsonValue) => ValidationResult;
  validateRight: (instance: JsonValue) => ValidationResult;
};

// ---------------------------------------------------------------------------
// Core function signatures (book §7.3) — declarations only.
// Implementations belong to T003–T006/T010; this file freezes the shapes.
// ---------------------------------------------------------------------------

export declare function analyzeSupport(
  schema: JsonValue,
  side: SchemaSide,
): SupportIssue[];

export declare function compilePair(
  left: JsonValue,
  right: JsonValue,
): CompiledPair;

export declare function generateProbes(
  pair: CompiledPair,
  seed: number,
  count: number,
): JsonValue[];

export declare function runDifferential(
  pair: CompiledPair,
  probes: JsonValue[],
): CompareReport;

export declare function minimizeWitness(
  pair: CompiledPair,
  witness: Witness,
): Witness;

export declare function exportJson(report: CompareReport): string;

export declare function exportMarkdown(report: CompareReport): string;

// ---------------------------------------------------------------------------
// Run lifecycle state machine
// ---------------------------------------------------------------------------
//
// RunStatus values are terminal *outcomes*. The *lifecycle* of a run is a
// separate phase machine below; a run ends in phase DONE carrying exactly
// one RunStatus. No phase may jump backwards, and DONE has no outgoing
// transitions. INTERNAL_ERROR is reachable from every started phase
// (every phase after IDLE).
//
//   IDLE -> SUPPORT_CHECK -> COMPILING -> GENERATING_PROBES
//        -> RUNNING_DIFFERENTIAL -> SHRINKING -> DONE
//   Any phase after IDLE may also go directly to DONE, carrying the
//   status that cut the run short (see PHASE_TERMINAL_STATUSES). IDLE
//   itself has no outcome: a run that never started reports nothing.
//

export type RunPhase =
  | "IDLE"
  | "SUPPORT_CHECK"
  | "COMPILING"
  | "GENERATING_PROBES"
  | "RUNNING_DIFFERENTIAL"
  | "SHRINKING"
  | "DONE";

export const RUN_PHASES: readonly RunPhase[] = [
  "IDLE",
  "SUPPORT_CHECK",
  "COMPILING",
  "GENERATING_PROBES",
  "RUNNING_DIFFERENTIAL",
  "SHRINKING",
  "DONE",
] as const;

/** Allowed phase transitions. DONE is terminal: its list is empty. */
export const ALLOWED_PHASE_TRANSITIONS: Readonly<Record<RunPhase, readonly RunPhase[]>> = {
  IDLE: ["SUPPORT_CHECK"],
  SUPPORT_CHECK: ["COMPILING", "DONE"],
  COMPILING: ["GENERATING_PROBES", "DONE"],
  GENERATING_PROBES: ["RUNNING_DIFFERENTIAL", "DONE"],
  RUNNING_DIFFERENTIAL: ["SHRINKING", "DONE"],
  SHRINKING: ["DONE"],
  DONE: [],
} as const;

export function canTransition(from: RunPhase, to: RunPhase): boolean {
  return ALLOWED_PHASE_TRANSITIONS[from].includes(to);
}

/**
 * Which terminal RunStatus each phase may emit when it cuts the run short
 * by going to DONE. SHRINKING normally ends DIFFERENCE_FOUND (a run only
 * reaches SHRINKING with a difference already established); an internal
 * failure inside the shrinker ends INTERNAL_ERROR instead, since no
 * trustworthy report can be produced from a crashed shrink.
 */
export const PHASE_TERMINAL_STATUSES: Readonly<
  Record<RunPhase, readonly RunStatus[]>
> = {
  IDLE: [],
  SUPPORT_CHECK: ["UNSUPPORTED", "RESOURCE_LIMIT", "INTERNAL_ERROR"],
  COMPILING: ["UNSUPPORTED", "INVALID_SCHEMA", "RESOURCE_LIMIT", "INTERNAL_ERROR"],
  GENERATING_PROBES: ["RESOURCE_LIMIT", "INTERNAL_ERROR"],
  RUNNING_DIFFERENTIAL: [
    "DIFFERENCE_FOUND",
    "NO_DIFFERENCE_FOUND",
    "RESOURCE_LIMIT",
    "INTERNAL_ERROR",
  ],
  SHRINKING: ["DIFFERENCE_FOUND", "INTERNAL_ERROR"],
  DONE: [],
} as const;

/** Statuses a run may end with without ever having run a probe. */
export const PRE_RUN_TERMINAL_STATUSES: readonly RunStatus[] = [
  "UNSUPPORTED",
  "INVALID_SCHEMA",
  "RESOURCE_LIMIT",
  "INTERNAL_ERROR",
] as const;

// ---------------------------------------------------------------------------
// CLI exit codes (IMPLEMENTATION_PLAN.md §7.2 — frozen numbers)
// ---------------------------------------------------------------------------

/** Frozen CLI exit codes. Any implementation using different numbers must
 *  update this table, the CLI docs and the CLI tests together. */
export const STATUS_EXIT_CODES: Readonly<Record<RunStatus, number>> = {
  NO_DIFFERENCE_FOUND: 0,
  DIFFERENCE_FOUND: 1,
  INVALID_SCHEMA: 2,
  UNSUPPORTED: 3,
  RESOURCE_LIMIT: 4,
  INTERNAL_ERROR: 5,
} as const;

export function exitCodeForStatus(status: RunStatus): number {
  return STATUS_EXIT_CODES[status];
}

export function statusForExitCode(code: number): RunStatus | undefined {
  return (Object.keys(STATUS_EXIT_CODES) as RunStatus[]).find(
    (status) => STATUS_EXIT_CODES[status] === code,
  );
}

// ---------------------------------------------------------------------------
// Worker protocol (IMPLEMENTATION_PLAN.md §7.3 — frozen shapes)
// ---------------------------------------------------------------------------
//
// T008 owns src/worker/protocol.ts and the worker implementation. It must
// import these types from here, not redefine them. One Dedicated Worker
// only; messages must carry a request id; a stale result must never
// overwrite the state of a newer input (cancel supersedes).
//

export type WorkerRequest =
  | { id: string; type: "RUN"; input: CompareInput }
  | { id: string; type: "CANCEL" };

export type WorkerResponse =
  | { id: string; type: "PROGRESS"; evaluated: number; total: number }
  | { id: string; type: "RESULT"; report: CompareReport }
  | { id: string; type: "ERROR"; status: RunStatus; message: string };

// ---------------------------------------------------------------------------
// JSON Pointer conventions (RFC 6901; book §6.1/§6.6/§7)
// ---------------------------------------------------------------------------
//
// - The root is the empty string "".
// - Reference tokens are appended as "/" + escaped token.
// - Escape order matters: "~" -> "~0" first, then "/" -> "~1".
// - Unescaping reverses it: "~1" -> "/" first, then "~0" -> "~".
// - Pointers in SupportIssue.schemaPointer and Ajv instancePath/schemaPath
//   follow this convention. A pointer that does not start with "" or "/"
//   is invalid in this project.
// - Schema/Data boundary: pointers are only ever built while walking
//   schema-valued positions (see support-profile.ts). Values under
//   const/enum/default/examples are DATA: their contents are never
//   expanded into pointers for keyword scanning.
//

/** Escape one reference token ("~" -> "~0", "/" -> "~1"). */
export function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Unescape one reference token ("~1" -> "/", "~0" -> "~"). */
export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** Append one token to a JSON Pointer. */
export function joinPointer(base: string, token: string): string {
  return `${base}/${escapePointerToken(token)}`;
}

/**
 * Split a JSON Pointer into unescaped tokens. "" (root) yields [].
 * Returns null for a malformed pointer (anything not "" and not starting
 * with "/").
 */
export function parsePointer(pointer: string): string[] | null {
  if (pointer === "") {
    return [];
  }
  if (!pointer.startsWith("/")) {
    return null;
  }
  return pointer.slice(1).split("/").map(unescapePointerToken);
}

/**
 * Resolve a local JSON Pointer against a document. Returns undefined when
 * the pointer does not resolve. Only local pointers ("#" or "#/...") and
 * bare pointers ("", "/...") are accepted; anything else is a remote
 * reference and is UNSUPPORTED, never resolved.
 */
export function resolveLocalPointer(
  document: JsonValue,
  ref: string,
): JsonValue | undefined {
  let pointer: string;
  if (ref === "#") {
    pointer = "";
  } else if (ref.startsWith("#/")) {
    pointer = ref.slice(1);
  } else if (ref === "" || ref.startsWith("/")) {
    pointer = ref;
  } else {
    return undefined;
  }
  const tokens = parsePointer(pointer);
  if (tokens === null) {
    return undefined;
  }
  let current: JsonValue = document;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      const index = Number(token);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
    } else if (typeof current === "object" && current !== null) {
      if (!Object.prototype.hasOwnProperty.call(current, token)) {
        return undefined;
      }
      current = current[token];
    } else {
      return undefined;
    }
  }
  return current;
}
