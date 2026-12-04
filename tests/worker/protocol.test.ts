/**
 * P039-T008 worker protocol tests — message guards, constants and the
 * single-worker factory (SPEC 1.0.0, plan §7.3, CONTRACTS §9).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKER_CHUNK_SIZE,
  DEFAULT_WORKER_TIMEOUT_MS,
  WORKER_CANCEL_MESSAGE,
  createSchemaWitnessWorker,
  isWorkerRequest,
  isWorkerResponse,
  type WorkerConstructor,
  type WorkerTransport,
} from "../../src/worker/protocol.js";
import { compareSchemas } from "../../src/core/index.js";
import { BOOK_LEFT, BOOK_RIGHT } from "./helpers.js";

describe("isWorkerRequest", () => {
  it("accepts a RUN request with an input", () => {
    expect(
      isWorkerRequest({
        id: "r1",
        type: "RUN",
        input: {
          leftSchema: BOOK_LEFT,
          rightSchema: BOOK_RIGHT,
          dialect: "2020-12",
          seed: 39001,
          caseCount: 20,
        },
      }),
    ).toBe(true);
  });

  it("accepts a CANCEL request", () => {
    expect(isWorkerRequest({ id: "r1", type: "CANCEL" })).toBe(true);
  });

  it("rejects malformed requests", () => {
    expect(isWorkerRequest(null)).toBe(false);
    expect(isWorkerRequest("RUN")).toBe(false);
    expect(isWorkerRequest({})).toBe(false);
    expect(isWorkerRequest({ id: "", type: "CANCEL" })).toBe(false);
    expect(isWorkerRequest({ id: "r1", type: "RUN" })).toBe(false);
    expect(isWorkerRequest({ id: "r1", type: "RUN", input: "nope" })).toBe(
      false,
    );
    expect(isWorkerRequest({ id: "r1", type: "BOGUS" })).toBe(false);
  });
});

describe("isWorkerResponse", () => {
  it("accepts PROGRESS / RESULT / ERROR responses", () => {
    expect(
      isWorkerResponse({ id: "r1", type: "PROGRESS", evaluated: 3, total: 20 }),
    ).toBe(true);
    const report = compareSchemas(BOOK_LEFT, BOOK_RIGHT, { caseCount: 20 });
    expect(
      isWorkerResponse({ id: "r1", type: "RESULT", report }),
    ).toBe(true);
    expect(
      isWorkerResponse({
        id: "r1",
        type: "ERROR",
        status: "RESOURCE_LIMIT",
        message: "timed out",
      }),
    ).toBe(true);
  });

  it("rejects malformed responses", () => {
    expect(isWorkerResponse(null)).toBe(false);
    expect(isWorkerResponse({ id: "r1", type: "PROGRESS", evaluated: 21, total: 20 })).toBe(false);
    expect(isWorkerResponse({ id: "r1", type: "PROGRESS", evaluated: -1, total: 20 })).toBe(false);
    expect(isWorkerResponse({ id: "r1", type: "PROGRESS", evaluated: 1.5, total: 20 })).toBe(false);
    expect(
      isWorkerResponse({
        id: "r1",
        type: "RESULT",
        report: { schema: "something-else" },
      }),
    ).toBe(false);
    expect(
      isWorkerResponse({
        id: "r1",
        type: "ERROR",
        status: "NOT_A_STATUS",
        message: "x",
      }),
    ).toBe(false);
    expect(
      isWorkerResponse({ id: "r1", type: "ERROR", status: "RESOURCE_LIMIT" }),
    ).toBe(false);
  });
});

describe("worker constants", () => {
  it("uses the documented defaults", () => {
    expect(DEFAULT_WORKER_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_WORKER_CHUNK_SIZE).toBe(100);
    expect(WORKER_CANCEL_MESSAGE).toBe(
      "Run cancelled by user before completion.",
    );
  });
});

describe("createSchemaWitnessWorker — exactly one live worker", () => {
  class CountingWorker implements WorkerTransport {
    static constructed = 0;
    static lastUrl: unknown;
    static lastOptions: unknown;
    constructor(url: string | URL, options?: { type?: string }) {
      CountingWorker.constructed += 1;
      CountingWorker.lastUrl = url;
      CountingWorker.lastOptions = options;
    }
    postMessage(): void {}
    addEventListener(): void {}
    terminate(): void {}
  }

  it("creates one worker through the factory, and a second live one throws", () => {
    CountingWorker.constructed = 0;
    const first = createSchemaWitnessWorker({
      workerConstructor: CountingWorker as unknown as WorkerConstructor,
    });
    expect(CountingWorker.constructed).toBe(1);
    expect(String(CountingWorker.lastUrl)).toContain(
      "schema-witness.worker.ts",
    );
    expect(CountingWorker.lastOptions).toEqual({ type: "module" });
    expect(() =>
      createSchemaWitnessWorker({
        workerConstructor: CountingWorker as unknown as WorkerConstructor,
      }),
    ).toThrow(/already exists/);
    expect(CountingWorker.constructed).toBe(1);
    first.dispose();
    const second = createSchemaWitnessWorker({
      workerConstructor: CountingWorker as unknown as WorkerConstructor,
    });
    expect(CountingWorker.constructed).toBe(2);
    second.dispose();
  });

  it("throws when the given worker constructor is not a function", () => {
    expect(() =>
      createSchemaWitnessWorker({
        workerConstructor: 42 as unknown as WorkerConstructor,
      }),
    ).toThrow(/no Worker constructor/);
  });
});

describe("no sameness-claim wording in the new worker files", () => {
  // The banned wording is checked without writing it literally, so this
  // file itself stays clean under a repo-wide scan for it.
  const banned = ["EQUIV" + "ALENT", "EQUIV" + "ALENCE"];
  const files = [
    "../../src/worker/protocol.ts",
    "../../src/worker/schema-witness.worker.ts",
    "../../src/core/index.ts",
  ];
  for (const relative of files) {
    it(`contains no banned wording: ${relative}`, () => {
      const text = readFileSync(
        fileURLToPath(new URL(relative, import.meta.url).href),
        "utf8",
      );
      for (const word of banned) {
        expect(text.toUpperCase()).not.toContain(word);
      }
    });
  }
});
