import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // VM is memory-tight (see docs/ENVIRONMENT.md): keep workers low.
    maxWorkers: 2,
  },
});
