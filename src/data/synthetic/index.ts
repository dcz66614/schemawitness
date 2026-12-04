/**
 * P039 SchemaWitness — synthetic dataset accessors (SPEC 1.0.0, T004).
 *
 * The committed fixture manifest (`manifest.json`: 100 pairs, 200 Schema
 * documents, 2,000 probes at seed 39001) and the fixture definitions
 * (`pairs.ts`). All data is synthetic: 0 real humans, 0 real customer
 * schemas. The manifest is generated from `pairs.ts` + the frozen
 * generator; `tests/regression/fixture-files.test.ts` re-derives every
 * entry and fails on drift.
 */
import manifestJson from "./manifest.json";
import {
  FIXTURE_SEED,
  MUTATION_PAIRS,
  PAIRS,
  PRESERVING_PAIRS,
  PROBES_PER_PAIR,
  getPair,
} from "./pairs.js";

export type SyntheticManifest = typeof manifestJson;

/** The committed manifest (100 pairs with probe hashes + witnesses). */
export const MANIFEST: SyntheticManifest = manifestJson;

export {
  FIXTURE_SEED,
  MUTATION_PAIRS,
  PAIRS,
  PRESERVING_PAIRS,
  PROBES_PER_PAIR,
  getPair,
};
export type {
  FixtureCategory,
  FixtureDirection,
  FixturePair,
} from "./pairs.js";
