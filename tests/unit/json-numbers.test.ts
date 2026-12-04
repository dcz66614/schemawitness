/**
 * P039 FIX-R1-03 regression tests — lexical number-precision scanner
 * (src/core/json-numbers.ts) and the post-parse backstop in
 * scanSchema (src/core/schema-walker.ts). Authority: PROJECT_BOOK
 * §5.3 (numbers must lie in the implementation's finite precision
 * domain; over-limit input returns UNSUPPORTED).
 *
 * The GPT R1 counterexample: JSON.parse merges
 * {"const":9007199254740992} and {"const":9007199254740993} into the
 * same number, so the pair used to report NO_DIFFERENCE_FOUND. Both
 * gates must now fail it closed: the lexical gate on the raw text and
 * the post-parse gate on the parsed doubles.
 */
import { describe, expect, it } from "vitest";

import {
  numberLiteralIssue,
  scanJsonNumberLiterals,
} from "../../src/core/json-numbers.js";
import { compareSchemas } from "../../src/core/differential.js";
import {
  findUnsafeIntegers,
  scanSchema,
} from "../../src/core/schema-walker.js";
import type { JsonValue } from "../../src/core/types.js";

describe("numberLiteralIssue — precision domain (book §5.3)", () => {
  it("accepts the safe-integer boundaries +(2^53-1) and -(2^53-1)", () => {
    expect(numberLiteralIssue("9007199254740991")).toBeNull();
    expect(numberLiteralIssue("-9007199254740991")).toBeNull();
  });

  it("flags +2^53 and -2^53, and integers beyond them", () => {
    expect(numberLiteralIssue("9007199254740992")).not.toBeNull();
    expect(numberLiteralIssue("-9007199254740992")).not.toBeNull();
    expect(numberLiteralIssue("9007199254740993")).not.toBeNull();
    expect(numberLiteralIssue("-9007199254740993")).not.toBeNull();
    expect(numberLiteralIssue("9.007199254740992e15")).not.toBeNull();
  });

  it("accepts normal values: small ints, 0.1, 1e3, -7, 0", () => {
    for (const literal of ["0", "-0", "7", "-7", "0.1", "1e3", "1.5", "-2.5", "0.10", "1.0000000000000002", "5e-324"]) {
      expect(numberLiteralIssue(literal)).toBeNull();
    }
  });

  it("flags 1e999 (parses to Infinity) and underflow to zero", () => {
    expect(numberLiteralIssue("1e999")).toMatch(/not finite/);
    expect(numberLiteralIssue("-1e999")).toMatch(/not finite/);
    expect(numberLiteralIssue("1e-325")).toMatch(/underflows/);
  });

  it("flags a non-integer decimal whose trailing digits are dropped", () => {
    expect(numberLiteralIssue("0.1234567890123456789")).toMatch(
      /different decimal value/,
    );
    // The double's own shortest spelling survives the round trip.
    expect(numberLiteralIssue("0.12345678901234568")).toBeNull();
  });
});

describe("scanJsonNumberLiterals — lexical scan", () => {
  it("reports the GPT counterexample literals with pointers", () => {
    const left = scanJsonNumberLiterals('{"const":9007199254740992}');
    const right = scanJsonNumberLiterals('{"const":9007199254740993}');
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({
      pointer: "/const",
      literal: "9007199254740992",
    });
    expect(right).toHaveLength(1);
    expect(right[0]).toMatchObject({
      pointer: "/const",
      literal: "9007199254740993",
    });
  });

  it("tracks pointers through nested objects and arrays", () => {
    const hits = scanJsonNumberLiterals(
      '{"properties":{"a":{"minimum":9007199254740993}},"enum":[1,9007199254740992,3]}',
    );
    expect(hits.map((h) => [h.pointer, h.literal])).toEqual([
      ["/properties/a/minimum", "9007199254740993"],
      ["/enum/1", "9007199254740992"],
    ]);
  });

  it("never scans numbers inside strings, including escaped quotes", () => {
    expect(
      scanJsonNumberLiterals('{"pattern":"9007199254740993","note":"a\\"9007199254740993"}'),
    ).toEqual([]);
    expect(
      scanJsonNumberLiterals('{"const":"9007199254740993"}'),
    ).toEqual([]);
  });

  it("escapes pointer segments per RFC 6901", () => {
    const hits = scanJsonNumberLiterals('{"a/b":{"~x":9007199254740993}}');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.pointer).toBe("/a~1b/~0x");
  });

  it("accepts clean documents and a root-level safe number", () => {
    expect(scanJsonNumberLiterals('{"const":0.1,"minimum":-7}')).toEqual([]);
    expect(scanJsonNumberLiterals("42")).toEqual([]);
    expect(scanJsonNumberLiterals('{"const":1e999}')).toHaveLength(1);
  });
});

describe("FIX-R2-01 — lossy decimals rounding to a safe integer", () => {
  // R2 P1-R2-01: the old code returned early for safe integers, so a
  // decimal that rounds to a safe integer scanned clean even though
  // its spelled decimal value was silently lost. The consistency
  // check (rule 1) must run first for every finite non-zero literal.
  const counterexamples = [
    ["1.00000000000000001", "1"],
    ["0.99999999999999999", "1"],
    ["9007199254740990.9", "9007199254740991"],
  ] as const;

  it.each(counterexamples)(
    "flags %s (parses to %s) at the literal level",
    (literal, reserialized) => {
      expect(numberLiteralIssue(literal)).toMatch(/different decimal value/);
      expect(numberLiteralIssue(literal)).toContain(
        `re-serializing gives "${reserialized}"`,
      );
    },
  );

  it.each(counterexamples)(
    "scanJsonNumberLiterals reports %s with pointer /const",
    (literal) => {
      const hits = scanJsonNumberLiterals(`{"const":${literal}}`);
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ pointer: "/const", literal });
      expect(hits[0]?.reason).toMatch(/different decimal value/);
    },
  );

  it("still allows integer-valued spellings that round-trip: 1.0, 1e0, ±(2^53-1)", () => {
    for (const literal of [
      "1.0",
      "1e0",
      "1.00",
      "9007199254740991",
      "-9007199254740991",
      "9007199254740991.0",
      "9.007199254740991e15",
    ]) {
      expect(numberLiteralIssue(literal)).toBeNull();
    }
    expect(scanJsonNumberLiterals('{"const":1.0,"other":1e0}')).toEqual([]);
  });

  it("still flags integer-valued literals outside the safe range", () => {
    for (const literal of [
      "9007199254740992",
      "-9007199254740992",
      "9007199254740992.0",
      "9.007199254740992e15",
    ]) {
      expect(numberLiteralIssue(literal)).not.toBeNull();
    }
  });
});

describe("FIX-R1-03 end to end — GPT counterexample returns UNSUPPORTED", () => {
  it("scanSchema flags the merged double on both sides (post-parse backstop)", () => {
    const left = JSON.parse('{"const":9007199254740992}') as JsonValue;
    const right = JSON.parse('{"const":9007199254740993}') as JsonValue;
    expect((left as { const: number }).const).toBe(
      (right as { const: number }).const,
    );
    const leftIssues = scanSchema(left, "LEFT");
    const rightIssues = scanSchema(right, "RIGHT");
    expect(leftIssues).toHaveLength(1);
    expect(leftIssues[0]).toMatchObject({
      schemaPointer: "/const",
      keyword: "const",
    });
    expect(rightIssues).toHaveLength(1);
    expect(findUnsafeIntegers(left)).toEqual([
      { pointer: "/const", keyword: "const", value: 9007199254740992 },
    ]);
  });

  it("compareSchemas reports UNSUPPORTED, never NO_DIFFERENCE_FOUND", () => {
    const left = JSON.parse('{"const":9007199254740992}') as JsonValue;
    const right = JSON.parse('{"const":9007199254740993}') as JsonValue;
    const report = compareSchemas(left, right, { seed: 1, caseCount: 50 });
    expect(report.status).toBe("UNSUPPORTED");
    expect(report.evaluatedCases).toBe(0);
    expect(report.witnesses).toEqual([]);
  });

  it("boundary safe integers still compare normally", () => {
    const left = JSON.parse('{"const":9007199254740991}') as JsonValue;
    const right = JSON.parse('{"const":9007199254740991}') as JsonValue;
    expect(scanSchema(left, "LEFT")).toEqual([]);
    const report = compareSchemas(left, right, { seed: 1, caseCount: 50 });
    expect(report.status).toBe("NO_DIFFERENCE_FOUND");
  });
});
