/**
 * P039-T008 worker tests — main-thread client over the loopback harness
 * (SPEC 1.0.0, plan §7.3, CONTRACTS §9).
 *
 * The harness wires a real SchemaWitnessWorkerClient to the real worker
 * message handler in-process (see ./helpers.ts). It proves the
 * client-side behaviour — progress delivery, cancel acknowledgement,
 * stale-result suppression, the timeout watchdog, supersede — against
 * the shipped handler, not a mock of it.
 */

import { describe, expect, it } from "vitest";
import { compareSchemas } from "../../src/core/index.js";
import {
  BOOK_LEFT,
  BOOK_RIGHT,
  createLoopbackClient,
  makeInput,
  sleep,
} from "./helpers.js";

describe("SchemaWitnessWorkerClient — happy path", () => {
  it("runs the book pair: progress observed, RESULT applied, then idle", async () => {
    const { client } = createLoopbackClient();
    const progress: Array<{ evaluated: number; total: number }> = [];
    const result = await client.run(makeInput(), {
      onProgress: (p) => progress.push({ ...p }),
    });
    expect(result.kind).toBe("result");
    if (result.kind !== "result") {
      return;
    }
    expect(result.report.status).toBe("DIFFERENCE_FOUND");
    expect(result.report.evaluatedCases).toBe(20);
    expect(progress[0]).toEqual({ evaluated: 0, total: 20 });
    expect(progress[progress.length - 1]).toEqual({
      evaluated: 20,
      total: 20,
    });
    expect(client.state).toBe("idle");
    expect(client.currentRequestId).toBeNull();
    expect(client.droppedStaleCount).toBe(0);
    client.dispose();
    expect(client.state).toBe("disposed");
  });

  it("resolves an unsupported run as an error-free RESULT report, not a client error", async () => {
    const { client } = createLoopbackClient();
    const result = await client.run(
      makeInput({ type: "string", format: "email" }, { type: "string" }),
    );
    expect(result.kind).toBe("result");
    if (result.kind !== "result") {
      return;
    }
    expect(result.report.status).toBe("UNSUPPORTED");
    client.dispose();
  });
});

describe("SchemaWitnessWorkerClient — cancel", () => {
  it("cancel mid-run is acknowledged and no RESULT is ever applied", async () => {
    const { client } = createLoopbackClient(
      {},
      { chunkDelayMs: 5 },
    );
    const progress: Array<{ evaluated: number; total: number }> = [];
    const runPromise = client.run(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { caseCount: 5000 }),
      { onProgress: (p) => progress.push({ ...p }) },
    );
    // Let the run get going (a 5,000-probe run at 5 ms/chunk takes
    // ~250 ms), then cancel mid-run.
    await sleep(30);
    expect(client.state).toBe("running");
    expect(progress.length).toBeGreaterThan(0);
    expect(progress[progress.length - 1].evaluated).toBeLessThan(5000);
    const cancelOutcome = await client.cancel();
    expect(cancelOutcome).toBe("cancelled");
    await expect(runPromise).resolves.toEqual({ kind: "cancelled" });
    expect(client.state).toBe("idle");
    // The worker's cancel acknowledgement is consumed by the pending
    // run (it is not stale), and the worker posts nothing after it:
    // no late message arrives at all after a clean cancel.
    await sleep(100);
    expect(client.droppedStaleCount).toBe(0);
    client.dispose();
  });

  it("cancel with no run active resolves already-finished", async () => {
    const { client } = createLoopbackClient();
    await expect(client.cancel()).resolves.toBe("already-finished");
    const result = await client.run(makeInput());
    expect(result.kind).toBe("result");
    await expect(client.cancel()).resolves.toBe("already-finished");
    client.dispose();
  });
});

describe("SchemaWitnessWorkerClient — stale-result suppression", () => {
  it("cancel run A, start run B: A's late RESULT never overwrites B's state", async () => {
    const { client } = createLoopbackClient(
      {},
      { chunkDelayMs: 5 },
    );
    const runA = client.run(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { seed: 11111, caseCount: 5000 }),
    );
    // Supersede A immediately with B (a different input: identical
    // schemas, so B's verdict differs from A's).
    const runB = client.run(
      makeInput(BOOK_LEFT, BOOK_LEFT, { seed: 22222, caseCount: 20 }),
    );
    await expect(runA).resolves.toEqual({ kind: "cancelled" });
    const resultB = await runB;
    expect(resultB.kind).toBe("result");
    if (resultB.kind !== "result") {
      return;
    }
    expect(resultB.report.status).toBe("NO_DIFFERENCE_FOUND");
    expect(resultB.report.seed).toBe(22222);
    expect(resultB.report.requestedCases).toBe(20);
    // Let A's late cancel-ERROR arrive: it must be dropped as stale,
    // and the client must still be idle with no newer state to corrupt.
    await sleep(150);
    expect(client.state).toBe("idle");
    expect(client.droppedStaleCount).toBeGreaterThanOrEqual(1);
    client.dispose();
  });

  it("a RESULT carrying an unknown id is dropped, not applied", async () => {
    const { client, deliverRaw } = createLoopbackClient();
    const report = compareSchemas(BOOK_LEFT, BOOK_RIGHT, { caseCount: 20 });
    deliverRaw({ id: "not-a-real-run", type: "RESULT", report });
    await sleep(10);
    expect(client.state).toBe("idle");
    expect(client.droppedStaleCount).toBe(1);
    client.dispose();
  });

  it("malformed inbound messages are ignored, never crash the client", async () => {
    const { client, deliverRaw } = createLoopbackClient();
    deliverRaw(null);
    deliverRaw("garbage");
    deliverRaw({ id: "x", type: "PROGRESS", evaluated: 99, total: 1 });
    deliverRaw({ type: "RESULT" });
    await sleep(10);
    expect(client.state).toBe("idle");
    expect(client.droppedStaleCount).toBe(0);
    // The client still works afterwards.
    const result = await client.run(makeInput());
    expect(result.kind).toBe("result");
    client.dispose();
  });
});

describe("SchemaWitnessWorkerClient — timeout watchdog", () => {
  it("a run with no terminal message in time resolves as RESOURCE_LIMIT", async () => {
    const { client } = createLoopbackClient(
      { timeoutMs: 10 },
      { chunkDelayMs: 20 },
    );
    const result = await client.run(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { caseCount: 5000 }),
    );
    expect(result.kind).toBe("error");
    if (result.kind !== "error") {
      return;
    }
    expect(result.status).toBe("RESOURCE_LIMIT");
    expect(result.message).toMatch(/timed out after 10 ms/);
    expect(client.state).toBe("idle");
    // The worker's late cancel acknowledgement must be dropped stale.
    await sleep(150);
    expect(client.droppedStaleCount).toBeGreaterThanOrEqual(1);
    client.dispose();
  });
});

describe("SchemaWitnessWorkerClient — dispose", () => {
  it("dispose terminates the transport and resolves a pending run as cancelled", async () => {
    const { client, isTerminated } = createLoopbackClient(
      {},
      { chunkDelayMs: 5 },
    );
    const runPromise = client.run(
      makeInput(BOOK_LEFT, BOOK_RIGHT, { caseCount: 5000 }),
    );
    await sleep(15);
    client.dispose();
    expect(isTerminated()).toBe(true);
    await expect(runPromise).resolves.toEqual({ kind: "cancelled" });
    expect(client.state).toBe("disposed");
    expect(() => client.run(makeInput())).toThrow(/disposed/);
  });
});
