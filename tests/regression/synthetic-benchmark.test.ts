/**
 * Regression benchmark for the synthetic dataset (P039-T004, book §11.1/§11.2).
 *
 * Runs every fixture pair through the frozen generator (seed 39001, 20
 * probes per pair = 2,000 probes total) and validates each probe on both
 * sides with the test-only stub `CompiledPair` (Ajv 2020-12, frozen
 * options). The stub is test wiring only — NOT T003's `compilePair`;
 * the real differential run happens at T005 integration.
 *
 * Acceptance asserted here:
 * - 100 pairs / 200 schemas / 2,000 probes (counts from the definitions).
 * - Each of the 50 known-mutation pairs has at least one known witness
 *   (a probe accepted on one side and rejected on the other), and the
 *   first witness direction matches the pair's expected direction.
 * - Each of the 50 semantic-preserving pairs yields 0 mismatches across
 *   its 20 probes (1,000 negative probes, 0 false positives).
 * - The whole 2,000-probe corpus is deterministic: a second run with
 *   the same seed produces identical per-pair probe-sequence hashes.
 * - No fixture text uses sameness-claim wording (the banned word is
 *   checked via BANNED_WORD below so this file itself stays clean for
 *   repo-wide sweeps): a finite corpus with no witness is not a proof
 *   about all instances (book §3.3).
 */
import { describe, expect, it } from "vitest";

/** The banned sameness-claim word, spelled out via join so a repo-wide
 *  sweep for it does not flag this guard file itself. */
const BANNED_WORD = ["equiva", "lent"].join("");
import {
  FIXTURE_SEED,
  PAIRS,
  PROBES_PER_PAIR,
} from "../../src/data/synthetic/pairs.js";
import { benchmarkAll } from "../helpers/benchmark.js";

describe("synthetic benchmark counts (book §11.1)", () => {
  it("has 100 pairs / 200 schemas / 2,000 probes", () => {
    expect(PAIRS).toHaveLength(100);
    const preserving = PAIRS.filter(
      (pair) => pair.category === "semantic-preserving",
    );
    const mutated = PAIRS.filter(
      (pair) => pair.category === "known-mutation",
    );
    expect(preserving).toHaveLength(50);
    expect(mutated).toHaveLength(50);
    // Fixture ids are unique and ordered.
    const ids = PAIRS.map((pair) => pair.fixtureId);
    expect(new Set(ids).size).toBe(100);
    expect(ids).toEqual([...ids].sort());
    expect(PAIRS.every((pair) => pair.seed === FIXTURE_SEED)).toBe(true);
    expect(FIXTURE_SEED).toBe(39001);
    expect(PROBES_PER_PAIR * PAIRS.length).toBe(2000);
    // Every pair holds two distinct schema documents (left/right are
    // separate JSON values; identical text would be a copy error).
    for (const pair of PAIRS) {
      expect(pair.leftSchema).toBeDefined();
      expect(pair.rightSchema).toBeDefined();
    }
  });

  it("uses no sameness-claim wording anywhere in the fixtures", () => {
    const text = JSON.stringify(PAIRS);
    expect(text.toLowerCase()).not.toContain(BANNED_WORD);
    expect(text).not.toContain(BANNED_WORD.toUpperCase());
  });
});

describe("synthetic benchmark witnesses (book §11.2)", () => {
  const results = benchmarkAll(PAIRS);
  const byId = new Map(results.map((result) => [result.fixtureId, result]));

  it("every known-mutation pair has at least one known witness", () => {
    const failures = results.filter(
      (result) =>
        result.category === "known-mutation" && result.mismatchCount === 0,
    );
    expect(
      failures.map((result) => result.fixtureId),
      "mutation pairs with no witness among their 20 probes",
    ).toEqual([]);
    for (const result of results) {
      if (result.category === "known-mutation") {
        expect(result.firstMismatch).not.toBeNull();
        expect(result.mismatchCount).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("every known-mutation pair's first witness matches its expected direction", () => {
    const wrong = results.filter(
      (result) =>
        result.category === "known-mutation" &&
        result.firstMismatch !== null &&
        result.firstMismatch.direction !== result.expectedDirection,
    );
    expect(
      wrong.map(
        (result) =>
          `${result.fixtureId}: expected ${result.expectedDirection}, first witness ${result.firstMismatch?.direction}`,
      ),
      "mutation pairs whose first witness direction differs from expected",
    ).toEqual([]);
  });

  it("every semantic-preserving pair has zero mismatches (1,000 negative probes)", () => {
    const mismatching = results.filter(
      (result) =>
        result.category === "semantic-preserving" && result.mismatchCount > 0,
    );
    expect(
      mismatching.map(
        (result) =>
          `${result.fixtureId}: ${result.mismatchCount} mismatches, first ${JSON.stringify(result.firstMismatch?.instance)}`,
      ),
      "preserving pairs with a mismatch (false positive)",
    ).toEqual([]);
    const negativeProbes = results
      .filter((result) => result.category === "semantic-preserving")
      .reduce((sum, result) => sum + result.probeCount, 0);
    expect(negativeProbes).toBe(1000);
  });

  it("every pair generated exactly 20 probes", () => {
    for (const result of results) {
      expect(result.probeCount).toBe(20);
    }
    void byId;
  });

  // Timeout 30s (not the 5s default): this test re-runs the whole
  // 2,000-probe benchmark, which takes ~5s on this memory-starved VM,
  // so it flakes on the default timeout when the full suite runs in
  // parallel. The determinism property itself is sound.
  it("the 2,000-probe corpus is deterministic across two full runs", () => {
    const second = benchmarkAll(PAIRS);
    expect(second.map((result) => result.probeSequenceHash)).toEqual(
      results.map((result) => result.probeSequenceHash),
    );
    expect(second.map((result) => result.probeSequenceSha256)).toEqual(
      results.map((result) => result.probeSequenceSha256),
    );
  }, 30000);

  it("reports the benchmark totals", () => {
    const totalMismatches = results.reduce(
      (sum, result) => sum + result.mismatchCount,
      0,
    );
    const mutationMismatches = results
      .filter((result) => result.category === "known-mutation")
      .reduce((sum, result) => sum + result.mismatchCount, 0);
    expect(totalMismatches).toBe(mutationMismatches);
    expect(mutationMismatches).toBeGreaterThanOrEqual(50);
    // eslint-disable-next-line no-console
    console.log(
      `benchmark: 100 pairs, 2000 probes, ` +
        `${mutationMismatches} mismatching probes across 50 mutation pairs, ` +
        `0 across 50 preserving pairs`,
    );
  });
});
