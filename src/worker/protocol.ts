/**
 * P039 SchemaWitness — worker protocol (SPEC 1.0.0, T008).
 *
 * Authority: PROJECT_BOOK.md §5.3 (worker timeout / budget exhaustion
 * returns RESOURCE_LIMIT), §7.3 (one implementation shared by Worker
 * and CLI), §10.2 (one Dedicated Worker; UI calls core through the
 * worker, CLI calls the same core directly); IMPLEMENTATION_PLAN.md
 * §7.3 (frozen WorkerRequest / WorkerResponse shapes), §4 P039-T008
 * card; docs/CONTRACTS.md §9.
 *
 * This module owns everything about the worker protocol except the
 * Dedicated Worker entry point itself (src/worker/schema-witness.worker.ts,
 * which is thin wiring over `createWorkerMessageHandler` below):
 *
 *   - the frozen message types, re-exported from src/core/types.ts —
 *     never redefined here;
 *   - `executeWorkerRun`: the worker-side job. It calls the shared core
 *     only (compilePair -> generateProbes -> runDifferential, then
 *     minimizeWitness per witness). It contains no differential,
 *     shrinking or explanation logic of its own: the worker and the CLI
 *     run the same implementation (book §7.3).
 *   - `SchemaWitnessWorkerClient`: the main-thread side. It owns the
 *     single Dedicated Worker, the per-run request id, the client-side
 *     timeout watchdog, cancel, and stale-result suppression.
 *   - `createSchemaWitnessWorker`: the only factory for a real worker.
 *     It enforces the single-worker invariant: a second live worker in
 *     the same page throws until the first is disposed.
 *
 * How a run proceeds (chunked, so progress and cancel are real):
 * the probe list is evaluated in chunks (default 100 probes). After
 * every chunk the runner emits PROGRESS and yields to the event loop
 * (setTimeout 0), so a CANCEL posted from the main thread is processed
 * before the next chunk starts. A synchronous run of the whole corpus
 * would block the worker's event loop and cancel could never land —
 * chunking is what makes "cancel must actually stop the run" true.
 *
 * Cancel (plan §7.3 has no CANCELLED message type, so the mapping is
 * documented here): the worker answers a cancelled run with an ERROR
 * whose status is RESOURCE_LIMIT and whose message is exactly
 * WORKER_CANCEL_MESSAGE. The client recognises that exact message and
 * resolves the run as { kind: "cancelled" } — never as a report, and
 * never as a timeout. A run that already posted its RESULT before the
 * CANCEL is processed ends as a completed run ("already-finished" for
 * the cancel waiter); no spurious ERROR is posted for a finished run.
 *
 * Timeout (book §5.3): two layers. The worker checks a deadline
 * between chunks (and before each witness shrink); on expiry the run
 * stops and the worker posts ERROR / RESOURCE_LIMIT. The client runs
 * its own watchdog with the same default: if no terminal message
 * arrives in time it resolves the run as a RESOURCE_LIMIT error, sends
 * CANCEL so the worker stops burning CPU, and drops any late message
 * for that id as stale. Either layer alone is enough; both are kept so
 * a hung worker and a slow-but-alive worker are both handled.
 *
 * Stale-result suppression (plan §7.3): every message carries the
 * request id of the run it belongs to. The client applies a message
 * only when its id equals the id of the currently active run; anything
 * else is counted in `droppedStaleCount` and ignored. Starting a new
 * run supersedes the old one (CANCEL is sent for it, its promise
 * resolves as cancelled), and a late RESULT from the superseded run
 * can therefore never overwrite the newer run's state. The worker
 * applies the same rule in reverse: a superseded run's progress is
 * not posted once a newer run is active.
 *
 * Honesty rule (book §3.3, plan §0 rule 2): NO_DIFFERENCE_FOUND means
 * only "no witness was found in the finite probe corpus". Nothing in
 * this file words it as a claim about all instances, and no wording
 * here claims anything about all instances.
 *
 * No network, no telemetry; synthetic data only. This module never
 * fetches anything and never leaves the page / process.
 */

import {
  REPORT_LIMITATIONS,
  REPORT_SCHEMA_ID,
  TOOL_VERSION,
  compilePair,
  generateProbes,
  isRunStatus,
  minimizeWitness,
  reportFromCompileError,
  reportFromInternalError,
  runDifferential,
  SchemaCompileError,
  type CompareInput,
  type CompareReport,
  type CompiledPair,
  type JsonValue,
  type RunStatus,
  type WorkerRequest,
  type WorkerResponse,
} from "../core/index.js";

// Re-export the frozen protocol types so worker and UI import them from
// the protocol module, not from a second definition.
export type { WorkerRequest, WorkerResponse };

// ---------------------------------------------------------------------------
// Tunables (T008-chosen, not frozen by the book — the book freezes only
// that a worker timeout returns RESOURCE_LIMIT, not the number)
// ---------------------------------------------------------------------------

/**
 * Default wall-clock budget for one worker run (differential + shrink).
 * The benchmark target for 2,000 probes is <= 10 s on the T001 VM, so
 * 30 s leaves ample headroom for a slow machine while still bounding a
 * hung run. Both the worker-side deadline and the client-side watchdog
 * default to this value.
 */
export const DEFAULT_WORKER_TIMEOUT_MS = 30_000 as const;

/** Probes evaluated per chunk between PROGRESS emissions / yields. */
export const DEFAULT_WORKER_CHUNK_SIZE = 100 as const;

/**
 * Global wall-clock budget for the shrink phase of one run, across all
 * witnesses. Each witness additionally keeps its own T006 budget
 * (1,000 evaluations / 2 s). When the global budget is hit, the
 * remaining witnesses are left exactly as runDifferential produced
 * them (shrinkStatus UNCHANGED, minimality NOT_MINIMIZED) — an honest
 * unshrunk witness, never a fake MINIMIZED.
 */
export const DEFAULT_WORKER_SHRINK_BUDGET_MS = 10_000 as const;

/**
 * Exact message of the ERROR the worker posts for a cancelled run.
 * The client recognises a cancel acknowledgement by this exact string
 * (see the module header: the frozen protocol has no CANCELLED type).
 */
export const WORKER_CANCEL_MESSAGE =
  "Run cancelled by user before completion." as const;

/** Message of the ERROR the worker posts for a timed-out run. */
export function workerTimeoutMessage(timeoutMs: number): string {
  return `Worker run timed out after ${timeoutMs} ms.`;
}

// ---------------------------------------------------------------------------
// Message guards — malformed messages are ignored, never crash the run
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `value` is a well-formed WorkerRequest (frozen shape). */
export function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value["id"] !== "string" || value["id"] === "") {
    return false;
  }
  if (value["type"] === "CANCEL") {
    return true;
  }
  if (value["type"] === "RUN") {
    return isRecord(value["input"]);
  }
  return false;
}

/** True when `value` is a well-formed WorkerResponse (frozen shape). */
export function isWorkerResponse(value: unknown): value is WorkerResponse {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value["id"] !== "string" || value["id"] === "") {
    return false;
  }
  switch (value["type"]) {
    case "PROGRESS":
      return (
        Number.isInteger(value["evaluated"]) &&
        Number.isInteger(value["total"]) &&
        (value["evaluated"] as number) >= 0 &&
        (value["total"] as number) >= 0 &&
        (value["evaluated"] as number) <= (value["total"] as number)
      );
    case "RESULT":
      return (
        isRecord(value["report"]) &&
        value["report"]["schema"] === REPORT_SCHEMA_ID
      );
    case "ERROR":
      return (
        isRunStatus(value["status"]) && typeof value["message"] === "string"
      );
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Worker-side job: executeWorkerRun
// ---------------------------------------------------------------------------

/** Hooks for executeWorkerRun. All optional; defaults are production. */
export type WorkerRunHooks = {
  /** Called with { evaluated, total } before the first chunk and after each chunk. */
  onProgress?: (progress: { evaluated: number; total: number }) => void;
  /** Polled between chunks (and before each witness shrink). True stops the run. */
  shouldCancel?: () => boolean;
  /** Wall-clock budget for the whole run (default DEFAULT_WORKER_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Probes per chunk (default DEFAULT_WORKER_CHUNK_SIZE). */
  chunkSize?: number;
  /**
   * Milliseconds to wait between chunks (default 0). This is the yield
   * that lets a CANCEL message be processed; tests use a larger value
   * to hold a run open deterministically so cancel can land mid-run.
   * It is not a throttle: the value is the setTimeout delay, and the
   * run's real cost is dominated by probe evaluation, not by the yield.
   */
  chunkDelayMs?: number;
  /** Global wall-clock budget for the shrink phase (default DEFAULT_WORKER_SHRINK_BUDGET_MS). */
  shrinkBudgetMs?: number;
};

/** Terminal outcome of one worker-side run. Only "completed" carries a report. */
export type WorkerRunOutcome =
  | { outcome: "completed"; report: CompareReport }
  | { outcome: "cancelled"; evaluated: number; total: number }
  | { outcome: "timeout"; evaluated: number; total: number };

/**
 * Build the RESOURCE_LIMIT report for a RangeError from generateProbes
 * (out-of-range case count / non-finite seed). This mirrors the exact
 * report compareSchemas builds for the same failure (same status, same
 * "$resource" issue shape), because the runner needs the compiled pair
 * for chunking and therefore cannot delegate to compareSchemas here.
 */
function resourceLimitReport(
  seed: number,
  requestedCases: number,
  detail: string,
): CompareReport {
  return {
    schema: REPORT_SCHEMA_ID,
    toolVersion: TOOL_VERSION,
    status: "RESOURCE_LIMIT",
    seed,
    requestedCases,
    evaluatedCases: 0,
    leftValidCount: 0,
    rightValidCount: 0,
    mismatchCount: 0,
    supportIssues: [
      {
        side: "LEFT",
        schemaPointer: "",
        keyword: "$resource",
        reason: `RESOURCE_LIMIT: CASE_COUNT — ${detail}`,
      },
    ],
    witnesses: [],
    limitations: [...REPORT_LIMITATIONS],
  };
}

/**
 * Run one comparison inside the worker, chunked, with progress,
 * cancel and a global timeout — using the shared core only.
 *
 * Pipeline (book §7.3, one implementation shared with the CLI):
 *   compilePair -> generateProbes -> runDifferential per chunk ->
 *   minimizeWitness per witness.
 *
 * Chunking does not change the result: probes are evaluated in the
 * same order, an over-limit probe stops the run at the same probe with
 * the same honest evaluatedCases, and counts are summed across chunks.
 * The only observable differences from a single runDifferential call
 * are the PROGRESS emissions and the points at which cancel/timeout
 * can stop the run (between chunks).
 */
export async function executeWorkerRun(
  input: CompareInput,
  hooks: WorkerRunHooks = {},
): Promise<WorkerRunOutcome> {
  const seed = input.seed;
  const caseCount = input.caseCount;
  const timeoutMs = hooks.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
  const chunkSize = Math.max(
    1,
    Math.floor(hooks.chunkSize ?? DEFAULT_WORKER_CHUNK_SIZE),
  );
  const chunkDelayMs = Math.max(0, hooks.chunkDelayMs ?? 0);
  const shrinkBudgetMs = hooks.shrinkBudgetMs ?? DEFAULT_WORKER_SHRINK_BUDGET_MS;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const cancelled = (): boolean => hooks.shouldCancel?.() === true;
  const timedOut = (): boolean => Date.now() >= deadline;
  const onProgress = hooks.onProgress;

  // --- Compile (fail-closed: UNSUPPORTED / INVALID_SCHEMA / RESOURCE_LIMIT
  // --- surface as reports, never as a comparison result).
  let pair: CompiledPair;
  try {
    pair = compilePair(input.leftSchema, input.rightSchema);
  } catch (error) {
    if (error instanceof SchemaCompileError) {
      return {
        outcome: "completed",
        report: reportFromCompileError(error, {
          seed,
          requestedCases: caseCount,
        }),
      };
    }
    return {
      outcome: "completed",
      report: reportFromInternalError({ seed, requestedCases: caseCount }),
    };
  }

  // --- Generate the deterministic probe corpus.
  let probes: JsonValue[];
  try {
    probes = generateProbes(pair, seed, caseCount);
  } catch (error) {
    if (error instanceof RangeError) {
      return {
        outcome: "completed",
        report: resourceLimitReport(seed, caseCount, error.message),
      };
    }
    return {
      outcome: "completed",
      report: reportFromInternalError({ seed, requestedCases: caseCount }),
    };
  }
  const total = probes.length;

  // Merged report: seeded from an empty runDifferential so the shape,
  // status default and mandatory limitations are the core's own.
  const merged = runDifferential(pair, [], { seed, requestedCases: caseCount });
  onProgress?.({ evaluated: 0, total });

  // --- Evaluate in chunks. After each chunk: emit progress, then yield
  // --- to the event loop so a CANCEL can be processed before the next
  // --- chunk. Cancel/timeout are checked before and after every yield.
  for (let offset = 0; offset < probes.length; offset += chunkSize) {
    if (cancelled()) {
      return { outcome: "cancelled", evaluated: merged.evaluatedCases, total };
    }
    if (timedOut()) {
      return { outcome: "timeout", evaluated: merged.evaluatedCases, total };
    }
    const chunk = probes.slice(offset, offset + chunkSize);
    const chunkReport = runDifferential(pair, chunk, {
      seed,
      requestedCases: caseCount,
    });
    merged.evaluatedCases += chunkReport.evaluatedCases;
    merged.leftValidCount += chunkReport.leftValidCount;
    merged.rightValidCount += chunkReport.rightValidCount;
    merged.mismatchCount += chunkReport.mismatchCount;
    merged.witnesses.push(...chunkReport.witnesses);
    merged.supportIssues.push(...chunkReport.supportIssues);
    if (
      chunkReport.status === "RESOURCE_LIMIT" ||
      chunkReport.status === "INTERNAL_ERROR"
    ) {
      // A limit / internal failure inside a chunk ends the run with
      // that status and honest counts; it is a completed report, not a
      // worker timeout or cancel.
      merged.status = chunkReport.status;
      onProgress?.({ evaluated: merged.evaluatedCases, total });
      return { outcome: "completed", report: merged };
    }
    merged.status =
      merged.mismatchCount > 0 ? "DIFFERENCE_FOUND" : "NO_DIFFERENCE_FOUND";
    onProgress?.({ evaluated: merged.evaluatedCases, total });
    await new Promise<void>((resolve) => setTimeout(resolve, chunkDelayMs));
    if (cancelled()) {
      return { outcome: "cancelled", evaluated: merged.evaluatedCases, total };
    }
    if (timedOut()) {
      return { outcome: "timeout", evaluated: merged.evaluatedCases, total };
    }
  }

  // --- Shrink every witness with the shared T006 shrinker (same code
  // --- the CLI uses). A global shrink deadline bounds the phase; when
  // --- it is hit, the remaining witnesses stay unshrunk (honest
  // --- UNCHANGED / NOT_MINIMIZED), and the run still completes with
  // --- its differential result.
  const shrinkDeadline = Math.min(Date.now() + shrinkBudgetMs, deadline);
  for (let index = 0; index < merged.witnesses.length; index += 1) {
    if (cancelled()) {
      return { outcome: "cancelled", evaluated: merged.evaluatedCases, total };
    }
    if (Date.now() >= shrinkDeadline) {
      break;
    }
    merged.witnesses[index] = minimizeWitness(pair, merged.witnesses[index]);
  }
  merged.status =
    merged.mismatchCount > 0 ? "DIFFERENCE_FOUND" : "NO_DIFFERENCE_FOUND";
  return { outcome: "completed", report: merged };
}

// ---------------------------------------------------------------------------
// Worker message handler (shared by the real worker entry point and by
// the protocol-level tests, so the tested code is the shipped code)
// ---------------------------------------------------------------------------

/**
 * Build the onmessage handler for a Dedicated Worker. `post` delivers
 * responses to the main thread. The handler owns the active-run token:
 * a RUN supersedes any in-flight run (its token is marked cancelled),
 * and a CANCEL marks the active run's token cancelled. The run loop in
 * executeWorkerRun polls that token between chunks, so cancel actually
 * stops the run instead of merely racing its RESULT.
 *
 * `hooks` are the production defaults plus test-only overrides
 * (chunkDelayMs); onProgress / shouldCancel are owned by the token and
 * must not be passed in here.
 */
export function createWorkerMessageHandler(
  post: (response: WorkerResponse) => void,
  hooks: Omit<WorkerRunHooks, "onProgress" | "shouldCancel"> = {},
): (request: unknown) => void {
  let activeRun: { id: string; cancelled: boolean } | null = null;
  const timeoutMs = hooks.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;

  return (request: unknown): void => {
    if (!isWorkerRequest(request)) {
      return; // Malformed message: ignore, never crash the worker.
    }
    if (request.type === "CANCEL") {
      // Cancel only the run this CANCEL names, and only while it is
      // still active. A CANCEL for a finished run is a no-op: no
      // spurious ERROR is posted for a run that already reported.
      if (activeRun !== null && activeRun.id === request.id) {
        activeRun.cancelled = true;
      }
      return;
    }

    // RUN: supersede any in-flight run. The old run's loop will see
    // its token at the next chunk boundary, abort, and post its cancel
    // ERROR with the OLD id — the client drops it as stale by id.
    if (activeRun !== null) {
      activeRun.cancelled = true;
    }
    const token = { id: request.id, cancelled: false };
    activeRun = token;
    const input = request.input;
    void executeWorkerRun(input, {
      ...hooks,
      timeoutMs,
      shouldCancel: () => token.cancelled,
      onProgress: (progress) => {
        // A superseded run's progress is not posted: only the active
        // run may speak for the current input.
        if (activeRun === token) {
          post({ id: token.id, type: "PROGRESS", ...progress });
        }
      },
    })
      .then((outcome) => {
        if (activeRun === token) {
          activeRun = null;
        }
        if (outcome.outcome === "completed") {
          post({ id: token.id, type: "RESULT", report: outcome.report });
        } else if (outcome.outcome === "cancelled") {
          post({
            id: token.id,
            type: "ERROR",
            status: "RESOURCE_LIMIT",
            message: WORKER_CANCEL_MESSAGE,
          });
        } else {
          post({
            id: token.id,
            type: "ERROR",
            status: "RESOURCE_LIMIT",
            message: workerTimeoutMessage(timeoutMs),
          });
        }
      })
      .catch(() => {
        if (activeRun === token) {
          activeRun = null;
        }
        post({
          id: token.id,
          type: "ERROR",
          status: "INTERNAL_ERROR",
          message: "Worker run failed with an unexpected internal error.",
        });
      });
  };
}

// ---------------------------------------------------------------------------
// Main-thread client
// ---------------------------------------------------------------------------

/** Minimal transport a Dedicated Worker (or a test fake) must provide. */
export type WorkerTransport = {
  postMessage: (message: WorkerRequest) => void;
  addEventListener: (
    type: "message",
    listener: (event: { data: unknown }) => void,
  ) => void;
  removeEventListener?: (
    type: "message",
    listener: (event: { data: unknown }) => void,
  ) => void;
  terminate: () => void;
};

/** Terminal outcome of one client-side run. Only "result" carries a report. */
export type WorkerRunResult =
  | { kind: "result"; report: CompareReport }
  | { kind: "cancelled" }
  | { kind: "error"; status: RunStatus; message: string };

export type SchemaWitnessWorkerClientOptions = {
  /** Client-side watchdog budget (default DEFAULT_WORKER_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Request-id generator (default: crypto.randomUUID with a fallback). */
  createId?: () => string;
};

function defaultCreateId(): string {
  const cryptoObject = (
    globalThis as unknown as { crypto?: { randomUUID?: () => string } }
  ).crypto;
  if (typeof cryptoObject?.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  return `run-${Date.now().toString(36)}-${Math.floor(
    Math.random() * 0xffffffff,
  ).toString(36)}`;
}

type PendingRun = {
  id: string;
  resolve: (result: WorkerRunResult) => void;
  onProgress?: (progress: { evaluated: number; total: number }) => void;
  timer: ReturnType<typeof setTimeout>;
  cancelWaiters: Array<(outcome: "cancelled" | "already-finished") => void>;
  cancelRequested: boolean;
};

/**
 * Main-thread client for the single Dedicated Worker.
 *
 * - Exactly one worker per client; the factory below enforces one live
 *   worker per page.
 * - `run()` starts a run and resolves with its terminal outcome. A
 *   second `run()` while one is in flight supersedes it: the old run
 *   is cancelled (its promise resolves { kind: "cancelled" }) and any
 *   late message from it is dropped as stale by id.
 * - `cancel()` sends CANCEL and resolves "cancelled" when the worker
 *   acknowledges, or "already-finished" when the run already reached a
 *   terminal state first.
 * - A run that gets no terminal message within `timeoutMs` resolves as
 *   { kind: "error", status: "RESOURCE_LIMIT" } and a CANCEL is sent
 *   so the worker stops; late messages for that id are dropped stale.
 * - `droppedStaleCount` counts every message ignored because its id
 *   did not match the active run (or because no run was active).
 */
export class SchemaWitnessWorkerClient {
  private readonly transport: WorkerTransport;
  private readonly timeoutMs: number;
  private readonly createId: () => string;
  private readonly onDispose: (() => void) | undefined;
  private readonly onMessageBound = (event: { data: unknown }): void => {
    this.handleMessage(event.data);
  };

  private current: PendingRun | null = null;
  private disposed = false;

  /** Messages ignored as stale (wrong id, or no run active). */
  public droppedStaleCount = 0;

  constructor(
    transport: WorkerTransport,
    options: SchemaWitnessWorkerClientOptions = {},
    onDispose?: () => void,
  ) {
    this.transport = transport;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
    this.createId = options.createId ?? defaultCreateId;
    this.onDispose = onDispose;
    transport.addEventListener("message", this.onMessageBound);
  }

  /** "idle" | "running" | "disposed". */
  public get state(): "idle" | "running" | "disposed" {
    if (this.disposed) {
      return "disposed";
    }
    return this.current === null ? "idle" : "running";
  }

  /** Id of the currently active run, or null when idle. */
  public get currentRequestId(): string | null {
    return this.current === null ? null : this.current.id;
  }

  /**
   * Start a comparison run. Supersedes any in-flight run (see the
   * class header). The promise resolves with the terminal outcome; it
   * rejects only if the transport itself fails to accept the RUN
   * message.
   */
  public run(
    input: CompareInput,
    callbacks: {
      onProgress?: (progress: { evaluated: number; total: number }) => void;
    } = {},
  ): Promise<WorkerRunResult> {
    if (this.disposed) {
      throw new Error(
        "SchemaWitnessWorkerClient: client is disposed; create a new worker first.",
      );
    }
    if (this.current !== null) {
      this.supersedeCurrent();
    }
    const id = this.createId();
    return new Promise<WorkerRunResult>((resolve, reject) => {
      const timer = setTimeout(() => this.handleTimeout(id), this.timeoutMs);
      this.current = {
        id,
        resolve,
        onProgress: callbacks.onProgress,
        timer,
        cancelWaiters: [],
        cancelRequested: false,
      };
      try {
        this.transport.postMessage({ id, type: "RUN", input });
      } catch (error) {
        clearTimeout(timer);
        this.current = null;
        reject(
          error instanceof Error
            ? error
            : new Error("SchemaWitnessWorkerClient: failed to post RUN."),
        );
      }
    });
  }

  /**
   * Cancel the active run. Resolves "cancelled" when the worker
   * acknowledges the cancel, "already-finished" when the run already
   * ended (or when no run is active). Never rejects.
   */
  public cancel(): Promise<"cancelled" | "already-finished"> {
    const current = this.current;
    if (current === null || this.disposed) {
      return Promise.resolve("already-finished");
    }
    const waiter = new Promise<"cancelled" | "already-finished">(
      (resolve) => {
        current.cancelWaiters.push(resolve);
      },
    );
    if (!current.cancelRequested) {
      current.cancelRequested = true;
      try {
        this.transport.postMessage({ id: current.id, type: "CANCEL" });
      } catch {
        // The transport is gone: the run cannot proceed, so end it as
        // cancelled rather than leaving its promise pending forever.
        this.finishCurrent({ kind: "cancelled" }, "cancelled");
      }
    }
    return waiter;
  }

  /** Terminate the worker, resolve any pending run as cancelled, release the factory slot. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.current !== null) {
      const current = this.current;
      clearTimeout(current.timer);
      this.current = null;
      for (const waiter of current.cancelWaiters) {
        waiter("cancelled");
      }
      current.resolve({ kind: "cancelled" });
    }
    this.transport.removeEventListener?.("message", this.onMessageBound);
    this.transport.terminate();
    this.onDispose?.();
  }

  // --- internals -----------------------------------------------------------

  private finishCurrent(
    result: WorkerRunResult,
    cancelOutcome: "cancelled" | "already-finished",
  ): void {
    const current = this.current;
    if (current === null) {
      return;
    }
    clearTimeout(current.timer);
    this.current = null;
    for (const waiter of current.cancelWaiters) {
      waiter(cancelOutcome);
    }
    current.resolve(result);
  }

  private supersedeCurrent(): void {
    const current = this.current;
    if (current === null) {
      return;
    }
    clearTimeout(current.timer);
    this.current = null;
    try {
      this.transport.postMessage({ id: current.id, type: "CANCEL" });
    } catch {
      // The worker is gone; the old run is over either way.
    }
    for (const waiter of current.cancelWaiters) {
      waiter("cancelled");
    }
    current.resolve({ kind: "cancelled" });
  }

  private handleTimeout(id: string): void {
    const current = this.current;
    if (current === null || current.id !== id) {
      return;
    }
    // Tell the worker to stop burning CPU; its late messages carry the
    // old id and will be dropped as stale.
    try {
      this.transport.postMessage({ id, type: "CANCEL" });
    } catch {
      // Transport gone; suppression by id still holds.
    }
    this.finishCurrent(
      {
        kind: "error",
        status: "RESOURCE_LIMIT",
        message: workerTimeoutMessage(this.timeoutMs),
      },
      "already-finished",
    );
  }

  private handleMessage(data: unknown): void {
    if (!isWorkerResponse(data)) {
      return; // Malformed: ignore, never crash the client.
    }
    const current = this.current;
    if (current === null || data.id !== current.id) {
      // Stale: a late message from a superseded / cancelled / timed-out
      // run, or a message with no run active. Never applied.
      this.droppedStaleCount += 1;
      return;
    }
    if (data.type === "PROGRESS") {
      current.onProgress?.({ evaluated: data.evaluated, total: data.total });
      return;
    }
    if (data.type === "RESULT") {
      this.finishCurrent(
        { kind: "result", report: data.report },
        "already-finished",
      );
      return;
    }
    // ERROR: the exact cancel message is the worker's cancel
    // acknowledgement (see the module header); anything else is a real
    // run error (RESOURCE_LIMIT on timeout, INTERNAL_ERROR, ...).
    if (data.message === WORKER_CANCEL_MESSAGE) {
      this.finishCurrent({ kind: "cancelled" }, "cancelled");
    } else {
      this.finishCurrent(
        { kind: "error", status: data.status, message: data.message },
        "already-finished",
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Factory — exactly one live Dedicated Worker per page (plan §7.3)
// ---------------------------------------------------------------------------

let liveWorkerExists = false;

/** Constructor shape of the platform Worker (injectable for tests). */
export type WorkerConstructor = new (
  url: string | URL,
  options?: { type?: string },
) => WorkerTransport;

/**
 * Entry-point path of the Dedicated Worker, relative to this module.
 * Used ONLY by the injected-constructor (test) path of
 * `createSchemaWitnessWorker` below. The production path inlines the
 * same string as a literal inside `new Worker(new URL(...))`, which is
 * the exact shape Vite's worker-chunk detection requires — it must
 * stay a literal there. Keep the two strings identical.
 */
const WORKER_ENTRY_PATH = "./schema-witness.worker.ts";

/**
 * Create the single Dedicated Worker and its client. Throws if a live
 * worker already exists in this page — dispose it first. The guard is
 * released by `dispose()`, so a fresh worker can be created after the
 * old one is torn down (page reload, HMR, tests).
 *
 * `workerConstructor` is a test seam only: production callers omit it
 * and get the platform `Worker`.
 *
 * Construction is split in two on purpose (FIX-T011-04): Vite bundles
 * the worker entry as a real worker chunk ONLY for the literal
 * `new Worker(new URL("...", import.meta.url))` shape. The old single
 * call — `new WorkerCtor(new URL(...), ...)` through a variable —
 * defeated that detection, so Vite emitted the raw TypeScript source
 * as a dead, unreferenced static asset in dist/assets/. The injected
 * path therefore builds its URL from WORKER_ENTRY_PATH (no
 * `new URL("...", import.meta.url)` literal for Vite to rewrite),
 * while the production path uses the literal pattern.
 */
export function createSchemaWitnessWorker(
  options: {
    timeoutMs?: number;
    createId?: () => string;
    workerConstructor?: WorkerConstructor;
  } = {},
): SchemaWitnessWorkerClient {
  if (liveWorkerExists) {
    throw new Error(
      "SchemaWitnessWorker: a Dedicated Worker already exists in this page; dispose it before creating another. Exactly one worker is allowed (plan §7.3).",
    );
  }
  const WorkerCtor =
    options.workerConstructor ??
    (
      globalThis as unknown as {
        Worker?: WorkerConstructor;
      }
    ).Worker;
  if (typeof WorkerCtor !== "function") {
    throw new Error(
      "SchemaWitnessWorker: no Worker constructor is available in this environment.",
    );
  }
  const transport: WorkerTransport =
    options.workerConstructor === undefined
      ? // Literal `new Worker(new URL(...))`: the only shape Vite
        // bundles as a worker chunk. Do not factor the URL into a
        // variable or route it through WorkerCtor — either breaks
        // Vite's detection and re-emits the raw .ts source as a dead
        // dist asset (FIX-T011-04).
        new Worker(new URL("./schema-witness.worker.ts", import.meta.url), {
          type: "module",
        })
      : // Test seam: the URL is built from the WORKER_ENTRY_PATH
        // constant, not a `new URL("...", import.meta.url)` literal,
        // so Vite leaves it alone entirely (no static-asset emission)
        // while the injected constructor still receives the same URL
        // value as before.
        new WorkerCtor(new URL(WORKER_ENTRY_PATH, import.meta.url), {
          type: "module",
        });
  liveWorkerExists = true;
  return new SchemaWitnessWorkerClient(
    transport,
    { timeoutMs: options.timeoutMs, createId: options.createId },
    () => {
      liveWorkerExists = false;
    },
  );
}
