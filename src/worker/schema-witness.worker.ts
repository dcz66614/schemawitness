/**
 * P039 SchemaWitness — Dedicated Worker entry point (SPEC 1.0.0, T008).
 *
 * Thin wiring only: the real work is `createWorkerMessageHandler` in
 * ./protocol.ts (the same handler the protocol-level tests drive
 * in-process) and `executeWorkerRun` (shared core: compilePair ->
 * generateProbes -> runDifferential -> minimizeWitness). No comparison
 * logic lives in this file, so the worker and the CLI cannot drift
 * apart (book §7.3).
 *
 * The handler validates every inbound message, supersedes an in-flight
 * run when a new RUN arrives, and marks the active run cancelled on
 * CANCEL. Responses are posted back with the run's request id.
 */

import { createWorkerMessageHandler } from "./protocol.js";

/** Minimal DedicatedWorkerGlobalScope surface used here. */
type WorkerScope = {
  addEventListener: (
    type: "message",
    listener: (event: MessageEvent) => void,
  ) => void;
  postMessage: (message: unknown) => void;
};

const scope = globalThis as unknown as WorkerScope;

const handleMessage = createWorkerMessageHandler((response) => {
  scope.postMessage(response);
});

scope.addEventListener("message", (event: MessageEvent) => {
  handleMessage(event.data);
});
