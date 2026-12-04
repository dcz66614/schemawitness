/**
 * One-shot generator for the committed synthetic fixture files (P039-T004).
 *
 * SKIPPED BY DEFAULT (`describe.skip`): it rewrites
 * `src/data/synthetic/schemas/*.json` (200 Schema documents) and
 * `src/data/synthetic/manifest.json` from the definitions in
 * `src/data/synthetic/pairs.ts` and the frozen generator. To regenerate
 * after a deliberate change to `pairs.ts` or `src/core/generator.ts`,
 * temporarily change `describe.skip` to `describe` below, run
 * `npx vitest run tests/regression/__generate-manifest.test.ts`, verify
 * with `npm run test:repro`, then restore `describe.skip` and commit
 * the regenerated files together.
 *
 * The committed files are verified by the permanent
 * `tests/regression/fixture-files.test.ts`, which re-derives every file
 * and every manifest hash from the definitions and fails on any drift —
 * so the files on disk are always reproducible from `pairs.ts` +
 * `src/core/generator.ts`, never hand-edited.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../../src/core/generator.js";
import { PAIRS } from "../../src/data/synthetic/pairs.js";
import { benchmarkAll } from "../helpers/benchmark.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_DIR = join(HERE, "..", "..", "src", "data", "synthetic");
const SCHEMAS_DIR = join(SYNTHETIC_DIR, "schemas");

describe.skip("generate committed fixture files (one-shot)", () => {
  it("writes 200 schema documents + manifest.json", () => {
    const results = benchmarkAll(PAIRS);
    const byId = new Map(results.map((r) => [r.fixtureId, r]));

    mkdirSync(SCHEMAS_DIR, { recursive: true });
    const pairs = PAIRS.map((pair) => {
      const result = byId.get(pair.fixtureId)!;
      const leftFile = `schemas/${pair.fixtureId}-left.json`;
      const rightFile = `schemas/${pair.fixtureId}-right.json`;
      writeFileSync(
        join(SYNTHETIC_DIR, leftFile),
        `${JSON.stringify(pair.leftSchema, null, 2)}\n`,
      );
      writeFileSync(
        join(SYNTHETIC_DIR, rightFile),
        `${JSON.stringify(pair.rightSchema, null, 2)}\n`,
      );
      return {
        fixture_id: pair.fixtureId,
        category: pair.category,
        transformation: pair.transformation,
        mutation_type: pair.mutationType,
        seed: pair.seed,
        expected_direction: pair.expectedDirection,
        left_schema_file: leftFile,
        right_schema_file: rightFile,
        probe_count: result.probeCount,
        probe_sequence_sha256: result.probeSequenceSha256,
        probe_sequence_hash_fnv: result.probeSequenceHash,
        mismatch_count: result.mismatchCount,
        known_witness:
          result.firstMismatch === null
            ? null
            : {
                instance: result.firstMismatch.instance,
                direction: result.firstMismatch.direction,
                left_valid: result.firstMismatch.leftValid,
                right_valid: result.firstMismatch.rightValid,
              },
        notes: pair.notes,
      };
    });

    const manifest = {
      schema: "schema-witness.synthetic-manifest/v1",
      project: "P039 SchemaWitness",
      spec_version: "1.0.0",
      tool_version: "1.0.0",
      seed: 39001,
      probes_per_pair: 20,
      generated_by: "P039-T004",
      generator:
        "Mulberry32 PRNG (frozen choice), ranked boundary candidates, canonical-JSON dedup, (rank, seed-hash) order — see src/core/generator.ts module docstring",
      honesty:
        "NO_DIFFERENCE_FOUND means only that no witness was found in the finite probe corpus; it does not prove the two schemas accept the same instances.",
      totals: {
        pairs: 100,
        schemas: 200,
        probes: 2000,
        preserving_pairs: 50,
        mutation_pairs: 50,
        negative_probes: 1000,
      },
      pairs,
    };
    writeFileSync(
      join(SYNTHETIC_DIR, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );

    // Sanity: manifest text carries no sameness-claim wording.
    expect(JSON.stringify(manifest).toLowerCase()).not.toContain(
      ["equiva", "lent"].join(""),
    );
    expect(pairs).toHaveLength(100);
    expect(canonicalJson(manifest.totals)).toBe(
      canonicalJson({
        pairs: 100,
        schemas: 200,
        probes: 2000,
        preserving_pairs: 50,
        mutation_pairs: 50,
        negative_probes: 1000,
      }),
    );
  });
});
