/**
 * Shared benchmark runner for the synthetic fixtures (P039-T004).
 *
 * Non-test helper: runs one fixture pair (or all 100) through the frozen
 * generator (seed 39001, 20 probes per pair) and validates each probe on
 * both sides with the test-only stub `CompiledPair` (Ajv 2020-12, frozen
 * options). Imported by the regression tests and by the one-shot
 * manifest generator; kept here so importing it never executes a test
 * suite as a side effect.
 */
import { createHash } from "node:crypto";
import { generateProbes, hashProbeSequence } from "../../src/core/generator.js";
import type { JsonValue } from "../../src/core/types.js";
import {
  PROBES_PER_PAIR,
  type FixturePair,
} from "../../src/data/synthetic/pairs.js";
import { makeStubPair, validateBoth } from "./compiled-pair-stub.js";

export type PairBenchmarkResult = {
  fixtureId: string;
  category: string;
  expectedDirection: string;
  probeCount: number;
  probeSequenceHash: string;
  probeSequenceSha256: string;
  mismatchCount: number;
  firstMismatch:
    | {
        direction: "LEFT_ONLY" | "RIGHT_ONLY";
        instance: JsonValue;
        leftValid: boolean;
        rightValid: boolean;
      }
    | null;
};

/** Run one pair: 20 probes, both validators, first mismatch recorded. */
export function benchmarkPair(pair: FixturePair): PairBenchmarkResult {
  const compiled = makeStubPair(pair.leftSchema, pair.rightSchema);
  const probes = generateProbes(compiled, pair.seed, PROBES_PER_PAIR);
  let firstMismatch: PairBenchmarkResult["firstMismatch"] = null;
  let mismatchCount = 0;
  for (const probe of probes) {
    const { leftValid, rightValid, differs } = validateBoth(compiled, probe);
    if (differs) {
      mismatchCount += 1;
      if (firstMismatch === null) {
        firstMismatch = {
          direction: leftValid ? "LEFT_ONLY" : "RIGHT_ONLY",
          instance: probe,
          leftValid,
          rightValid,
        };
      }
    }
  }
  const sha256 = createHash("sha256")
    .update(JSON.stringify(probes))
    .digest("hex");
  return {
    fixtureId: pair.fixtureId,
    category: pair.category,
    expectedDirection: pair.expectedDirection,
    probeCount: probes.length,
    probeSequenceHash: hashProbeSequence(probes),
    probeSequenceSha256: sha256,
    mismatchCount,
    firstMismatch,
  };
}

/** Run the whole benchmark (100 pairs). */
export function benchmarkAll(pairs: FixturePair[]): PairBenchmarkResult[] {
  return pairs.map(benchmarkPair);
}
