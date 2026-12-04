/**
 * Test-only helpers for the T008 worker suite.
 *
 * The loopback harness wires a real SchemaWitnessWorkerClient to the
 * real worker message handler (createWorkerMessageHandler) through two
 * in-process transports, so the client + handler + shared core are
 * exercised together without a browser. Delivery is asynchronous
 * (queueMicrotask) on both directions, like a real Dedicated Worker.
 * The real browser worker is covered separately by the Playwright
 * check (docs/logs/t008-playwright-real-worker.log).
 */

import {
  createWorkerMessageHandler,
  SchemaWitnessWorkerClient,
  type WorkerRunHooks,
  type WorkerTransport,
} from "../../src/worker/protocol.js";
import type { CompareInput, JsonValue } from "../../src/core/index.js";

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Book §8.1 worked example: S2 drops "role" from required. */
export const BOOK_LEFT: JsonValue = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    id: { type: "integer" },
    role: { type: "string" },
  },
  required: ["id", "role"],
  additionalProperties: false,
};

export const BOOK_RIGHT: JsonValue = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    id: { type: "integer" },
    role: { type: "string" },
  },
  required: ["id"],
  additionalProperties: false,
};

export function makeInput(
  left: JsonValue = BOOK_LEFT,
  right: JsonValue = BOOK_RIGHT,
  overrides: Partial<CompareInput> = {},
): CompareInput {
  return {
    leftSchema: left,
    rightSchema: right,
    dialect: "2020-12",
    seed: 39001,
    caseCount: 20,
    ...overrides,
  };
}

export type Loopback = {
  client: SchemaWitnessWorkerClient;
  /** Terminate was called on the transport. */
  isTerminated: () => boolean;
  /** Deliver a raw inbound message to the client (stale / malformed tests). */
  deliverRaw: (data: unknown) => void;
};

/**
 * Build a client wired to the real worker handler in-process.
 * `handlerHooks` are passed to the handler (e.g. chunkDelayMs to hold
 * a run open so cancel can land mid-run); `clientOptions` go to the
 * client (e.g. a short timeoutMs for the watchdog test).
 */
export function createLoopbackClient(
  clientOptions: ConstructorParameters<
    typeof SchemaWitnessWorkerClient
  >[1] = {},
  handlerHooks: Omit<WorkerRunHooks, "onProgress" | "shouldCancel"> = {},
): Loopback {
  let listener: ((event: { data: unknown }) => void) | null = null;
  let terminated = false;
  const handler = createWorkerMessageHandler((response) => {
    queueMicrotask(() => listener?.({ data: response }));
  }, handlerHooks);
  const transport: WorkerTransport = {
    postMessage: (message) => {
      queueMicrotask(() => handler(message));
    },
    addEventListener: (_type, next) => {
      listener = next;
    },
    removeEventListener: (_type, next) => {
      if (listener === next) {
        listener = null;
      }
    },
    terminate: () => {
      terminated = true;
    },
  };
  const client = new SchemaWitnessWorkerClient(transport, clientOptions);
  return {
    client,
    isTerminated: () => terminated,
    deliverRaw: (data: unknown) => {
      listener?.({ data });
    },
  };
}
