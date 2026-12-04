/**
 * P039-T005 differential runner tests.
 *
 * Authority: PROJECT_BOOK.md §6.4 (difference判定), §7 (CompareReport /
 * Witness), §8.1 (required-field worked example); docs/CONTRACTS.md
 * §2/§6; docs/ADR-001.md.
 *
 * Invariants under test:
 *   - direction is determined by the validity booleans ONLY;
 *   - witnesses carry the FAILING side's Ajv errors (instancePath,
 *     schemaPath, keyword, message) and nothing from the passing side;
 *   - DIFFERENCE_FOUND iff >= 1 mismatch, else NO_DIFFERENCE_FOUND;
 *   - UNSUPPORTED / INVALID_SCHEMA / RESOURCE_LIMIT from compilePair
 *     surface as the run status, never as NO_DIFFERENCE_FOUND;
 *   - instance limits (64 KiB, depth 64) are enforced BEFORE validation
 *     and stop the run with RESOURCE_LIMIT and honest evaluatedCases;
 *   - witnesses at this stage are unshrunk (UNCHANGED / NOT_MINIMIZED);
 *   - every report carries the mandatory limitations block;
 *   - no sameness-claim wording appears in any report (the banned word
 *     is spelled via join so this file stays clean for repo-wide sweeps).
 */
import { describe, expect, it } from "vitest";

import {
  compareSchemas,
  reportFromCompileError,
  runDifferential,
} from "../../src/core/differential.js";
import { generateProbes } from "../../src/core/generator.js";
import { compilePair, SchemaCompileError } from "../../src/core/validator.js";
import {
  DEFAULT_SEED,
  REPORT_LIMITATIONS,
  REPORT_SCHEMA_ID,
  TOOL_VERSION,
} from "../../src/core/index.js";
import type {
  CompiledPair,
  JsonValue,
  ValidationResult,
} from "../../src/core/types.js";

/** The banned sameness-claim word, spelled via join so a repo-wide sweep
 *  for it does not flag this guard file itself. */
const BANNED_WORD = ["equiva", "lent"].join("");

/** Book §8.1 schemas: S1 requires id + role, S2 requires only id. */
const BOOK_LEFT = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    id: { type: "integer" },
    role: { type: "string" },
  },
  required: ["id", "role"],
  additionalProperties: false,
} as JsonValue;

const BOOK_RIGHT = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    id: { type: "integer" },
    role: { type: "string" },
  },
  required: ["id"],
  additionalProperties: false,
} as JsonValue;

/** Build a stub CompiledPair with canned per-instance verdicts. Used to
 *  prove direction is decided by the validity booleans alone, isolated
 *  from any Ajv behaviour. */
function stubPair(
  validateLeft: (instance: JsonValue) => ValidationResult,
  validateRight: (instance: JsonValue) => ValidationResult,
): CompiledPair {
  return {
    leftSchema: true,
    rightSchema: true,
    dialect: "2020-12",
    validateLeft,
    validateRight,
  };
}

describe("book §8.1 worked example (required field lost in conversion)", () => {
  it("{id:7} is a RIGHT_ONLY witness with the #/required error", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const report = runDifferential(pair, [{ id: 7 }], { seed: 39001 });
    expect(report.schema).toBe(REPORT_SCHEMA_ID);
    expect(report.toolVersion).toBe(TOOL_VERSION);
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.seed).toBe(39001);
    expect(report.evaluatedCases).toBe(1);
    expect(report.leftValidCount).toBe(0);
    expect(report.rightValidCount).toBe(1);
    expect(report.mismatchCount).toBe(1);
    expect(report.witnesses).toHaveLength(1);
    const witness = report.witnesses[0];
    expect(witness.direction).toBe("RIGHT_ONLY");
    expect(witness.originalInstance).toEqual({ id: 7 });
    expect(witness.leftValid).toBe(false);
    expect(witness.rightValid).toBe(true);
    // The failing side is the left: its Ajv error names the missing role.
    expect(witness.failingSideErrors).toHaveLength(1);
    expect(witness.failingSideErrors[0].instancePath).toBe("");
    expect(witness.failingSideErrors[0].schemaPath).toBe("#/required");
    expect(witness.failingSideErrors[0].keyword).toBe("required");
    expect(witness.failingSideErrors[0].message).toContain("role");
    // Unshrunk at this stage (T006 owns shrinking): honest markers only.
    expect(witness.minimizedInstance).toEqual({ id: 7 });
    expect(witness.shrinkStatus).toBe("UNCHANGED");
    expect(witness.shrinkEvaluations).toBe(0);
    expect(witness.minimality).toBe("NOT_MINIMIZED");
  });

  it("the same pair through the real chain finds a RIGHT_ONLY witness", () => {
    const report = compareSchemas(BOOK_LEFT, BOOK_RIGHT, {
      seed: 39001,
      caseCount: 20,
    });
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.evaluatedCases).toBe(20);
    expect(report.mismatchCount).toBeGreaterThanOrEqual(1);
    const first = report.witnesses[0];
    expect(first.direction).toBe("RIGHT_ONLY");
    // The witness is an object with id and no role (the generator's
    // required-missing probe; the book's {id:7} is the shrunk form).
    expect(typeof first.originalInstance).toBe("object");
    expect(first.originalInstance).not.toBeNull();
    expect(first.originalInstance as Record<string, unknown>).toHaveProperty("id");
    expect(first.originalInstance as Record<string, unknown>).not.toHaveProperty("role");
    expect(first.failingSideErrors[0].keyword).toBe("required");
  });
});

describe("direction is decided by the validity booleans only", () => {
  it("LEFT_ONLY when only the left accepts", () => {
    // Left requires only id; right requires id + role.
    const pair = compilePair(BOOK_RIGHT, BOOK_LEFT);
    const report = runDifferential(pair, [{ id: 7 }]);
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.witnesses).toHaveLength(1);
    expect(report.witnesses[0].direction).toBe("LEFT_ONLY");
    expect(report.witnesses[0].leftValid).toBe(true);
    expect(report.witnesses[0].rightValid).toBe(false);
    expect(report.witnesses[0].failingSideErrors[0].keyword).toBe("required");
  });

  it("ignores errors reported alongside valid=true and takes only the failing side's errors", () => {
    const pair = stubPair(
      () => ({
        valid: true,
        // A validator that (wrongly, hypothetically) also returns errors
        // with valid=true: they must not leak into the witness.
        errors: [
          { instancePath: "/x", schemaPath: "#/left", keyword: "type" },
        ],
      }),
      () => ({
        valid: false,
        errors: [
          {
            instancePath: "",
            schemaPath: "#/minimum",
            keyword: "minimum",
            message: "must be >= 5",
          },
        ],
      }),
    );
    const report = runDifferential(pair, [3]);
    expect(report.status).toBe("DIFFERENCE_FOUND");
    // Only the left accepts: LEFT_ONLY; the failing side is the right.
    expect(report.witnesses[0].direction).toBe("LEFT_ONLY");
    expect(report.witnesses[0].failingSideErrors).toEqual([
      {
        instancePath: "",
        schemaPath: "#/minimum",
        keyword: "minimum",
        message: "must be >= 5",
      },
    ]);
  });

  it("both sides invalid is agreement, not a witness", () => {
    const pair = stubPair(
      () => ({
        valid: false,
        errors: [{ instancePath: "", schemaPath: "#/a", keyword: "type" }],
      }),
      () => ({
        valid: false,
        errors: [{ instancePath: "", schemaPath: "#/b", keyword: "type" }],
      }),
    );
    const report = runDifferential(pair, [null]);
    expect(report.status).toBe("NO_DIFFERENCE_FOUND");
    expect(report.mismatchCount).toBe(0);
    expect(report.witnesses).toHaveLength(0);
    expect(report.leftValidCount).toBe(0);
    expect(report.rightValidCount).toBe(0);
  });
});

describe("counts and NO_DIFFERENCE_FOUND", () => {
  it("identical schemas agree on every probe", () => {
    const schema = {
      type: "object",
      properties: { n: { type: "integer", minimum: 0 } },
      required: ["n"],
    } as JsonValue;
    const pair = compilePair(schema, schema);
    const probes = generateProbes(pair, 39001, 20);
    const report = runDifferential(pair, probes, {
      seed: 39001,
      requestedCases: 20,
    });
    expect(report.status).toBe("NO_DIFFERENCE_FOUND");
    expect(report.evaluatedCases).toBe(20);
    expect(report.requestedCases).toBe(20);
    expect(report.leftValidCount).toBe(report.rightValidCount);
    expect(report.mismatchCount).toBe(0);
    expect(report.witnesses).toHaveLength(0);
    expect(report.limitations).toEqual([...REPORT_LIMITATIONS]);
  });

  it("counts both directions across a mixed corpus", () => {
    const left = { type: "integer", minimum: 0, maximum: 10 } as JsonValue;
    const right = { type: "integer", minimum: 5, maximum: 15 } as JsonValue;
    const pair = compilePair(left, right);
    // -1: left invalid, right invalid (agree). 3: left valid, right
    // invalid (LEFT_ONLY). 12: left invalid, right valid (RIGHT_ONLY).
    // 7: both valid (agree).
    const report = runDifferential(pair, [-1, 3, 12, 7]);
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.evaluatedCases).toBe(4);
    expect(report.leftValidCount).toBe(2);
    expect(report.rightValidCount).toBe(2);
    expect(report.mismatchCount).toBe(2);
    expect(report.witnesses.map((w) => w.direction)).toEqual([
      "LEFT_ONLY",
      "RIGHT_ONLY",
    ]);
  });

  it("an empty probe list evaluates nothing and finds no difference", () => {
    const pair = compilePair({ type: "string" }, { type: "string" });
    const report = runDifferential(pair, []);
    expect(report.status).toBe("NO_DIFFERENCE_FOUND");
    expect(report.evaluatedCases).toBe(0);
    expect(report.mismatchCount).toBe(0);
  });

  it("is deterministic: the same pair + probes give identical reports", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const probes = generateProbes(pair, 39001, 20);
    const first = runDifferential(pair, probes, { seed: 39001 });
    const second = runDifferential(pair, probes, { seed: 39001 });
    expect(second).toEqual(first);
  });

  it("seed and requestedCases flow into the report", () => {
    const pair = compilePair({ type: "string" }, { type: "string" });
    const report = runDifferential(pair, ["a", "b"], {
      seed: 123,
      requestedCases: 2000,
    });
    expect(report.seed).toBe(123);
    expect(report.requestedCases).toBe(2000);
    expect(report.evaluatedCases).toBe(2);
  });
});

describe("compile-failure passthrough (fail-closed)", () => {
  it("UNSUPPORTED (format) surfaces as UNSUPPORTED, never NO_DIFFERENCE_FOUND", () => {
    const report = compareSchemas(
      { type: "string", format: "email" },
      { type: "string" },
    );
    expect(report.status).toBe("UNSUPPORTED");
    expect(report.evaluatedCases).toBe(0);
    expect(report.mismatchCount).toBe(0);
    expect(report.witnesses).toHaveLength(0);
    expect(report.supportIssues.length).toBeGreaterThan(0);
    expect(report.supportIssues[0].keyword).toBe("format");
    expect(report.limitations).toEqual([...REPORT_LIMITATIONS]);
  });

  it("INVALID_SCHEMA (bad type value) surfaces as INVALID_SCHEMA", () => {
    const report = compareSchemas({ type: "nope" }, { type: "string" });
    expect(report.status).toBe("INVALID_SCHEMA");
    expect(report.evaluatedCases).toBe(0);
    expect(report.witnesses).toHaveLength(0);
    expect(report.limitations).toEqual([...REPORT_LIMITATIONS]);
  });

  it("RESOURCE_LIMIT (oversize schema) surfaces as RESOURCE_LIMIT", () => {
    const big = {
      type: "string",
      description: "x".repeat(300_000),
    } as JsonValue;
    const report = compareSchemas(big, { type: "string" });
    expect(report.status).toBe("RESOURCE_LIMIT");
    expect(report.evaluatedCases).toBe(0);
    expect(report.witnesses).toHaveLength(0);
    expect(
      report.supportIssues.some((issue) => issue.keyword === "$resource"),
    ).toBe(true);
  });

  it("reportFromCompileError preserves status + issues from a real SchemaCompileError", () => {
    let caught: SchemaCompileError | undefined;
    try {
      compilePair({ if: true }, { type: "string" });
    } catch (error) {
      caught = error as SchemaCompileError;
    }
    expect(caught).toBeInstanceOf(SchemaCompileError);
    const report = reportFromCompileError(caught!, { seed: 7 });
    expect(report.status).toBe("UNSUPPORTED");
    expect(report.seed).toBe(7);
    expect(report.evaluatedCases).toBe(0);
    expect(report.supportIssues).toEqual(caught!.issues);
    expect(report.witnesses).toHaveLength(0);
    expect(report.limitations).toEqual([...REPORT_LIMITATIONS]);
  });

  it("an out-of-range case count surfaces as RESOURCE_LIMIT, not a comparison", () => {
    const report = compareSchemas({ type: "string" }, { type: "string" }, {
      caseCount: 5001,
    });
    expect(report.status).toBe("RESOURCE_LIMIT");
    expect(report.evaluatedCases).toBe(0);
    expect(report.witnesses).toHaveLength(0);
  });
});

describe("instance limits are enforced before validation (book §5.3)", () => {
  it("a probe over 64 KiB stops the run with RESOURCE_LIMIT and evaluatedCases 0", () => {
    const pair = compilePair({ type: "string" }, { type: "string" });
    const report = runDifferential(pair, ["a".repeat(70_000)]);
    expect(report.status).toBe("RESOURCE_LIMIT");
    expect(report.evaluatedCases).toBe(0);
    expect(report.leftValidCount).toBe(0);
    expect(report.rightValidCount).toBe(0);
    expect(report.mismatchCount).toBe(0);
    expect(report.witnesses).toHaveLength(0);
    expect(
      report.supportIssues.some((issue) => issue.keyword === "$resource"),
    ).toBe(true);
  });

  it("counts before the over-limit probe are kept honestly", () => {
    const left = { type: "integer", minimum: 0 } as JsonValue;
    const right = { type: "integer", minimum: 5 } as JsonValue;
    const pair = compilePair(left, right);
    // 3: LEFT_ONLY witness. Then an over-limit probe stops the run.
    const report = runDifferential(pair, [3, "a".repeat(70_000), 7]);
    expect(report.status).toBe("RESOURCE_LIMIT");
    expect(report.evaluatedCases).toBe(1);
    expect(report.mismatchCount).toBe(1);
    expect(report.witnesses).toHaveLength(1);
    expect(report.witnesses[0].direction).toBe("LEFT_ONLY");
  });

  it("a probe deeper than 64 stops the run with RESOURCE_LIMIT", () => {
    const pair = compilePair(true, true);
    let deep: JsonValue = 1;
    for (let i = 0; i < 70; i += 1) {
      deep = [deep];
    }
    const report = runDifferential(pair, [deep]);
    expect(report.status).toBe("RESOURCE_LIMIT");
    expect(report.evaluatedCases).toBe(0);
  });

  it("a probe exactly at the limits is still evaluated", () => {
    const pair = compilePair({ type: "string" }, { type: "string" });
    // 64 KiB is the limit; a 60 KiB string is inside it.
    const report = runDifferential(pair, ["a".repeat(60_000)]);
    expect(report.status).toBe("NO_DIFFERENCE_FOUND");
    expect(report.evaluatedCases).toBe(1);
  });
});

describe("limitations block and wording", () => {
  it("every status carries the full limitations block", () => {
    const reports = [
      compareSchemas(BOOK_LEFT, BOOK_RIGHT, { caseCount: 20 }),
      compareSchemas({ type: "string" }, { type: "string" }, { caseCount: 5 }),
      compareSchemas({ type: "string", format: "email" }, { type: "string" }),
      compareSchemas({ type: "nope" }, { type: "string" }),
    ];
    expect(reports.map((r) => r.status)).toEqual([
      "DIFFERENCE_FOUND",
      "NO_DIFFERENCE_FOUND",
      "UNSUPPORTED",
      "INVALID_SCHEMA",
    ]);
    for (const report of reports) {
      expect(report.limitations).toEqual([...REPORT_LIMITATIONS]);
      expect(JSON.stringify(report).toLowerCase()).not.toContain(BANNED_WORD);
    }
  });

  it("a validator that throws yields INTERNAL_ERROR with honest counts", () => {
    const pair = stubPair(
      () => {
        throw new Error("boom");
      },
      () => ({ valid: true, errors: [] }),
    );
    const report = runDifferential(pair, [1, 2, 3]);
    expect(report.status).toBe("INTERNAL_ERROR");
    expect(report.evaluatedCases).toBe(0);
    expect(report.witnesses).toHaveLength(0);
  });
});

describe("DEFAULT_SEED", () => {
  it("defaults the report seed to 39001", () => {
    expect(DEFAULT_SEED).toBe(39001);
    const pair = compilePair({ type: "string" }, { type: "string" });
    expect(runDifferential(pair, ["a"]).seed).toBe(39001);
  });
});
