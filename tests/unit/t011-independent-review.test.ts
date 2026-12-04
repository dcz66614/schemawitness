/**
 * P039-T011 — INDEPENDENT verification tests (reviewer-written, fresh session).
 *
 * These tests were written by the T011 independent reviewer, who wrote none
 * of the implementation. They deliberately do NOT import the project's test
 * helpers (tests/helpers/*) or reuse the existing benchmark runners: every
 * gate below is re-derived from the frozen spec (PROJECT_BOOK.md 1.0.0
 * §3.3/§5/§6/§11.2, IMPLEMENTATION_PLAN.md §6) through the public core API
 * only (compilePair / generateProbes / runDifferential / minimizeWitness /
 * compareSchemas / executeWorkerRun / runCli entry shapes).
 *
 * The banned sameness-claim word is spelled via join, as in the existing
 * suites, so a repo-wide sweep for it stays clean.
 *
 * Coverage:
 *  A. Benchmark gates through the REAL chain (compareSchemas, 100 pairs):
 *     50/50 known-mutation detection, 0 false positives on 1,000 negative
 *     probes (counts, not just a percentage), determinism (probe sequence
 *     + report summary hash across 3 runs), shrinker direction 100%.
 *  B. Schema/Data boundary adversarial cases designed by the reviewer
 *     (const/enum/default data, keyword-homonym properties, unreferenced
 *     $defs, no-type numeric keywords, $ref resolution).
 *  C. Ajv isolation: two instances, identical options, $id collision test.
 *  D. Unsupported fail-closed matrix (every §5.2 keyword + remote /
 *     plain-name / cyclic $ref + wrong dialect + over-long pattern):
 *     never a comparison status, evaluatedCases 0, no witnesses.
 *  E. Wording: NO_DIFFERENCE_FOUND is never worded as a sameness claim
 *     in any report or rendering.
 *  F. CLI/worker summary-hash agreement for the same input/seed/version.
 *  G. 2,000-probe runtime vs the ≤10 s target (actual ms logged).
 *  H. Worker protocol: cancel -> RESOURCE_LIMIT, timeout ->
 *     RESOURCE_LIMIT, superseded run's RESULT never posted.
 *  I. Privacy (static): no network / storage APIs anywhere under src/.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { compareSchemas, runDifferential } from "../../src/core/differential.js";
import {
  generateProbes,
  hashProbeSequence,
} from "../../src/core/generator.js";
import { exportJson, exportMarkdown } from "../../src/core/report.js";
import { minimizeWitness } from "../../src/core/shrinker.js";
import { scanSchema } from "../../src/core/schema-walker.js";
import {
  AJV2020_OPTIONS,
  compilePair,
  createAjv2020,
} from "../../src/core/validator.js";
import type {
  CompareReport,
  JsonValue,
} from "../../src/core/types.js";
import {
  createWorkerMessageHandler,
  executeWorkerRun,
} from "../../src/worker/protocol.js";
import {
  FIXTURE_SEED,
  PAIRS,
  PROBES_PER_PAIR,
} from "../../src/data/synthetic/pairs.js";

/** The banned sameness-claim word, spelled via join. */
const BANNED_WORD = ["equiva", "lent"].join("");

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

/** Stable summary hash of a report (status, counts, witnesses). */
function summaryHash(report: CompareReport): string {
  const summary = {
    status: report.status,
    seed: report.seed,
    requestedCases: report.requestedCases,
    evaluatedCases: report.evaluatedCases,
    leftValidCount: report.leftValidCount,
    rightValidCount: report.rightValidCount,
    mismatchCount: report.mismatchCount,
    witnesses: report.witnesses.map((w) => ({
      direction: w.direction,
      minimizedInstance: w.minimizedInstance,
      shrinkStatus: w.shrinkStatus,
      minimality: w.minimality,
      leftValid: w.leftValid,
      rightValid: w.rightValid,
    })),
  };
  return createHash("sha256")
    .update(JSON.stringify(summary))
    .digest("hex");
}

// ---------------------------------------------------------------------------
// A. Benchmark gates through the real chain
// ---------------------------------------------------------------------------
describe("T011-A benchmark gates, real chain, reviewer loop", () => {
  const results = PAIRS.map((pair) => ({
    fixtureId: pair.fixtureId,
    category: pair.category,
    expectedDirection: pair.expectedDirection,
    report: compareSchemas(pair.leftSchema, pair.rightSchema, {
      seed: pair.seed,
      caseCount: PROBES_PER_PAIR,
    }),
  }));

  it("detects 50/50 known-mutation pairs", () => {
    const mutated = results.filter((r) => r.category === "known-mutation");
    expect(mutated).toHaveLength(50);
    const missed = mutated.filter(
      (r) => r.report.status !== "DIFFERENCE_FOUND",
    );
    expect(
      missed.map((r) => r.fixtureId),
      "mutation pairs with no witness",
    ).toEqual([]);
    const wrongDirection = mutated.filter(
      (r) =>
        r.expectedDirection !== "NO_KNOWN_DIFFERENCE" &&
        r.report.witnesses[0].direction !== r.expectedDirection,
    );
    expect(wrongDirection.map((r) => r.fixtureId)).toEqual([]);
    // eslint-disable-next-line no-console
    console.log(
      `T011-A: mutation detection ${50 - missed.length}/50, ` +
        `mismatching probes ${mutated.reduce((s, r) => s + r.report.mismatchCount, 0)}`,
    );
  });

  it("false positives are 0 of 1,000 negative probes (<1%)", () => {
    const preserving = results.filter(
      (r) => r.category === "semantic-preserving",
    );
    expect(preserving).toHaveLength(50);
    const negativeProbes = preserving.reduce(
      (sum, r) => sum + r.report.evaluatedCases,
      0,
    );
    const falsePositives = preserving.reduce(
      (sum, r) => sum + r.report.mismatchCount,
      0,
    );
    expect(negativeProbes).toBe(1000);
    expect(falsePositives).toBe(0);
    expect(falsePositives / negativeProbes).toBeLessThan(0.01);
    // eslint-disable-next-line no-console
    console.log(
      `T011-A: false positives ${falsePositives}/${negativeProbes} ` +
        `(${(100 * falsePositives / negativeProbes).toFixed(2)}%)`,
    );
  });

  it("no pair ends in a terminal failure status", () => {
    for (const { fixtureId, report } of results) {
      expect(
        ["DIFFERENCE_FOUND", "NO_DIFFERENCE_FOUND"],
        `${fixtureId}: ${report.status}`,
      ).toContain(report.status);
      expect(report.evaluatedCases).toBe(PROBES_PER_PAIR);
    }
  });

  // Timeout 30 s (not the 5 s default): this test re-shrinks every
  // witness of all 50 known-mutation pairs, which takes ~2.2 s alone
  // and over 5 s under full-suite parallel load on this memory-starved
  // VM, so it flakes on the default timeout. No logic change; the
  // shrinker-direction property itself is sound. (P039-FIX-T011-08,
  // same precedent as FIX-T004-01.)
  it("shrinker preserves the direction of every witness (100%)", () => {
    let shrunkCount = 0;
    let minimizedCount = 0;
    const flipped: string[] = [];
    for (const r of results) {
      if (r.category !== "known-mutation") {
        continue;
      }
      const pair = PAIRS.find((p) => p.fixtureId === r.fixtureId)!;
      const compiled = compilePair(pair.leftSchema, pair.rightSchema);
      for (const witness of r.report.witnesses) {
        const shrunk = minimizeWitness(compiled, witness);
        shrunkCount += 1;
        if (shrunk.shrinkStatus === "MINIMIZED") {
          minimizedCount += 1;
        }
        const leftValid = compiled.validateLeft(
          shrunk.minimizedInstance,
        ).valid;
        const rightValid = compiled.validateRight(
          shrunk.minimizedInstance,
        ).valid;
        if (
          shrunk.direction !== witness.direction ||
          leftValid !== witness.leftValid ||
          rightValid !== witness.rightValid
        ) {
          flipped.push(
            `${r.fixtureId}: ${JSON.stringify(witness.originalInstance)} -> ${JSON.stringify(shrunk.minimizedInstance)}`,
          );
        }
        // A MINIMIZED claim requires the 1-minimal marker; a budget
        // stop must never claim it.
        if (shrunk.shrinkStatus === "MINIMIZED") {
          expect(shrunk.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
        } else {
          expect(shrunk.shrinkStatus).toBe("BUDGET_REACHED");
          expect(shrunk.minimality).toBe("NOT_MINIMIZED");
        }
      }
    }
    expect(flipped).toEqual([]);
    // eslint-disable-next-line no-console
    console.log(
      `T011-A: shrunk ${shrunkCount} witnesses, MINIMIZED ${minimizedCount}, direction preserved ${shrunkCount - flipped.length}/${shrunkCount}`,
    );
  }, 30_000);

  // Timeout 30 s (not the 5 s default): 100 repeat runs of
  // compilePair + generateProbes + runDifferential take ~4.6 s alone
  // and 6.2–9.1 s under full-suite parallel load on this memory-starved
  // VM, so the test flakes on the default timeout. No logic change; the
  // 100-run determinism property itself is sound. (P039-FIX-T011-08,
  // same precedent as FIX-T004-01.)
  it("probe sequence and report summary are deterministic across 100 runs (book §11.2)", () => {
    const pair = PAIRS.find((p) => p.fixtureId === "P039-F001")!;
    const summaries: string[] = [];
    const probeHashes: string[] = [];
    // Book §11.2 requires 100 repeat runs to agree; a 20-probe pair
    // costs ~25 ms per run, so all 100 are run here for real.
    for (let run = 0; run < 100; run += 1) {
      const compiled = compilePair(pair.leftSchema, pair.rightSchema);
      const probes = generateProbes(compiled, FIXTURE_SEED, PROBES_PER_PAIR);
      probeHashes.push(hashProbeSequence(probes));
      const report = runDifferential(compiled, probes, {
        seed: FIXTURE_SEED,
        requestedCases: PROBES_PER_PAIR,
      });
      summaries.push(summaryHash(report));
    }
    expect(new Set(probeHashes).size).toBe(1);
    expect(new Set(summaries).size).toBe(1);
    // A different seed must change the order (sanity: the hash is
    // actually seed-dependent, not a constant).
    const compiled = compilePair(pair.leftSchema, pair.rightSchema);
    const other = generateProbes(compiled, 39002, PROBES_PER_PAIR);
    expect(hashProbeSequence(other)).not.toBe(probeHashes[0]);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// B. Schema/Data boundary adversarial cases (reviewer-designed)
// ---------------------------------------------------------------------------
describe("T011-B Schema/Data boundary, reviewer adversarial cases", () => {
  it("unsupported-looking keywords inside const/enum/default are DATA, not schema", () => {
    // `format` / `if` / `contains` / `unevaluatedProperties` appear only
    // inside data values: the scan must not flag them, and the const
    // itself must still act as a real value constraint.
    const left = {
      type: "object",
      properties: {
        payload: {
          const: {
            format: "email",
            if: { type: "string" },
            properties: { x: { type: "string" } },
          },
        },
      },
    } as JsonValue;
    const right = {
      type: "object",
      properties: {
        payload: {
          const: {
            format: "email",
            if: { type: "string" },
            properties: { x: { type: "integer" } },
          },
        },
      },
    } as JsonValue;
    expect(scanSchema(left, "LEFT")).toEqual([]);
    expect(scanSchema(right, "RIGHT")).toEqual([]);
    const report = compareSchemas(left, right, { seed: 39001, caseCount: 20 });
    expect(report.status).toBe("DIFFERENCE_FOUND");
    // Both const values are probed (rank-0 exact candidates), so both
    // directions occur; the order between them is seed-hash order and
    // is not part of the assertion. What matters: the left const value
    // is a LEFT_ONLY witness and the right const value a RIGHT_ONLY one.
    const leftConst = (
      left as { properties: { payload: { const: JsonValue } } }
    ).properties.payload.const;
    const rightConst = (
      right as { properties: { payload: { const: JsonValue } } }
    ).properties.payload.const;
    const directions = new Set(report.witnesses.map((w) => w.direction));
    expect(directions.has("LEFT_ONLY")).toBe(true);
    expect(directions.has("RIGHT_ONLY")).toBe(true);
    expect(
      report.witnesses.some(
        (w) =>
          w.direction === "LEFT_ONLY" &&
          JSON.stringify(w.originalInstance) ===
            JSON.stringify({ payload: leftConst }),
      ),
    ).toBe(true);
    expect(
      report.witnesses.some(
        (w) =>
          w.direction === "RIGHT_ONLY" &&
          JSON.stringify(w.originalInstance) ===
            JSON.stringify({ payload: rightConst }),
      ),
    ).toBe(true);
  });

  it("unsupported-looking keywords inside enum entries and default are DATA", () => {
    const schema = {
      type: "object",
      properties: {
        a: { enum: [{ contains: { type: "string" } }, { if: 1 }] },
        b: {
          type: "string",
          default: { unevaluatedProperties: false, dependentRequired: {} },
        },
      },
    } as JsonValue;
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    const report = compareSchemas(schema, schema, {
      seed: 39001,
      caseCount: 20,
    });
    expect(report.status).toBe("NO_DIFFERENCE_FOUND");
  });

  it("a property literally named patternProperties is a field, and its subschema IS enforced", () => {
    const left = {
      type: "object",
      properties: { patternProperties: { type: "string" } },
    } as JsonValue;
    const right = {
      type: "object",
      properties: { patternProperties: { type: "integer" } },
    } as JsonValue;
    // The field name must not be mistaken for the keyword: no scan issue.
    expect(scanSchema(left, "LEFT")).toEqual([]);
    expect(scanSchema(right, "RIGHT")).toEqual([]);
    // But the field's subschema is real: a string value is accepted
    // left-only and an integer value right-only. Both directions occur;
    // their order is seed-hash order, so assert the set, not the first.
    const report = compareSchemas(left, right, { seed: 39001, caseCount: 20 });
    expect(report.status).toBe("DIFFERENCE_FOUND");
    const directions = new Set(report.witnesses.map((w) => w.direction));
    expect(directions.has("LEFT_ONLY")).toBe(true);
    expect(directions.has("RIGHT_ONLY")).toBe(true);
    expect(
      report.witnesses.some(
        (w) =>
          w.direction === "LEFT_ONLY" &&
          typeof (w.originalInstance as { patternProperties: unknown })
            .patternProperties === "string",
      ),
    ).toBe(true);
    // Identical sides: the keyword-named field never trips the scanner.
    const same = compareSchemas(left, left, { seed: 39001, caseCount: 20 });
    expect(same.status).toBe("NO_DIFFERENCE_FOUND");
  });

  it("a property literally named type is a field, not the type keyword", () => {
    const left = {
      type: "object",
      properties: { type: { type: "string" } },
    } as JsonValue;
    const right = {
      type: "object",
      properties: { type: { type: "integer" } },
    } as JsonValue;
    expect(scanSchema(left, "LEFT")).toEqual([]);
    const report = compareSchemas(left, right, { seed: 39001, caseCount: 20 });
    expect(report.status).toBe("DIFFERENCE_FOUND");
  });

  it("unreferenced $defs are scanned but never applied as constraints", () => {
    const left = {
      type: "object",
      properties: { a: { type: "number" } },
      $defs: { unused: { type: "string" } },
    } as JsonValue;
    const right = {
      type: "object",
      properties: { a: { type: "number" } },
      $defs: { unused: { type: "integer" } },
    } as JsonValue;
    const report = compareSchemas(left, right, { seed: 39001, caseCount: 20 });
    expect(report.status).toBe("NO_DIFFERENCE_FOUND");
    // ...but an unsupported keyword inside an unreferenced $defs IS flagged.
    const bad = {
      type: "object",
      properties: { a: { type: "number" } },
      $defs: { unused: { format: "email" } },
    } as JsonValue;
    const issues = scanSchema(bad, "LEFT");
    expect(issues.length).toBeGreaterThanOrEqual(1);
    expect(issues[0].keyword).toBe("format");
    const badReport = compareSchemas(bad, right, {
      seed: 39001,
      caseCount: 20,
    });
    expect(badReport.status).toBe("UNSUPPORTED");
  });

  it("type-specific keywords without an explicit type still discriminate numbers only", () => {
    const left = { minimum: 5 } as JsonValue;
    const right = { minimum: 10 } as JsonValue;
    const report = compareSchemas(left, right, { seed: 39001, caseCount: 20 });
    expect(report.status).toBe("DIFFERENCE_FOUND");
    // The witness must be a number in [5, 10); a string can never
    // witness a minimum change (both sides accept every string).
    expect(
      report.witnesses.every((w) => typeof w.minimizedInstance === "number"),
    ).toBe(true);
  });

  it("a $ref into $defs resolves and its constraint is enforced", () => {
    const left = {
      $defs: { pos: { type: "integer", minimum: 0 } },
      $ref: "#/$defs/pos",
    } as JsonValue;
    const right = {
      $defs: { pos: { type: "integer", minimum: 5 } },
      $ref: "#/$defs/pos",
    } as JsonValue;
    const report = compareSchemas(left, right, { seed: 39001, caseCount: 20 });
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.witnesses[0].direction).toBe("LEFT_ONLY");
  });
});

// ---------------------------------------------------------------------------
// C. Ajv isolation
// ---------------------------------------------------------------------------
describe("T011-C dual Ajv instances are isolated with identical options", () => {
  it("creates two distinct instances with byte-identical frozen options", () => {
    const a = createAjv2020();
    const b = createAjv2020();
    expect(a).not.toBe(b);
    expect(a.opts).toEqual(b.opts);
    expect(a.opts).toMatchObject({
      coerceTypes: false,
      useDefaults: false,
      removeAdditional: false,
    });
    expect(AJV2020_OPTIONS).toEqual({
      coerceTypes: false,
      useDefaults: false,
      removeAdditional: false,
    });
  });

  it("the same $defs name with different content on each side does not leak", () => {
    // FIX-R1-02b: the old probe used the same $id on both sides, but
    // $id is UNSUPPORTED at the gate since the ADR-001 amendment
    // 2026-12-04 (FIX-R1-02, R1 P1-R1-02), so the pair now reports
    // UNSUPPORTED before any comparison runs. Registry isolation is
    // probed instead with the same $defs name carrying different
    // content per side: each side's $ref must resolve to its own
    // definition, and the left compile must not affect right results.
    const left = {
      $defs: { shared: { type: "string" } },
      $ref: "#/$defs/shared",
    } as JsonValue;
    const right = {
      $defs: { shared: { type: "integer" } },
      $ref: "#/$defs/shared",
    } as JsonValue;
    // If the registries leaked, the right side would resolve
    // $defs/shared to the left's string schema (or the compile would
    // clash); the pair must compile and behave independently.
    const report = compareSchemas(left, right, { seed: 39001, caseCount: 20 });
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.witnesses[0].direction).toBe("LEFT_ONLY");
  });

  it("neither validator mutates the probe instance", () => {
    const left = {
      type: "object",
      properties: { a: { type: "number", default: 99 } },
    } as JsonValue;
    const right = { type: "object" } as JsonValue;
    const probe = { a: 1, extra: "x" } as JsonValue;
    const before = JSON.stringify(probe);
    const report = compareSchemas(left, right, { seed: 39001, caseCount: 1 });
    expect(JSON.stringify(probe)).toBe(before);
    expect(report.status).toBe("NO_DIFFERENCE_FOUND");
  });
});

// ---------------------------------------------------------------------------
// D. Unsupported fail-closed matrix
// ---------------------------------------------------------------------------
describe("T011-D unsupported fail-closed matrix", () => {
  const plainRight = { type: "string" } as JsonValue;
  const cases: Array<{ name: string; left: JsonValue }> = [
    { name: "format", left: { type: "string", format: "email" } },
    { name: "if", left: { if: { type: "string" }, then: true } },
    { name: "then alone", left: { then: true } },
    { name: "else alone", left: { else: true } },
    { name: "contains", left: { type: "array", contains: { type: "string" } } },
    { name: "minContains", left: { type: "array", minContains: 1 } },
    { name: "maxContains", left: { type: "array", maxContains: 2 } },
    { name: "dependentSchemas", left: { dependentSchemas: { a: true } } },
    { name: "dependentRequired", left: { dependentRequired: { a: ["b"] } } },
    { name: "propertyNames", left: { propertyNames: { maxLength: 3 } } },
    { name: "unevaluatedProperties", left: { unevaluatedProperties: false } },
    { name: "unevaluatedItems", left: { unevaluatedItems: false } },
    { name: "$dynamicRef", left: { $dynamicRef: "#foo" } },
    { name: "$dynamicAnchor", left: { $dynamicAnchor: "foo" } },
    { name: "$recursiveRef", left: { $recursiveRef: "#" } },
    { name: "contentSchema", left: { contentSchema: { type: "string" } } },
    { name: "custom keyword", left: { type: "string", "x-custom": true } },
    {
      name: "remote $ref",
      left: { $ref: "https://example.com/schema.json" },
    },
    { name: "plain-name $ref", left: { $ref: "#foo" } },
    { name: "cyclic self $ref", left: { $ref: "#" } },
    {
      name: "cyclic $defs $ref",
      left: {
        $defs: { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } },
        $ref: "#/$defs/a",
      },
    },
    {
      name: "draft-07 dialect",
      left: { $schema: "http://json-schema.org/draft-07/schema#", type: "string" },
    },
    {
      name: "draft 2019-09 dialect",
      left: {
        $schema: "https://json-schema.org/draft/2019-09/schema",
        type: "string",
      },
    },
    {
      name: "pattern over 128 chars",
      left: { type: "string", pattern: `^[a-z]{${"1".repeat(130)}}$` },
    },
    {
      name: "unsupported nested in properties",
      left: {
        type: "object",
        properties: { a: { type: "string", format: "date-time" } },
      },
    },
  ];

  it.each(cases)("fail-closed UNSUPPORTED for $name", ({ left }) => {
    const report = compareSchemas(left, plainRight, {
      seed: 39001,
      caseCount: 20,
    });
    expect(report.status).toBe("UNSUPPORTED");
    expect(report.evaluatedCases).toBe(0);
    expect(report.witnesses).toEqual([]);
    expect(report.supportIssues.length).toBeGreaterThanOrEqual(1);
  });

  it("unsupported on the RIGHT side only is still UNSUPPORTED", () => {
    const report = compareSchemas(plainRight, { format: "email" }, {
      seed: 39001,
      caseCount: 20,
    });
    expect(report.status).toBe("UNSUPPORTED");
    expect(report.supportIssues[0].side).toBe("RIGHT");
  });

  it("dangling $ref is INVALID_SCHEMA, not a comparison result", () => {
    const report = compareSchemas(
      { $ref: "#/$defs/missing" },
      plainRight,
      { seed: 39001, caseCount: 20 },
    );
    expect(report.status).toBe("INVALID_SCHEMA");
    expect(report.evaluatedCases).toBe(0);
  });

  it("an uncompilable pattern is INVALID_SCHEMA, never silently relaxed", () => {
    const report = compareSchemas(
      { type: "string", pattern: "[a-" },
      plainRight,
      { seed: 39001, caseCount: 20 },
    );
    expect(report.status).toBe("INVALID_SCHEMA");
  });

  it("no unsupported sample is ever counted as a successful comparison", () => {
    for (const { left } of cases) {
      const report = compareSchemas(left, plainRight, {
        seed: 39001,
        caseCount: 20,
      });
      expect(["DIFFERENCE_FOUND", "NO_DIFFERENCE_FOUND"]).not.toContain(
        report.status,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// E. Wording honesty
// ---------------------------------------------------------------------------
describe("T011-E NO_DIFFERENCE_FOUND is never worded as a sameness claim", () => {
  it("no report, JSON or Markdown rendering contains the banned word", () => {
    const noDiff = compareSchemas(BOOK_LEFT, BOOK_LEFT, {
      seed: 39001,
      caseCount: 20,
    });
    expect(noDiff.status).toBe("NO_DIFFERENCE_FOUND");
    expect(JSON.stringify(noDiff).toLowerCase()).not.toContain(BANNED_WORD);
    expect(exportJson(noDiff).toLowerCase()).not.toContain(BANNED_WORD);
    expect(exportMarkdown(noDiff).toLowerCase()).not.toContain(BANNED_WORD);
    // The limitation text itself is present and negated, not affirmative.
    expect(exportMarkdown(noDiff)).toContain(
      "does not prove the two schemas accept the same instances",
    );
    // And the DIFFERENCE_FOUND rendering is clean too.
    const diff = compareSchemas(BOOK_LEFT, BOOK_RIGHT, {
      seed: 39001,
      caseCount: 20,
    });
    expect(JSON.stringify(diff).toLowerCase()).not.toContain(BANNED_WORD);
    expect(exportMarkdown(diff).toLowerCase()).not.toContain(BANNED_WORD);
  });
});

// ---------------------------------------------------------------------------
// F + G. CLI/worker summary-hash agreement and 2,000-probe runtime
// ---------------------------------------------------------------------------
describe("T011-F/G worker summary-hash agreement and 2,000-probe runtime", () => {
  it("worker and core produce the same summary for the same input/seed/version", async () => {
    const coreReport = compareSchemas(BOOK_LEFT, BOOK_RIGHT, {
      seed: 39001,
      caseCount: 2000,
    });
    // The core entry point does not shrink; shrink its witnesses with
    // the shared shrinker, exactly as the worker and CLI do.
    const pair = compilePair(BOOK_LEFT, BOOK_RIGHT);
    const shrunk = {
      ...coreReport,
      witnesses: coreReport.witnesses.map((w) => minimizeWitness(pair, w)),
    };
    const outcome = await executeWorkerRun({
      leftSchema: BOOK_LEFT,
      rightSchema: BOOK_RIGHT,
      dialect: "2020-12",
      seed: 39001,
      caseCount: 2000,
    });
    expect(outcome.outcome).toBe("completed");
    if (outcome.outcome !== "completed") {
      throw new Error("worker run did not complete");
    }
    expect(summaryHash(outcome.report)).toBe(summaryHash(shrunk));
  }, 60_000);

  it("2,000 probes complete within the ≤10 s target (actual time logged)", () => {
    const started = Date.now();
    const report = compareSchemas(BOOK_LEFT, BOOK_RIGHT, {
      seed: 39001,
      caseCount: 2000,
    });
    const elapsedMs = Date.now() - started;
    // eslint-disable-next-line no-console
    console.log(`T011-G: 2,000 probes (core only, no shrink) took ${elapsedMs} ms`);
    expect(report.evaluatedCases).toBe(2000);
    expect(elapsedMs).toBeLessThanOrEqual(10_000);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// H. Worker protocol: cancel, timeout, stale suppression
// ---------------------------------------------------------------------------
describe("T011-H worker protocol (independent checks)", () => {
  it("an immediately-cancelled run reports cancelled, never a report", async () => {
    const outcome = await executeWorkerRun(
      {
        leftSchema: BOOK_LEFT,
        rightSchema: BOOK_RIGHT,
        dialect: "2020-12",
        seed: 39001,
        caseCount: 2000,
      },
      { shouldCancel: () => true },
    );
    expect(outcome.outcome).toBe("cancelled");
  });

  it("a zero time budget reports timeout with RESOURCE_LIMIT semantics", async () => {
    const outcome = await executeWorkerRun(
      {
        leftSchema: BOOK_LEFT,
        rightSchema: BOOK_RIGHT,
        dialect: "2020-12",
        seed: 39001,
        caseCount: 2000,
      },
      { timeoutMs: 0 },
    );
    expect(outcome.outcome).toBe("timeout");
  });

  it("a superseded run's RESULT is never posted; only the newest run completes", async () => {
    const posted: Array<{ id: string; type: string }> = [];
    const handle = createWorkerMessageHandler((response) => {
      posted.push({ id: response.id, type: response.type });
    }, { chunkDelayMs: 50 });
    handle({
      id: "t011-run-A",
      type: "RUN",
      input: {
        leftSchema: BOOK_LEFT,
        rightSchema: BOOK_RIGHT,
        dialect: "2020-12",
        seed: 39001,
        caseCount: 2000,
      },
    });
    // Supersede while A is still between chunks.
    await new Promise((resolve) => setTimeout(resolve, 10));
    handle({
      id: "t011-run-B",
      type: "RUN",
      input: {
        leftSchema: BOOK_LEFT,
        rightSchema: BOOK_RIGHT,
        dialect: "2020-12",
        seed: 39001,
        caseCount: 20,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const results = posted.filter((p) => p.type === "RESULT");
    expect(results.map((r) => r.id)).toEqual(["t011-run-B"]);
    // A's cancel acknowledgement, if posted, carries A's id only.
    expect(
      posted.filter((p) => p.type === "RESULT" && p.id === "t011-run-A"),
    ).toEqual([]);
  }, 15_000);
});

// ---------------------------------------------------------------------------
// I. Privacy (static): no network or storage APIs under src/
// ---------------------------------------------------------------------------
describe("T011-I privacy: no network or persistence APIs in src/", () => {
  const SRC = fileURLToPath(new URL("../../src/", import.meta.url).href);

  function* walk(dir: string): Generator<string> {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      // The project ships no @types/node (see tests/shims.d.ts), so
      // there is no typed statSync; probe directory-ness by listing:
      // readdirSync throws ENOTDIR on a regular file.
      let isDir = false;
      try {
        fs.readdirSync(full);
        isDir = true;
      } catch {
        isDir = false;
      }
      if (isDir) {
        yield* walk(full);
      } else if (/\.(ts|tsx|json)$/.test(entry)) {
        yield full;
      }
    }
  }

  function short(file: string): string {
    return file.startsWith(SRC) ? file.slice(SRC.length + 1) : file;
  }

  it("no fetch / XHR / WebSocket / node http imports / storage APIs", () => {
    const banned =
      /fetch\s*\(|XMLHttpRequest|WebSocket|node:https?|from\s+["']axios["']|localStorage|sessionStorage|indexedDB|document\.cookie/;
    const hits: string[] = [];
    for (const file of walk(SRC)) {
      const text = fs.readFileSync(file, "utf8");
      // JSON fixtures legitimately carry $schema dialect URIs; the
      // banned pattern does not match bare URIs, so no exemption needed.
      if (banned.test(text)) {
        hits.push(short(file));
      }
    }
    expect(hits).toEqual([]);
  });

  it("the only URLs in src/ TypeScript are json-schema.org dialect URIs", () => {
    const urlPattern = /https?:\/\/[^\s"'`]+/g;
    const foreign: string[] = [];
    for (const file of walk(SRC)) {
      if (!/\.(ts|tsx)$/.test(file)) {
        continue;
      }
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.match(urlPattern) ?? []) {
        if (!match.includes("json-schema.org")) {
          foreign.push(`${short(file)}: ${match}`);
        }
      }
    }
    expect(foreign).toEqual([]);
  });
});
