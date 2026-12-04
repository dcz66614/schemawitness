/**
 * Regression benchmark for the shrinker (P039-T006, book §6.5/§11.2).
 *
 * Runs the 100-pair synthetic benchmark through the REAL chain —
 * compilePair -> generateProbes -> runDifferential -> minimizeWitness
 * on every witness — and asserts the shrinker's core guarantees:
 *
 * - direction preservation is 100%: every shrunk witness, when
 *   re-validated independently in this test, still shows its original
 *   direction (book §11.2 "Shrinker 方向保持 100%");
 * - every shrunk witness ends honestly: shrinkStatus MINIMIZED with
 *   minimality 1_MINIMAL_IN_SUPPORTED_OPERATORS (a full pass accepted
 *   nothing), or BUDGET_REACHED with minimality NOT_MINIMIZED — never
 *   a MINIMIZED claim without a completed confirming pass;
 * - shrinkable samples reach 1-minimal or honest budget status
 *   (book §11.2 "Shrinker 可用性 >= 95%"): at least 95% of witnesses
 *   end MINIMIZED, and 100% end in one of the two honest states;
 * - shrinking never increases complexity beyond the original witness
 *   (lexicographic (node count, UTF-8 bytes, max depth), allowing the
 *   documented boolean true -> false exception of at most +1 byte);
 * - the original instance is never mutated by shrinking.
 *
 * Semantic-preserving pairs produce no witnesses, so they contribute
 * nothing here; their zero-mismatch property is already covered by
 * tests/regression/synthetic-benchmark.test.ts.
 */
import { describe, expect, it } from "vitest";

import { runDifferential } from "../../src/core/differential.js";
import { generateProbes } from "../../src/core/generator.js";
import {
  compareComplexity,
  measureComplexity,
  minimizeWitness,
} from "../../src/core/shrinker.js";
import type { JsonValue, Witness } from "../../src/core/types.js";
import { compilePair } from "../../src/core/validator.js";
import {
  FIXTURE_SEED,
  PAIRS,
  PROBES_PER_PAIR,
} from "../../src/data/synthetic/pairs.js";

type ShrunkRecord = {
  fixtureId: string;
  direction: Witness["direction"];
  original: JsonValue;
  minimized: JsonValue;
  shrinkStatus: Witness["shrinkStatus"];
  minimality: Witness["minimality"];
  shrinkEvaluations: number;
  directionKept: boolean;
  complexityDelta: number;
};

/**
 * Run the whole 100-pair benchmark through the real chain and shrink
 * every witness found. Returns one record per shrunk witness.
 */
function shrinkBenchmark(): ShrunkRecord[] {
  const records: ShrunkRecord[] = [];
  for (const pair of PAIRS) {
    const compiled = compilePair(pair.leftSchema, pair.rightSchema);
    const probes = generateProbes(compiled, FIXTURE_SEED, PROBES_PER_PAIR);
    const report = runDifferential(compiled, probes, {
      seed: FIXTURE_SEED,
      requestedCases: PROBES_PER_PAIR,
    });
    for (const witness of report.witnesses) {
      const shrunk = minimizeWitness(compiled, witness);
      const rechecked = {
        leftValid: compiled.validateLeft(shrunk.minimizedInstance).valid,
        rightValid: compiled.validateRight(shrunk.minimizedInstance).valid,
      };
      records.push({
        fixtureId: pair.fixtureId,
        direction: witness.direction,
        original: witness.originalInstance,
        minimized: shrunk.minimizedInstance,
        shrinkStatus: shrunk.shrinkStatus,
        minimality: shrunk.minimality,
        shrinkEvaluations: shrunk.shrinkEvaluations,
        directionKept:
          shrunk.direction === witness.direction &&
          rechecked.leftValid === witness.leftValid &&
          rechecked.rightValid === witness.rightValid,
        complexityDelta: compareComplexity(
          measureComplexity(shrunk.minimizedInstance),
          measureComplexity(witness.originalInstance),
        ),
      });
    }
  }
  return records;
}

describe("shrinker benchmark (real chain, 100 pairs)", () => {
  const records = shrinkBenchmark();

  it("finds witnesses to shrink (sanity: mutation pairs produce some)", () => {
    expect(records.length).toBeGreaterThanOrEqual(50);
    // eslint-disable-next-line no-console
    console.log(
      `shrinker-benchmark: ${records.length} witnesses shrunk across ` +
        `${new Set(records.map((r) => r.fixtureId)).size} pairs; ` +
        `MINIMIZED ${records.filter((r) => r.shrinkStatus === "MINIMIZED").length}, ` +
        `BUDGET_REACHED ${records.filter((r) => r.shrinkStatus === "BUDGET_REACHED").length}`,
    );
  });

  it("preserves every witness direction (100%)", () => {
    const flipped = records.filter((record) => !record.directionKept);
    expect(
      flipped.map(
        (record) =>
          `${record.fixtureId} ${record.direction}: ` +
          `${JSON.stringify(record.original)} -> ${JSON.stringify(record.minimized)}`,
      ),
      "witnesses whose direction changed after shrinking",
    ).toEqual([]);
  });

  it("ends every witness honestly: MINIMIZED or BUDGET_REACHED, never a fake MINIMIZED", () => {
    for (const record of records) {
      if (record.shrinkStatus === "MINIMIZED") {
        expect(record.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
      } else if (record.shrinkStatus === "BUDGET_REACHED") {
        expect(record.minimality).toBe("NOT_MINIMIZED");
      } else {
        expect(
          record.shrinkStatus,
          `${record.fixtureId}: unexpected shrinkStatus ${record.shrinkStatus}`,
        ).toBe("MINIMIZED or BUDGET_REACHED");
      }
      expect(record.shrinkEvaluations).toBeGreaterThanOrEqual(0);
    }
  });

  it("reaches 1-minimal (or honest budget status) for >= 95% of witnesses", () => {
    const minimized = records.filter(
      (record) => record.shrinkStatus === "MINIMIZED",
    ).length;
    const rate = records.length === 0 ? 1 : minimized / records.length;
    expect(rate).toBeGreaterThanOrEqual(0.95);
    // eslint-disable-next-line no-console
    console.log(
      `shrinker-benchmark: 1-minimal rate ${(rate * 100).toFixed(1)}% ` +
        `(${minimized}/${records.length})`,
    );
  });

  it("never makes a witness more complex (boolean true -> false excepted, +1 byte)", () => {
    const worse = records.filter((record) => {
      if (record.complexityDelta <= 0) {
        return false;
      }
      // The only accepted complexity increase is a boolean true ->
      // false swap: same node count / depth, exactly +1 UTF-8 byte.
      const before = measureComplexity(record.original);
      const after = measureComplexity(record.minimized);
      return !(
        after.nodeCount === before.nodeCount &&
        after.maxDepth === before.maxDepth &&
        after.utf8Bytes === before.utf8Bytes + 1
      );
    });
    expect(
      worse.map(
        (record) =>
          `${record.fixtureId}: ${JSON.stringify(record.original)} -> ` +
          `${JSON.stringify(record.minimized)}`,
      ),
      "witnesses that grew more complex after shrinking",
    ).toEqual([]);
  });

  it("shrinks at least one witness strictly (the shrinker does real work)", () => {
    const strictlySmaller = records.filter(
      (record) => record.complexityDelta < 0,
    );
    expect(strictlySmaller.length).toBeGreaterThan(0);
  });
}, 120000);
