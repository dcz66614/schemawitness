/**
 * P039 SchemaWitness — report rendering (SPEC 1.0.0, T005).
 *
 * Authority: PROJECT_BOOK.md §7.2 (CompareReport), §8.2 (report
 * example); docs/CONTRACTS.md §6.
 *
 * exportJson renders the schema-witness.report/v1 JSON document;
 * exportMarkdown renders the same report as human-readable Markdown.
 * Both renderings carry the SAME data: status, seed, counts, witnesses
 * (with direction, instances and failing-side Ajv errors) and the
 * limitations block.
 *
 * The limitations block is MANDATORY in every report, whatever the
 * status — DIFFERENCE_FOUND, NO_DIFFERENCE_FOUND, UNSUPPORTED,
 * INVALID_SCHEMA, RESOURCE_LIMIT or INTERNAL_ERROR. It uses the frozen
 * REPORT_LIMITATIONS strings from types.ts (book §8.2 as paraphrased
 * in ADR-001 §5, so no wording here claims anything about all
 * instances). A report without its limitations is not a valid report
 * from this module: both exporters refuse to render one.
 */

import type { CompareReport, Witness } from "./types.js";
import {
  REPORT_LIMITATIONS,
  REPORT_SCHEMA_ID,
  isRunStatus,
} from "./types.js";

// ---------------------------------------------------------------------------
// Shape guard
// ---------------------------------------------------------------------------

/**
 * Reject a value that is not a renderable report: wrong schema id,
 * unknown status, or a missing / incomplete limitations block. The
 * counts and witness fields are checked for the basic types; deeper
 * witness validation belongs to the differential runner's tests, not to
 * the renderer.
 */
function assertReportShape(report: CompareReport): void {
  if (report.schema !== REPORT_SCHEMA_ID) {
    throw new TypeError(
      `Cannot render a report with schema "${String(report.schema)}"; expected "${REPORT_SCHEMA_ID}".`,
    );
  }
  if (!isRunStatus(report.status)) {
    throw new TypeError(
      `Cannot render a report with unknown status "${String(report.status)}".`,
    );
  }
  if (
    !Array.isArray(report.limitations) ||
    REPORT_LIMITATIONS.some(
      (required) => !report.limitations.includes(required),
    )
  ) {
    throw new TypeError(
      "Cannot render a report without the complete mandatory limitations block.",
    );
  }
  for (const count of [
    report.evaluatedCases,
    report.leftValidCount,
    report.rightValidCount,
    report.mismatchCount,
  ]) {
    if (!Number.isInteger(count) || count < 0) {
      throw new TypeError(
        "Cannot render a report with a non-integer or negative count.",
      );
    }
  }
  if (!Array.isArray(report.witnesses)) {
    throw new TypeError("Cannot render a report whose witnesses are not an array.");
  }
}

// ---------------------------------------------------------------------------
// JSON rendering — book §7.3 exportJson
// ---------------------------------------------------------------------------

/**
 * Render a report as schema-witness.report/v1 JSON (2-space indent,
 * trailing newline). The parsed output deep-equals the input report:
 * rendering adds nothing and drops nothing.
 */
export function exportJson(report: CompareReport): string {
  assertReportShape(report);
  return `${JSON.stringify(report, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Markdown rendering — book §7.3 exportMarkdown
// ---------------------------------------------------------------------------

function renderWitness(witness: Witness, index: number): string {
  const lines: string[] = [];
  lines.push(`### Witness ${index + 1} — ${witness.direction}`);
  lines.push("");
  lines.push(
    `- Left valid: ${witness.leftValid ? "yes" : "no"}; right valid: ${witness.rightValid ? "yes" : "no"}.`,
  );
  lines.push("- Original instance:");
  lines.push("");
  lines.push("```json");
  lines.push(JSON.stringify(witness.originalInstance, null, 2));
  lines.push("```");
  lines.push("");
  lines.push("- Minimized instance:");
  lines.push("");
  lines.push("```json");
  lines.push(JSON.stringify(witness.minimizedInstance, null, 2));
  lines.push("```");
  lines.push("");
  lines.push(
    `- Shrink status: ${witness.shrinkStatus} (${witness.shrinkEvaluations} evaluations, ${witness.minimality}).`,
  );
  if (witness.failingSideErrors.length === 0) {
    lines.push("- Failing-side errors: none recorded.");
  } else {
    lines.push("- Failing-side errors:");
    lines.push("");
    lines.push("| instancePath | schemaPath | keyword | message |");
    lines.push("| --- | --- | --- | --- |");
    for (const error of witness.failingSideErrors) {
      const message = (error.message ?? "").replace(/\|/g, "\\|");
      lines.push(
        `| \`${error.instancePath}\` | \`${error.schemaPath}\` | \`${error.keyword}\` | ${message} |`,
      );
    }
  }
  return lines.join("\n");
}

/**
 * Render a report as Markdown. The status line, the counts table, every
 * witness (direction, both instances, failing-side errors) and the
 * limitations block are always present. A run with no witnesses states
 * that plainly instead of leaving the section empty; a run with no
 * difference found says so in the finite-corpus wording from the
 * limitations block, never as a claim about all instances.
 */
export function exportMarkdown(report: CompareReport): string {
  assertReportShape(report);
  const lines: string[] = [];
  lines.push("# SchemaWitness Report");
  lines.push("");
  lines.push(`- Report schema: \`${report.schema}\``);
  lines.push(`- Tool version: ${report.toolVersion}`);
  lines.push(`- Status: **${report.status}**`);
  lines.push(`- Seed: ${report.seed}`);
  lines.push(`- Requested cases: ${report.requestedCases}`);
  lines.push(`- Evaluated cases: ${report.evaluatedCases}`);
  lines.push(`- Left valid: ${report.leftValidCount}`);
  lines.push(`- Right valid: ${report.rightValidCount}`);
  lines.push(`- Mismatches: ${report.mismatchCount}`);
  lines.push("");
  if (report.supportIssues.length > 0) {
    lines.push("## Support issues");
    lines.push("");
    for (const issue of report.supportIssues) {
      lines.push(
        `- ${issue.side} \`${issue.schemaPointer}\` \`${issue.keyword}\`: ${issue.reason}`,
      );
    }
    lines.push("");
  }
  lines.push("## Witnesses");
  lines.push("");
  if (report.witnesses.length === 0) {
    if (report.status === "NO_DIFFERENCE_FOUND") {
      lines.push(
        "No witness was found in the finite probe corpus. This does not prove the two schemas accept the same instances.",
      );
    } else {
      lines.push("No witnesses were recorded for this run.");
    }
    lines.push("");
  } else {
    for (let i = 0; i < report.witnesses.length; i += 1) {
      lines.push(renderWitness(report.witnesses[i], i));
      lines.push("");
    }
  }
  lines.push("## Limitations");
  lines.push("");
  for (const limitation of report.limitations) {
    lines.push(`- ${limitation}`);
  }
  lines.push("");
  return lines.join("\n");
}
