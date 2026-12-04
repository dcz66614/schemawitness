import { describe, expect, it } from "vitest";

// T001 scaffolding smoke test only. It asserts nothing about product
// behaviour — it exists so `npm test -- --run` has a real test file to
// execute and exits 0 on a fresh checkout. Product tests land in later
// tasks (T002–T011).
describe("scaffold smoke", () => {
  it("scaffold is present", () => {
    expect(true).toBe(true);
  });
});
