import { describe, expect, it } from "vitest";

import {
  analyzeSupport,
  UNSUPPORTED_KEYWORDS,
} from "../../src/core/support-profile.js";
import {
  collectRefs,
  collectSchemaNodes,
  findCyclicRefs,
  findDanglingRefs,
  findNonFiniteNumbers,
  findUnsafeIntegers,
  scanSchema,
  scanSchemaPair,
  walkSchema,
} from "../../src/core/schema-walker.js";
import type { JsonValue } from "../../src/core/types.js";

// P039-T003 Schema/Data boundary tests. Authority: PROJECT_BOOK.md §6.1
// (the FIRST algorithm boundary), §5.1/§5.2 (support matrix), §5.3
// (limits); docs/CONTRACTS.md §4; docs/ADR-001.md.
//
// The core invariant under test: the scanner recurses ONLY schema-valued
// positions. Anything that merely LOOKS like a schema inside data
// (const/enum/default/examples), or a keyword spelled as an ordinary
// property name, must never be treated as a schema keyword.

const DIALECT = "https://json-schema.org/draft/2020-12/schema";

function pointersOf(nodes: Array<{ pointer: string }>): string[] {
  return nodes.map((n) => n.pointer);
}

describe("book §6.1 example, verbatim", () => {
  const schema: JsonValue = {
    type: "object",
    properties: {
      patternProperties: { type: "string" },
      payload: {
        const: {
          properties: {
            patternProperties: { type: "string" },
          },
        },
      },
    },
  };

  it("finds no support issues in the book example", () => {
    expect(scanSchema(schema, "LEFT")).toEqual([]);
  });

  it("treats the first patternProperties as an ordinary field name whose value IS a schema", () => {
    const nodes = collectSchemaNodes(schema);
    expect(pointersOf(nodes)).toContain("/properties/patternProperties");
    expect(pointersOf(nodes)).toContain("/properties/payload");
  });

  it("never visits anything inside const as a schema node", () => {
    const nodes = collectSchemaNodes(schema);
    expect(pointersOf(nodes)).not.toContain("/properties/payload/const");
    expect(
      pointersOf(nodes).some((p) => p.includes("/const/")),
    ).toBe(false);
  });

  it("does not mistake const data for keywords even when it carries unsupported ones", () => {
    const hostile: JsonValue = {
      type: "object",
      properties: {
        payload: {
          const: {
            if: { type: "string" },
            format: "email",
            $ref: "https://example.com/remote.json",
          },
        },
      },
    };
    expect(scanSchema(hostile, "LEFT")).toEqual([]);
    expect(collectRefs(hostile)).toEqual([]);
  });
});

describe("data-valued positions are never recursed", () => {
  it("const / enum / default / examples data containing unsupported keywords is clean", () => {
    const schema: JsonValue = {
      type: "object",
      const: { if: true, format: "email", contains: [1] },
      enum: [
        { dependentSchemas: {}, $dynamicRef: "#foo" },
        { properties: { if: { type: "string" } } },
      ],
      default: { unevaluatedProperties: false, if: {} },
      examples: [{ format: "date-time", $ref: "https://example.com/x.json" }],
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(collectRefs(schema)).toEqual([]);
    expect(collectSchemaNodes(schema)).toEqual([
      { node: schema, pointer: "" },
    ]);
  });

  it("an enum value that is a whole schema-looking object is data, not a schema", () => {
    const schema: JsonValue = {
      enum: [
        { type: "object", properties: { a: { type: "string" } } },
        { type: "integer", minimum: 3 },
      ],
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(pointersOf(collectSchemaNodes(schema))).toEqual([""]);
  });

  it("a default value holding a $ref string is data, not a reference", () => {
    const schema: JsonValue = {
      type: "string",
      default: "#/$defs/nowhere",
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(findDanglingRefs(schema)).toEqual([]);
  });

  it("scalar parameters are never recursed as schemas", () => {
    const schema: JsonValue = {
      type: ["string", "null"],
      required: ["format", "if", "properties"],
      minLength: 2,
      minimum: 0,
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(pointersOf(collectSchemaNodes(schema))).toEqual([""]);
  });
});

describe("keyword-named properties are ordinary field names", () => {
  it("properties named like keywords are field names, and their values are schemas", () => {
    const schema: JsonValue = {
      type: "object",
      properties: {
        type: { type: "string" },
        required: { type: "boolean" },
        properties: { type: "number" },
        allOf: { type: "array" },
        $ref: { type: "string" },
        format: { type: "string" },
        if: { type: "string" },
      },
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    for (const name of ["type", "required", "properties", "allOf", "$ref", "format", "if"]) {
      expect(pointersOf(collectSchemaNodes(schema))).toContain(
        `/properties/${name}`,
      );
    }
  });

  it("patternProperties keys are patterns, not keywords; their values are schemas", () => {
    const schema: JsonValue = {
      type: "object",
      patternProperties: {
        "^x-": { type: "string" },
        if: { type: "number" },
      },
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(pointersOf(collectSchemaNodes(schema))).toContain(
      "/patternProperties/^x-",
    );
    expect(pointersOf(collectSchemaNodes(schema))).toContain(
      "/patternProperties/if",
    );
  });

  it("a $defs entry named like a keyword is an ordinary definition name", () => {
    const schema: JsonValue = {
      $defs: {
        format: { type: "string" },
        if: { type: "boolean" },
      },
      type: "string",
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
  });
});

describe("unreferenced $defs are scanned but not constraints", () => {
  it("an unsupported keyword inside an unreferenced $defs entry is still an issue", () => {
    const schema: JsonValue = {
      type: "string",
      $defs: {
        unused: { type: "string", format: "email" },
      },
    };
    const issues = scanSchema(schema, "LEFT");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      side: "LEFT",
      schemaPointer: "/$defs/unused/format",
      keyword: "format",
    });
  });

  it("a valid unreferenced $defs entry is visited by the walker", () => {
    const schema: JsonValue = {
      type: "string",
      $defs: { unused: { type: "integer", minimum: 5 } },
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(pointersOf(collectSchemaNodes(schema))).toContain("/$defs/unused");
  });
});

describe("schema-valued positions are all visited", () => {
  it("collects nodes at every schema-valued position, in document order", () => {
    const schema: JsonValue = {
      $defs: { shared: { type: "string" } },
      type: "object",
      properties: { a: { type: "integer" } },
      patternProperties: { "^b": { type: "boolean" } },
      additionalProperties: { type: "number" },
      items: { type: "string" },
      prefixItems: [{ type: "null" }],
      allOf: [{ type: "object" }],
      anyOf: [{ type: "array" }],
      oneOf: [{ not: { type: "string" } }],
      not: { type: "boolean" },
    };
    expect(pointersOf(collectSchemaNodes(schema))).toEqual([
      "",
      "/$defs/shared",
      "/properties/a",
      "/patternProperties/^b",
      "/additionalProperties",
      "/items",
      "/prefixItems/0",
      "/allOf/0",
      "/anyOf/0",
      "/oneOf/0",
      "/oneOf/0/not",
      "/not",
    ]);
  });

  it("visits boolean schemas and boolean additionalProperties/items", () => {
    const schema: JsonValue = {
      type: "object",
      properties: { a: true, b: false },
      additionalProperties: false,
      items: true,
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(pointersOf(collectSchemaNodes(schema))).toEqual([
      "",
      "/properties/a",
      "/properties/b",
      "/additionalProperties",
      "/items",
    ]);
  });

  it("escapes JSON Pointer tokens (~ -> ~0, / -> ~1) in collected pointers", () => {
    const schema: JsonValue = {
      type: "object",
      properties: {
        "a/b": { type: "string" },
        "c~d": { type: "number" },
      },
    };
    expect(pointersOf(collectSchemaNodes(schema))).toEqual([
      "",
      "/properties/a~1b",
      "/properties/c~0d",
    ]);
  });

  it("walkSchema visits nodes in document (pre-order) order", () => {
    const schema: JsonValue = {
      properties: { a: { allOf: [{ type: "string" }] }, b: { type: "number" } },
    };
    const seen: string[] = [];
    walkSchema(schema, (_node, pointer) => {
      seen.push(pointer);
    });
    expect(seen).toEqual(["", "/properties/a", "/properties/a/allOf/0", "/properties/b"]);
  });
});

describe("type-less type-specific keywords", () => {
  it("a schema with type-specific keywords but no type is supported", () => {
    for (const schema of [
      { minimum: 5 },
      { minLength: 2, maxLength: 10 },
      { minItems: 1, uniqueItems: true },
      { minProperties: 1, required: ["a"] },
      { pattern: "^a+$" },
      { multipleOf: 2 },
    ] as JsonValue[]) {
      expect(scanSchema(schema, "LEFT")).toEqual([]);
    }
  });

  it("type as a single type or a type array is supported", () => {
    expect(scanSchema({ type: "string" }, "LEFT")).toEqual([]);
    expect(scanSchema({ type: ["string", "null"] }, "LEFT")).toEqual([]);
  });
});

describe("unsupported keywords fail closed", () => {
  it("flags every explicitly unsupported keyword at the root", () => {
    for (const keyword of UNSUPPORTED_KEYWORDS) {
      const schema = { [keyword]: {} } as JsonValue;
      const issues = scanSchema(schema, "LEFT");
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        side: "LEFT",
        schemaPointer: `/${keyword}`,
        keyword,
      });
      expect(issues[0].reason).toContain("unsupported");
    }
  });

  it("flags an unregistered/custom keyword exactly like an unsupported one", () => {
    const schema: JsonValue = { type: "string", "x-custom-check": true };
    const issues = scanSchema(schema, "LEFT");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      schemaPointer: "/x-custom-check",
      keyword: "x-custom-check",
    });
    expect(issues[0].reason).toContain("not in the frozen supported subset");
  });

  it("flags unsupported keywords nested in properties / allOf / not with exact pointers", () => {
    const schema: JsonValue = {
      type: "object",
      properties: {
        a: { type: "string", format: "email" },
        b: { allOf: [{ if: { type: "string" } }] },
      },
      not: { contains: { type: "number" } },
    };
    const issues = scanSchema(schema, "LEFT");
    expect(issues.map((i) => i.schemaPointer).sort()).toEqual([
      "/not/contains",
      "/properties/a/format",
      "/properties/b/allOf/0/if",
    ]);
    expect(issues.map((i) => i.keyword).sort()).toEqual([
      "contains",
      "format",
      "if",
    ]);
  });

  it("flags format with no best-effort exception", () => {
    expect(scanSchema({ type: "string", format: "email" }, "RIGHT")).toEqual([
      expect.objectContaining({
        side: "RIGHT",
        schemaPointer: "/format",
        keyword: "format",
      }),
    ]);
  });

  it("does not flag supported annotation keywords", () => {
    const schema: JsonValue = {
      type: "string",
      title: "t",
      description: "d",
      $comment: "c",
      default: "x",
      examples: ["y"],
      deprecated: true,
      readOnly: true,
      writeOnly: false,
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
  });
});

describe("$schema dialect", () => {
  it("accepts absent $schema as Draft 2020-12 (ADR-001)", () => {
    expect(scanSchema({ type: "string" }, "LEFT")).toEqual([]);
  });

  it("accepts the 2020-12 URI with and without a trailing #", () => {
    expect(scanSchema({ $schema: DIALECT, type: "string" }, "LEFT")).toEqual([]);
    expect(
      scanSchema({ $schema: `${DIALECT}#`, type: "string" }, "LEFT"),
    ).toEqual([]);
  });

  it("flags every other dialect URI as unsupported", () => {
    for (const uri of [
      "http://json-schema.org/draft-04/schema#",
      "http://json-schema.org/draft-06/schema#",
      "http://json-schema.org/draft-07/schema#",
      "https://json-schema.org/draft/2019-09/schema",
      "https://example.com/some-other-dialect",
    ]) {
      const issues = scanSchema({ $schema: uri, type: "string" }, "LEFT");
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        schemaPointer: "/$schema",
        keyword: "$schema",
      });
    }
  });

  it("flags a non-string $schema and a nested non-2020-12 $schema", () => {
    expect(scanSchema({ $schema: 42 }, "LEFT")).toHaveLength(1);
    expect(
      scanSchema(
        {
          type: "object",
          properties: {
            a: { $schema: "http://json-schema.org/draft-07/schema#", type: "string" },
          },
        },
        "LEFT",
      ),
    ).toEqual([
      expect.objectContaining({
        schemaPointer: "/properties/a/$schema",
        keyword: "$schema",
      }),
    ]);
  });
});

describe("$id / $anchor (ADR-001 amendment 2026-12-04 — UNSUPPORTED)", () => {
  it("rejects $id and $anchor declarations as UNSUPPORTED", () => {
    const schema: JsonValue = {
      $id: "https://example.com/root",
      $anchor: "root",
      type: "object",
      properties: {
        a: { $id: "https://example.com/a", $anchor: "a", type: "string" },
      },
    };
    // FIX-R1-02b flips this test: FIX-R1-02 reverses the original
    // ADR-001 §3 decision (R1 P1-R1-02). PROJECT_BOOK §5.1 names neither
    // keyword, and a nested $id would change the resolution base for
    // inner $refs, which the frozen root-based ref checks do not model.
    // Every $id/$anchor in a schema (keyword) position — root or
    // nested — fails closed at the support pre-check.
    const issues = scanSchema(schema, "LEFT");
    expect(issues).toHaveLength(4);
    expect(issues.map((i) => i.schemaPointer).sort()).toEqual([
      "/$anchor",
      "/$id",
      "/properties/a/$anchor",
      "/properties/a/$id",
    ]);
    expect(issues.map((i) => i.keyword).sort()).toEqual([
      "$anchor",
      "$anchor",
      "$id",
      "$id",
    ]);
    expect(issues.every((i) => i.side === "LEFT")).toBe(true);
  });
});

describe("$ref handling", () => {
  it("accepts local JSON Pointer $refs", () => {
    const schema: JsonValue = {
      $defs: { shared: { type: "string" } },
      $ref: "#/$defs/shared",
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(collectRefs(schema)).toEqual([
      { pointer: "/$ref", ref: "#/$defs/shared", targetPointer: "/$defs/shared" },
    ]);
  });

  it("a root $ref '#' is a self-reference cycle, not an accepted reference (see $ref cycles suite)", () => {
    expect(findCyclicRefs({ $ref: "#" })).toEqual([
      { pointer: "/$ref", ref: "#" },
    ]);
  });

  it("flags remote $refs and plain-name fragment $refs as unsupported", () => {
    for (const ref of [
      "https://example.com/schema.json",
      "https://example.com/schema.json#/$defs/a",
      "other.json",
      "other.json#/foo",
      "#foo",
      "#/$defs/a",
    ]) {
      if (ref === "#/$defs/a") {
        continue; // local pointer: covered by the accepts case
      }
      const issues = scanSchema({ $ref: ref }, "LEFT");
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        schemaPointer: "/$ref",
        keyword: "$ref",
      });
    }
  });

  it("flags a non-string $ref", () => {
    expect(scanSchema({ $ref: 42 }, "LEFT")).toEqual([
      expect.objectContaining({ schemaPointer: "/$ref", keyword: "$ref" }),
    ]);
  });

  it("collects $refs in document order, including nested ones", () => {
    const schema: JsonValue = {
      $defs: { a: { type: "string" }, b: { type: "number" } },
      allOf: [{ $ref: "#/$defs/a" }, { $ref: "#/$defs/b" }],
      properties: { x: { $ref: "#/$defs/a" } },
    };
    expect(collectRefs(schema).map((r) => r.pointer)).toEqual([
      "/allOf/0/$ref",
      "/allOf/1/$ref",
      "/properties/x/$ref",
    ]);
  });
});

describe("$ref cycles (book §5.2)", () => {
  it("flags a direct self-reference", () => {
    const schema: JsonValue = { $ref: "#" };
    expect(findCyclicRefs(schema)).toEqual([
      { pointer: "/$ref", ref: "#" },
    ]);
    expect(scanSchema(schema, "LEFT")).toEqual([
      expect.objectContaining({ keyword: "$ref" }),
    ]);
  });

  it("flags an A<->B cycle through $defs", () => {
    const schema: JsonValue = {
      $defs: {
        a: { $ref: "#/$defs/b" },
        b: { $ref: "#/$defs/a" },
      },
      $ref: "#/$defs/a",
    };
    const cyclic = findCyclicRefs(schema);
    expect(cyclic.map((c) => c.pointer).sort()).toEqual([
      "/$defs/a/$ref",
      "/$defs/b/$ref",
      "/$ref",
    ]);
  });

  it("flags a cycle through properties (not only top-level $refs)", () => {
    const schema: JsonValue = {
      $defs: {
        node: {
          type: "object",
          properties: { child: { $ref: "#/$defs/node" } },
        },
      },
      $ref: "#/$defs/node",
    };
    const cyclic = findCyclicRefs(schema);
    expect(cyclic.map((c) => c.pointer).sort()).toEqual([
      "/$defs/node/properties/child/$ref",
      "/$ref",
    ]);
  });

  it("does not flag shared (diamond) references with no cycle", () => {
    const schema: JsonValue = {
      $defs: { shared: { type: "string" } },
      allOf: [{ $ref: "#/$defs/shared" }],
      properties: { a: { $ref: "#/$defs/shared" } },
    };
    expect(findCyclicRefs(schema)).toEqual([]);
    expect(scanSchema(schema, "LEFT")).toEqual([]);
  });

  it("does not flag a cycle purely inside unreferenced $defs", () => {
    const schema: JsonValue = {
      type: "string",
      $defs: {
        a: { $ref: "#/$defs/b" },
        b: { $ref: "#/$defs/a" },
      },
    };
    expect(findCyclicRefs(schema)).toEqual([]);
    expect(scanSchema(schema, "LEFT")).toEqual([]);
  });

  it("does not flag a ref chain that terminates", () => {
    const schema: JsonValue = {
      $defs: {
        a: { $ref: "#/$defs/b" },
        b: { type: "string" },
      },
      $ref: "#/$defs/a",
    };
    expect(findCyclicRefs(schema)).toEqual([]);
    expect(scanSchema(schema, "LEFT")).toEqual([]);
  });
});

describe("dangling $refs (compile-time INVALID_SCHEMA, not scan issues)", () => {
  it("reports a $ref to a missing target", () => {
    const schema: JsonValue = { $ref: "#/$defs/missing" };
    expect(findDanglingRefs(schema)).toEqual([
      expect.objectContaining({ pointer: "/$ref", ref: "#/$defs/missing" }),
    ]);
    // scanSchema does not report it: it is a compile-time question.
    expect(scanSchema(schema, "LEFT")).toEqual([]);
  });

  it("reports a $ref into data (not a schema node)", () => {
    const schema: JsonValue = {
      type: "string",
      enum: ["a", "b"],
      $ref: "#/enum/0",
    };
    expect(findDanglingRefs(schema)).toHaveLength(1);
  });

  it("reports a $ref to the properties map itself (not a schema)", () => {
    const schema: JsonValue = {
      type: "object",
      properties: { a: { type: "string" } },
      $ref: "#/properties",
    };
    expect(findDanglingRefs(schema)).toHaveLength(1);
  });

  it("does not report resolvable refs to schema nodes", () => {
    const schema: JsonValue = {
      type: "object",
      properties: { a: { type: "string" } },
      $ref: "#/properties/a",
    };
    expect(findDanglingRefs(schema)).toEqual([]);
  });

  it("does not list remote refs as dangling (they are scan issues)", () => {
    const schema: JsonValue = { $ref: "https://example.com/s.json" };
    expect(findDanglingRefs(schema)).toEqual([]);
    expect(scanSchema(schema, "LEFT")).toHaveLength(1);
  });
});

describe("non-finite numbers (book §5.3)", () => {
  it("flags Infinity in a numeric keyword", () => {
    const schema = { minimum: Number.POSITIVE_INFINITY } as JsonValue;
    const issues = scanSchema(schema, "LEFT");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      schemaPointer: "/minimum",
      keyword: "minimum",
    });
    expect(findNonFiniteNumbers(schema)).toEqual([
      { pointer: "/minimum", keyword: "minimum", value: Number.POSITIVE_INFINITY },
    ]);
  });

  it("flags -Infinity / NaN inside data values too", () => {
    const schema = {
      const: Number.NEGATIVE_INFINITY,
      enum: [1, Number.NaN],
    } as JsonValue;
    expect(findNonFiniteNumbers(schema)).toHaveLength(2);
    expect(scanSchema(schema, "LEFT")).toHaveLength(2);
  });

  // FIX-R1-03: the old expectation ("finite numbers, even very large
  // ones, are never flagged") encoded the T003 decision that R1
  // refuted: JSON.parse merges 9007199254740992 and 9007199254740993,
  // so precision loss CAN produce a left/right difference. The
  // domain is now the safe integers (|value| <= 2^53-1); 1e308 is an
  // integer-valued double far outside it, so it is flagged too.
  it("flags integer-valued numbers outside the safe-integer domain", () => {
    const schema: JsonValue = {
      minimum: 1e308,
      maximum: -1e308,
      const: 9007199254740993,
    };
    const issues = scanSchema(schema, "LEFT");
    expect(issues).toHaveLength(3);
    expect(findUnsafeIntegers(schema)).toHaveLength(3);
  });

  it("accepts safe-integer boundaries and ordinary finite numbers", () => {
    const schema: JsonValue = {
      minimum: 9007199254740991,
      maximum: -9007199254740991,
      const: 0.1,
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(findUnsafeIntegers(schema)).toEqual([]);
  });
});

describe("pattern length (book §5.3)", () => {
  it("flags a pattern longer than 128 characters", () => {
    const schema: JsonValue = { type: "string", pattern: "a".repeat(129) };
    const issues = scanSchema(schema, "LEFT");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      schemaPointer: "/pattern",
      keyword: "pattern",
    });
  });

  it("accepts a pattern of exactly 128 characters", () => {
    expect(
      scanSchema({ type: "string", pattern: "a".repeat(128) }, "LEFT"),
    ).toEqual([]);
  });

  // FIX-R1-01: patternProperties KEYS are regular expressions (book
  // §5.3) and take the same 128-character limit as `pattern`.
  // Previously a 129-char key returned zero issues from both scanners.
  it("accepts a short patternProperties regex key", () => {
    const schema: JsonValue = {
      type: "object",
      patternProperties: { "^a+$": { type: "string" } },
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
  });

  it("accepts a patternProperties regex key of exactly 128 characters", () => {
    const schema: JsonValue = {
      type: "object",
      patternProperties: { ["a".repeat(128)]: { type: "string" } },
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
  });

  it("flags a patternProperties regex key longer than 128 characters", () => {
    const key = "a".repeat(129);
    const schema: JsonValue = {
      type: "object",
      patternProperties: { [key]: { type: "string" } },
    };
    for (const issues of [
      scanSchema(schema, "LEFT"),
      analyzeSupport(schema, "LEFT"),
    ]) {
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        schemaPointer: `/patternProperties/${key}`,
        keyword: "patternProperties",
      });
      expect(issues[0]?.reason).toContain(
        "Regular expression is 129 characters; limit is 128 (book §5.3).",
      );
    }
  });

  it("flags the R1 counterexample verbatim: a 129-char patternProperties key", () => {
    // GPT R1 P1-R1-01: a 129-char patternProperties key returned [] from
    // the frozen scanSchema(); it must now fail closed like `pattern`.
    const key = `^${"a".repeat(128)}`;
    expect(key).toHaveLength(129);
    const schema: JsonValue = {
      type: "object",
      patternProperties: { [key]: { type: "string" } },
    };
    const scanned = scanSchema(schema, "LEFT");
    expect(scanned).toHaveLength(1);
    expect(scanned[0]).toMatchObject({
      schemaPointer: `/patternProperties/${key}`,
      keyword: "patternProperties",
    });
    expect(analyzeSupport(schema, "LEFT")).toHaveLength(1);
  });

  it("does not flag long properties or $defs names (ordinary strings, not regexes)", () => {
    const schema: JsonValue = {
      type: "object",
      properties: { ["a".repeat(129)]: { type: "string" } },
      $defs: { ["b".repeat(129)]: { type: "string" } },
    };
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
  });
});

describe("malformed schema nodes", () => {
  it("flags a non-object root schema", () => {
    for (const bad of ["x", 42, null, ["a"]] as JsonValue[]) {
      const issues = scanSchema(bad, "LEFT");
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        schemaPointer: "",
        keyword: "$schema",
      });
    }
  });

  it("accepts boolean root schemas", () => {
    expect(scanSchema(true, "LEFT")).toEqual([]);
    expect(scanSchema(false, "LEFT")).toEqual([]);
  });

  it("flags a non-schema value where a schema is expected, at any position", () => {
    const schema: JsonValue = {
      type: "object",
      properties: { a: "string" },
      additionalProperties: 42,
      items: "x",
      allOf: ["y"],
    };
    const issues = scanSchema(schema, "LEFT");
    expect(issues.map((i) => i.schemaPointer).sort()).toEqual([
      "/additionalProperties",
      "/allOf/0",
      "/items",
      "/properties/a",
    ]);
  });

  it("does not report a non-object properties map (Ajv rejects it at compile time instead)", () => {
    // Mirrors analyzeSupport(): a malformed container holds no schema
    // entries, so the scan has nothing to judge; compilePair() throws
    // INVALID_SCHEMA for it (see validator.test.ts).
    const schema = { type: "object", properties: "x" } as JsonValue;
    expect(scanSchema(schema, "LEFT")).toEqual([]);
    expect(scanSchema({ allOf: {} } as JsonValue, "LEFT")).toEqual([]);
  });
});

describe("scanSchemaPair", () => {
  it("tags issues with their side", () => {
    const issues = scanSchemaPair(
      { type: "string", format: "email" },
      { type: "string", if: {} },
    );
    expect(issues).toHaveLength(2);
    expect(issues[0].side).toBe("LEFT");
    expect(issues[1].side).toBe("RIGHT");
  });

  it("returns no issues for two clean schemas", () => {
    expect(
      scanSchemaPair({ type: "string" }, { type: "number" }),
    ).toEqual([]);
  });
});

describe("scanSchema is a superset of T002 analyzeSupport", () => {
  const corpus: JsonValue[] = [
    { type: "string" },
    true,
    false,
    { type: "object", properties: { a: { type: "string", format: "email" } } },
    { type: "string", "x-weird": 1, if: {}, contains: {} },
    { $schema: "http://json-schema.org/draft-07/schema#", type: "string" },
    { $schema: 42 },
    { $ref: "https://example.com/s.json" },
    { $ref: "#anchor" },
    { $ref: 42 },
    { type: "string", pattern: "b".repeat(200) },
    { $defs: { u: { format: "date" } }, type: "string" },
    { $ref: "#/$defs/a", $defs: { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } } },
    { $defs: { node: { type: "object", properties: { c: { $ref: "#/$defs/node" } } } }, $ref: "#/$defs/node" },
    { type: "object", properties: { a: "not-a-schema" } },
    { type: "object", additionalProperties: "not-a-schema" },
    "not-a-schema",
    42,
    { type: "object", properties: { payload: { const: { format: "email", if: {} } } } },
    { minimum: Number.POSITIVE_INFINITY },
    { const: { properties: { if: { type: "string" } } } },
    { allOf: [{ type: "string" }, { unevaluatedItems: true }] },
    { not: { dependentRequired: { a: ["b"] } } },
  ];

  it("reports every issue analyzeSupport reports (same side, pointer, keyword)", () => {
    for (const schema of corpus) {
      for (const side of ["LEFT", "RIGHT"] as const) {
        const frozen = analyzeSupport(schema, side);
        const scanned = scanSchema(schema, side);
        for (const issue of frozen) {
          expect(
            scanned.some(
              (s) =>
                s.side === issue.side &&
                s.schemaPointer === issue.schemaPointer &&
                s.keyword === issue.keyword,
            ),
            `scanSchema missed analyzeSupport issue ${JSON.stringify(issue)} for schema ${JSON.stringify(schema)}`,
          ).toBe(true);
        }
      }
    }
  });

  it("agrees with analyzeSupport that data-only schemas are clean", () => {
    const schema: JsonValue = {
      const: { format: "email", if: {}, $ref: "https://example.com/x" },
      enum: [{ contains: {} }],
    };
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
    expect(scanSchema(schema, "LEFT")).toEqual([]);
  });
});
