import { describe, expect, it } from "vitest";

import {
  AJV2020_OPTIONS,
  AJV_VERSION,
  compilePair,
  createAjv2020,
  SchemaCompileError,
} from "../../src/core/validator.js";
import type { JsonValue } from "../../src/core/types.js";

// P039-T003 dual-validator tests. Authority: PROJECT_BOOK.md §6.2 (dual
// validators), §5.2/§5.3 (fail-closed), §8.1 (required-field example);
// docs/CONTRACTS.md §2/§5.3; docs/ADR-001.md.
//
// Invariants under test:
//   - two ISOLATED Ajv instances with byte-identical options;
//   - no coercion, no defaults, no additional-property removal, no
//     instance mutation;
//   - unsupported / invalid / over-limit schemas throw BEFORE any
//     validation runs (no CompiledPair is ever returned with them);
//   - both sides run the SAME Ajv implementation (no cross-engine
//     claim: identical results on identical schemas).

function expectCompileError(
  fn: () => unknown,
  status: "UNSUPPORTED" | "INVALID_SCHEMA" | "RESOURCE_LIMIT",
  side?: "LEFT" | "RIGHT",
): SchemaCompileError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SchemaCompileError);
    const compileError = error as SchemaCompileError;
    expect(compileError.status).toBe(status);
    expect(compileError.issues.length).toBeGreaterThan(0);
    if (side !== undefined) {
      expect(compileError.side).toBe(side);
    }
    return compileError;
  }
  throw new Error(`Expected SchemaCompileError(${status}) but nothing was thrown`);
}

describe("identical options on both sides (book §6.2)", () => {
  it("freezes the three book options and nothing else", () => {
    expect(AJV2020_OPTIONS).toEqual({
      coerceTypes: false,
      useDefaults: false,
      removeAdditional: false,
    });
  });

  it("two factory instances have byte-identical resolved options", () => {
    const left = createAjv2020();
    const right = createAjv2020();
    expect(left).not.toBe(right);
    expect(left.opts).toEqual(right.opts);
    expect(left.opts.coerceTypes).toBe(false);
    expect(left.opts.useDefaults).toBe(false);
    expect(left.opts.removeAdditional).toBe(false);
  });

  it("records the shared Ajv version (same implementation both sides)", () => {
    expect(AJV_VERSION).toBe("8.20.0");
  });

  it("two fresh instances are independent objects with independent registries", () => {
    const left = createAjv2020();
    const right = createAjv2020();
    left.compile({ $id: "https://example.com/shared", type: "string" });
    // The same $id on the other instance must NOT clash: isolation.
    expect(() =>
      right.compile({ $id: "https://example.com/shared", type: "number" }),
    ).not.toThrow();
  });

  it("the same schema on both sides gives identical results on every instance", () => {
    const schema: JsonValue = {
      type: "object",
      properties: {
        id: { type: "integer", minimum: 0 },
        role: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    };
    const pair = compilePair(schema, schema);
    expect(pair.dialect).toBe("2020-12");
    const instances: JsonValue[] = [
      { id: 7, role: "admin" },
      { id: 7 },
      { role: "admin" },
      { id: -1 },
      { id: 7, role: "" },
      { id: 7, extra: true },
      "not-an-object",
      null,
      42,
      {},
    ];
    for (const instance of instances) {
      expect(pair.validateRight(instance)).toEqual(pair.validateLeft(instance));
    }
  });
});

describe("isolation between the two sides", () => {
  it("both sides may declare the same $defs name with different content without clashing", () => {
    // FIX-R1-02b: the old probe declared the same $id on both sides,
    // but $id is UNSUPPORTED at the gate since the ADR-001 amendment
    // 2026-12-04 (FIX-R1-02, R1 P1-R1-02). The no-clash probe now uses
    // the same $defs name with different content per side: each side's
    // $ref must resolve to its own definition.
    const left: JsonValue = {
      $defs: { shared: { type: "string" } },
      $ref: "#/$defs/shared",
    };
    const right: JsonValue = {
      $defs: { shared: { type: "number" } },
      $ref: "#/$defs/shared",
    };
    const pair = compilePair(left, right);
    expect(pair.validateLeft("x").valid).toBe(true);
    expect(pair.validateLeft(3).valid).toBe(false);
    expect(pair.validateRight(3).valid).toBe(true);
    expect(pair.validateRight("x").valid).toBe(false);
  });

  it("a $defs entry on the left is invisible to the right", () => {
    const left: JsonValue = {
      $defs: { onlyLeft: { type: "string" } },
      $ref: "#/$defs/onlyLeft",
    };
    const right: JsonValue = { $ref: "#/$defs/onlyLeft" };
    // The right side's dangling $ref proves no schema leaks across.
    expectCompileError(() => compilePair(left, right), "INVALID_SCHEMA", "RIGHT");
  });

  it("compiling the left side cannot poison the right side's registry", () => {
    // FIX-R1-02b: the old probe compiled the same $id on both sides,
    // but $id is UNSUPPORTED at the gate since the ADR-001 amendment
    // 2026-12-04 (FIX-R1-02, R1 P1-R1-02). The poisoning probe now
    // uses the same $defs name on both sides: the left side compiles
    // first inside compilePair, and the right side must still resolve
    // the name to its own definition.
    const pair = compilePair(
      { $defs: { shared: { type: "string" } }, $ref: "#/$defs/shared" },
      { $defs: { shared: { type: "string" } }, $ref: "#/$defs/shared" },
    );
    expect(pair.validateLeft("x").valid).toBe(true);
    expect(pair.validateRight("x").valid).toBe(true);
    // A later pair reusing the same $defs name with different content
    // per side must still resolve each side to its own definition:
    // nothing from the first compile leaks into the second pair.
    const second = compilePair(
      { $defs: { shared: { type: "string" } }, $ref: "#/$defs/shared" },
      { $defs: { shared: { type: "integer" } }, $ref: "#/$defs/shared" },
    );
    expect(second.validateLeft("x").valid).toBe(true);
    expect(second.validateLeft(3).valid).toBe(false);
    expect(second.validateRight(3).valid).toBe(true);
    expect(second.validateRight("x").valid).toBe(false);
  });

  it("errors from one call do not leak into the next call's result", () => {
    const pair = compilePair({ type: "string" }, { type: "string" });
    const first = pair.validateLeft(42);
    expect(first.valid).toBe(false);
    expect(first.errors).toHaveLength(1);
    const second = pair.validateLeft("ok");
    expect(second.valid).toBe(true);
    expect(second.errors).toEqual([]);
    // The first result's errors array is a copy, not Ajv's reused array.
    expect(pair.validateLeft(7).errors).not.toBe(first.errors);
  });
});

describe("no coercion, no defaults, no additional removal, no mutation", () => {
  it("does not coerce types", () => {
    const pair = compilePair({ type: "integer" }, { type: "integer" });
    expect(pair.validateLeft("5").valid).toBe(false);
    expect(pair.validateLeft(5).valid).toBe(true);
    expect(pair.validateLeft(true).valid).toBe(false);
  });

  it("does not fill defaults and does not treat a default as present", () => {
    const schema: JsonValue = {
      type: "object",
      properties: { a: { type: "string", default: "filled" } },
      required: ["a"],
    };
    const pair = compilePair(schema, schema);
    const instance: JsonValue = {};
    expect(pair.validateLeft(instance).valid).toBe(false);
    expect(instance).toEqual({});
  });

  it("does not remove additional properties", () => {
    const schema: JsonValue = {
      type: "object",
      properties: { a: { type: "string" } },
      additionalProperties: false,
    };
    const pair = compilePair(schema, schema);
    const instance: JsonValue = { a: "x", extra: 1 };
    expect(pair.validateLeft(instance).valid).toBe(false);
    expect(instance).toEqual({ a: "x", extra: 1 });
  });

  it("never mutates the instance under test", () => {
    const schema: JsonValue = {
      type: "object",
      properties: {
        a: { type: "string", default: "d" },
        b: { type: "array", items: { type: "number" } },
      },
    };
    const pair = compilePair(schema, schema);
    const instances: JsonValue[] = [
      { a: "x", b: [1, "two", 3], c: null },
      { b: [] },
      {},
    ];
    for (const instance of instances) {
      const before = JSON.stringify(instance);
      pair.validateLeft(instance);
      pair.validateRight(instance);
      expect(JSON.stringify(instance)).toBe(before);
    }
  });
});

describe("book §8.1 required-field example, end to end", () => {
  const left: JsonValue = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      id: { type: "integer" },
      role: { type: "string" },
    },
    required: ["id", "role"],
    additionalProperties: false,
  };
  const right: JsonValue = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      id: { type: "integer" },
      role: { type: "string" },
    },
    required: ["id"],
    additionalProperties: false,
  };

  it("finds the RIGHT_ONLY witness { id: 7 }", () => {
    const pair = compilePair(left, right);
    const witness = { id: 7 };
    expect(pair.validateLeft(witness).valid).toBe(false);
    expect(pair.validateRight(witness).valid).toBe(true);
  });

  it("reports the failing side's error path (book §6.6 evidence)", () => {
    const pair = compilePair(left, right);
    const result = pair.validateLeft({ id: 7 });
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      instancePath: "",
      schemaPath: "#/required",
      keyword: "required",
    });
    expect(result.errors[0].message).toContain("role");
  });

  it("agrees on instances that satisfy both schemas", () => {
    const pair = compilePair(left, right);
    expect(pair.validateLeft({ id: 7, role: "admin" }).valid).toBe(true);
    expect(pair.validateRight({ id: 7, role: "admin" }).valid).toBe(true);
    expect(pair.validateLeft({}).valid).toBe(false);
    expect(pair.validateRight({}).valid).toBe(false);
  });
});

describe("type-less type-specific keywords apply per type (book §6.1)", () => {
  it("minimum without type constrains numbers only", () => {
    const pair = compilePair({ minimum: 5 }, { minimum: 5 });
    expect(pair.validateLeft("hello").valid).toBe(true);
    expect(pair.validateLeft(true).valid).toBe(true);
    expect(pair.validateLeft(3).valid).toBe(false);
    expect(pair.validateLeft(5).valid).toBe(true);
  });

  it("minLength without type constrains strings only", () => {
    const pair = compilePair({ minLength: 2 }, { minLength: 2 });
    expect(pair.validateLeft(42).valid).toBe(true);
    expect(pair.validateLeft("a").valid).toBe(false);
    expect(pair.validateLeft("ab").valid).toBe(true);
  });

  it("required without type constrains objects only", () => {
    const pair = compilePair({ required: ["a"] }, { required: ["a"] });
    expect(pair.validateLeft("a").valid).toBe(true);
    expect(pair.validateLeft({}).valid).toBe(false);
    expect(pair.validateLeft({ a: 1 }).valid).toBe(true);
  });
});

describe("unreferenced $defs are not constraints", () => {
  it("a valid unreferenced $defs entry never affects validation", () => {
    const left: JsonValue = {
      type: "string",
      $defs: { unused: { type: "integer", minimum: 100 } },
    };
    const right: JsonValue = { type: "string" };
    const pair = compilePair(left, right);
    for (const instance of ["x", 5, 50, 150, null] as JsonValue[]) {
      expect(pair.validateLeft(instance)).toEqual(pair.validateRight(instance));
    }
  });
});

describe("fail-closed: unsupported content never reaches validation", () => {
  it("throws UNSUPPORTED for format / if / contains / remote $ref on either side", () => {
    const bad: Array<[JsonValue, "LEFT" | "RIGHT"]> = [
      [{ type: "string", format: "email" }, "LEFT"],
      [{ type: "string", format: "email" }, "RIGHT"],
      [{ if: { type: "string" } }, "LEFT"],
      [{ contains: { type: "number" } }, "RIGHT"],
      [{ $ref: "https://example.com/schema.json" }, "LEFT"],
      [{ $ref: "#anchor" }, "RIGHT"],
      [{ unevaluatedProperties: false }, "LEFT"],
      [{ type: "string", "x-custom": true }, "RIGHT"],
    ];
    for (const [schema, side] of bad) {
      const other: JsonValue = { type: "string" };
      const fn =
        side === "LEFT"
          ? () => compilePair(schema, other)
          : () => compilePair(other, schema);
      const error = expectCompileError(fn, "UNSUPPORTED", side);
      expect(error.issues[0].side).toBe(side);
    }
  });

  it("throws UNSUPPORTED for a reachable $ref cycle", () => {
    const cyclic: JsonValue = {
      $defs: {
        node: {
          type: "object",
          properties: { child: { $ref: "#/$defs/node" } },
        },
      },
      $ref: "#/$defs/node",
    };
    const error = expectCompileError(
      () => compilePair(cyclic, { type: "string" }),
      "UNSUPPORTED",
      "LEFT",
    );
    expect(error.issues.some((i) => i.keyword === "$ref")).toBe(true);
  });

  it("throws UNSUPPORTED for a wrong dialect", () => {
    expectCompileError(
      () =>
        compilePair(
          { $schema: "http://json-schema.org/draft-07/schema#", type: "string" },
          { type: "string" },
        ),
      "UNSUPPORTED",
      "LEFT",
    );
  });

  it("throws UNSUPPORTED for an over-long pattern", () => {
    expectCompileError(
      () =>
        compilePair(
          { type: "string", pattern: "a".repeat(129) },
          { type: "string" },
        ),
      "UNSUPPORTED",
      "LEFT",
    );
  });

  it("throws UNSUPPORTED for a non-finite number", () => {
    expectCompileError(
      () =>
        compilePair(
          { minimum: Number.POSITIVE_INFINITY } as JsonValue,
          { type: "number" },
        ),
      "UNSUPPORTED",
      "LEFT",
    );
  });

  it("throws UNSUPPORTED for an unsupported keyword hiding in an unreferenced $defs entry", () => {
    expectCompileError(
      () =>
        compilePair(
          { type: "string", $defs: { u: { format: "email" } } },
          { type: "string" },
        ),
      "UNSUPPORTED",
      "LEFT",
    );
  });

  it("does NOT throw for unsupported-looking content inside data values", () => {
    const pair = compilePair(
      {
        type: "object",
        properties: {
          payload: {
            const: { if: true, format: "email", $ref: "https://example.com/x" },
          },
        },
      },
      { type: "object" },
    );
    // Only the exact const value is valid on the left; near-misses are not.
    expect(
      pair.validateLeft({
        payload: { if: true, format: "email", $ref: "https://example.com/x" },
      }).valid,
    ).toBe(true);
    expect(pair.validateLeft({ payload: { if: true } }).valid).toBe(false);
    expect(pair.validateLeft({ payload: { if: false } }).valid).toBe(false);
  });

  it("a remote $ref is rejected without any fetch: even a resolvable-looking URL fails closed", () => {
    // If the gate fetched the URL this would compile; it must not.
    expectCompileError(
      () =>
        compilePair(
          { $ref: "https://json-schema.org/draft/2020-12/schema" },
          { type: "string" },
        ),
      "UNSUPPORTED",
      "LEFT",
    );
  });
});

describe("fail-closed: invalid schemas throw INVALID_SCHEMA", () => {
  it("throws INVALID_SCHEMA for an unresolvable local $ref", () => {
    expectCompileError(
      () => compilePair({ $ref: "#/$defs/missing" }, { type: "string" }),
      "INVALID_SCHEMA",
      "LEFT",
    );
  });

  it("throws INVALID_SCHEMA for a $ref into data", () => {
    expectCompileError(
      () =>
        compilePair(
          { type: "string", enum: ["a"], $ref: "#/enum/0" },
          { type: "string" },
        ),
      "INVALID_SCHEMA",
      "LEFT",
    );
  });

  it("throws INVALID_SCHEMA for an invalid type value", () => {
    expectCompileError(
      () => compilePair({ type: "strnig" }, { type: "string" }),
      "INVALID_SCHEMA",
      "LEFT",
    );
  });

  it("throws INVALID_SCHEMA for an uncompilable pattern (never silently relaxed)", () => {
    expectCompileError(
      () => compilePair({ type: "string", pattern: "[" }, { type: "string" }),
      "INVALID_SCHEMA",
      "LEFT",
    );
  });

  it("throws INVALID_SCHEMA for an uncompilable patternProperties key", () => {
    expectCompileError(
      () =>
        compilePair(
          { type: "object", patternProperties: { "[": { type: "string" } } },
          { type: "object" },
        ),
      "INVALID_SCHEMA",
      "LEFT",
    );
  });

  it("throws INVALID_SCHEMA for a malformed keyword value Ajv rejects", () => {
    expectCompileError(
      () => compilePair({ type: "object", required: "id" }, { type: "object" }),
      "INVALID_SCHEMA",
      "LEFT",
    );
    expectCompileError(
      () => compilePair({ type: "string", minLength: -1 }, { type: "string" }),
      "INVALID_SCHEMA",
      "LEFT",
    );
    expectCompileError(
      () => compilePair({ multipleOf: 0 }, { type: "number" }),
      "INVALID_SCHEMA",
      "LEFT",
    );
  });

  it("throws INVALID_SCHEMA for a malformed schema value Ajv rejects", () => {
    expectCompileError(
      () =>
        compilePair(
          { type: "object", properties: ["not-a-schema"] },
          { type: "object" },
        ),
      "INVALID_SCHEMA",
      "LEFT",
    );
    // A non-object properties map is a malformed container: the scan
    // has no entries to judge, Ajv's meta-schema rejects it.
    expectCompileError(
      () =>
        compilePair(
          { type: "object", properties: "x" },
          { type: "object" },
        ),
      "INVALID_SCHEMA",
      "LEFT",
    );
  });
});

describe("fail-closed: resource limits throw RESOURCE_LIMIT", () => {
  it("throws RESOURCE_LIMIT for a schema over 256 KiB", () => {
    const big: JsonValue = {
      type: "string",
      title: "x".repeat(256 * 1024),
    };
    expectCompileError(
      () => compilePair(big, { type: "string" }),
      "RESOURCE_LIMIT",
      "LEFT",
    );
  });

  it("throws RESOURCE_LIMIT for a schema deeper than 64", () => {
    let deep: JsonValue = { type: "string" };
    for (let i = 0; i < 70; i += 1) {
      deep = { properties: { a: deep } };
    }
    const error = expectCompileError(
      () => compilePair(deep, { type: "string" }),
      "RESOURCE_LIMIT",
      "LEFT",
    );
    expect(error.issues[0].keyword).toBe("$resource");
    expect(error.issues[0].reason).toContain("RESOURCE_LIMIT:");
  });

  it("RESOURCE_LIMIT wins over UNSUPPORTED when both occur", () => {
    let deep: JsonValue = { type: "string", format: "email" };
    for (let i = 0; i < 70; i += 1) {
      deep = { properties: { a: deep } };
    }
    expectCompileError(
      () => compilePair(deep, { type: "string" }),
      "RESOURCE_LIMIT",
      "LEFT",
    );
  });
});

describe("boolean schemas and composition", () => {
  it("compiles boolean root schemas", () => {
    const pair = compilePair(true, false);
    expect(pair.validateLeft({ anything: 1 }).valid).toBe(true);
    expect(pair.validateRight({ anything: 1 }).valid).toBe(false);
  });

  it("validates allOf / anyOf / oneOf / not on both sides", () => {
    const pair = compilePair(
      { allOf: [{ type: "number" }, { minimum: 5 }] },
      { anyOf: [{ type: "string" }, { minimum: 10 }] },
    );
    expect(pair.validateLeft(7).valid).toBe(true);
    expect(pair.validateLeft(3).valid).toBe(false);
    expect(pair.validateLeft("x").valid).toBe(false);
    expect(pair.validateRight(7).valid).toBe(false);
    expect(pair.validateRight(12).valid).toBe(true);
    expect(pair.validateRight("x").valid).toBe(true);
  });

  it("validates local $refs through $defs on both sides", () => {
    const shared: JsonValue = {
      $defs: { positive: { type: "integer", minimum: 1 } },
      $ref: "#/$defs/positive",
    };
    const pair = compilePair(shared, shared);
    expect(pair.validateLeft(3).valid).toBe(true);
    expect(pair.validateLeft(0).valid).toBe(false);
    expect(pair.validateLeft("3").valid).toBe(false);
  });

  it("validates prefixItems / items arrays", () => {
    const pair = compilePair(
      { prefixItems: [{ type: "string" }], items: { type: "number" } },
      { prefixItems: [{ type: "string" }], items: { type: "number" } },
    );
    expect(pair.validateLeft(["a", 1, 2]).valid).toBe(true);
    expect(pair.validateLeft(["a", "b"]).valid).toBe(false);
    expect(pair.validateLeft([1]).valid).toBe(false);
  });
});

describe("error shape (book §7.2 ValidationError)", () => {
  it("returns instancePath / schemaPath / keyword / message on failure", () => {
    const pair = compilePair(
      { type: "object", properties: { n: { type: "integer" } } },
      { type: "object" },
    );
    const result = pair.validateLeft({ n: "x" });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatchObject({
      instancePath: "/n",
      schemaPath: "#/properties/n/type",
      keyword: "type",
    });
    expect(typeof result.errors[0].message).toBe("string");
  });

  it("returns an empty error list on success", () => {
    const pair = compilePair({ type: "string" }, { type: "string" });
    expect(pair.validateLeft("ok")).toEqual({ valid: true, errors: [] });
  });
});
