/**
 * P039-T008 worker tests — executeWorkerRun (SPEC 1.0.0, plan §7.3).
 *
 * The worker-side job, driven directly: chunked differential over the
 * shared core (compilePair -> generateProbes -> runDifferential ->
 * minimizeWitness), with progress, cancel and timeout. The book §8.1
 * worked example is the reference pair throughout.
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKER_CHUNK_SIZE,
  executeWorkerRun,
} from "../../src/worker/protocol.js";
import { compareSchemas } from "../../src/core/index.js";
import { BOOK_LEFT, BOOK_RIGHT, makeInput } from "./helpers.js";

describe("executeWorkerRun — completed runs", () => {
  it("finds the book §8.1 difference, minimized, with progress", async () => {
    const progress: Array<{ evaluated: number; total: number }> = [];
    const outcome = await executeWorkerRun(makeInput(), {
      onProgress: (p) => progress.push({ ...p }),
    });
    expect(outcome.outcome).toBe("completed");
    if (outcome.outcome !== "completed") {
      return;
    }
    const report = outcome.report;
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.schema).toBe("schema-witness.report/v1");
    expect(report.seed).toBe(39001);
    expect(report.requestedCases).toBe(20);
    expect(report.evaluatedCases).toBe(20);
    expect(report.mismatchCount).toBeGreaterThanOrEqual(1);
    // The known witness: the generator's representative integer is 1
    // where the book's hand-written example uses 7 — same witness shape
    // (S1 rejects for the missing "role", S2 accepts).
    const known = report.witnesses.find(
      (w) => JSON.stringify(w.originalInstance) === '{"id":1}',
    );
    expect(known).toBeDefined();
    expect(known?.direction).toBe("RIGHT_ONLY");
    expect(known?.leftValid).toBe(false);
    expect(known?.rightValid).toBe(true);
    // T006 shrinker ran inside the worker: the witness is minimized
    // (1 -> 0 keeps the direction and lowers the scalar rank), not
    // left in runDifferential's unshrunk UNCHANGED state.
    expect(known?.minimizedInstance).toEqual({ id: 0 });
    expect(known?.shrinkStatus).toBe("MINIMIZED");
    expect(known?.minimality).toBe("1_MINIMAL_IN_SUPPORTED_OPERATORS");
    expect(report.limitations.length).toBeGreaterThanOrEqual(2);

    // Progress: starts at 0, ends at total, never decreases, never
    // exceeds total. 20 probes in one chunk of 100: 0 -> 20.
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(progress[0]).toEqual({ evaluated: 0, total: 20 });
    expect(progress[progress.length - 1]).toEqual({
      evaluated: 20,
      total: 20,
    });
    for (let i = 1; i < progress.length; i += 1) {
      expect(progress[i].evaluated).toBeGreaterThanOrEqual(
        progress[i - 1].evaluated,
      );
      expect(progress[i].evaluated).toBeLessThanOrEqual(progress[i].total);
    }
  });

  it("reports no difference for identical schemas", async () => {
    const outcome = await executeWorkerRun(
      makeInput(BOOK_LEFT, BOOK_LEFT, { caseCount: 50 }),
    );
    expect(outcome.outcome).toBe("completed");
    if (outcome.outcome !== "completed") {
      return;
    }
    expect(outcome.report.status).toBe("NO_DIFFERENCE_FOUND");
    expect(outcome.report.evaluatedCases).toBe(50);
    expect(outcome.report.mismatchCount).toBe(0);
    expect(outcome.report.witnesses).toEqual([]);
  });

  it("emits progress per chunk for a multi-chunk run", async () => {
    const progress: Array<{ evaluated: number; total: number }> = [];
    const outcome = await executeWorkerRun(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { caseCount: 250 }),
      { onProgress: (p) => progress.push({ ...p }), chunkSize: 100 },
    );
    expect(outcome.outcome).toBe("completed");
    // 0, 100, 200, 250 — one emission per chunk plus the initial 0.
    expect(progress.map((p) => p.evaluated)).toEqual([0, 100, 200, 250]);
    expect(progress.every((p) => p.total === 250)).toBe(true);
    expect(DEFAULT_WORKER_CHUNK_SIZE).toBe(100);
  });

  it("fails closed to UNSUPPORTED for an unsupported keyword", async () => {
    const outcome = await executeWorkerRun(
      makeInput({ type: "string", format: "email" }, { type: "string" }),
    );
    expect(outcome.outcome).toBe("completed");
    if (outcome.outcome !== "completed") {
      return;
    }
    expect(outcome.report.status).toBe("UNSUPPORTED");
    expect(outcome.report.evaluatedCases).toBe(0);
    expect(outcome.report.witnesses).toEqual([]);
  });

  it("fails closed to RESOURCE_LIMIT for an over-cap case count", async () => {
    const outcome = await executeWorkerRun(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { caseCount: 5001 }),
    );
    expect(outcome.outcome).toBe("completed");
    if (outcome.outcome !== "completed") {
      return;
    }
    expect(outcome.report.status).toBe("RESOURCE_LIMIT");
    expect(outcome.report.evaluatedCases).toBe(0);
  });

  it("matches the direct core result (same core, same input)", async () => {
    const outcome = await executeWorkerRun(makeInput());
    expect(outcome.outcome).toBe("completed");
    if (outcome.outcome !== "completed") {
      return;
    }
    const direct = compareSchemas(BOOK_LEFT, BOOK_RIGHT, {
      seed: 39001,
      caseCount: 20,
    });
    expect(outcome.report.status).toBe(direct.status);
    expect(outcome.report.evaluatedCases).toBe(direct.evaluatedCases);
    expect(outcome.report.mismatchCount).toBe(direct.mismatchCount);
    expect(outcome.report.leftValidCount).toBe(direct.leftValidCount);
    expect(outcome.report.rightValidCount).toBe(direct.rightValidCount);
    // The worker report differs only in the witnesses: the worker
    // shrinks them (T006) while compareSchemas leaves them unshrunk.
    expect(outcome.report.witnesses.length).toBe(direct.witnesses.length);
    for (const witness of outcome.report.witnesses) {
      expect(["MINIMIZED", "BUDGET_REACHED"]).toContain(witness.shrinkStatus);
    }
  });
});

describe("executeWorkerRun — cancel and timeout", () => {
  it("cancel stops the run mid-corpus: no RESULT, evaluated < total", async () => {
    let cancel = false;
    let sawProgress = 0;
    const outcome = await executeWorkerRun(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { caseCount: 5000 }),
      {
        chunkDelayMs: 5,
        onProgress: () => {
          sawProgress += 1;
          // Cancel after the first chunk's progress lands.
          if (sawProgress >= 2) {
            cancel = true;
          }
        },
        shouldCancel: () => cancel,
      },
    );
    expect(outcome.outcome).toBe("cancelled");
    if (outcome.outcome !== "cancelled") {
      return;
    }
    expect(outcome.evaluated).toBeGreaterThan(0);
    expect(outcome.evaluated).toBeLessThan(outcome.total);
    expect(outcome.total).toBe(5000);
  });

  it("a zero timeout times out before the first chunk", async () => {
    const outcome = await executeWorkerRun(makeInput(), { timeoutMs: 0 });
    expect(outcome.outcome).toBe("timeout");
    if (outcome.outcome !== "timeout") {
      return;
    }
    expect(outcome.evaluated).toBe(0);
    expect(outcome.total).toBe(20);
  });

  it("a short timeout stops a slow run mid-corpus", async () => {
    // 500 probes in 5 chunks of 100, 100 ms between chunks, 400 ms
    // budget: generation takes ~5 ms, so the timeout lands after some
    // chunk's yield — evaluated is a whole number of chunks, strictly
    // mid-corpus. The exact chunk depends on timer slop, so only the
    // invariant is asserted, not the chunk index.
    const outcome = await executeWorkerRun(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { caseCount: 500 }),
      { timeoutMs: 400, chunkDelayMs: 100 },
    );
    expect(outcome.outcome).toBe("timeout");
    if (outcome.outcome !== "timeout") {
      return;
    }
    expect(outcome.evaluated).toBeGreaterThan(0);
    expect(outcome.evaluated).toBeLessThan(outcome.total);
    expect(outcome.evaluated % 100).toBe(0);
    expect(outcome.total).toBe(500);
  });

  it("a generous timeout lets the same slow run complete", async () => {
    const outcome = await executeWorkerRun(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { caseCount: 500 }),
      { timeoutMs: 30_000, chunkDelayMs: 5 },
    );
    expect(outcome.outcome).toBe("completed");
    if (outcome.outcome !== "completed") {
      return;
    }
    expect(outcome.report.status).toBe("DIFFERENCE_FOUND");
    expect(outcome.report.evaluatedCases).toBe(500);
  });
});
