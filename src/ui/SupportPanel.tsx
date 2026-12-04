/**
 * P039 SchemaWitness — support-range panel (SPEC 1.0.0, T009).
 *
 * Shows the per-side pre-check from the shared core
 * (`analyzeSupportPair` / `precheckPair`, book §7.1/§7.3) — the UI
 * never re-implements the support table. Any UNSUPPORTED or
 * RESOURCE_LIMIT issue is shown in a prominent alert banner: the
 * formal Run button is disabled while such an issue exists
 * (book §9.2 rule 1), and the reason is this panel's issue list.
 */
import type { SupportIssue } from "../core/types.js";
import { supportStatusForIssues } from "../core/index.js";

export type SupportPanelProps = {
  leftIssues: SupportIssue[];
  rightIssues: SupportIssue[];
  /** True when either side failed to parse as JSON (pre-check skipped). */
  parseBlocked: boolean;
};

function SideStatus({
  side,
  issues,
}: {
  side: "LEFT" | "RIGHT";
  issues: SupportIssue[];
}) {
  const status = supportStatusForIssues(issues);
  return (
    <div className={`support-side support-${status.toLowerCase()}`}>
      <h3>
        {side === "LEFT" ? "Original schema" : "Converted schema"}{" "}
        <span
          className="support-chip"
          data-testid={`support-${side.toLowerCase()}-status`}
        >
          {status}
        </span>
      </h3>
      {issues.length === 0 ? (
        <p className="support-ok-line">
          Within the frozen Draft 2020-12 subset — no unsupported
          keyword, dialect, reference or resource limit found.
        </p>
      ) : (
        <ul className="support-issues">
          {issues.map((issue, index) => (
            <li key={`${issue.side}-${issue.schemaPointer}-${issue.keyword}-${index}`}>
              <code>{issue.schemaPointer === "" ? "(root)" : issue.schemaPointer}</code>{" "}
              <code>{issue.keyword}</code> — {issue.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SupportPanel({
  leftIssues,
  rightIssues,
  parseBlocked,
}: SupportPanelProps) {
  const allIssues = [...leftIssues, ...rightIssues];
  const blocked = allIssues.length > 0;
  return (
    <section className="support-panel" aria-label="Support range pre-check">
      <h2>Support range (Draft 2020-12 subset)</h2>
      {parseBlocked ? (
        <p className="support-blocked" data-testid="support-blocked">
          Fix the JSON parse error above before the support pre-check can
          run.
        </p>
      ) : null}
      {blocked ? (
        <div
          className="unsupported-banner"
          role="alert"
          data-testid="unsupported-banner"
        >
          <strong>UNSUPPORTED — the formal run is disabled.</strong>{" "}
          At least one side uses a keyword, dialect, reference or
          resource outside the frozen supported subset. Unsupported
          input is never downgraded to a warning and never reported as
          a completed comparison.
          <ul>
            {allIssues.map((issue, index) => (
              <li key={`banner-${issue.side}-${issue.schemaPointer}-${issue.keyword}-${index}`}>
                {issue.side} <code>{issue.schemaPointer === "" ? "(root)" : issue.schemaPointer}</code>{" "}
                <code>{issue.keyword}</code> — {issue.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="support-sides">
        <SideStatus side="LEFT" issues={leftIssues} />
        <SideStatus side="RIGHT" issues={rightIssues} />
      </div>
    </section>
  );
}
