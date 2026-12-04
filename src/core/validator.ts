/**
 * P039 SchemaWitness — dual isolated Ajv 2020-12 validators (SPEC 1.0.0, T003).
 *
 * Authority: PROJECT_BOOK.md §6.2 (dual validators), §5.2/§5.3 (fail-closed
 * support and limits), §7.3 (compilePair); docs/CONTRACTS.md §2/§5.3/§11;
 * docs/ADR-001.md.
 *
 * Honest boundary (book §6.2): the two sides are ISOLATED validator
 * instances, but they run the SAME Ajv implementation (Ajv 8.20.0,
 * Draft 2020-12). This module does not claim cross-engine validation:
 * a defect shared by both Ajv instances cannot be detected by comparing
 * them. Any wording elsewhere that suggests two different validation
 * engines is wrong.
 *
 * Gate order in compilePair() — nothing unsupported ever reaches Ajv:
 *   1. Resource limits (checkSchemaLimits, book §5.3) -> RESOURCE_LIMIT.
 *      RESOURCE_LIMIT takes precedence over UNSUPPORTED when both occur
 *      (support-profile.ts: supportStatusForIssues).
 *   2. Boundary scan (scanSchema, schema-walker.ts) -> UNSUPPORTED.
 *      Unsupported keywords, wrong dialect, remote/plain-name $ref,
 *      over-long pattern, malformed schema node, reachable $ref cycle,
 *      non-finite number.
 *   3. Dangling $ref (findDanglingRefs) -> INVALID_SCHEMA: a local
 *      $ref whose target is not a schema node.
 *   4. Ajv compile (one fresh Ajv2020 instance per side) -> INVALID_SCHEMA
 *      on any compile failure (invalid keyword value, uncompilable
 *      regular expression, meta-schema rejection, ...). A pattern that
 *      does not compile is INVALID_SCHEMA here; CONTRACTS.md §11
 *      permits UNSUPPORTED or INVALID_SCHEMA for that case, never a
 *      silent relaxation.
 *
 * No network fetch ever happens: remote $refs are rejected at step 2,
 * compilePair() never calls Ajv's async loader, and no schema is ever
 * fetched from a URL. (Ajv's default `loadSchema` is never used; only
 * the synchronous `compile()`.)
 *
 * Both validators are built by the single factory createAjv2020() from
 * the single frozen options object AJV2020_OPTIONS, so the two sides'
 * options are byte-identical by construction — and the tests prove it
 * by comparing the two live instances' resolved `opts`.
 */

import Ajv2020, { type Options } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";

import {
  checkSchemaLimits,
  limitViolationToSupportIssue,
} from "./support-profile.js";
import {
  findDanglingRefs,
  scanSchema,
} from "./schema-walker.js";
import type {
  CompiledPair,
  JsonValue,
  SchemaSide,
  SupportIssue,
  ValidationError,
  ValidationResult,
} from "./types.js";

// ---------------------------------------------------------------------------
// Frozen Ajv options (book §6.2)
// ---------------------------------------------------------------------------

/**
 * The ONLY Ajv options this project sets, identical on both sides:
 * no type coercion, no default-value filling, no removal of additional
 * properties. Nothing else is set: no custom formats, no custom
 * keywords, no `allErrors` override, no strict-mode override — Ajv's
 * defaults apply (strict mode on, so an unknown keyword that somehow
 * survived the pre-check would still throw at compile time instead of
 * being silently ignored; meta-schema validation on, so malformed
 * keyword values are rejected at compile time).
 *
 * Ajv's default strict-types lint logs a warning to stderr for
 * type-specific keywords used without an explicit `type` (e.g.
 * `{minimum: 5}`); that is a lint warning only — validation semantics
 * are unaffected (a type-specific keyword applies only to instances of
 * its type) and both sides behave identically.
 */
export const AJV2020_OPTIONS = {
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
} as const satisfies Options;

/** The Ajv version both sides share (locked in package-lock.json). */
export const AJV_VERSION = "8.20.0" as const;

/**
 * Build one fresh, isolated Ajv 2020-12 instance. Every call returns a
 * new instance with its own schema registry: schemas compiled on one
 * instance (including their `$id`s and `$defs`) are invisible to the
 * other side. compilePair() calls this exactly twice.
 */
export function createAjv2020(): Ajv2020 {
  return new Ajv2020({ ...AJV2020_OPTIONS });
}

// ---------------------------------------------------------------------------
// Compile failure
// ---------------------------------------------------------------------------

/** Terminal statuses compilePair() can fail with (never a comparison result). */
export type CompileFailureStatus = "UNSUPPORTED" | "INVALID_SCHEMA" | "RESOURCE_LIMIT";

/**
 * Thrown by compilePair() when a schema pair cannot be compiled.
 * Carrying `status` + `issues` lets the differential runner (T005)
 * turn the failure into a report with the right RunStatus instead of
 * ever running a comparison on an uncompilable pair. No CompiledPair
 * is ever returned alongside a failure: unsupported content never
 * reaches the validation phase.
 */
export class SchemaCompileError extends Error {
  readonly status: CompileFailureStatus;
  readonly issues: SupportIssue[];
  readonly side: SchemaSide | "BOTH";

  constructor(
    status: CompileFailureStatus,
    issues: SupportIssue[],
    message: string,
    side: SchemaSide | "BOTH" = "BOTH",
  ) {
    super(message);
    this.name = "SchemaCompileError";
    this.status = status;
    this.issues = issues;
    this.side = side;
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Run one compiled Ajv validator over one instance and normalize the
 * result to the frozen ValidationResult shape. Ajv's `errors` array is
 * copied element-by-element: Ajv reuses the array across calls, so the
 * returned errors must never alias it.
 *
 * The validator never mutates the instance: with coerceTypes=false,
 * useDefaults=false and removeAdditional=false, Ajv performs no
 * data-changing operations (asserted by test).
 */
function runValidator(
  validate: ValidateFunction,
  instance: JsonValue,
): ValidationResult {
  const valid = validate(instance);
  if (valid) {
    return { valid: true, errors: [] };
  }
  const errors: ValidationError[] = (validate.errors ?? []).map((error) => {
    const mapped: ValidationError = {
      instancePath: error.instancePath,
      schemaPath: error.schemaPath,
      keyword: error.keyword,
    };
    if (error.message !== undefined) {
      mapped.message = error.message;
    }
    return mapped;
  });
  return { valid: false, errors };
}

// ---------------------------------------------------------------------------
// compilePair
// ---------------------------------------------------------------------------

function gateSide(
  schema: JsonValue,
  side: SchemaSide,
): { issues: SupportIssue[]; status: CompileFailureStatus } | null {
  // 1. Resource limits first: RESOURCE_LIMIT wins over UNSUPPORTED.
  const limitIssues = checkSchemaLimits(schema).map((violation) =>
    limitViolationToSupportIssue(violation, side),
  );
  if (limitIssues.length > 0) {
    return { issues: limitIssues, status: "RESOURCE_LIMIT" };
  }
  // 2. Boundary scan: unsupported content never reaches Ajv.
  const supportIssues = scanSchema(schema, side);
  if (supportIssues.length > 0) {
    return { issues: supportIssues, status: "UNSUPPORTED" };
  }
  // 3. Dangling $ref: local pointer that is not a schema node.
  const dangling = findDanglingRefs(schema);
  if (dangling.length > 0) {
    return {
      issues: dangling.map((d) => ({
        side,
        schemaPointer: d.pointer,
        keyword: "$ref",
        reason: d.reason,
      })),
      status: "INVALID_SCHEMA",
    };
  }
  return null;
}

/**
 * Compile both schemas into two isolated Ajv 2020-12 validators with
 * byte-identical options (book §6.2, §7.3).
 *
 * Throws SchemaCompileError (UNSUPPORTED / INVALID_SCHEMA /
 * RESOURCE_LIMIT) when either side cannot be compiled; the LEFT side is
 * gated before the RIGHT side, and the error names the failing side.
 * On success the returned CompiledPair carries the two schemas, the
 * frozen dialect "2020-12", and the two validate functions.
 *
 * The two Ajv instances share one implementation (Ajv 8.20.0) — see the
 * honest-boundary note in the header. They share no state: no schema,
 * `$id`, `$defs` entry or compiled function leaks from one side to the
 * other.
 */
export function compilePair(left: JsonValue, right: JsonValue): CompiledPair {
  const leftGate = gateSide(left, "LEFT");
  if (leftGate !== null) {
    throw new SchemaCompileError(
      leftGate.status,
      leftGate.issues,
      `Left schema cannot be compiled (${leftGate.status}): ${leftGate.issues[0]?.reason ?? "no detail"}`,
      "LEFT",
    );
  }
  const rightGate = gateSide(right, "RIGHT");
  if (rightGate !== null) {
    throw new SchemaCompileError(
      rightGate.status,
      rightGate.issues,
      `Right schema cannot be compiled (${rightGate.status}): ${rightGate.issues[0]?.reason ?? "no detail"}`,
      "RIGHT",
    );
  }

  // Two independent instances from the single factory: identical
  // options by construction, separate schema registries by instance.
  const leftAjv = createAjv2020();
  const rightAjv = createAjv2020();

/**
 * Narrow a gated JsonValue to an Ajv-compilable schema. The gate above
 * has already rejected every non-object/non-boolean schema node, so
 * reaching this point with anything else is unreachable; the throw is
 * a defensive backstop, not a second validation path.
 */
function asCompilableSchema(
  schema: JsonValue,
  side: SchemaSide,
): Record<string, unknown> | boolean {
  if (typeof schema === "boolean") {
    return schema;
  }
  if (
    typeof schema === "object" &&
    schema !== null &&
    !Array.isArray(schema)
  ) {
    return schema as Record<string, unknown>;
  }
  throw new SchemaCompileError(
    "INVALID_SCHEMA",
    [
      {
        side,
        schemaPointer: "",
        keyword: "$schema",
        reason: "Schema node must be an object or a boolean.",
      },
    ],
    "Schema node must be an object or a boolean.",
    side,
  );
}

  let validateLeftFn: ValidateFunction;
  let validateRightFn: ValidateFunction;
  try {
    validateLeftFn = leftAjv.compile(asCompilableSchema(left, "LEFT"));
  } catch (error) {
    if (error instanceof SchemaCompileError) {
      throw error;
    }
    throw new SchemaCompileError(
      "INVALID_SCHEMA",
      [
        {
          side: "LEFT",
          schemaPointer: "",
          keyword: "$schema",
          reason: `Ajv failed to compile the left schema: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
      `Left schema is not a valid JSON Schema in the supported subset: ${error instanceof Error ? error.message : String(error)}`,
      "LEFT",
    );
  }
  try {
    validateRightFn = rightAjv.compile(asCompilableSchema(right, "RIGHT"));
  } catch (error) {
    if (error instanceof SchemaCompileError) {
      throw error;
    }
    throw new SchemaCompileError(
      "INVALID_SCHEMA",
      [
        {
          side: "RIGHT",
          schemaPointer: "",
          keyword: "$schema",
          reason: `Ajv failed to compile the right schema: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
      `Right schema is not a valid JSON Schema in the supported subset: ${error instanceof Error ? error.message : String(error)}`,
      "RIGHT",
    );
  }

  return {
    leftSchema: left,
    rightSchema: right,
    dialect: "2020-12",
    validateLeft: (instance: JsonValue): ValidationResult =>
      runValidator(validateLeftFn, instance),
    validateRight: (instance: JsonValue): ValidationResult =>
      runValidator(validateRightFn, instance),
  };
}
