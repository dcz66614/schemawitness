/**
 * P039 SchemaWitness — witness panel (SPEC 1.0.0, T009).
 *
 * Book §9.2 rule 3: on DIFFERENCE_FOUND the minimized witness is
 * shown first — not just a red error banner. The panel lists
 * witnesses grouped by direction (LEFT_ONLY / RIGHT_ONLY, always in
 * words plus an arrow, never colour alone — book §9.3), and for the
 * selected witness shows, in order: the minimized instance, the
 * original instance, shrink status, both sides' validity, the
 * failing-side Ajv errors, and the related-schema-change hints from
 * the shared core (`explainWitness` / `formatHint`, T007).
 *
 * The hints need a CompiledPair, which the worker owns — the UI
 * builds a second pair on the main thread with the shared core's
 * `compilePair` purely for explanation. If that compile fails (it
 * cannot for a completed run, but fail-closed beats crashing), the
 * panel falls back to the raw `diffSchemas` change list. No core
 * logic is re-implemented here.
 */
import { useMemo, useState } from "react";
import type {
  CompareReport,
  JsonValue,
  Witness,
  WitnessDirection,
} from "../core/types.js";
import {
  compilePair,
  diffSchemas,
  explainWitness,
  formatHint,
  SCHEMA_DIFF_QUALIFIER,
} from "../core/index.js";

export type WitnessPanelProps = {
  report: CompareReport;
  leftSchema: JsonValue;
  rightSchema: JsonValue;
  selectedIndex: number;
  onSelect: (index: number) => void;
};

const DIRECTION_LABELS: Record<WitnessDirection, string> = {
  LEFT_ONLY: "LEFT_ONLY — accepted by the original only →",
  RIGHT_ONLY: "RIGHT_ONLY — accepted by the converted only ←",
};

function JsonView({ value, testId }: { value: JsonValue; testId: string }) {
  const [mode, setMode] = useState<"text" | "tree">("text");
  return (
    <div className="json-view">
      <div className="json-view-toggle" role="group" aria-label="JSON view mode">
        <button
          type="button"
          aria-pressed={mode === "text"}
          onClick={() => setMode("text")}
          data-testid={`${testId}-mode-text`}
        >
          Text
        </button>
        <button
          type="button"
          aria-pressed={mode === "tree"}
          onClick={() => setMode("tree")}
          data-testid={`${testId}-mode-tree`}
        >
          Tree
        </button>
      </div>
      {mode === "text" ? (
        <pre data-testid={testId}>{JSON.stringify(value, null, 2)}</pre>
      ) : (
        <div className="json-tree" data-testid={`${testId}-tree`}>
          <JsonTreeNode value={value} />
        </div>
      )}
    </div>
  );
}

function JsonTreeNode({ value }: { value: JsonValue }) {
  if (value === null) {
    return <span className="json-null">null</span>;
  }
  if (typeof value === "boolean") {
    return <span className="json-bool">{String(value)}</span>;
  }
  if (typeof value === "number") {
    return <span className="json-number">{String(value)}</span>;
  }
  if (typeof value === "string") {
    return <span className="json-string">“{value}”</span>;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span>[]</span>;
    }
    return (
      <details open>
        <summary>[{value.length} items]</summary>
        <ul>
          {value.map((item, index) => (
            <li key={index}>
              <span className="json-key">{index}: </span>
              <JsonTreeNode value={item} />
            </li>
          ))}
        </ul>
      </details>
    );
  }
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return <span>{"{}"}</span>;
  }
  return (
    <details open>
      <summary>{"{…}"}</summary>
      <ul>
        {entries.map(([key, child]) => (
          <li key={key}>
            <span className="json-key">{key}: </span>
            <JsonTreeNode value={child} />
          </li>
        ))}
      </ul>
    </details>
  );
}

function copyText(text: string): void {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard !== undefined &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    void navigator.clipboard.writeText(text).catch(() => {
      // Clipboard unavailable (e.g. insecure context): the <pre>
      // text remains selectable, so the witness is still copyable.
    });
  }
}

export function WitnessPanel({
  report,
  leftSchema,
  rightSchema,
  selectedIndex,
  onSelect,
}: WitnessPanelProps) {
  const witnesses = report.witnesses;
  const selected: Witness | undefined = witnesses[selectedIndex];

  // Explanation hints for the selected witness (T007 core API).
  const hintsText = useMemo(() => {
    if (selected === undefined) {
      return null;
    }
    try {
      const pair = compilePair(leftSchema, rightSchema);
      const hints = explainWitness(pair, selected);
      if (hints.length === 0) {
        return "No failing-side errors recorded for this witness.";
      }
      return hints.map((hint) => formatHint(hint)).join("\n\n");
    } catch {
      return null;
    }
  }, [leftSchema, rightSchema, selected]);

  // Fallback when the explanation compile is unavailable: the raw
  // structural change list (T007 diffSchemas), still qualified as
  // clues, not a causal proof.
  const fallbackChanges = useMemo(() => {
    if (hintsText !== null || selected === undefined) {
      return null;
    }
    return diffSchemas(leftSchema, rightSchema);
  }, [hintsText, leftSchema, rightSchema, selected]);

  if (witnesses.length === 0) {
    return null;
  }

  const leftOnly = witnesses
    .map((witness, index) => ({ witness, index }))
    .filter(({ witness }) => witness.direction === "LEFT_ONLY");
  const rightOnly = witnesses
    .map((witness, index) => ({ witness, index }))
    .filter(({ witness }) => witness.direction === "RIGHT_ONLY");

  const renderGroup = (
    direction: WitnessDirection,
    entries: Array<{ witness: Witness; index: number }>,
  ) => {
    if (entries.length === 0) {
      return null;
    }
    return (
      <div className="witness-group" key={direction}>
        <h3 data-testid={`witness-group-${direction}`}>
          {DIRECTION_LABELS[direction]} ({entries.length})
        </h3>
        <ol className="witness-list">
          {entries.map(({ witness, index }) => (
            <li key={index}>
              <button
                type="button"
                className={
                  index === selectedIndex
                    ? "witness-item selected"
                    : "witness-item"
                }
                onClick={() => onSelect(index)}
                aria-pressed={index === selectedIndex}
                data-testid={`witness-item-${index}`}
              >
                #{index + 1} —{" "}
                <code>{JSON.stringify(witness.minimizedInstance)}</code>
              </button>
            </li>
          ))}
        </ol>
      </div>
    );
  };

  return (
    <section className="witness-panel" aria-label="Difference witnesses">
      <h2>
        Witnesses ({witnesses.length} of {report.mismatchCount} differences
        shown)
      </h2>
      {renderGroup("LEFT_ONLY", leftOnly)}
      {renderGroup("RIGHT_ONLY", rightOnly)}

      {selected !== undefined ? (
        <article
          className="witness-detail"
          data-testid="witness-detail"
          data-direction={selected.direction}
        >
          <h3>
            Witness #{selectedIndex + 1} — {selected.direction} (
            {selected.direction === "LEFT_ONLY"
              ? "original accepts, converted rejects"
              : "converted accepts, original rejects"}
            )
          </h3>
          <p className="witness-validity" data-testid="witness-validity">
            Original (left):{" "}
            <strong>{selected.leftValid ? "VALID" : "INVALID"}</strong> ·{" "}
            Converted (right):{" "}
            <strong>{selected.rightValid ? "VALID" : "INVALID"}</strong>
          </p>
          <p className="witness-shrink" data-testid="witness-shrink">
            Shrink: {selected.shrinkStatus} ·{" "}
            {selected.minimality === "1_MINIMAL_IN_SUPPORTED_OPERATORS"
              ? "1-minimal within the supported shrink operators"
              : "not minimized"}{" "}
            · {selected.shrinkEvaluations} shrink evaluations
          </p>

          <div className="witness-instance minimized">
            <h4>
              Minimized witness{" "}
              <button
                type="button"
                onClick={() =>
                  copyText(JSON.stringify(selected.minimizedInstance, null, 2))
                }
                data-testid="witness-copy-minimized"
              >
                Copy
              </button>
            </h4>
            <JsonView
              value={selected.minimizedInstance}
              testId="witness-minimized"
            />
          </div>

          <div className="witness-instance original">
            <h4>
              Original instance{" "}
              <button
                type="button"
                onClick={() =>
                  copyText(JSON.stringify(selected.originalInstance, null, 2))
                }
                data-testid="witness-copy-original"
              >
                Copy
              </button>
            </h4>
            <JsonView
              value={selected.originalInstance}
              testId="witness-original"
            />
          </div>

          <div className="witness-evidence">
            <h4>Failing-side errors</h4>
            {selected.failingSideErrors.length === 0 ? (
              <p>No Ajv errors were recorded for this witness.</p>
            ) : (
              <table className="errors-table">
                <thead>
                  <tr>
                    <th>instancePath</th>
                    <th>schemaPath</th>
                    <th>keyword</th>
                    <th>message</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.failingSideErrors.map((error, index) => (
                    <tr key={index} data-testid={`witness-error-${index}`}>
                      <td>
                        <code>
                          {error.instancePath === ""
                            ? "(root)"
                            : error.instancePath}
                        </code>
                      </td>
                      <td>
                        <code>{error.schemaPath}</code>
                      </td>
                      <td>
                        <code>{error.keyword}</code>
                      </td>
                      <td>{error.message ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="witness-hints">
            <h4>Related schema changes</h4>
            {hintsText !== null ? (
              <pre data-testid="witness-hints">{hintsText}</pre>
            ) : fallbackChanges !== null ? (
              <div data-testid="witness-hints-fallback">
                <p>
                  Explanation hints unavailable for this witness; the
                  structural changes below are shown instead.{" "}
                  {SCHEMA_DIFF_QUALIFIER}
                </p>
                {fallbackChanges.length === 0 ? (
                  <p>No structural change found at schema-valued positions.</p>
                ) : (
                  <ul>
                    {fallbackChanges.map((change, index) => (
                      <li key={index}>
                        [{change.side}] {change.change} {change.pointer}
                        {change.keyword !== undefined
                          ? ` (keyword "${change.keyword}")`
                          : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        </article>
      ) : null}
    </section>
  );
}
