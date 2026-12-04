/**
 * P039 SchemaWitness — result summary (SPEC 1.0.0, T009).
 *
 * Book §9.2 rules implemented here:
 * - Rule 2: NO_DIFFERENCE_FOUND continuously displays
 *   "有限测试未发现差异，不构成等价证明" — the limitation text is
 *   part of the status block itself and is never hidden, collapsed
 *   or shown only on hover. The report's own limitations list is
 *   rendered under every report as well.
 * - Rule 4: RESOURCE_LIMIT shows the evaluated count, the budget
 *   that triggered it, and the reproducible seed.
 * - Rule 5: after the user edits either schema, the old report is
 *   marked STALE and shown as stale — never as the current input's
 *   result.
 *
 * No wording anywhere claims the two schemas accept the same
 * instances, and no sameness-claim wording appears
 * (book §0 condition 3, plan §0 rule 2).
 */
import type { CompareReport, RunStatus } from "../core/types.js";
import { MAX_CASE_COUNT } from "../core/index.js";

/** The mandatory finite-corpus limitation wording (book §9.2 rule 2). */
export const NO_DIFFERENCE_LIMITATION_TEXT =
  "有限测试未发现差异，不构成等价证明" as const;

export type ResultSummaryProps = {
  report: CompareReport | null;
  running: boolean;
  progress: { evaluated: number; total: number } | null;
  stale: boolean;
  cancelled: boolean;
  runError: { status: RunStatus; message: string } | null;
};

const STATUS_LABELS: Record<RunStatus, string> = {
  DIFFERENCE_FOUND: "Difference found",
  NO_DIFFERENCE_FOUND: "No difference found (finite corpus)",
  UNSUPPORTED: "Unsupported",
  INVALID_SCHEMA: "Invalid schema",
  RESOURCE_LIMIT: "Resource limit",
  INTERNAL_ERROR: "Internal error",
};

export function ResultSummary({
  report,
  running,
  progress,
  stale,
  cancelled,
  runError,
}: ResultSummaryProps) {
  return (
    <section className="result-summary" aria-label="Comparison result">
      <h2>Result</h2>

      {running && progress !== null ? (
        <div className="progress-block" data-testid="run-progress">
          <p>
            Running… {progress.evaluated} / {progress.total} probes
            evaluated
          </p>
          <progress
            value={progress.evaluated}
            max={Math.max(progress.total, 1)}
          />
          <p className="progress-note">
            The comparison runs in a single Dedicated Worker; the UI
            stays responsive while it works.
          </p>
        </div>
      ) : null}

      {cancelled ? (
        <p className="cancelled-note" role="status" data-testid="run-cancelled">
          Run cancelled before completion. No report was produced for
          this run.
        </p>
      ) : null}

      {runError !== null ? (
        <div
          className="run-error"
          role="alert"
          data-testid="run-error"
        >
          <strong>{STATUS_LABELS[runError.status]}</strong> —{" "}
          {runError.message}
          {runError.status === "RESOURCE_LIMIT" ? (
            <span>
              {" "}
              Re-run with a smaller case count or a shorter schema to
              stay inside the frozen limits.
            </span>
          ) : null}
        </div>
      ) : null}

      {stale && report !== null ? (
        <div className="stale-banner" role="alert" data-testid="stale-banner">
          <strong>STALE — this report is out of date.</strong> A schema
          (or the seed / case count) changed after this run. This report
          describes the previous input, not the current one — run again
          for a result on the current input.
        </div>
      ) : null}

      {report === null && !running && !cancelled && runError === null ? (
        <p className="no-report">
          No run yet. Load a preset or paste two schemas, then press{" "}
          <strong>Run diff</strong>.
        </p>
      ) : null}

      {report !== null ? (
        <div
          className={`report-block report-${report.status.toLowerCase()}`}
          data-stale={stale ? "true" : "false"}
        >
          <p className="report-status" data-testid="report-status">
            Status: <strong>{report.status}</strong> —{" "}
            {STATUS_LABELS[report.status]}
            {stale ? " (STALE)" : ""}
          </p>
          <dl className="report-counts">
            <div>
              <dt>Probes evaluated</dt>
              <dd data-testid="report-evaluated">{report.evaluatedCases}</dd>
            </div>
            <div>
              <dt>Requested cases</dt>
              <dd data-testid="report-requested">{report.requestedCases}</dd>
            </div>
            <div>
              <dt>Left valid</dt>
              <dd data-testid="report-left-valid">{report.leftValidCount}</dd>
            </div>
            <div>
              <dt>Right valid</dt>
              <dd data-testid="report-right-valid">{report.rightValidCount}</dd>
            </div>
            <div>
              <dt>Differences</dt>
              <dd data-testid="report-mismatches">{report.mismatchCount}</dd>
            </div>
            <div>
              <dt>Seed (reproducible)</dt>
              <dd data-testid="report-seed">{report.seed}</dd>
            </div>
          </dl>

          {report.status === "NO_DIFFERENCE_FOUND" ? (
            <p
              className="no-difference-limitation"
              data-testid="no-difference-limitation"
            >
              <strong>{NO_DIFFERENCE_LIMITATION_TEXT}</strong>
              <br />
              No probe instance in the finite corpus differed between
              the two schemas. This does not prove the two schemas
              accept the same instances.
            </p>
          ) : null}

          {report.status === "RESOURCE_LIMIT" ? (
            <div
              className="resource-limit-detail"
              data-testid="resource-limit-detail"
            >
              <p>
                <strong>Resource limit reached.</strong> Evaluated{" "}
                <span data-testid="resource-evaluated">
                  {report.evaluatedCases}
                </span>{" "}
                of {report.requestedCases} requested cases (hard cap{" "}
                {MAX_CASE_COUNT} per run) before the budget stopped the
                run.
              </p>
              <p>
                Reproducible seed:{" "}
                <code data-testid="resource-seed">{report.seed}</code> —
                re-running with the same schemas, seed and case count
                reproduces the same probe sequence.
              </p>
              {report.supportIssues.length > 0 ? (
                <ul>
                  {report.supportIssues.map((issue, index) => (
                    <li
                      key={`rl-${issue.side}-${issue.keyword}-${index}`}
                    >
                      {issue.side} <code>{issue.keyword}</code> —{" "}
                      {issue.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {report.supportIssues.length > 0 &&
          report.status !== "RESOURCE_LIMIT" ? (
            <div className="report-issues">
              <h3>Support issues</h3>
              <ul>
                {report.supportIssues.map((issue, index) => (
                  <li key={`ri-${issue.side}-${issue.keyword}-${index}`}>
                    {issue.side}{" "}
                    <code>
                      {issue.schemaPointer === ""
                        ? "(root)"
                        : issue.schemaPointer}
                    </code>{" "}
                    <code>{issue.keyword}</code> — {issue.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="report-limitations">
            <h3>Limitations</h3>
            <ul data-testid="report-limitations">
              {report.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </section>
  );
}
