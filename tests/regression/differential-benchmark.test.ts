/**
 * P039-T005 end-to-end differential benchmark (regression).
 *
 * Authority: PROJECT_BOOK.md §8.1 (worked example), §11.1/§11.2
 * (synthetic benchmark: 50 known-mutation pairs must each yield a
 * witness; 50 semantic-preserving pairs must yield none across 1,000
 * negative probes); IMPLEMENTATION_PLAN.md §6.2.
 *
 * Unlike the T004 benchmark (which used the test-only stub CompiledPair),
 * this file runs every fixture pair through the REAL chain:
 * compilePair (T003) -> generateProbes (T004) -> runDifferential (T005),
 * via the compareSchemas entry point. The per-pair mismatch counts and
 * first-witness directions must match the committed manifest
 * (src/data/synthetic/manifest.json), which was derived from the same
 * frozen generator — any drift is a real integration signal, not a
 * fixture artefact.
 *
 * No sameness-claim wording appears here (the banned word is spelled
 * via join so this file stays clean for repo-wide sweeps).
 */
import { describe, expect, it } from "vitest";

import { compareSchemas } from "../../src/core/differential.js";
import { exportJson, exportMarkdown } from "../../src/core/report.js";
import type { JsonValue } from "../../src/core/types.js";
import { MANIFEST, PAIRS, PROBES_PER_PAIR } from "../../src/data/synthetic/index.js";

/** The banned sameness-claim word, spelled via join so a repo-wide sweep
 *  for it does not flag this guard file itself. */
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

describe("book §8.1 example end to end (real chain)", () => {
  it("finds the required-field difference and renders both report formats", () => {
    const report = compareSchemas(BOOK_LEFT, BOOK_RIGHT, {
      seed: 39001,
      caseCount: 20,
    });
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.seed).toBe(39001);
    expect(report.requestedCases).toBe(20);
    expect(report.evaluatedCases).toBe(20);
    expect(report.mismatchCount).toBeGreaterThanOrEqual(1);
    expect(report.mismatchCount).toBe(report.witnesses.length);
    const first = report.witnesses[0];
    expect(first.direction).toBe("RIGHT_ONLY");
    expect(first.leftValid).toBe(false);
    expect(first.rightValid).toBe(true);
    expect(first.failingSideErrors[0]).toMatchObject({
      instancePath: "",
      schemaPath: "#/required",
      keyword: "required",
    });
    // Both renderers carry the same report.
    const parsed = JSON.parse(exportJson(report)) as unknown;
    expect(parsed).toEqual(report);
    const md = exportMarkdown(report);
    expect(md).toContain("DIFFERENCE_FOUND");
    expect(md).toContain("RIGHT_ONLY");
    expect(md.toLowerCase()).not.toContain(BANNED_WORD);
  });
});

describe("synthetic benchmark through the real chain (book §11.2)", () => {
  const results = PAIRS.map((pair) => ({
    fixtureId: pair.fixtureId,
    category: pair.category,
    expectedDirection: pair.expectedDirection,
    report: compareSchemas(pair.leftSchema, pair.rightSchema, {
      seed: pair.seed,
      caseCount: PROBES_PER_PAIR,
    }),
  }));
  const manifestById = new Map(
    MANIFEST.pairs.map((entry) => [entry.fixture_id, entry]),
  );

  it("runs all 100 pairs (2,000 probes) with no terminal failure", () => {
    expect(results).toHaveLength(100);
    for (const { fixtureId, report } of results) {
      expect(
        ["DIFFERENCE_FOUND", "NO_DIFFERENCE_FOUND"],
        `${fixtureId}: unexpected terminal status ${report.status}`,
      ).toContain(report.status);
      expect(report.evaluatedCases).toBe(PROBES_PER_PAIR);
      expect(report.mismatchCount).toBe(report.witnesses.length);
    }
  });

  it("every known-mutation pair yields DIFFERENCE_FOUND with the expected first direction", () => {
    const failures = results.filter(
      (r) => r.category === "known-mutation" && r.report.status !== "DIFFERENCE_FOUND",
    );
    expect(
      failures.map((r) => r.fixtureId),
      "mutation pairs with no witness through the real chain",
    ).toEqual([]);
    const wrongDirection = results.filter(
      (r) =>
        r.category === "known-mutation" &&
        r.expectedDirection !== "NO_KNOWN_DIFFERENCE" &&
        r.report.witnesses[0].direction !== r.expectedDirection,
    );
    expect(
      wrongDirection.map((r) => r.fixtureId),
      "mutation pairs whose first witness direction differs from the manifest",
    ).toEqual([]);
  });

  it("every semantic-preserving pair yields NO_DIFFERENCE_FOUND (1,000 negative probes, 0 mismatches)", () => {
    const falsePositives = results.filter(
      (r) => r.category === "semantic-preserving" && r.report.status !== "NO_DIFFERENCE_FOUND",
    );
    expect(
      falsePositives.map((r) => `${r.fixtureId} (${r.report.mismatchCount})`),
      "preserving pairs with a mismatch through the real chain",
    ).toEqual([]);
    const negativeProbes = results
      .filter((r) => r.category === "semantic-preserving")
      .reduce((sum, r) => sum + r.report.evaluatedCases, 0);
    expect(negativeProbes).toBe(1000);
  });

  it("per-pair mismatch counts match the committed manifest", () => {
    const drift = results.filter((r) => {
      const entry = manifestById.get(r.fixtureId);
      return entry === undefined || entry.mismatch_count !== r.report.mismatchCount;
    });
    expect(
      drift.map(
        (r) =>
          `${r.fixtureId}: real chain ${r.report.mismatchCount}, manifest ${manifestById.get(r.fixtureId)?.mismatch_count}`,
      ),
      "pairs whose mismatch count drifted from the manifest",
    ).toEqual([]);
  });

  it("no report in the benchmark uses sameness-claim wording", () => {
    for (const { report } of results) {
      expect(JSON.stringify(report).toLowerCase()).not.toContain(BANNED_WORD);
      expect(exportMarkdown(report).toLowerCase()).not.toContain(BANNED_WORD);
    }
  });
});
