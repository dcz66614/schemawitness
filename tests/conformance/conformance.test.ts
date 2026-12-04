/**
 * P039 SchemaWitness — conformance suite (FIX-T011-01).
 *
 * Drives the curated Draft 2020-12 corpus (`corpus.ts`) through the
 * public core API (`compareSchemas`) at the frozen default seed, one
 * test per case. Authority: IMPLEMENTATION_PLAN.md §6.1 item 2 and §7.1
 * (`npm run test:conformance`), PROJECT_BOOK.md §11.2.
 *
 * What each case asserts, from the spec (see `specNote` per case):
 *   - DIFFERENCE_FOUND: at least one witness, every witness direction
 *     inside the expected set, every expected direction witnessed at
 *     least once, and (where the case pins one) every witness satisfies
 *     the spec-derived predicate.
 *   - NO_DIFFERENCE_FOUND: no witnesses, every requested case evaluated.
 *   - UNSUPPORTED / INVALID_SCHEMA: fail-closed — zero evaluated cases,
 *     zero witnesses, at least one recorded support issue.
 *
 * The suite never asserts on the exact first witness or on probe counts
 * beyond "evaluated > 0": those are implementation details, not spec
 * outcomes. No network is involved; the corpus is hand curated in-repo.
 */

import { describe, expect, it } from "vitest";

import { compareSchemas } from "../../src/core/index.js";
import {
  CONFORMANCE_CORPUS,
  CONFORMANCE_FAMILIES,
  type ConformanceCase,
} from "./corpus.js";

describe("conformance corpus shape", () => {
  it("covers at least 40 cases across at least 8 keyword families", () => {
    expect(CONFORMANCE_CORPUS.length).toBeGreaterThanOrEqual(40);
    expect(CONFORMANCE_FAMILIES.length).toBeGreaterThanOrEqual(8);
  });

  it("has unique case ids and a spec note on every case", () => {
    const ids = CONFORMANCE_CORPUS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CONFORMANCE_CORPUS) {
      expect(c.specNote.length).toBeGreaterThan(0);
      expect(c.family.length).toBeGreaterThan(0);
    }
  });
});

function checkCase(c: ConformanceCase): void {
  const report = compareSchemas(c.left, c.right);
  expect(report.status).toBe(c.expect.status);

  if (c.expect.status === "DIFFERENCE_FOUND") {
    expect(report.evaluatedCases).toBeGreaterThan(0);
    expect(report.mismatchCount).toBeGreaterThan(0);
    expect(report.witnesses.length).toBeGreaterThan(0);
    const directions = new Set(report.witnesses.map((w) => w.direction));
    for (const direction of directions) {
      expect(c.expect.directions ?? []).toContain(direction);
    }
    for (const direction of c.expect.directions ?? []) {
      expect(directions.has(direction)).toBe(true);
    }
    // Direction agrees with the validity booleans on every witness.
    for (const witness of report.witnesses) {
      if (witness.direction === "LEFT_ONLY") {
        expect(witness.leftValid).toBe(true);
        expect(witness.rightValid).toBe(false);
      } else {
        expect(witness.leftValid).toBe(false);
        expect(witness.rightValid).toBe(true);
      }
      expect(witness.failingSideErrors.length).toBeGreaterThan(0);
    }
    if (c.expect.witnessCheck !== undefined) {
      const check = c.expect.witnessCheck;
      for (const witness of report.witnesses) {
        expect(
          check(witness),
          `witness ${JSON.stringify(witness.minimizedInstance)} violates: ${c.expect.witnessCheckNote ?? "witness predicate"}`,
        ).toBe(true);
      }
    }
    return;
  }

  if (c.expect.status === "NO_DIFFERENCE_FOUND") {
    expect(report.evaluatedCases).toBeGreaterThan(0);
    expect(report.mismatchCount).toBe(0);
    expect(report.witnesses).toEqual([]);
    return;
  }

  // UNSUPPORTED / INVALID_SCHEMA / RESOURCE_LIMIT: fail-closed.
  expect(report.evaluatedCases).toBe(0);
  expect(report.mismatchCount).toBe(0);
  expect(report.witnesses).toEqual([]);
  expect(report.supportIssues.length).toBeGreaterThan(0);
}

describe("conformance corpus (Draft 2020-12 subset, public core API)", () => {
  for (const c of CONFORMANCE_CORPUS) {
    it(`${c.family}/${c.id} -> ${c.expect.status}`, () => {
      checkCase(c);
    });
  }

  it("is deterministic: the same pair yields the same witnesses twice", () => {
    const c = CONFORMANCE_CORPUS.find(
      (entry) => entry.expect.status === "DIFFERENCE_FOUND",
    );
    expect(c).toBeDefined();
    const first = compareSchemas(c!.left, c!.right);
    const second = compareSchemas(c!.left, c!.right);
    expect(second.witnesses).toEqual(first.witnesses);
    expect(second.evaluatedCases).toBe(first.evaluatedCases);
  });
});
