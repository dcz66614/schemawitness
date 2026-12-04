/**
 * Unit tests for the deterministic probe generator (P039-T004).
 *
 * The generator is structural only: it reads the two schemas and never
 * calls the validators. Tests therefore build stub `CompiledPair`s with
 * the test-only helper in `tests/helpers/compiled-pair-stub.ts` (Ajv
 * wiring for tests only — NOT T003's `compilePair`, which does not exist
 * in this worktree yet).
 */
import { describe, expect, it } from "vitest";
import {
  boundaryValuesForSchema,
  canonicalJson,
  collectCandidates,
  createMulberry32,
  generateProbes,
  hashProbeSequence,
  patternCandidates,
} from "../../src/core/generator.js";
import type { JsonValue } from "../../src/core/types.js";
import { makeStubPair } from "../helpers/compiled-pair-stub.js";

const S2020 = "https://json-schema.org/draft/2020-12/schema";

function pair(left: JsonValue, right: JsonValue) {
  return makeStubPair(left, right);
}

function has(probes: JsonValue[], value: JsonValue): boolean {
  const key = canonicalJson(value);
  return probes.some((probe) => canonicalJson(probe) === key);
}

describe("createMulberry32 (frozen PRNG)", () => {
  it("same seed gives the same stream", () => {
    const a = createMulberry32(39001);
    const b = createMulberry32(39001);
    const seqA = Array.from({ length: 20 }, () => a());
    const seqB = Array.from({ length: 20 }, () => b());
    expect(seqB).toEqual(seqA);
  });

  it("different seeds give different streams", () => {
    const a = createMulberry32(39001);
    const b = createMulberry32(39002);
    expect(a()).not.toBe(b());
  });

  it("outputs are in [0, 1)", () => {
    const rand = createMulberry32(7);
    for (let i = 0; i < 100; i += 1) {
      const value = rand();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe("canonicalJson", () => {
  it("sorts object keys recursively", () => {
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe(
      '{"a":{"c":3,"d":4},"b":1}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it("keeps array order", () => {
    expect(canonicalJson([2, 1])).toBe("[2,1]");
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });
});

describe("generateProbes determinism", () => {
  const left: JsonValue = {
    $schema: S2020,
    type: "object",
    properties: {
      id: { type: "integer" },
      role: { type: "string" },
    },
    required: ["id", "role"],
    additionalProperties: false,
  };
  const right: JsonValue = {
    $schema: S2020,
    type: "object",
    properties: {
      id: { type: "integer" },
      role: { type: "string" },
    },
    required: ["id"],
    additionalProperties: false,
  };

  it("same pair + seed + count gives the identical sequence (run twice)", () => {
    const p = pair(left, right);
    const first = generateProbes(p, 39001, 20);
    const second = generateProbes(p, 39001, 20);
    expect(second).toEqual(first);
    expect(hashProbeSequence(second)).toBe(hashProbeSequence(first));
  });

  it("hash is stable across repeated runs", () => {
    const p = pair(left, right);
    const hashes = new Set<string>();
    for (let i = 0; i < 5; i += 1) {
      hashes.add(hashProbeSequence(generateProbes(p, 39001, 20)));
    }
    expect(hashes.size).toBe(1);
  });

  it("a different seed gives a different order for the same pair", () => {
    // The score pair's candidate pool covers 20 probes with no random
    // top-up, so both seeds draw the same multiset in a different order.
    const score: JsonValue = {
      $schema: S2020,
      type: "number",
      minimum: 0,
      maximum: 100,
      multipleOf: 0.5,
    };
    const p = pair(score, score);
    // Use exactly the pool size as the count, so no seeded random
    // top-up values are involved: both seeds must then draw the same
    // multiset in a different order.
    const poolSize = collectCandidates(p).length;
    expect(poolSize).toBeGreaterThan(1);
    const a = generateProbes(p, 39001, poolSize);
    const b = generateProbes(p, 39002, poolSize);
    expect(canonicalJson(b)).not.toBe(canonicalJson(a));
    expect(a.map(canonicalJson).sort()).toEqual(b.map(canonicalJson).sort());
  });

  it("returns exactly the requested count (top-up fills small pools)", () => {
    const p = pair(left, right);
    for (const count of [1, 20, 100, 500]) {
      expect(generateProbes(p, 39001, count)).toHaveLength(count);
    }
  });

  it("fills the default 2000-case corpus for one pair", () => {
    const p = pair(left, right);
    expect(generateProbes(p, 39001, 2000)).toHaveLength(2000);
  });

  it("never returns duplicate probes (canonical-JSON dedup)", () => {
    const p = pair(left, right);
    const probes = generateProbes(p, 39001, 2000);
    const keys = probes.map((probe) => canonicalJson(probe));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("rejects out-of-range counts with RangeError", () => {
    const p = pair(left, right);
    expect(() => generateProbes(p, 39001, 0)).toThrow(RangeError);
    expect(() => generateProbes(p, 39001, -5)).toThrow(RangeError);
    expect(() => generateProbes(p, 39001, 5001)).toThrow(RangeError);
    expect(() => generateProbes(p, 39001, 2.5)).toThrow(RangeError);
    expect(() => generateProbes(p, 39001, Number.NaN)).toThrow(RangeError);
  });

  it("keeps every probe inside the frozen instance limits", () => {
    const p = pair(left, right);
    const probes = generateProbes(p, 39001, 2000);
    for (const probe of probes) {
      const bytes = new TextEncoder().encode(canonicalJson(probe)).length;
      expect(bytes).toBeLessThanOrEqual(64 * 1024);
    }
  });
});

describe("generateProbes boundary strategies (book §6.3)", () => {
  it("numeric boundaries + multipleOf multiples and non-multiples", () => {
    const schema: JsonValue = {
      $schema: S2020,
      type: "number",
      minimum: 0,
      maximum: 100,
      multipleOf: 2,
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    for (const value of [0, -1, 1, 99, 100, 101, 0.5, 2, -2, 4]) {
      expect(has(probes, value)).toBe(true);
    }
  });

  it("exclusive bounds include the bound itself and its neighbours", () => {
    const schema: JsonValue = {
      $schema: S2020,
      type: "integer",
      exclusiveMinimum: 5,
      exclusiveMaximum: 10,
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    for (const value of [5, 6, 4, 10, 9, 11]) {
      expect(has(probes, value)).toBe(true);
    }
  });

  it("string length boundaries and pattern candidates", () => {
    const schema: JsonValue = {
      $schema: S2020,
      type: "string",
      minLength: 3,
      maxLength: 8,
      pattern: "^[A-Z0-9]+$",
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    expect(has(probes, "aa")).toBe(true); // minLength - 1
    expect(has(probes, "aaa")).toBe(true); // minLength
    expect(has(probes, "aaaaaaaa")).toBe(true); // maxLength
    expect(has(probes, "aaaaaaaaa")).toBe(true); // maxLength + 1
    expect(has(probes, "")).toBe(true);
    expect(has(probes, "ABC123")).toBe(true);
  });

  it("pattern with an exact digit run yields that length", () => {
    expect(patternCandidates("^[0-9]{5}$")[0]).toBe("12345");
    expect(patternCandidates("^[0-9]{5}$")).toContain("123");
    const schema: JsonValue = {
      $schema: S2020,
      type: "string",
      pattern: "^[0-9]{5}$",
    };
    const probes = generateProbes(pair(schema, schema), 39001, 50);
    expect(has(probes, "12345")).toBe(true);
  });

  it("enum and const values are probes", () => {
    const schema: JsonValue = {
      $schema: S2020,
      type: "string",
      enum: ["active", "paused", "archived"],
    };
    const probes = generateProbes(pair(schema, schema), 39001, 50);
    expect(has(probes, "active")).toBe(true);
    expect(has(probes, "paused")).toBe(true);
    expect(has(probes, "archived")).toBe(true);

    const constSchema: JsonValue = {
      $schema: S2020,
      type: "object",
      properties: { kind: { const: "user" } },
      required: ["kind"],
    };
    const constProbes = generateProbes(
      pair(constSchema, constSchema),
      39001,
      50,
    );
    expect(has(constProbes, "user")).toBe(true);
    expect(has(constProbes, { kind: "user" })).toBe(true);
  });

  it("object: required-missing subsets, empty object, extra fields", () => {
    const schema: JsonValue = {
      $schema: S2020,
      type: "object",
      properties: {
        id: { type: "integer" },
        role: { type: "string" },
      },
      required: ["id", "role"],
      additionalProperties: false,
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    expect(has(probes, {})).toBe(true);
    expect(has(probes, { id: 1 })).toBe(true); // role missing
    expect(has(probes, { role: "example" })).toBe(true); // id missing
    expect(has(probes, { id: 1, role: "example" })).toBe(true);
    expect(
      probes.some(
        (probe) =>
          typeof probe === "object" &&
          probe !== null &&
          !Array.isArray(probe) &&
          "__extra_field" in probe,
      ),
    ).toBe(true);
  });

  it("object: keyword-named fields are generated as ordinary fields", () => {
    const schema: JsonValue = {
      $schema: S2020,
      type: "object",
      properties: {
        patternProperties: { type: "string" },
        type: { type: "string" },
      },
      required: ["patternProperties"],
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    expect(has(probes, { patternProperties: "example" })).toBe(true);
    expect(
      probes.some(
        (probe) =>
          typeof probe === "object" &&
          probe !== null &&
          !Array.isArray(probe) &&
          "patternProperties" in probe &&
          typeof probe.patternProperties === "string",
      ),
    ).toBe(true);
  });

  it("object: a property at a boundary value inside a full object", () => {
    const schema: JsonValue = {
      $schema: S2020,
      type: "object",
      properties: {
        name: { type: "string", minLength: 1 },
        price: { type: "number", minimum: 0, maximum: 100 },
      },
      required: ["name", "price"],
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    // Representative string for minLength 1 is "a" (see representativeValue).
    expect(has(probes, { name: "a", price: 101 })).toBe(true);
    expect(has(probes, { name: "a", price: -1 })).toBe(true);
    expect(has(probes, { name: "", price: 0 })).toBe(true);
  });

  it("array: empty, length boundaries, duplicates, prefixItems", () => {
    const schema: JsonValue = {
      $schema: S2020,
      type: "array",
      items: { type: "integer", minimum: 0 },
      minItems: 1,
      maxItems: 3,
      uniqueItems: true,
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    expect(has(probes, [])).toBe(true);
    expect(has(probes, [0])).toBe(true);
    // Length boundaries use distinct values (never masked by uniqueItems).
    expect(has(probes, [0, 1, 2])).toBe(true); // maxItems
    expect(has(probes, [0, 1, 2, 3])).toBe(true); // maxItems + 1
    expect(has(probes, [0, 0])).toBe(true); // duplicate elements

    const tuple: JsonValue = {
      $schema: S2020,
      type: "array",
      prefixItems: [{ type: "string" }, { type: "integer" }],
      items: false,
    };
    const tupleProbes = generateProbes(pair(tuple, tuple), 39001, 100);
    expect(has(tupleProbes, ["example", 1])).toBe(true);
    expect(has(tupleProbes, ["example"])).toBe(true);
    // One element past the tuple using the `items` representative;
    // `items: false` represents as null.
    expect(has(tupleProbes, ["example", 1, null])).toBe(true);
    expect(has(tupleProbes, ["example", 1, "extra"])).toBe(true);
  });

  it("combinator branches each contribute candidates", () => {
    const schema: JsonValue = {
      $schema: S2020,
      anyOf: [{ type: "string" }, { type: "integer", minimum: 0 }],
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    expect(has(probes, "example")).toBe(true);
    expect(has(probes, 0)).toBe(true);
    expect(has(probes, 1)).toBe(true);

    const notSchema: JsonValue = {
      $schema: S2020,
      not: { type: "string" },
    };
    const notProbes = generateProbes(pair(notSchema, notSchema), 39001, 100);
    expect(has(notProbes, "example")).toBe(true);
    expect(has(notProbes, 1)).toBe(true);
  });

  it("generic base types are always present", () => {
    const schema: JsonValue = { $schema: S2020, type: "object" };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    for (const value of [null, true, false, 0, 1, -1, "", "a", [], {}]) {
      expect(has(probes, value)).toBe(true);
    }
  });

  it("$ref targets contribute candidates (cycle-safe)", () => {
    const schema: JsonValue = {
      $schema: S2020,
      $defs: {
        positive: { type: "integer", minimum: 1, maximum: 5 },
      },
      $ref: "#/$defs/positive",
    };
    const probes = generateProbes(pair(schema, schema), 39001, 100);
    for (const value of [1, 0, 2, 5, 6]) {
      expect(has(probes, value)).toBe(true);
    }
  });

  it("candidates pool both sides, so one-sided bounds still appear", () => {
    const left: JsonValue = {
      $schema: S2020,
      type: "number",
      minimum: 0,
      maximum: 100,
    };
    const right: JsonValue = {
      $schema: S2020,
      type: "number",
      minimum: 10,
      maximum: 90,
    };
    const probes = generateProbes(pair(left, right), 39001, 100);
    for (const value of [0, 9, 10, 90, 91, 100]) {
      expect(has(probes, value)).toBe(true);
    }
    // The pooled boundary values discriminate: 9 is valid left only,
    // 91 is valid left only, 0 is valid left only.
    expect(collectCandidates(pair(left, right)).length).toBeGreaterThan(10);
  });
});

describe("boundaryValuesForSchema", () => {
  it("covers scalar bounds, enums and object representatives", () => {
    expect(boundaryValuesForSchema({ type: "number", minimum: 0 })).toContain(
      -1,
    );
    expect(
      boundaryValuesForSchema({ type: "string", enum: ["a", "b"] }),
    ).toContain("a");
    expect(
      boundaryValuesForSchema({
        type: "object",
        properties: { x: { type: "integer" } },
      }),
    ).toContainEqual({ x: 1 });
  });
});
