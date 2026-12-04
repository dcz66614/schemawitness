/**
 * P039-T006 shrinker unit tests.
 *
 * Authority: PROJECT_BOOK.md §6.5 (shrinker), §7 (Witness /
 * minimizeWitness), §8.1 (required-field worked example);
 * IMPLEMENTATION_PLAN.md §4 (P039-T006 card), §6.1 item 5.
 *
 * Invariants under test:
 * - object field deletion shrinks a witness (book §6.5 op 1);
 * - array element deletion shrinks a witness (op 2);
 * - nested objects / arrays are shrunk recursively (op 3);
 * - numbers simplify toward 0/1/-1/integer, strings toward a shorter
 *   value, booleans try false (ops 4–6);
 * - every accepted candidate is re-validated on both sides and keeps
 *   the original direction — direction reversal is never accepted;
 * - a full pass with no acceptable candidate yields MINIMIZED +
 *   1_MINIMAL_IN_SUPPORTED_OPERATORS, never a fake MINIMIZED;
 * - budget exhaustion yields BUDGET_REACHED + NOT_MINIMIZED, with the
 *   best instance so far still direction-preserving;
 * - the input witness and its original instance are never mutated;
 * - a witness whose recorded direction does not reproduce is returned
 *   untouched (UNCHANGED / NOT_MINIMIZED).
 */
import { describe, expect, it } from "vitest";

import { compilePair } from "../../src/core/validator.js";
import { runDifferential } from "../../src/core/differential.js";
import {
  measureComplexity,
  minimizeWitness,
} from "../../src/core/shrinker.js";
import type {
  CompiledPair,
  JsonValue,
  Witness,
} from "../../src/core/types.js";

const DRAFT = "https://json-schema.org/draft/2020-12/schema";

/** Book §8.1 schemas: S1 requires id + role, S2 requires only id. */
const BOOK_LEFT = {
  $schema: DRAFT,
  type: "object",
  properties: {
    id: { type: "integer" },
    role: { type: "string" },
  },
  required: ["id", "role"],
  additionalProperties: false,
} as JsonValue;

const BOOK_RIGHT = {
  $schema: DRAFT,
  type: "object",
  properties: {
    id: { type: "integer" },
    role: { type: "string" },
  },
  required: ["id"],
  additionalProperties: false,
} as JsonValue;

/**
 * Build a real T005-style unshrunk witness for one instance by running
 * the differential over a single probe. Throws if the instance does
 * not actually differ (a test bug, not a shrinker result).
 */
function witnessFor(pair: CompiledPair, instance: JsonValue): Witness {
  const report = runDifferential(pair, [instance]);
  expect(report.mismatchCount).toBe(1);
  expect(report.witnesses).toHaveLength(1);
  return report.witnesses[0];
}

/** Re-validate a (possibly shrunk) instance and return both verdicts. */
function revalidate(pair: CompiledPair, instance: JsonValue) {
  return {
    leftValid: pair.validateLeft(instance).valid,
    rightValid: pair.validateRight(instance).valid,
  };
}

/** Assert a shrunk witness still proves the original direction. */
function expectDirectionKept(
  pair: CompiledPair,
  original: Witness,
  shrunk: Witness,
): void {
  expect(shrunk.direction).toBe(original.direction);
  expect(shrunk.leftValid).toBe(original.leftValid);
  expect(shrunk.rightValid).toBe(original.rightValid);
  const verdicts = revalidate(pair, shrunk.minimizedInstance);
  expect(verdicts.leftValid).toBe(original.leftValid);
  expect(verdicts.rightValid).toBe(original.rightValid);
}

describe("complexity measure (book §6.5)", () => {
  it("counts nodes, UTF-8 bytes and depth lexicographically", () => {
    expect(measureComplexity(7)).toEqual({
      nodeCount: 1,
      utf8Bytes: 1,
      maxDepth: 0,
    });
    expect(measureComplexity({ id: 7 })).toEqual({
      nodeCount: 2,
      utf8Bytes: 8,
      maxDepth: 1,
    });
    expect(measureComplexity({ a: { b: [1, 2] } })).toEqual({
      nodeCount: 5,
      utf8Bytes: 17,
      maxDepth: 3,
    });
    expect(measureComplexity("é")).toEqual({
      nodeCount: 1,
      utf8Bytes: 4, // quotes (2) + é in UTF-8 (2)
      maxDepth: 0,
    });
  });
});

describe("object field deletion", () => {
  it("deletes a deletable field and simplifies the rest (book §8.1 pair)", () => {
    // {id:7} differs (RIGHT_ONLY); add a deletable extra field by
    // relaxing additionalProperties on both sides for this test.
    const left = {
      $schema: DRAFT,
      type: "object",
      properties: {
        id: { type: "integer" },
        role: { type: "string" },
        note: { type: "string" },
      },
      required: ["id", "role"],
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "object",
      properties: {
        id: { type: "integer" },
        role: { type: "string" },
        note: { type: "string" },
      },
      required: ["id"],
    } as JsonValue;
    const loose = compilePair(left, right);
    const witness = witnessFor(loose, { id: 7, note: "hello world" });
    expect(witness.direction).toBe("RIGHT_ONLY");

    const shrunk = minimizeWitness(loose, witness);
    expectDirectionKept(loose, witness, shrunk);
    // note deleted (direction kept without it), id simplified 7 -> 0.
    expect(shrunk.minimizedInstance).toEqual({ id: 0 });
    expect(shrunk.shrinkStatus).toBe("MINIMIZED");
    expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
    expect(shrunk.shrinkEvaluations).toBeGreaterThan(0);
  });

  it("does not delete a field whose removal loses the difference", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const witness = witnessFor(pair, { id: 7 });
    const shrunk = minimizeWitness(pair, witness);
    expectDirectionKept(pair, witness, shrunk);
    // Deleting id would make both sides reject; only the number shrinks.
    expect(shrunk.minimizedInstance).toEqual({ id: 0 });
    expect(shrunk.shrinkStatus).toBe("MINIMIZED");
    expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
  });
});

describe("array element deletion", () => {
  it("deletes array elements while the direction holds", () => {
    const left = {
      $schema: DRAFT,
      type: "array",
      items: { type: "integer", minimum: 0 },
      minItems: 1,
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "array",
      items: { type: "integer", minimum: 0 },
      minItems: 3,
    } as JsonValue;
    const pair = compilePair(left, right);
    const witness = witnessFor(pair, [0, 7]);
    expect(witness.direction).toBe("LEFT_ONLY");
    const shrunk = minimizeWitness(pair, witness);
    expectDirectionKept(pair, witness, shrunk);
    expect(shrunk.minimizedInstance).toEqual([0]);
    expect(shrunk.shrinkStatus).toBe("MINIMIZED");
    expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
  });

  it("leaves an already-minimal array witness unchanged in value", () => {
    const left = {
      $schema: DRAFT,
      type: "array",
      items: { type: "integer", minimum: 0 },
      minItems: 1,
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "array",
      items: { type: "integer", minimum: 0 },
      minItems: 3,
    } as JsonValue;
    const pair = compilePair(left, right);
    const witness = witnessFor(pair, [0]);
    const shrunk = minimizeWitness(pair, witness);
    expect(shrunk.minimizedInstance).toEqual([0]);
    expect(shrunk.shrinkStatus).toBe("MINIMIZED");
    expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
  });
});

describe("nested shrinking", () => {
  it("recurses into nested objects and arrays", () => {
    const left = {
      $schema: DRAFT,
      type: "object",
      properties: {
        user: {
          type: "object",
          properties: {
            id: { type: "integer" },
            role: { type: "string" },
          },
          required: ["id", "role"],
          additionalProperties: false,
        },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["user"],
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "object",
      properties: {
        user: {
          type: "object",
          properties: {
            id: { type: "integer" },
            role: { type: "string" },
          },
          required: ["id"],
          additionalProperties: false,
        },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["user"],
    } as JsonValue;
    const pair = compilePair(left, right);
    const witness2 = witnessFor(pair, {
      user: { id: 7 },
      tags: ["alpha", "beta", "gamma"],
    });
    expect(witness2.direction).toBe("RIGHT_ONLY");
    const shrunk = minimizeWitness(pair, witness2);
    expectDirectionKept(pair, witness2, shrunk);
    expect(shrunk.minimizedInstance).toEqual({ user: { id: 0 } });
    expect(shrunk.shrinkStatus).toBe("MINIMIZED");
    expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
  });
});

describe("scalar simplification", () => {
  it("simplifies numbers toward 0", () => {
    const left = {
      $schema: DRAFT,
      type: "number",
      minimum: 0,
      maximum: 100,
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "number",
      minimum: 10,
      maximum: 100,
    } as JsonValue;
    const pair = compilePair(left, right);
    const witness = witnessFor(pair, 7.5);
    expect(witness.direction).toBe("LEFT_ONLY");
    const shrunk = minimizeWitness(pair, witness);
    expectDirectionKept(pair, witness, shrunk);
    // 7.5 -> 0 keeps left valid (minimum 0) and right invalid (< 10).
    expect(shrunk.minimizedInstance).toBe(0);
    expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
  });

  it("simplifies a string toward the empty string", () => {
    const left = {
      $schema: DRAFT,
      type: "string",
      minLength: 3,
      maxLength: 8,
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "string",
      minLength: 6,
      maxLength: 8,
    } as JsonValue;
    const pair = compilePair(left, right);
    const witness = witnessFor(pair, "abcde");
    expect(witness.direction).toBe("LEFT_ONLY");
    const shrunk = minimizeWitness(pair, witness);
    expectDirectionKept(pair, witness, shrunk);
    // Shortening must stop at length 3: "" / "a" / "ab" fail the left
    // minLength too, so the 1-minimal witness is a 3-char string.
    expect(shrunk.minimizedInstance).toBe("abc");
    expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
  });

  it("tries boolean false", () => {
    const left = {
      $schema: DRAFT,
      type: "object",
      properties: { flag: { type: "boolean" } },
      required: ["flag", "other"],
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "object",
      properties: { flag: { type: "boolean" } },
      required: ["flag"],
    } as JsonValue;
    const pair = compilePair(left, right);
    const witness = witnessFor(pair, { flag: true });
    expect(witness.direction).toBe("RIGHT_ONLY");
    const shrunk = minimizeWitness(pair, witness);
    expectDirectionKept(pair, witness, shrunk);
    expect(shrunk.minimizedInstance).toEqual({ flag: false });
    expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
  });
});

describe("direction preservation", () => {
  it("never accepts a candidate that reverses the direction", () => {
    // LEFT_ONLY pair where shrinking the number the "wrong" way would
    // flip the witness: left accepts >= 0, right accepts >= 10.
    // Any value in [0, 10) is LEFT_ONLY; >= 10 is valid on both sides
    // (no difference), < 0 is invalid on both sides (no difference).
    const left = {
      $schema: DRAFT,
      type: "number",
      minimum: 0,
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "number",
      minimum: 10,
    } as JsonValue;
    const pair = compilePair(left, right);
    for (const start of [9, 5, 0.5]) {
      const witness = witnessFor(pair, start);
      const shrunk = minimizeWitness(pair, witness);
      expectDirectionKept(pair, witness, shrunk);
      expect(shrunk.minimizedInstance).toBe(0);
    }
  });

  it("keeps failing-side errors consistent with the minimized instance", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const witness = witnessFor(pair, { id: 7 });
    const shrunk = minimizeWitness(pair, witness);
    expect(shrunk.failingSideErrors.length).toBeGreaterThan(0);
    expect(shrunk.failingSideErrors[0].keyword).toBe("required");
    // The errors describe the minimized instance, not the original:
    // re-running the failing side must reproduce them.
    const failing = pair.validateLeft(shrunk.minimizedInstance);
    expect(failing.valid).toBe(false);
    expect(failing.errors.map((e) => e.keyword)).toContain("required");
  });
});

describe("budget termination", () => {
  it("reports BUDGET_REACHED + NOT_MINIMIZED on a tiny evaluation budget", () => {
    const left = {
      $schema: DRAFT,
      type: "object",
      properties: {
        id: { type: "integer" },
        role: { type: "string" },
        note: { type: "string" },
      },
      required: ["id", "role"],
    } as JsonValue;
    const right = {
      $schema: DRAFT,
      type: "object",
      properties: {
        id: { type: "integer" },
        role: { type: "string" },
        note: { type: "string" },
      },
      required: ["id"],
    } as JsonValue;
    const pair = compilePair(left, right);
    const witness = witnessFor(pair, { id: 7, note: "hello world" });
    const shrunk = minimizeWitness(pair, witness, { maxEvaluations: 1 });
    expect(shrunk.shrinkStatus).toBe("BUDGET_REACHED");
    expect(shrunk.minimality).toBe("NOT_MINIMIZED");
    expect(shrunk.shrinkEvaluations).toBe(1);
    // Even the budget-truncated result must keep the direction.
    expectDirectionKept(pair, witness, shrunk);
  });

  it("reports BUDGET_REACHED with zero evaluations on a zero time budget", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const witness = witnessFor(pair, { id: 7 });
    const shrunk = minimizeWitness(pair, witness, { maxDurationMs: 0 });
    expect(shrunk.shrinkStatus).toBe("BUDGET_REACHED");
    expect(shrunk.minimality).toBe("NOT_MINIMIZED");
    expect(shrunk.shrinkEvaluations).toBe(0);
    expect(shrunk.minimizedInstance).toEqual({ id: 7 });
  });

  it("never reports MINIMIZED when the budget ran out", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const witness = witnessFor(pair, { id: 7 });
    for (const budget of [1, 2, 3]) {
      const shrunk = minimizeWitness(pair, witness, {
        maxEvaluations: budget,
      });
      if (shrunk.shrinkStatus === "BUDGET_REACHED") {
        expect(shrunk.minimality).toBe("NOT_MINIMIZED");
      }
    }
  });
});

describe("input integrity", () => {
  it("never mutates the input witness or its original instance", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const witness = witnessFor(pair, { id: 7 });
    const before = JSON.stringify(witness);
    const shrunk = minimizeWitness(pair, witness);
    expect(JSON.stringify(witness)).toBe(before);
    expect(witness.minimizedInstance).toEqual({ id: 7 });
    expect(witness.shrinkStatus).toBe("UNCHANGED");
    expect(shrunk.minimizedInstance).not.toBe(witness.minimizedInstance);
    expect(shrunk.originalInstance).toEqual({ id: 7 });
  });

  it("returns UNCHANGED / NOT_MINIMIZED when the direction does not reproduce", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const witness = witnessFor(pair, { id: 7 });
    // Lie about the direction: the instance is RIGHT_ONLY, not LEFT_ONLY.
    const lying: Witness = {
      ...witness,
      direction: "LEFT_ONLY",
      leftValid: true,
      rightValid: false,
    };
    const shrunk = minimizeWitness(pair, lying);
    expect(shrunk.shrinkStatus).toBe("UNCHANGED");
    expect(shrunk.minimality).toBe("NOT_MINIMIZED");
    expect(shrunk.shrinkEvaluations).toBe(0);
    expect(shrunk.minimizedInstance).toEqual({ id: 7 });
  });

  it("is deterministic: same input gives the same shrunk witness", () => {
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const witness = witnessFor(pair, { id: 7 });
    const first = minimizeWitness(pair, witness);
    const second = minimizeWitness(pair, witness);
    expect(second).toEqual(first);
  });
});
