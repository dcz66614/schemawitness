/**
 * P039-T007 schema-diff explanation-hint tests.
 *
 * Authority: PROJECT_BOOK.md §6.6 (structural explanation — three
 * evidence classes), §7 (Witness.failingSideErrors), §8.1 (worked
 * example: {id: 7}, #/required); IMPLEMENTATION_PLAN.md §4
 * P039-T007 card.
 *
 * Invariants under test:
 *   - every hint carries the failing-side error's instancePath,
 *     schemaPath and keyword verbatim (traceability);
 *   - related pointers are actually adjacent to the failure path
 *     (equal / ancestor / descendant / same-node sibling), and
 *     non-adjacent changes are excluded;
 *   - a removed/added schema node is reported once, at its topmost
 *     pointer, with the correct side;
 *   - data-valued keyword contents (const/enum/default) are compared
 *     wholesale and never descended into as schema structure;
 *   - reordering an order-insensitive array (required/enum/type) is
 *     not a structural change;
 *   - when no adjacent change exists, the hint says so explicitly
 *     and invents nothing;
 *   - no causal-claim wording appears in any hint note or rendered
 *     text — every related-change line carries the "related hints,
 *     not a causal proof" qualification (the banned sameness-claim
 *     word is spelled via join so this file stays clean for
 *     repo-wide sweeps).
 */
import { describe, expect, it } from "vitest";

import { runDifferential } from "../../src/core/differential.js";
import {
  diffSchemas,
  explainWitness,
  formatHint,
  instancePathToSchemaPointer,
  isRelatedPointer,
  NO_RELATED_CHANGE_NOTE,
  SCHEMA_DIFF_QUALIFIER,
  schemaPathToPointer,
  type SchemaDiffHint,
} from "../../src/core/schema-diff.js";
import { compilePair } from "../../src/core/validator.js";
import type {
  CompiledPair,
  JsonValue,
  Witness,
} from "../../src/core/types.js";

/** The banned sameness-claim word, spelled via join so a repo-wide sweep
 *  for it does not flag this guard file itself. */
const BANNED_WORD = ["equiva", "lent"].join("");

/** Phrases that would state or imply a single origin for the
 *  difference — banned everywhere in hint/rendered text. Each phrase
 *  is spelled via join so a repo-wide sweep for it does not flag this
 *  guard file itself. */
const BANNED_PHRASES = [
  ["root", "cause"].join(" "),
  ["caused", "by"].join(" "),
  ["causes", "the"].join(" "),
  ["proves", "that"].join(" "),
  ["is", "the", "cause"].join(" "),
  ["must", "be", "the"].join(" "),
  BANNED_WORD,
];

/** Assert no banned wording in a piece of hint/rendered text. */
function expectNoCausalClaim(text: string): void {
  for (const phrase of BANNED_PHRASES) {
    expect(text.toLowerCase()).not.toContain(phrase);
  }
}

/** Book §8.1 schemas: S1 requires id + role, S2 requires only id. */
const BOOK_LEFT: JsonValue = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    id: { type: "integer" },
    role: { type: "string" },
  },
  required: ["id", "role"],
  additionalProperties: false,
};

const BOOK_RIGHT: JsonValue = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    id: { type: "integer" },
    role: { type: "string" },
  },
  required: ["id"],
  additionalProperties: false,
};

/** Build a minimal hand-made witness around given failing-side errors. */
function makeWitness(
  direction: Witness["direction"],
  errors: Witness["failingSideErrors"],
): Witness {
  return {
    direction,
    originalInstance: { id: 7 },
    minimizedInstance: { id: 7 },
    shrinkStatus: "UNCHANGED",
    shrinkEvaluations: 0,
    minimality: "NOT_MINIMIZED",
    leftValid: direction === "LEFT_ONLY",
    rightValid: direction === "RIGHT_ONLY",
    failingSideErrors: errors,
  };
}

function pairOf(left: JsonValue, right: JsonValue): CompiledPair {
  return compilePair(left, right);
}

describe("book §8.1 worked example end to end", () => {
  it("produces the expected hint for {id: 7} / #/required", () => {
    const pair = pairOf(BOOK_LEFT, BOOK_RIGHT);
    const report = runDifferential(pair, [{ id: 7 }]);
    expect(report.status).toBe("DIFFERENCE_FOUND");
    expect(report.witnesses).toHaveLength(1);
    const witness = report.witnesses[0];
    expect(witness.direction).toBe("RIGHT_ONLY");
    expect(witness.failingSideErrors).toHaveLength(1);
    expect(witness.failingSideErrors[0]).toMatchObject({
      instancePath: "",
      schemaPath: "#/required",
      keyword: "required",
    });

    const hints = explainWitness(pair, witness);
    expect(hints).toHaveLength(1);
    const hint = hints[0];
    // Class 1 + 2: verbatim from the failing-side Ajv error.
    expect(hint.instancePath).toBe("");
    expect(hint.schemaPath).toBe("#/required");
    expect(hint.keyword).toBe("required");
    // The failing side is LEFT: S1 rejected {id: 7}, S2 accepted it.
    expect(hint.failingSide).toBe("LEFT");
    // Class 3: the /required change is the candidate clue.
    expect(hint.relatedPointers).toContainEqual({
      side: "BOTH",
      pointer: "/required",
      change: "changed",
      keyword: "required",
    });
    // And it is the ONLY related pointer: no unrelated change leaks in.
    expect(hint.relatedPointers).toHaveLength(1);
    // The qualification travels with the note.
    expect(hint.note).toContain(SCHEMA_DIFF_QUALIFIER);
    expectNoCausalClaim(hint.note);

    const rendered = formatHint(hint);
    expect(rendered).toContain('keyword "required"');
    expect(rendered).toContain('instance path ""');
    expect(rendered).toContain('schema path "#/required"');
    expect(rendered).toContain("/required");
    expect(rendered).toContain(SCHEMA_DIFF_QUALIFIER);
    expectNoCausalClaim(rendered);
  });

  it("is deterministic across repeated calls", () => {
    const pair = pairOf(BOOK_LEFT, BOOK_RIGHT);
    const report = runDifferential(pair, [{ id: 7 }]);
    const first = explainWitness(pair, report.witnesses[0]);
    const second = explainWitness(pair, report.witnesses[0]);
    expect(second).toEqual(first);
    expect(diffSchemas(BOOK_LEFT, BOOK_RIGHT)).toEqual(
      diffSchemas(BOOK_LEFT, BOOK_RIGHT),
    );
  });
});

describe("traceability: one hint per failing-side error", () => {
  it("copies instancePath/schemaPath/keyword verbatim for every error", () => {
    const left = {
      type: "object",
      properties: { id: { type: "integer" }, role: { type: "string" } },
      required: ["id", "role"],
    };
    const right = {
      type: "object",
      properties: { id: { type: "string" }, role: { type: "string" } },
      required: ["id"],
    };
    const pair = pairOf(left, right);
    const witness = makeWitness("LEFT_ONLY", [
      { instancePath: "/id", schemaPath: "#/properties/id/type", keyword: "type" },
      { instancePath: "", schemaPath: "#/required", keyword: "required" },
    ]);
    const hints = explainWitness(pair, witness);
    expect(hints).toHaveLength(2);
    // LEFT_ONLY means the left side alone accepts: the failing side is RIGHT.
    expect(hints[0].failingSide).toBe("RIGHT");
    expect(hints[1].failingSide).toBe("RIGHT");
    for (let i = 0; i < witness.failingSideErrors.length; i += 1) {
      expect(hints[i].instancePath).toBe(witness.failingSideErrors[i].instancePath);
      expect(hints[i].schemaPath).toBe(witness.failingSideErrors[i].schemaPath);
      expect(hints[i].keyword).toBe(witness.failingSideErrors[i].keyword);
      expect(hints[i].note).toContain(SCHEMA_DIFF_QUALIFIER);
      expectNoCausalClaim(hints[i].note);
      expectNoCausalClaim(formatHint(hints[i]));
    }
    // The /id type change is adjacent to the first error's failure path.
    expect(hints[0].relatedPointers).toContainEqual({
      side: "BOTH",
      pointer: "/properties/id/type",
      change: "changed",
      keyword: "type",
    });
  });

  it("returns no hints when the witness carries no failing-side errors", () => {
    const pair = pairOf(BOOK_LEFT, BOOK_RIGHT);
    expect(explainWitness(pair, makeWitness("RIGHT_ONLY", []))).toEqual([]);
  });
});

describe("adjacency of related pointers", () => {
  it("relates an ancestor change (removed node) to a failure inside it", () => {
    const left = {
      type: "object",
      properties: { role: { type: "string", minLength: 2 } },
    };
    const right = { type: "object", properties: {} };
    const pair = pairOf(left, right);
    const witness = makeWitness("LEFT_ONLY", [
      {
        instancePath: "/role",
        schemaPath: "#/properties/role/type",
        keyword: "type",
      },
    ]);
    const hints = explainWitness(pair, witness);
    expect(hints).toHaveLength(1);
    // The whole /properties/role node was removed on the right; the
    // failure path sits inside it, so it is an ancestor-related clue.
    expect(hints[0].relatedPointers).toContainEqual({
      side: "LEFT",
      pointer: "/properties/role",
      change: "removed",
    });
    expect(hints[0].note).toContain(SCHEMA_DIFF_QUALIFIER);
  });

  it("relates same-node siblings and excludes far-away changes", () => {
    const left = {
      type: "object",
      properties: {
        id: { type: "integer", minimum: 0 },
        role: { type: "string" },
      },
      required: ["id", "role"],
    };
    const right = {
      type: "object",
      properties: {
        id: { type: "integer", minimum: 5 },
        role: { type: "integer" },
      },
      required: ["id", "role"],
    };
    const pair = pairOf(left, right);
    // Failure at #/properties/id/type: the sibling change at
    // /properties/id/minimum is related; the change at
    // /properties/role/type is not.
    const witness = makeWitness("RIGHT_ONLY", [
      {
        instancePath: "/id",
        schemaPath: "#/properties/id/type",
        keyword: "type",
      },
    ]);
    const hints = explainWitness(pair, witness);
    const pointers = hints[0].relatedPointers.map((c) => c.pointer);
    expect(pointers).toContain("/properties/id/minimum");
    expect(pointers).not.toContain("/properties/role/type");
    expect(pointers).not.toContain("/properties/role");
  });

  it("says so explicitly when no adjacent change exists — and invents none", () => {
    const left = {
      type: "object",
      properties: { id: { type: "integer" } },
      required: ["id"],
    };
    const right = {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    };
    const pair = pairOf(left, right);
    // The only structural change is /properties/id/type, but this
    // (hand-built) witness claims a failure at #/required, which is
    // nowhere near it.
    const witness = makeWitness("RIGHT_ONLY", [
      { instancePath: "", schemaPath: "#/required", keyword: "required" },
    ]);
    const hints = explainWitness(pair, witness);
    expect(hints).toHaveLength(1);
    expect(hints[0].relatedPointers).toEqual([]);
    expect(hints[0].note).toBe(NO_RELATED_CHANGE_NOTE);
    expect(hints[0].note).toContain("No related structural change identified");
    expect(hints[0].note).toContain(SCHEMA_DIFF_QUALIFIER);
    expectNoCausalClaim(hints[0].note);
    const rendered = formatHint(hints[0]);
    expect(rendered).toContain("No related structural change identified");
    expect(rendered).toContain(SCHEMA_DIFF_QUALIFIER);
    expectNoCausalClaim(rendered);
  });
});

describe("diffSchemas", () => {
  it("reports added and removed nodes once, at the topmost pointer", () => {
    const left = {
      type: "object",
      properties: {
        a: { type: "string" },
        deep: {
          type: "object",
          properties: { x: { type: "integer" }, y: { type: "boolean" } },
        },
      },
    };
    const right = {
      type: "object",
      properties: {
        a: { type: "string" },
        b: { type: "number" },
      },
    };
    const changes = diffSchemas(left, right);
    // /properties/deep removed as one node — not its descendants.
    expect(changes).toContainEqual({
      side: "LEFT",
      pointer: "/properties/deep",
      change: "removed",
    });
    expect(changes.map((c) => c.pointer)).not.toContain(
      "/properties/deep/properties/x",
    );
    expect(changes.map((c) => c.pointer)).not.toContain(
      "/properties/deep/properties/y",
    );
    // /properties/b added on the right.
    expect(changes).toContainEqual({
      side: "RIGHT",
      pointer: "/properties/b",
      change: "added",
    });
    expect(changes).toHaveLength(2);
  });

  it("reports a boolean-schema change at the node pointer itself", () => {
    expect(
      diffSchemas(
        { type: "object", additionalProperties: false },
        { type: "object", additionalProperties: true },
      ),
    ).toContainEqual({
      side: "BOTH",
      pointer: "/additionalProperties",
      change: "changed",
    });
  });

  it("reports a changed keyword value with its keyword name", () => {
    expect(
      diffSchemas({ type: "string", minLength: 1 }, { type: "string", minLength: 3 }),
    ).toContainEqual({
      side: "BOTH",
      pointer: "/minLength",
      change: "changed",
      keyword: "minLength",
    });
  });

  it("finds no change for identical schemas", () => {
    const schema = {
      type: "object",
      properties: { id: { type: "integer" } },
      required: ["id"],
    };
    expect(diffSchemas(schema, structuredClone(schema))).toEqual([]);
  });

  it("does not treat reordering required/enum/type arrays as a change", () => {
    expect(
      diffSchemas(
        { required: ["id", "role"], enum: ["a", "b"], type: ["string", "null"] },
        { required: ["role", "id"], enum: ["b", "a"], type: ["null", "string"] },
      ),
    ).toEqual([]);
    // But a real membership change still counts.
    expect(
      diffSchemas({ required: ["id", "role"] }, { required: ["id"] }),
    ).toContainEqual({
      side: "BOTH",
      pointer: "/required",
      change: "changed",
      keyword: "required",
    });
  });

  it("compares const/enum/default values wholesale and never descends into them", () => {
    const left = {
      type: "object",
      properties: {
        payload: {
          const: {
            properties: { patternProperties: { type: "string" } },
          },
        },
      },
    };
    const right = {
      type: "object",
      properties: {
        payload: {
          const: {
            properties: { patternProperties: { type: "integer" } },
          },
        },
      },
    };
    const changes = diffSchemas(left, right);
    // One change, at the const keyword itself — never at pointers
    // inside the const data value.
    expect(changes).toEqual([
      {
        side: "BOTH",
        pointer: "/properties/payload/const",
        change: "changed",
        keyword: "const",
      },
    ]);
    for (const change of changes) {
      expect(change.pointer).not.toContain("/const/properties");
    }
  });

  it("does not mistake a property literally named patternProperties for the keyword", () => {
    const left = {
      type: "object",
      properties: { patternProperties: { type: "string" } },
    };
    const right = {
      type: "object",
      properties: { patternProperties: { type: "integer" } },
    };
    // The property is a schema node at /properties/patternProperties,
    // so its type change is reported there — not as a
    // patternProperties-keyword change at the root.
    expect(diffSchemas(left, right)).toEqual([
      {
        side: "BOTH",
        pointer: "/properties/patternProperties/type",
        change: "changed",
        keyword: "type",
      },
    ]);
  });
});

describe("pointer helpers", () => {
  it("schemaPathToPointer strips the Ajv '#' fragment marker", () => {
    expect(schemaPathToPointer("#/required")).toBe("/required");
    expect(schemaPathToPointer("#")).toBe("");
    expect(schemaPathToPointer("#/properties/id/type")).toBe(
      "/properties/id/type",
    );
    expect(schemaPathToPointer("")).toBe("");
  });

  it("instancePathToSchemaPointer maps instance tokens through properties/items", () => {
    const schema = {
      type: "object",
      properties: {
        address: {
          type: "object",
          properties: { zip: { type: "string", pattern: "^[0-9]+$" } },
        },
        tags: { type: "array", prefixItems: [{ type: "string" }], items: { type: "integer" } },
      },
    };
    expect(instancePathToSchemaPointer(schema, "/address/zip")).toBe(
      "/properties/address/properties/zip",
    );
    expect(instancePathToSchemaPointer(schema, "/tags/0")).toBe(
      "/properties/tags/prefixItems/0",
    );
    expect(instancePathToSchemaPointer(schema, "/tags/3")).toBe(
      "/properties/tags/items",
    );
    // Root instance path maps to the root pointer.
    expect(instancePathToSchemaPointer(schema, "")).toBe("");
    // A token that resolves nowhere stops the walk at the last good node.
    expect(instancePathToSchemaPointer(schema, "/nope/deep")).toBe("");
    // Malformed instance path yields null.
    expect(instancePathToSchemaPointer(schema, "not-a-pointer")).toBeNull();
  });

  it("isRelatedPointer implements equal / ancestor / descendant / sibling", () => {
    expect(isRelatedPointer("/required", "/required")).toBe(true);
    expect(isRelatedPointer("/properties/role", "/properties/role/type")).toBe(true);
    expect(isRelatedPointer("/properties/role/type", "/properties/role")).toBe(true);
    expect(isRelatedPointer("/properties/id/minimum", "/properties/id/type")).toBe(true);
    expect(isRelatedPointer("/properties/role/type", "/required")).toBe(false);
    expect(isRelatedPointer("/type", "/properties/id/type")).toBe(false);
  });

  it("uses the instance-derived pointer as a second correspondence clue", () => {
    const left = {
      type: "object",
      properties: {
        address: {
          type: "object",
          properties: { zip: { type: "string" } },
        },
      },
    };
    const right = {
      type: "object",
      properties: {
        address: {
          type: "object",
          properties: { zip: { type: "integer" } },
        },
      },
    };
    const pair = pairOf(left, right);
    // Failure schemaPath is the bare root keyword (no location info),
    // but the instance path /address/zip corresponds to the changed node.
    const witness = makeWitness("RIGHT_ONLY", [
      { instancePath: "/address/zip", schemaPath: "#/type", keyword: "type" },
    ]);
    const hints = explainWitness(pair, witness);
    expect(hints[0].relatedPointers.map((c) => c.pointer)).toContain(
      "/properties/address/properties/zip/type",
    );
  });
});

describe("formatHint", () => {
  it("renders every hint with the qualification and no causal wording", () => {
    const hint: SchemaDiffHint = {
      instancePath: "/id",
      schemaPath: "#/properties/id/type",
      keyword: "type",
      failingSide: "RIGHT",
      relatedPointers: [
        { side: "BOTH", pointer: "/properties/id/type", change: "changed", keyword: "type" },
      ],
      note: `1 related structural change adjacent to this failure path. ${SCHEMA_DIFF_QUALIFIER}`,
    };
    const rendered = formatHint(hint);
    expect(rendered).toContain(SCHEMA_DIFF_QUALIFIER);
    expect(rendered).toContain("[BOTH] changed /properties/id/type");
    expectNoCausalClaim(rendered);
  });
});
