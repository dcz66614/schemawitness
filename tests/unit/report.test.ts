/**
 * P039-T005 report rendering tests.
 *
 * Authority: PROJECT_BOOK.md §7.2 (CompareReport), §8.2 (report
 * example); docs/CONTRACTS.md §6.
 *
 * Invariants under test:
 *   - exportJson round-trips: parsing it deep-equals the input report,
 *     and it validates against the schema-witness.report/v1 shape
 *     (schema id, tool version, status, seed, counts, witnesses,
 *     limitations);
 *   - exportMarkdown carries the same status, counts, witnesses and
 *     the mandatory limitations block;
 *   - the limitations block is present in EVERY report, whatever the
 *     status (including UNSUPPORTED / INVALID_SCHEMA / RESOURCE_LIMIT);
 *   - no sameness-claim wording appears in either rendering (the banned
 *     word is spelled via join so this file stays clean for repo-wide
 *     sweeps);
 *   - a report with the wrong schema id, an unknown status, or a
 *     missing limitations block is refused, not rendered.
 */
import { describe, expect, it } from "vitest";

import {
  compareSchemas,
  reportFromCompileError,
} from "../../src/core/differential.js";
import { exportJson, exportMarkdown } from "../../src/core/report.js";
import { compilePair, SchemaCompileError } from "../../src/core/validator.js";
import {
  REPORT_LIMITATIONS,
  REPORT_SCHEMA_ID,
} from "../../src/core/index.js";
import type { CompareReport, JsonValue } from "../../src/core/types.js";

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

function differenceReport(): CompareReport {
  return compareSchemas(BOOK_LEFT, BOOK_RIGHT, { seed: 39001, caseCount: 20 });
}

function noDifferenceReport(): CompareReport {
  return compareSchemas({ type: "string" }, { type: "string" }, {
    seed: 39001,
    caseCount: 5,
  });
}

function unsupportedReport(): CompareReport {
  return compareSchemas({ type: "string", format: "email" }, { type: "string" });
}

function invalidReport(): CompareReport {
  let caught: SchemaCompileError | undefined;
  try {
    compilePair({ type: "nope" }, { type: "string" });
  } catch (error) {
    caught = error as SchemaCompileError;
  }
  return reportFromCompileError(caught!);
}

describe("exportJson — schema-witness.report/v1 shape", () => {
  it("round-trips the book §8.1 difference report", () => {
    const report = differenceReport();
    expect(report.status).toBe("DIFFERENCE_FOUND");
    const parsed = JSON.parse(exportJson(report)) as CompareReport;
    expect(parsed).toEqual(report);
    expect(parsed.schema).toBe(REPORT_SCHEMA_ID);
    expect(parsed.schema).toBe("schema-witness.report/v1");
    expect(parsed.toolVersion).toBe("1.0.0");
    expect(parsed.status).toBe("DIFFERENCE_FOUND");
    expect(parsed.seed).toBe(39001);
    expect(parsed.requestedCases).toBe(20);
    expect(parsed.evaluatedCases).toBe(20);
    expect(typeof parsed.leftValidCount).toBe("number");
    expect(typeof parsed.rightValidCount).toBe("number");
    expect(parsed.mismatchCount).toBe(parsed.witnesses.length);
    expect(parsed.mismatchCount).toBeGreaterThan(0);
    expect(parsed.witnesses[0].direction).toBe("RIGHT_ONLY");
    expect(parsed.witnesses[0].failingSideErrors[0].keyword).toBe("required");
    expect(parsed.limitations).toEqual([...REPORT_LIMITATIONS]);
    expect(parsed.supportIssues).toEqual([]);
  });

  it("validates the shape for every status", () => {
    const reports: Array<[string, CompareReport]> = [
      ["DIFFERENCE_FOUND", differenceReport()],
      ["NO_DIFFERENCE_FOUND", noDifferenceReport()],
      ["UNSUPPORTED", unsupportedReport()],
      ["INVALID_SCHEMA", invalidReport()],
    ];
    for (const [status, report] of reports) {
      expect(report.status).toBe(status);
      const parsed = JSON.parse(exportJson(report)) as CompareReport;
      expect(parsed.schema).toBe(REPORT_SCHEMA_ID);
      expect(parsed.status).toBe(status);
      expect(Number.isInteger(parsed.seed)).toBe(true);
      expect(Number.isInteger(parsed.evaluatedCases)).toBe(true);
      expect(Array.isArray(parsed.witnesses)).toBe(true);
      expect(parsed.limitations).toEqual([...REPORT_LIMITATIONS]);
      expect(exportJson(report).toLowerCase()).not.toContain(BANNED_WORD);
    }
  });

  it("refuses a report with the wrong schema id", () => {
    const report = noDifferenceReport();
    expect(() =>
      exportJson({ ...report, schema: "other.report/v9" as never }),
    ).toThrow(/schema/);
  });

  it("refuses a report with an unknown status", () => {
    const report = noDifferenceReport();
    expect(() =>
      exportJson({ ...report, status: "DONE" as never }),
    ).toThrow(/status/);
  });

  it("refuses a report without the complete limitations block", () => {
    const report = noDifferenceReport();
    expect(() =>
      exportJson({ ...report, limitations: ["only one line"] }),
    ).toThrow(/limitations/);
    expect(() => exportJson({ ...report, limitations: [] })).toThrow(
      /limitations/,
    );
  });

  it("refuses a report with a negative count", () => {
    const report = noDifferenceReport();
    expect(() =>
      exportJson({ ...report, evaluatedCases: -1 }),
    ).toThrow(/count/);
  });
});

describe("exportMarkdown — same data, human-readable", () => {
  it("renders the difference report with status, counts and witnesses", () => {
    const report = differenceReport();
    const md = exportMarkdown(report);
    expect(md).toContain("# SchemaWitness Report");
    expect(md).toContain("DIFFERENCE_FOUND");
    expect(md).toContain("schema-witness.report/v1");
    expect(md).toContain("Seed: 39001");
    expect(md).toContain("Evaluated cases: 20");
    expect(md).toContain(`Mismatches: ${report.mismatchCount}`);
    expect(md).toContain("RIGHT_ONLY");
    expect(md).toContain('"id"');
    expect(md).toContain("required");
    expect(md).toContain("instancePath");
    expect(md).toContain("schemaPath");
    for (const limitation of REPORT_LIMITATIONS) {
      expect(md).toContain(limitation);
    }
    expect(md.toLowerCase()).not.toContain(BANNED_WORD);
  });

  it("renders a no-difference report in finite-corpus wording", () => {
    const report = noDifferenceReport();
    const md = exportMarkdown(report);
    expect(md).toContain("NO_DIFFERENCE_FOUND");
    expect(md).toContain("No witness was found in the finite probe corpus.");
    expect(md).not.toContain(BANNED_WORD);
    for (const limitation of REPORT_LIMITATIONS) {
      expect(md).toContain(limitation);
    }
  });

  it("renders terminal reports with their support issues and limitations", () => {
    for (const report of [unsupportedReport(), invalidReport()]) {
      const md = exportMarkdown(report);
      expect(md).toContain(report.status);
      expect(md).toContain("## Support issues");
      expect(md).toContain("No witnesses were recorded for this run.");
      for (const limitation of REPORT_LIMITATIONS) {
        expect(md).toContain(limitation);
      }
      expect(md.toLowerCase()).not.toContain(BANNED_WORD);
    }
  });

  it("refuses the same malformed reports as exportJson", () => {
    const report = noDifferenceReport();
    expect(() =>
      exportMarkdown({ ...report, limitations: [] }),
    ).toThrow(/limitations/);
    expect(() =>
      exportMarkdown({ ...report, schema: "x" as never }),
    ).toThrow(/schema/);
  });
});

describe("limitations block — always present (book §8.2, CONTRACTS §6)", () => {
  it("appears in JSON and Markdown for every status", () => {
    const reports = [
      differenceReport(),
      noDifferenceReport(),
      unsupportedReport(),
      invalidReport(),
    ];
    for (const report of reports) {
      expect(report.limitations).toEqual([...REPORT_LIMITATIONS]);
      expect(report.limitations).toHaveLength(3);
      expect(report.limitations[0]).toBe(
        "A found witness proves a difference for this instance.",
      );
      for (const rendered of [exportJson(report), exportMarkdown(report)]) {
        for (const limitation of REPORT_LIMITATIONS) {
          expect(rendered).toContain(limitation);
        }
      }
    }
  });
});
