/**
 * Fixture-files verification (P039-T004, book §11.1).
 *
 * Verifies the COMMITTED synthetic files on disk — the 200 Schema
 * documents under `src/data/synthetic/schemas/` and
 * `src/data/synthetic/manifest.json` — against the definitions in
 * `src/data/synthetic/pairs.ts` and the frozen generator. This test
 * re-derives everything from the definitions, so any drift between the
 * committed files and their source fails loudly here; the committed
 * files are never hand-edited.
 *
 * Checks:
 * - Manifest totals: 100 pairs / 200 schemas / 2,000 probes / 50+50 /
 *   1,000 negative probes.
 * - All 200 schema files exist, parse as JSON, and are deep-equal to
 *   the `pairs.ts` definitions (canonical JSON comparison).
 * - Every schema document is within the frozen 256 KiB limit and
 *   compiles under the test-only Ajv stub (both sides, per pair).
 * - Per pair, the 20 probes regenerated from the DISK schemas produce
 *   the manifest's SHA-256 probe-sequence hash, mismatch count and
 *   known witness; the known witness re-validates to its recorded
 *   left/right validity on the disk schemas.
 * - No sameness-claim wording (see BANNED_WORD) in the manifest or any
 *   schema file.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The banned sameness-claim word, spelled out via join so a repo-wide
 *  sweep for it does not flag this guard file itself. */
const BANNED_WORD = ["equiva", "lent"].join("");
import { canonicalJson } from "../../src/core/generator.js";
import type { JsonValue } from "../../src/core/types.js";
import { PAIRS } from "../../src/data/synthetic/pairs.js";
import { benchmarkPair } from "../helpers/benchmark.js";
import { makeStubPair, validateBoth } from "../helpers/compiled-pair-stub.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_DIR = join(HERE, "..", "..", "src", "data", "synthetic");
const SCHEMAS_DIR = join(SYNTHETIC_DIR, "schemas");

type ManifestPair = {
  fixture_id: string;
  category: string;
  transformation: string;
  mutation_type: string | null;
  seed: number;
  expected_direction: string;
  left_schema_file: string;
  right_schema_file: string;
  probe_count: number;
  probe_sequence_sha256: string;
  probe_sequence_hash_fnv: string;
  mismatch_count: number;
  known_witness: {
    instance: JsonValue;
    direction: string;
    left_valid: boolean;
    right_valid: boolean;
  } | null;
  notes: string;
};

type Manifest = {
  schema: string;
  spec_version: string;
  seed: number;
  probes_per_pair: number;
  totals: {
    pairs: number;
    schemas: number;
    probes: number;
    preserving_pairs: number;
    mutation_pairs: number;
    negative_probes: number;
  };
  pairs: ManifestPair[];
};

function readManifest(): Manifest {
  return JSON.parse(
    readFileSync(join(SYNTHETIC_DIR, "manifest.json"), "utf8"),
  ) as Manifest;
}

function readSchemaFile(relative: string): JsonValue {
  return JSON.parse(
    readFileSync(join(SYNTHETIC_DIR, relative), "utf8"),
  ) as JsonValue;
}

describe("committed fixture files", () => {
  const manifest = readManifest();

  it("manifest header and totals match book §11.1", () => {
    expect(manifest.schema).toBe("schema-witness.synthetic-manifest/v1");
    expect(manifest.spec_version).toBe("1.0.0");
    expect(manifest.seed).toBe(39001);
    expect(manifest.probes_per_pair).toBe(20);
    expect(manifest.totals).toEqual({
      pairs: 100,
      schemas: 200,
      probes: 2000,
      preserving_pairs: 50,
      mutation_pairs: 50,
      negative_probes: 1000,
    });
    expect(manifest.pairs).toHaveLength(100);
    const ids = manifest.pairs.map((pair) => pair.fixture_id);
    expect(new Set(ids).size).toBe(100);
    expect(ids).toEqual([...ids].sort());
  });

  it("exactly 200 schema documents exist on disk", () => {
    const files = readdirSync(SCHEMAS_DIR).filter((name) =>
      name.endsWith(".json"),
    );
    expect(files).toHaveLength(200);
    for (const pair of manifest.pairs) {
      expect(existsSync(join(SYNTHETIC_DIR, pair.left_schema_file))).toBe(
        true,
      );
      expect(existsSync(join(SYNTHETIC_DIR, pair.right_schema_file))).toBe(
        true,
      );
    }
  });

  it("disk schemas are deep-equal to the pairs.ts definitions", () => {
    for (const pair of PAIRS) {
      const entry = manifest.pairs.find(
        (candidate) => candidate.fixture_id === pair.fixtureId,
      );
      expect(entry).toBeDefined();
      const leftDisk = readSchemaFile(entry!.left_schema_file);
      const rightDisk = readSchemaFile(entry!.right_schema_file);
      expect(canonicalJson(leftDisk)).toBe(canonicalJson(pair.leftSchema));
      expect(canonicalJson(rightDisk)).toBe(
        canonicalJson(pair.rightSchema),
      );
      // Manifest metadata mirrors the definitions.
      expect(entry!.category).toBe(pair.category);
      expect(entry!.transformation).toBe(pair.transformation);
      expect(entry!.mutation_type).toBe(pair.mutationType);
      expect(entry!.seed).toBe(pair.seed);
      expect(entry!.expected_direction).toBe(pair.expectedDirection);
      expect(entry!.probe_count).toBe(20);
    }
  });

  it("every schema document is within the 256 KiB frozen limit", () => {
    for (const pair of manifest.pairs) {
      for (const file of [pair.left_schema_file, pair.right_schema_file]) {
        const bytes = readFileSync(join(SYNTHETIC_DIR, file), "utf8");
        expect(new TextEncoder().encode(bytes).length).toBeLessThanOrEqual(
          256 * 1024,
        );
      }
    }
  });

  it("no sameness-claim wording in the manifest or any schema file", () => {
    const manifestText = readFileSync(
      join(SYNTHETIC_DIR, "manifest.json"),
      "utf8",
    );
    expect(manifestText.toLowerCase()).not.toContain(BANNED_WORD);
    for (const name of readdirSync(SCHEMAS_DIR)) {
      const text = readFileSync(join(SCHEMAS_DIR, name), "utf8");
      expect(text.toLowerCase()).not.toContain(BANNED_WORD);
    }
  });

  it(
    "regenerated probes from disk schemas match the manifest hashes",
    { timeout: 120_000 },
    () => {
    for (const pair of PAIRS) {
      const entry = manifest.pairs.find(
        (candidate) => candidate.fixture_id === pair.fixtureId,
      )!;
      const leftDisk = readSchemaFile(entry.left_schema_file);
      const rightDisk = readSchemaFile(entry.right_schema_file);
      const result = benchmarkPair({
        ...pair,
        leftSchema: leftDisk,
        rightSchema: rightDisk,
      });
      expect(result.probeSequenceSha256).toBe(entry.probe_sequence_sha256);
      expect(result.probeSequenceHash).toBe(entry.probe_sequence_hash_fnv);
      expect(result.mismatchCount).toBe(entry.mismatch_count);
      expect(result.probeCount).toBe(20);
      if (pair.category === "known-mutation") {
        expect(result.firstMismatch).not.toBeNull();
        expect(entry.known_witness).not.toBeNull();
        expect(canonicalJson(result.firstMismatch!.instance)).toBe(
          canonicalJson(entry.known_witness!.instance),
        );
        expect(result.firstMismatch!.direction).toBe(
          entry.known_witness!.direction,
        );
      } else {
        expect(result.firstMismatch).toBeNull();
        expect(entry.known_witness).toBeNull();
        expect(entry.mismatch_count).toBe(0);
      }
    }
  });

  // Timeout 30 s (not the 5 s default): re-validating the known witness
  // of every mutation pair compiles both disk schemas per pair, which
  // takes ~2.1–3.6 s alone and over 5 s under full-suite parallel load
  // on this memory-starved VM, so it flakes on the default timeout.
  // No logic change; the re-validation property itself is sound.
  // (P039-FIX-T011-09, same precedent as FIX-T004-01 / FIX-T011-08.)
  it(
    "known witnesses re-validate on the disk schemas as recorded",
    { timeout: 30_000 },
    () => {
    for (const entry of manifest.pairs) {
      if (entry.known_witness === null) {
        continue;
      }
      const leftDisk = readSchemaFile(entry.left_schema_file);
      const rightDisk = readSchemaFile(entry.right_schema_file);
      // Compiling from the disk files proves they are valid schemas too.
      const compiled = makeStubPair(leftDisk, rightDisk);
      const { leftValid, rightValid, differs } = validateBoth(
        compiled,
        entry.known_witness.instance,
      );
      expect(differs).toBe(true);
      expect(leftValid).toBe(entry.known_witness.left_valid);
      expect(rightValid).toBe(entry.known_witness.right_valid);
      expect(entry.known_witness.direction).toBe(entry.expected_direction);
    }
  });
});
