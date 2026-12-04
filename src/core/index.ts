/**
 * P039 SchemaWitness — core public API (SPEC 1.0.0, T005).
 *
 * The single entry point for the shared core: Worker (T008) and CLI
 * (T010) import from here, never from the implementation modules
 * directly, so the core stays one implementation (book §7.3).
 *
 * What exists at this stage (T005):
 *   - types + constants: src/core/types.ts (frozen by T002)
 *   - analyzeSupport / precheckPair: src/core/support-profile.ts (T002)
 *   - compilePair: src/core/validator.ts (T003)
 *   - generateProbes: src/core/generator.ts (T004)
 *   - runDifferential / compareSchemas / reportFromCompileError:
 *     src/core/differential.ts (T005, this task)
 *   - exportJson / exportMarkdown: src/core/report.ts (T005, this task)
 *
 * Added by T006/T007, wired here by T008 (the index wiring was deferred
 * to T008 by the task brief; no other line of this file changes):
 *   - minimizeWitness: src/core/shrinker.ts (T006)
 *   - diffSchemas / explainWitness / formatHint: src/core/schema-diff.ts
 *     (T007)
 */

// --- Frozen types (type-only re-exports; no runtime values) ---------------
export type {
  CompareInput,
  CompareReport,
  CompiledPair,
  JsonValue,
  Minimality,
  RunPhase,
  RunStatus,
  SchemaSide,
  ShrinkStatus,
  SupportIssue,
  ValidationError,
  ValidationResult,
  Witness,
  WitnessDirection,
  WorkerRequest,
  WorkerResponse,
} from "./types.js";

// --- Frozen constants and helpers (real runtime values) -------------------
export {
  REPORT_LIMITATIONS,
  REPORT_SCHEMA_ID,
  RUN_PHASES,
  RUN_STATUSES,
  RUN_STATUS_MEANINGS,
  STATUS_EXIT_CODES,
  TOOL_VERSION,
  canTransition,
  exitCodeForStatus,
  isRunStatus,
  isTerminalStatus,
  statusForExitCode,
} from "./types.js";

// --- Support profile (T002) -----------------------------------------------
export type {
  LimitViolation,
  ResourceLimitKind,
} from "./support-profile.js";
export {
  DEFAULT_CASE_COUNT,
  DEFAULT_SEED,
  LIMITS,
  MAX_CASE_COUNT,
  analyzeSupport,
  analyzeSupportPair,
  checkCaseCount,
  checkInstanceLimits,
  checkSchemaLimits,
  precheckPair,
  supportStatusForIssues,
} from "./support-profile.js";

// --- Dual validators (T003) -----------------------------------------------
export {
  AJV_VERSION,
  AJV2020_OPTIONS,
  SchemaCompileError,
  compilePair,
  createAjv2020,
} from "./validator.js";
export type { CompileFailureStatus } from "./validator.js";

// --- Deterministic probe generation (T004) --------------------------------
export {
  collectCandidates,
  createMulberry32,
  generateProbes,
  hashProbeSequence,
} from "./generator.js";

// --- Differential runner (T005) -------------------------------------------
export {
  compareSchemas,
  reportFromCompileError,
  reportFromInternalError,
  runDifferential,
} from "./differential.js";
export type {
  CompareOptions,
  DifferentialOptions,
} from "./differential.js";

// --- Report rendering (T005) ----------------------------------------------
export { exportJson, exportMarkdown } from "./report.js";

// --- Counterexample shrinker (T006; wiring added by T008) -----------------
// The worker (T008) and the CLI (T010) shrink witnesses through this one
// export; neither re-implements shrinking (book §7.3).
export {
  DEFAULT_SHRINK_MAX_DURATION_MS,
  DEFAULT_SHRINK_MAX_EVALUATIONS,
  compareComplexity,
  measureComplexity,
  minimizeWitness,
  scalarRank,
  shrinkCandidates,
} from "./shrinker.js";
export type { Complexity, ShrinkOptions } from "./shrinker.js";

// --- Schema-path explanation (T007; wiring added by T008) -----------------
// Hints for the evidence panel (T009 UI). The worker report itself carries
// no hints — the frozen CompareReport shape has no hints field — so the
// worker does not call these; they are exported here so the UI and the
// CLI share the same implementation (book §7.3).
export {
  NO_RELATED_CHANGE_NOTE,
  SCHEMA_DIFF_QUALIFIER,
  diffSchemas,
  explainWitness,
  formatHint,
  instancePathToSchemaPointer,
  isRelatedPointer,
  jsonDeepEqual,
  schemaPathToPointer,
} from "./schema-diff.js";
export type {
  SchemaChange,
  SchemaChangeKind,
  SchemaDiffHint,
} from "./schema-diff.js";
