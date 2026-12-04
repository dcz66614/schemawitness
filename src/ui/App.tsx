/**
 * P039 SchemaWitness — local Web UI (SPEC 1.0.0, T009; book §9).
 *
 * Layout (book §9.1): top bar (identity, Draft 2020-12, Local-only),
 * preset + run toolbar, two schema editors side by side, support-range
 * panel, result summary, witness panel, export area.
 *
 * Concurrency (plan §7.3, T008): exactly one Dedicated Worker for the
 * whole page, owned through `createSchemaWitnessWorker` / the
 * `SchemaWitnessWorkerClient`. The UI never creates a second worker
 * and never calls core differential logic directly — the comparison
 * runs in the worker; the main thread only pre-checks support
 * (`precheckPair`, cheap and synchronous) so the Run button can be
 * disabled with a reason before anything is sent to the worker.
 *
 * State rules (book §9.2):
 * 1. Unsupported / resource-limit input disables the formal Run
 *    button with the specific reason shown.
 * 2. NO_DIFFERENCE_FOUND keeps its limitation wording visible
 *    (see ResultSummary).
 * 3. DIFFERENCE_FOUND shows the minimized witness first
 *    (see WitnessPanel).
 * 4. RESOURCE_LIMIT shows evaluated count, budget and seed
 *    (see ResultSummary).
 * 5. Editing either schema (or seed / case count) after a run marks
 *    the old report STALE; it is never presented as the current
 *    input's result, and export is disabled until a fresh run.
 * 6. No persistence: nothing is written to browser storage, a
 *    server or telemetry (book §13.1). Schemas live in React state
 *    for this page lifetime only.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CompareReport,
  JsonValue,
  RunStatus,
  SupportIssue,
} from "../core/types.js";
import { scanJsonNumberLiterals } from "../core/json-numbers.js";
import {
  DEFAULT_CASE_COUNT,
  DEFAULT_SEED,
  exportJson,
  exportMarkdown,
  precheckPair,
} from "../core/index.js";
import {
  createSchemaWitnessWorker,
  type SchemaWitnessWorkerClient,
  type WorkerRunResult,
} from "../worker/protocol.js";
import { SchemaEditor } from "./SchemaEditor.js";
import { SupportPanel } from "./SupportPanel.js";
import { ResultSummary } from "./ResultSummary.js";
import { WitnessPanel } from "./WitnessPanel.js";
import {
  DEFAULT_PRESET_ID,
  getPreset,
  prettyJson,
  UI_PRESETS,
} from "./presets.js";
import "./styles.css";

/**
 * Parse one editor text. The value is JSON.parse output; `error` is
 * the parse failure, if any. `lexicalIssues` are the number literals
 * outside the precision domain (FIX-R1-03): the raw text is scanned
 * with the shared helper in src/core/json-numbers.ts AFTER a
 * successful parse, so malformed JSON still reports as a parse error.
 * A lexical issue is NOT a parse error — it is a support issue, and
 * the support pre-check below merges it in as UNSUPPORTED (book
 * §5.3), which disables Run with the pointer and offending literal.
 * The parsed value is still returned so the editors keep showing the
 * text the user typed; nothing runs on it while an issue is present.
 */
function parseJson(text: string): {
  value: JsonValue | null;
  error: string | null;
  lexicalIssues: Array<{
    schemaPointer: string;
    keyword: string;
    reason: string;
  }>;
} {
  try {
    const value = JSON.parse(text) as JsonValue;
    return {
      value,
      error: null,
      lexicalIssues: scanJsonNumberLiterals(text).map((hit) => ({
        schemaPointer: hit.pointer,
        keyword:
          hit.pointer === ""
            ? "$schema"
            : (hit.pointer.split("/").pop() ?? "$schema"),
        reason: hit.reason,
      })),
    };
  } catch (error) {
    return {
      value: null,
      error: error instanceof Error ? error.message : "Unknown parse error.",
      lexicalIssues: [],
    };
  }
}

function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function App() {
  const defaultPreset = getPreset(DEFAULT_PRESET_ID);
  const [presetId, setPresetId] = useState<string>(DEFAULT_PRESET_ID);
  const [leftText, setLeftText] = useState<string>(() =>
    prettyJson(defaultPreset.leftSchema),
  );
  const [rightText, setRightText] = useState<string>(() =>
    prettyJson(defaultPreset.rightSchema),
  );
  const [seedText, setSeedText] = useState<string>(String(DEFAULT_SEED));
  const [caseCountText, setCaseCountText] = useState<string>(
    String(DEFAULT_CASE_COUNT),
  );
  const [report, setReport] = useState<CompareReport | null>(null);
  const [stale, setStale] = useState<boolean>(false);
  const [running, setRunning] = useState<boolean>(false);
  const [progress, setProgress] = useState<{
    evaluated: number;
    total: number;
  } | null>(null);
  const [cancelled, setCancelled] = useState<boolean>(false);
  const [runError, setRunError] = useState<{
    status: RunStatus;
    message: string;
  } | null>(null);
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [selectedWitness, setSelectedWitness] = useState<number>(0);
  const [copyNote, setCopyNote] = useState<string>("");
  const workerRef = useRef<SchemaWitnessWorkerClient | null>(null);

  // --- Single Dedicated Worker for the page (T008 client) ---------------
  // NOTE (FIX-T011-05): the UI constructs its worker through the
  // protocol factory `createSchemaWitnessWorker()` with no injected
  // constructor, so the factory's single-worker guard actually runs
  // in production: it throws if a live worker already exists in this
  // page. This is safe because FIX-T011-04 split the factory — with
  // no constructor injected, the factory builds the worker with the
  // literal `new Worker(new URL("./schema-witness.worker.ts",
  // import.meta.url), { type: "module" })` pattern, which is the
  // exact shape Vite bundles into a real worker chunk
  // (dist/assets/schema-witness.worker-*.js, no dead .ts asset).
  // The injected-constructor path is a test seam only, and the
  // hand-rolled WorkerTransport adapter the UI used before is gone:
  // the factory returns the same T008 `SchemaWitnessWorkerClient`
  // (progress / cancel / timeout / stale-result suppression
  // unchanged). Exactly one worker is created for the page lifetime
  // and disposed on unmount; `dispose()` releases the factory guard.
  useEffect(() => {
    let client: SchemaWitnessWorkerClient;
    try {
      client = createSchemaWitnessWorker();
    } catch (error) {
      setWorkerError(
        error instanceof Error
          ? error.message
          : "The Dedicated Worker could not be created in this browser.",
      );
      return undefined;
    }
    workerRef.current = client;
    return () => {
      workerRef.current = null;
      client.dispose();
    };
  }, []);

  // --- Parse + support pre-check (main thread, synchronous, cheap) ------
  const leftParsed = useMemo(() => parseJson(leftText), [leftText]);
  const rightParsed = useMemo(() => parseJson(rightText), [rightText]);
  const support = useMemo(() => {
    // FIX-T011-02: `parseJson` maps BOTH a parse failure and the literal
    // JSON `null` to `value: null`. Only a parse failure means "not yet
    // parsed" — a successfully parsed `null` is invalid input, and
    // `precheckPair` already fails it closed (UNSUPPORTED: "Schema node
    // must be an object or a boolean."), which disables Run with a
    // reason. Short-circuiting on `value === null` hid that and left Run
    // enabled for a click that `runDiff` then silently dropped.
    if (leftParsed.error !== null || rightParsed.error !== null) {
      return { issues: [], status: "SUPPORTED" as const };
    }
    // FIX-R1-03: lexical precision issues are support issues, not
    // parse errors. They merge in first so the Run-disabled reason
    // names the offending literal; precheckPair still runs so its own
    // issues are also shown. A lexical issue forces UNSUPPORTED even
    // when precheckPair alone would say SUPPORTED.
    const lexicalIssues: SupportIssue[] = [
      ...leftParsed.lexicalIssues.map((issue) => ({
        ...issue,
        side: "LEFT" as const,
      })),
      ...rightParsed.lexicalIssues.map((issue) => ({
        ...issue,
        side: "RIGHT" as const,
      })),
    ];
    const prechecked = precheckPair(leftParsed.value, rightParsed.value);
    if (lexicalIssues.length > 0) {
      return {
        issues: [...lexicalIssues, ...prechecked.issues],
        status: "UNSUPPORTED" as const,
      };
    }
    return prechecked;
  }, [leftParsed, rightParsed]);
  const leftIssues = useMemo(
    () => support.issues.filter((issue) => issue.side === "LEFT"),
    [support.issues],
  );
  const rightIssues = useMemo(
    () => support.issues.filter((issue) => issue.side === "RIGHT"),
    [support.issues],
  );

  const seed = Number(seedText);
  const caseCount = Number(caseCountText);
  const seedValid = Number.isInteger(seed);
  const caseCountValid = Number.isInteger(caseCount) && caseCount >= 1;

  // --- Run gating (book §9.2 rule 1) ------------------------------------
  const runDisabledReason: string | null = (() => {
    if (workerError !== null) {
      return `Worker unavailable: ${workerError}`;
    }
    if (running) {
      return "A run is already in progress.";
    }
    if (leftParsed.error !== null) {
      return `Original schema is not valid JSON: ${leftParsed.error}`;
    }
    if (rightParsed.error !== null) {
      return `Converted schema is not valid JSON: ${rightParsed.error}`;
    }
    if (!seedValid) {
      return "Seed must be an integer.";
    }
    if (!caseCountValid) {
      return "Case count must be a positive integer.";
    }
    if (support.status !== "SUPPORTED") {
      const first = support.issues[0];
      return first !== undefined
        ? `${support.status}: ${first.side} ${first.schemaPointer} ${first.keyword} — ${first.reason}`
        : `${support.status}: the support pre-check failed.`;
    }
    return null;
  })();

  const markStale = (): void => {
    if (report !== null) {
      setStale(true);
    }
  };

  const onLeftChange = (value: string): void => {
    setLeftText(value);
    markStale();
  };
  const onRightChange = (value: string): void => {
    setRightText(value);
    markStale();
  };
  const onSeedChange = (value: string): void => {
    setSeedText(value);
    markStale();
  };
  const onCaseCountChange = (value: string): void => {
    setCaseCountText(value);
    markStale();
  };

  const loadPreset = (id: string): void => {
    const preset = getPreset(id);
    setPresetId(id);
    setLeftText(prettyJson(preset.leftSchema));
    setRightText(prettyJson(preset.rightSchema));
    setReport(null);
    setStale(false);
    setCancelled(false);
    setRunError(null);
    setSelectedWitness(0);
  };

  const runDiff = (): void => {
    const client = workerRef.current;
    if (client === null || runDisabledReason !== null) {
      return;
    }
    const leftSchema = leftParsed.value;
    const rightSchema = rightParsed.value;
    if (leftSchema === null || rightSchema === null) {
      return;
    }
    setRunning(true);
    setReport(null);
    setStale(false);
    setCancelled(false);
    setRunError(null);
    setSelectedWitness(0);
    setProgress({ evaluated: 0, total: caseCount });
    void client
      .run(
        {
          leftSchema,
          rightSchema,
          dialect: "2020-12",
          seed,
          caseCount,
        },
        { onProgress: (next) => setProgress(next) },
      )
      .then((outcome: WorkerRunResult) => {
        setRunning(false);
        setProgress(null);
        if (outcome.kind === "result") {
          setReport(outcome.report);
          setStale(false);
        } else if (outcome.kind === "cancelled") {
          setCancelled(true);
        } else {
          setRunError({ status: outcome.status, message: outcome.message });
        }
      });
  };

  const cancelRun = (): void => {
    const client = workerRef.current;
    if (client === null) {
      return;
    }
    void client.cancel();
  };

  const cliCommand = `node dist/cli/index.js compare --left examples/original.schema.json --right examples/converted.schema.json --seed ${seedText} --cases ${caseCountText} --out artifacts/schema-witness-report.json`;

  const copyCliCommand = (): void => {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard !== undefined
    ) {
      void navigator.clipboard
        .writeText(cliCommand)
        .then(() => setCopyNote("CLI command copied."))
        .catch(() => setCopyNote("Copy failed — select the command text manually."));
    } else {
      setCopyNote("Clipboard unavailable — select the command text manually.");
    }
  };

  const exportReady = report !== null && !stale && !running;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <h1>SchemaWitness</h1>
        <span className="top-bar-tag">Draft 2020-12</span>
        <span className="top-bar-tag local-only" data-testid="local-only-badge">
          Local-only · no network · no telemetry
        </span>
      </header>

      <p className="app-intro">
        Compare two JSON Schemas on the same deterministic probe
        instances. A found witness proves a difference for that
        instance; a run with no witness proves nothing about all
        instances.
      </p>

      {workerError !== null ? (
        <div className="worker-error" role="alert" data-testid="worker-error">
          <strong>Worker unavailable.</strong> {workerError} The
          comparison cannot run without the single Dedicated Worker.
        </div>
      ) : null}

      <section className="toolbar" aria-label="Run controls">
        <label>
          Preset{" "}
          <select
            value={presetId}
            onChange={(event) => loadPreset(event.target.value)}
            data-testid="preset-select"
          >
            {UI_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>
        <span className="preset-description" data-testid="preset-description">
          {getPreset(presetId).description}
        </span>
        <label>
          Seed{" "}
          <input
            type="number"
            value={seedText}
            onChange={(event) => onSeedChange(event.target.value)}
            data-testid="seed-input"
            aria-label="Random seed"
          />
        </label>
        <label>
          Cases{" "}
          <input
            type="number"
            min={1}
            value={caseCountText}
            onChange={(event) => onCaseCountChange(event.target.value)}
            data-testid="cases-input"
            aria-label="Probe case count"
          />
        </label>
        <button
          type="button"
          className="run-button"
          onClick={runDiff}
          disabled={runDisabledReason !== null}
          data-testid="run-button"
        >
          {running ? "Running…" : "Run diff"}
        </button>
        {running ? (
          <button
            type="button"
            className="cancel-button"
            onClick={cancelRun}
            data-testid="cancel-button"
          >
            Cancel
          </button>
        ) : null}
        {runDisabledReason !== null && !running ? (
          <p
            className="run-disabled-reason"
            role="status"
            data-testid="run-disabled-reason"
          >
            Run disabled: {runDisabledReason}
          </p>
        ) : null}
      </section>

      <div className="editors">
        <SchemaEditor
          side="LEFT"
          title="Original schema"
          value={leftText}
          onChange={onLeftChange}
          parseError={leftParsed.error}
          testId="left-schema"
        />
        <SchemaEditor
          side="RIGHT"
          title="Converted schema"
          value={rightText}
          onChange={onRightChange}
          parseError={rightParsed.error}
          testId="right-schema"
        />
      </div>

      <SupportPanel
        leftIssues={leftIssues}
        rightIssues={rightIssues}
        parseBlocked={leftParsed.error !== null || rightParsed.error !== null}
      />

      <ResultSummary
        report={report}
        running={running}
        progress={progress}
        stale={stale}
        cancelled={cancelled}
        runError={runError}
      />

      {report !== null &&
      report.status === "DIFFERENCE_FOUND" &&
      leftParsed.value !== null &&
      rightParsed.value !== null ? (
        <WitnessPanel
          report={report}
          leftSchema={leftParsed.value}
          rightSchema={rightParsed.value}
          selectedIndex={selectedWitness}
          onSelect={setSelectedWitness}
        />
      ) : null}

      <section className="export-area" aria-label="Export">
        <h2>Export</h2>
        <div className="export-buttons">
          <button
            type="button"
            onClick={() => {
              if (report !== null) {
                downloadFile(
                  "schema-witness-report.json",
                  exportJson(report),
                  "application/json",
                );
              }
            }}
            disabled={!exportReady}
            data-testid="export-json"
          >
            Export JSON
          </button>
          <button
            type="button"
            onClick={() => {
              if (report !== null) {
                downloadFile(
                  "schema-witness-report.md",
                  exportMarkdown(report),
                  "text/markdown",
                );
              }
            }}
            disabled={!exportReady}
            data-testid="export-markdown"
          >
            Export Markdown
          </button>
          <button
            type="button"
            onClick={copyCliCommand}
            data-testid="copy-cli-command"
          >
            Copy CLI command
          </button>
        </div>
        {!exportReady && report !== null && stale ? (
          <p className="export-note" data-testid="export-stale-note">
            Export is disabled while the report is STALE — run again for
            the current input first.
          </p>
        ) : null}
        {report === null ? (
          <p className="export-note">
            Export unlocks after a run produces a report for the current
            input.
          </p>
        ) : null}
        <p className="cli-command">
          <code data-testid="cli-command">{cliCommand}</code>
        </p>
        {copyNote !== "" ? (
          <p className="copy-note" role="status" data-testid="copy-note">
            {copyNote}
          </p>
        ) : null}
      </section>

      <footer className="app-footer">
        SchemaWitness 1.0.0 · SPEC 1.0.0 · All data stays in this page:
        no upload, no remote $ref, no telemetry, no default persistence.
      </footer>
    </div>
  );
}
