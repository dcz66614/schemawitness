import { describe, expect, it } from "vitest";

import {
  analyzeSupport,
  analyzeSupportPair,
  ANNOTATION_KEYWORDS,
  checkCaseCount,
  checkInstanceLimits,
  checkSchemaLimits,
  classifyKeyword,
  DATA_VALUED_KEYWORDS,
  DEFAULT_CASE_COUNT,
  DEFAULT_SEED,
  isResourceLimitIssue,
  isSupportedKeyword,
  isUnsupportedKeyword,
  LIMITS,
  limitViolationToSupportIssue,
  MAX_CASE_COUNT,
  precheckPair,
  SCHEMA_VALUED_KEYWORDS,
  SUPPORTED_DIALECT,
  SUPPORTED_KEYWORDS,
  supportStatusForIssues,
  UNSUPPORTED_KEYWORDS,
} from "../../src/core/support-profile.js";
import type { JsonValue } from "../../src/core/types.js";

// P039-T002 support-matrix tests. Authority: PROJECT_BOOK.md §5.1/§5.2
// (keyword tables) and §5.3 (fixed limits). Every keyword in the book's
// tables is asserted here; any later change to the matrix must change
// these tests deliberately, with an ADR.

describe("frozen limits (book §5.3)", () => {
  it("freezes schema/instance/depth/node/regex limits", () => {
    expect(LIMITS.schemaMaxBytes).toBe(256 * 1024);
    expect(LIMITS.instanceMaxBytes).toBe(64 * 1024);
    expect(LIMITS.maxDepth).toBe(64);
    expect(LIMITS.schemaMaxNodes).toBe(10_000);
    expect(LIMITS.regexMaxChars).toBe(128);
  });

  it("freezes the default seed, default cases and hard cap", () => {
    expect(DEFAULT_SEED).toBe(39001);
    expect(DEFAULT_CASE_COUNT).toBe(2000);
    expect(MAX_CASE_COUNT).toBe(5000);
    expect(LIMITS.defaultCaseCount).toBe(2000);
    expect(LIMITS.maxCaseCount).toBe(5000);
  });

  it("freezes the shrinker budget (book §6.5)", () => {
    expect(LIMITS.shrinkMaxEvaluations).toBe(1000);
    expect(LIMITS.shrinkBudgetMs).toBe(2000);
  });

  it("freezes the dialect", () => {
    expect(SUPPORTED_DIALECT).toBe("2020-12");
  });
});

describe("supported keyword table (book §5.1)", () => {
  const expectedSupported = [
    // Root.
    "$schema",
    // Type.
    "type",
    // Value.
    "const",
    "enum",
    // Numeric.
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    // String.
    "minLength",
    "maxLength",
    "pattern",
    // Array.
    "prefixItems",
    "items",
    "minItems",
    "maxItems",
    "uniqueItems",
    // Object.
    "properties",
    "patternProperties",
    "required",
    "additionalProperties",
    "minProperties",
    "maxProperties",
    // Composition.
    "allOf",
    "anyOf",
    "oneOf",
    "not",
    // Reference.
    "$defs",
    "$ref",
    // Annotation.
    "title",
    "description",
    "$comment",
    "default",
    "examples",
    "deprecated",
    "readOnly",
    "writeOnly",
  ];

  it("contains every book §5.1 keyword", () => {
    for (const keyword of expectedSupported) {
      expect(
        SUPPORTED_KEYWORDS.has(keyword),
        `missing supported keyword: ${keyword}`,
      ).toBe(true);
      expect(classifyKeyword(keyword)).toBe("supported");
      expect(isSupportedKeyword(keyword)).toBe(true);
    }
  });

  it("rejects $id/$anchor as UNSUPPORTED (ADR-001 amendment 2026-12-04, FIX-R1-02)", () => {
    // FIX-R1-02 reverses the original ADR-001 §3 decision: PROJECT_BOOK
    // §5.1 is the sole authority for the support matrix and names
    // neither keyword, and a nested $id would change the resolution
    // base for inner $refs. Both fail closed as UNSUPPORTED.
    expect(SUPPORTED_KEYWORDS.has("$id")).toBe(false);
    expect(SUPPORTED_KEYWORDS.has("$anchor")).toBe(false);
    expect(UNSUPPORTED_KEYWORDS.has("$id")).toBe(true);
    expect(UNSUPPORTED_KEYWORDS.has("$anchor")).toBe(true);
    expect(classifyKeyword("$id")).toBe("unsupported");
    expect(classifyKeyword("$anchor")).toBe("unsupported");
    expect(isSupportedKeyword("$id")).toBe(false);
    expect(isSupportedKeyword("$anchor")).toBe(false);
    expect(isUnsupportedKeyword("$id")).toBe(true);
    expect(isUnsupportedKeyword("$anchor")).toBe(true);
  });

  it("marks annotation keywords as supported with no validation effect", () => {
    for (const keyword of ANNOTATION_KEYWORDS) {
      expect(SUPPORTED_KEYWORDS.has(keyword)).toBe(true);
    }
    expect([...ANNOTATION_KEYWORDS].sort()).toEqual([
      "$comment",
      "default",
      "deprecated",
      "description",
      "examples",
      "readOnly",
      "title",
      "writeOnly",
    ]);
  });

  it("lists exactly the schema-valued positions (book §6.1)", () => {
    expect([...SCHEMA_VALUED_KEYWORDS].sort()).toEqual([
      "$defs",
      "additionalProperties",
      "allOf",
      "anyOf",
      "items",
      "not",
      "oneOf",
      "patternProperties",
      "prefixItems",
      "properties",
    ]);
  });

  it("lists exactly the data-valued keywords (book §6.1)", () => {
    expect([...DATA_VALUED_KEYWORDS].sort()).toEqual([
      "const",
      "default",
      "enum",
      "examples",
    ]);
  });
});

describe("unsupported keyword table (book §5.2)", () => {
  const expectedUnsupported = [
    "$dynamicRef",
    "$dynamicAnchor",
    "unevaluatedProperties",
    "unevaluatedItems",
    "if",
    "then",
    "else",
    "contains",
    "minContains",
    "maxContains",
    "dependentSchemas",
    "dependentRequired",
    "propertyNames",
    "format",
  ];

  it("contains every book §5.2 keyword", () => {
    for (const keyword of expectedUnsupported) {
      expect(
        UNSUPPORTED_KEYWORDS.has(keyword),
        `missing unsupported keyword: ${keyword}`,
      ).toBe(true);
      expect(classifyKeyword(keyword)).toBe("unsupported");
      expect(isUnsupportedKeyword(keyword)).toBe(true);
      expect(isSupportedKeyword(keyword)).toBe(false);
    }
  });

  it("fails closed on unknown/custom keywords", () => {
    for (const keyword of [
      "x-custom",
      "myKeyword",
      "definitions",
      "allOfX",
    ]) {
      expect(classifyKeyword(keyword)).toBe("unknown-custom");
      expect(isSupportedKeyword(keyword)).toBe(false);
    }
  });

  it("never classifies a keyword as both supported and unsupported", () => {
    for (const keyword of SUPPORTED_KEYWORDS) {
      expect(UNSUPPORTED_KEYWORDS.has(keyword)).toBe(false);
    }
  });
});

describe("analyzeSupport: clean schemas pass", () => {
  it("accepts the book §8.1 example schema", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        id: { type: "integer" },
        role: { type: "string" },
      },
      required: ["id", "role"],
      additionalProperties: false,
    };
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
    expect(analyzeSupport(schema, "RIGHT")).toEqual([]);
  });

  it("accepts boolean schemas and an absent $schema (ADR-001)", () => {
    expect(analyzeSupport(true, "LEFT")).toEqual([]);
    expect(analyzeSupport(false, "RIGHT")).toEqual([]);
    expect(analyzeSupport({ type: "string" }, "LEFT")).toEqual([]);
  });

  it("accepts a schema using every supported category", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $defs: { name: { type: "string", minLength: 1 } },
      type: "object",
      properties: {
        name: { $ref: "#/$defs/name" },
        tags: {
          type: "array",
          prefixItems: [{ type: "string" }],
          items: { type: "string" },
          minItems: 0,
          maxItems: 5,
          uniqueItems: true,
        },
        score: {
          type: "number",
          minimum: 0,
          maximum: 100,
          exclusiveMinimum: -1,
          exclusiveMaximum: 101,
          multipleOf: 0.5,
        },
      },
      patternProperties: { "^x-": { type: "string" } },
      required: ["name"],
      additionalProperties: false,
      minProperties: 1,
      maxProperties: 10,
      allOf: [{ type: "object" }],
      anyOf: [{ required: ["name"] }],
      oneOf: [{ required: ["tags"] }],
      not: { required: ["nope"] },
      title: "Example",
      description: "An example.",
      $comment: "annotation",
      default: { name: "x" },
      examples: [{ name: "y" }],
      deprecated: false,
      readOnly: true,
      writeOnly: false,
      const: { type: "object" },
      enum: ["a", "b"],
    };
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
  });
});

describe("analyzeSupport: unsupported keywords fail closed", () => {
  it("flags format with no best-effort validation", () => {
    const issues = analyzeSupport(
      { type: "string", format: "email" },
      "LEFT",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      side: "LEFT",
      schemaPointer: "/format",
      keyword: "format",
    });
  });

  it("flags every §5.2 unsupported keyword wherever it appears", () => {
    const cases: Array<[string, JsonValue]> = [
      ["if", { if: { type: "string" }, then: { minLength: 1 } }],
      ["contains", { type: "array", contains: { type: "number" } }],
      [
        "dependentRequired",
        { dependentRequired: { a: ["b"] } },
      ],
      [
        "unevaluatedProperties",
        { unevaluatedProperties: false },
      ],
      ["propertyNames", { propertyNames: { maxLength: 5 } }],
      ["$dynamicRef", { $dynamicRef: "#foo" }],
      ["$dynamicAnchor", { $dynamicAnchor: "foo" }],
    ];
    for (const [keyword, schema] of cases) {
      const issues = analyzeSupport(schema, "RIGHT");
      expect(
        issues.some((i) => i.keyword === keyword),
        `expected an issue for ${keyword}`,
      ).toBe(true);
      expect(issues.every((i) => i.side === "RIGHT")).toBe(true);
    }
  });

  it("flags unknown/custom keywords instead of skipping them", () => {
    const issues = analyzeSupport(
      { type: "object", "x-vendor-rule": true },
      "LEFT",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.keyword).toBe("x-vendor-rule");
    expect(issues[0]?.schemaPointer).toBe("/x-vendor-rule");
  });

  it("flags unsupported keywords nested inside composition and $defs", () => {
    const schema = {
      allOf: [{ type: "string", format: "date" }],
      $defs: { bad: { if: { type: "string" } } },
    };
    const issues = analyzeSupport(schema, "LEFT");
    const keywords = issues.map((i) => i.keyword).sort();
    expect(keywords).toEqual(["format", "if"]);
    expect(issues.map((i) => i.schemaPointer).sort()).toEqual([
      "/$defs/bad/if",
      "/allOf/0/format",
    ]);
  });

  it("reports the JSON Pointer of a nested issue", () => {
    const issues = analyzeSupport(
      { properties: { a: { properties: { b: { format: "uri" } } } } },
      "LEFT",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.schemaPointer).toBe("/properties/a/properties/b/format");
  });
});

describe("analyzeSupport: Schema/Data boundary (book §6.1)", () => {
  it("does not recurse const/enum/default/examples values", () => {
    const schema = {
      type: "object",
      properties: {
        payload: {
          const: {
            properties: { patternProperties: { type: "string" } },
            format: "email",
            if: { type: "string" },
          },
          enum: [{ format: "date", contains: { type: "number" } }],
          default: { unevaluatedProperties: false },
          examples: [{ dependentRequired: { a: ["b"] } }],
        },
      },
    };
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
  });

  it("treats a property literally named patternProperties as data", () => {
    const schema = {
      type: "object",
      properties: {
        patternProperties: { type: "string", format: "email" },
      },
    };
    // The field NAME is ordinary; its VALUE is a schema, so `format`
    // inside the value is still a real keyword issue — but the name
    // itself must not be treated as the patternProperties keyword.
    const issues = analyzeSupport(schema, "LEFT");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.schemaPointer).toBe(
      "/properties/patternProperties/format",
    );
  });

  it("scans unreferenced $defs for support issues without applying them", () => {
    const schema = {
      type: "string",
      $defs: { unused: { format: "email" } },
    };
    const issues = analyzeSupport(schema, "LEFT");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.schemaPointer).toBe("/$defs/unused/format");
  });
});

describe("analyzeSupport: dialects and references", () => {
  it("rejects non-2020-12 $schema values", () => {
    for (const uri of [
      "http://json-schema.org/draft-07/schema#",
      "http://json-schema.org/draft-04/schema#",
      "https://json-schema.org/draft/2019-09/schema",
      "https://example.com/custom/schema",
    ]) {
      const issues = analyzeSupport({ $schema: uri, type: "string" }, "LEFT");
      expect(issues).toHaveLength(1);
      expect(issues[0]?.keyword).toBe("$schema");
    }
  });

  it("accepts the 2020-12 $schema URI with or without trailing #", () => {
    expect(
      analyzeSupport(
        { $schema: "https://json-schema.org/draft/2020-12/schema", type: "string" },
        "LEFT",
      ),
    ).toEqual([]);
    expect(
      analyzeSupport(
        { $schema: "https://json-schema.org/draft/2020-12/schema#", type: "string" },
        "LEFT",
      ),
    ).toEqual([]);
  });

  it("rejects remote $refs", () => {
    const issues = analyzeSupport(
      { $ref: "https://example.com/schema.json" },
      "LEFT",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.keyword).toBe("$ref");
    expect(issues[0]?.schemaPointer).toBe("/$ref");
  });

  it("rejects plain-name fragment $refs (not JSON Pointers)", () => {
    const issues = analyzeSupport({ $ref: "#foo" }, "RIGHT");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.keyword).toBe("$ref");
  });

  it("accepts local JSON Pointer $refs", () => {
    const schema = {
      $defs: { s: { type: "string" } },
      $ref: "#/$defs/s",
    };
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
  });

  it("rejects cyclic $refs", () => {
    const selfRef = { $ref: "#" };
    expect(analyzeSupport(selfRef, "LEFT")).toEqual([
      expect.objectContaining({
        keyword: "$ref",
        schemaPointer: "/$ref",
        reason: expect.stringContaining("Cyclic"),
      }),
    ]);

    const mutual: JsonValue = {
      $defs: {
        a: { $ref: "#/$defs/b" },
        b: { $ref: "#/$defs/a" },
      },
    };
    const issues = analyzeSupport(mutual, "RIGHT");
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.keyword === "$ref")).toBe(true);
  });

  it("does not flag an acyclic $ref chain", () => {
    const schema = {
      $defs: {
        a: { type: "string" },
        b: { $ref: "#/$defs/a" },
      },
      $ref: "#/$defs/b",
    };
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
  });
});

describe("analyzeSupport: regex limit", () => {
  it("flags a pattern longer than 128 chars", () => {
    const issues = analyzeSupport({ pattern: "a".repeat(129) }, "LEFT");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.keyword).toBe("pattern");
  });

  it("accepts a 128-char pattern", () => {
    expect(analyzeSupport({ pattern: "a".repeat(128) }, "LEFT")).toEqual([]);
  });
});

describe("analyzeSupportPair and precheckPair", () => {
  it("tags each side's issues with the correct side", () => {
    const issues = analyzeSupportPair(
      { format: "email" },
      { if: { type: "string" } },
    );
    expect(issues).toHaveLength(2);
    expect(issues.map((i) => `${i.side}:${i.keyword}`).sort()).toEqual([
      "LEFT:format",
      "RIGHT:if",
    ]);
  });

  it("returns SUPPORTED for a clean pair", () => {
    const { issues, status } = precheckPair({ type: "string" }, { type: "number" });
    expect(issues).toEqual([]);
    expect(status).toBe("SUPPORTED");
  });

  it("returns UNSUPPORTED when either side has an issue", () => {
    const { status } = precheckPair({ format: "email" }, { type: "string" });
    expect(status).toBe("UNSUPPORTED");
  });

  it("returns RESOURCE_LIMIT when a schema exceeds a limit", () => {
    const deep: { [key: string]: JsonValue } = { type: "string" };
    let cursor: { [key: string]: JsonValue } = deep;
    for (let i = 0; i < 70; i += 1) {
      const next: { [key: string]: JsonValue } = { type: "string" };
      cursor.properties = { child: next };
      cursor = next;
    }
    const { issues, status } = precheckPair(deep, { type: "string" });
    expect(status).toBe("RESOURCE_LIMIT");
    expect(issues.some(isResourceLimitIssue)).toBe(true);
  });
});

describe("resource limit checks (book §5.3)", () => {
  it("flags a schema over 256 KiB", () => {
    const big = { type: "string", description: "x".repeat(256 * 1024) };
    const violations = checkSchemaLimits(big);
    expect(violations.some((v) => v.limit === "SCHEMA_BYTES")).toBe(true);
  });

  it("flags schema depth over 64 and passes depth 64", () => {
    const build = (depth: number): JsonValue => {
      const root: { [key: string]: JsonValue } = { type: "string" };
      let cursor: { [key: string]: JsonValue } = root;
      // Each nesting level adds one object + one "properties" level;
      // build a chain of single-property objects of the given depth.
      for (let i = 1; i < depth; i += 1) {
        const next: { [key: string]: JsonValue } = { type: "string" };
        cursor.properties = { child: next };
        cursor = next;
      }
      return root;
    };
    // Depth counts every JSON value: root(1) + per level properties(1)
    // + child object(1) + leaf type value(1)… assert relative behaviour.
    expect(checkSchemaLimits(build(10))).toEqual([]);
    expect(
      checkSchemaLimits(build(40)).some((v) => v.limit === "SCHEMA_DEPTH"),
    ).toBe(true);
  });

  it("flags a schema with more than 10,000 nodes", () => {
    const many: { [key: string]: JsonValue } = { properties: {} };
    const props = many.properties as { [key: string]: JsonValue };
    for (let i = 0; i < 6000; i += 1) {
      props[`p${i}`] = { type: "string" };
    }
    const violations = checkSchemaLimits(many);
    expect(violations.some((v) => v.limit === "SCHEMA_NODES")).toBe(true);
  });

  it("flags an instance over 64 KiB or depth 64", () => {
    const big = "x".repeat(64 * 1024 + 1);
    expect(
      checkInstanceLimits(big).some((v) => v.limit === "INSTANCE_BYTES"),
    ).toBe(true);
    let deep: unknown = "leaf";
    for (let i = 0; i < 70; i += 1) {
      deep = [deep];
    }
    expect(
      checkInstanceLimits(deep as never).some(
        (v) => v.limit === "INSTANCE_DEPTH",
      ),
    ).toBe(true);
    expect(checkInstanceLimits({ a: [1, 2, 3] })).toEqual([]);
  });

  it("flags case counts above the 5,000 hard cap and below 1", () => {
    expect(checkCaseCount(5000)).toEqual([]);
    expect(checkCaseCount(5001)).toHaveLength(1);
    expect(checkCaseCount(5001)[0]?.limit).toBe("CASE_COUNT");
    expect(checkCaseCount(0)).toHaveLength(1);
    expect(checkCaseCount(1.5)).toHaveLength(1);
  });
});

describe("support status mapping", () => {
  it("maps $resource issues to RESOURCE_LIMIT with precedence", () => {
    const resource = limitViolationToSupportIssue(
      { limit: "SCHEMA_BYTES", pointer: "", detail: "too big" },
      "LEFT",
    );
    expect(resource.keyword).toBe("$resource");
    expect(resource.reason.startsWith("RESOURCE_LIMIT: ")).toBe(true);
    expect(isResourceLimitIssue(resource)).toBe(true);
    expect(
      supportStatusForIssues([
        { side: "LEFT", schemaPointer: "/format", keyword: "format", reason: "x" },
        resource,
      ]),
    ).toBe("RESOURCE_LIMIT");
  });

  it("maps plain issues to UNSUPPORTED and empty to SUPPORTED", () => {
    expect(
      supportStatusForIssues([
        { side: "RIGHT", schemaPointer: "/if", keyword: "if", reason: "x" },
      ]),
    ).toBe("UNSUPPORTED");
    expect(supportStatusForIssues([])).toBe("SUPPORTED");
  });
});

describe("$id / $anchor rejection (ADR-001 amendment 2026-12-04, FIX-R1-02)", () => {
  // R1 P1-R1-02 deterministic counterexample, reconstructed verbatim:
  // root $defs holds plain B/C as root pointer targets; $defs/A declares
  // a nested $id (a new Schema Resource); A-internal B refs C and C refs
  // B; the root refs A, so the cycle is reachable. On the frozen code
  // every check returned [] — the bypass. After the fix the schema must
  // be rejected at the support pre-check (the $id keyword itself).
  const NESTED_ID_SCHEMA: JsonValue = {
    $defs: {
      A: {
        $id: "https://example.com/A",
        $defs: {
          B: { $ref: "#/$defs/C" },
          C: { $ref: "#/$defs/B" },
        },
        $ref: "#/$defs/B",
      },
      B: { type: "string" },
      C: { type: "number" },
    },
    $ref: "#/$defs/A",
  };

  it("rejects GPT's nested-$id counterexample (R1 P1-R1-02)", () => {
    const issues = analyzeSupport(NESTED_ID_SCHEMA, "LEFT");
    expect(
      issues.some(
        (i) => i.keyword === "$id" && i.schemaPointer === "/$defs/A/$id",
      ),
      `expected a $id issue, got ${JSON.stringify(issues)}`,
    ).toBe(true);
    expect(
      supportStatusForIssues(issues),
    ).toBe("UNSUPPORTED");
    expect(
      precheckPair(NESTED_ID_SCHEMA, { type: "string" }).status,
    ).toBe("UNSUPPORTED");
  });

  it("rejects a root-level $id", () => {
    const issues = analyzeSupport(
      { $id: "https://example.com/root", type: "string" },
      "LEFT",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      side: "LEFT",
      schemaPointer: "/$id",
      keyword: "$id",
    });
  });

  it("rejects a root-level $anchor", () => {
    const issues = analyzeSupport(
      { $anchor: "root", type: "string" },
      "LEFT",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      side: "LEFT",
      schemaPointer: "/$anchor",
      keyword: "$anchor",
    });
  });

  it("rejects $id/$anchor nested inside $defs and properties schemas", () => {
    const issues = analyzeSupport(
      {
        type: "object",
        properties: {
          a: { $id: "https://example.com/a", type: "string" },
        },
        $defs: {
          b: { $anchor: "b", type: "number" },
        },
      },
      "RIGHT",
    );
    expect(issues.map((i) => i.schemaPointer).sort()).toEqual([
      "/$defs/b/$anchor",
      "/properties/a/$id",
    ]);
    expect(issues.map((i) => i.keyword).sort()).toEqual([
      "$anchor",
      "$id",
    ]);
    expect(issues.every((i) => i.side === "RIGHT")).toBe(true);
  });

  it("still accepts $id as an ordinary property name under properties", () => {
    // A field literally named "$id" is NOT a keyword (book §6.1 — same
    // rule as "patternProperties" as a field name).
    const schema: JsonValue = {
      type: "object",
      properties: {
        $id: { type: "string" },
        $anchor: { type: "string" },
      },
    };
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
  });

  it("leaves normal $defs/$ref cases unaffected", () => {
    const schema: JsonValue = {
      $defs: {
        shared: { type: "string" },
        pair: { $ref: "#/$defs/shared" },
      },
      $ref: "#/$defs/pair",
    };
    expect(analyzeSupport(schema, "LEFT")).toEqual([]);
    expect(
      analyzeSupportPair(schema, { type: "number" }),
    ).toEqual([]);
  });
});
