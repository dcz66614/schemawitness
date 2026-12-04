/**
 * P039 SchemaWitness — synthetic fixture definitions (SPEC 1.0.0, T004).
 *
 * The single source of truth for the 100 comparison pairs (200 Schema
 * documents) of the synthetic benchmark (PROJECT_BOOK.md §11.1):
 *
 * - 50 semantic-preserving pairs: key/array reordering, annotation-only
 *   changes, redundant combinations, `$defs` / `$ref` vs inlined schemas.
 *   These pairs have NO known difference: their 20 probes each (1,000
 *   negative probes) must produce no mismatch.
 * - 50 known-mutation pairs: required / type / enum / const / numeric
 *   bounds / additionalProperties / items / length changes. Each pair
 *   has at least one known witness among its 20 probes.
 *
 * Every pair carries `fixtureId`, `seed` (39001), a transformation /
 * mutation label, and the expected direction (`LEFT_ONLY`,
 * `RIGHT_ONLY`, or `NO_KNOWN_DIFFERENCE`). The expected direction is
 * the direction of the FIRST mismatching probe in the deterministic
 * 20-probe sequence for that pair; for pairs where both directions
 * have witnesses (e.g. a `const` value change, where each side's
 * representative object is a witness for its own side) it records the
 * direction that the frozen generator + seed 39001 actually yields
 * first, as verified by `tests/regression/synthetic-benchmark.test.ts`.
 *
 * Wording rule (book §3.3): nothing here claims a pair accepts the
 * same instances in all cases. Preserving pairs are described only as
 * "semantic-preserving" / "no known difference" — a finite probe corpus
 * with no witness is not a proof about all instances.
 *
 * The JSON documents under `src/data/synthetic/schemas/` and
 * `src/data/synthetic/manifest.json` are generated from these
 * definitions (see `tests/regression/fixture-files.test.ts`, which
 * re-derives them and fails on drift). All data is synthetic: 0 real
 * humans, 0 real customer schemas.
 */
import type { JsonValue } from "../../core/types.js";

/** Frozen default seed for every fixture pair (book §4.1). */
export const FIXTURE_SEED = 39001;

/** Probes generated per fixture pair (book §11.1: 20 x 100 = 2,000). */
export const PROBES_PER_PAIR = 20;

export type FixtureCategory = "semantic-preserving" | "known-mutation";

export type FixtureDirection = "LEFT_ONLY" | "RIGHT_ONLY" | "NO_KNOWN_DIFFERENCE";

export type FixturePair = {
  fixtureId: string;
  category: FixtureCategory;
  /** Transformation (preserving) or mutation (known-mutation) label. */
  transformation: string;
  /** Mutation kind for known-mutation pairs, null for preserving pairs. */
  mutationType: string | null;
  /** Direction of the first mismatching probe, or NO_KNOWN_DIFFERENCE. */
  expectedDirection: FixtureDirection;
  seed: number;
  leftSchema: JsonValue;
  rightSchema: JsonValue;
  notes: string;
};

const DRAFT = "https://json-schema.org/draft/2020-12/schema";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type SchemaObject = { [key: string]: JsonValue };

function asObject(schema: JsonValue): SchemaObject {
  return schema as SchemaObject;
}

/** Strip the root `$schema` (used when nesting a base as a branch). */
function withoutDraft(schema: JsonValue): JsonValue {
  const copy = clone(asObject(schema));
  delete copy.$schema;
  return copy;
}

// ---------------------------------------------------------------------------
// Base schemas (each used as the left side, or mutated, by several pairs)
// ---------------------------------------------------------------------------

export const BASES: Record<string, JsonValue> = {
  user: {
    $schema: DRAFT,
    type: "object",
    properties: {
      id: { type: "integer" },
      role: { type: "string" },
      active: { type: "boolean" },
    },
    required: ["id", "role"],
    additionalProperties: false,
  },
  product: {
    $schema: DRAFT,
    type: "object",
    properties: {
      name: { type: "string", minLength: 1 },
      price: { type: "number", minimum: 0 },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["name", "price"],
  },
  score: {
    $schema: DRAFT,
    type: "number",
    minimum: 0,
    maximum: 100,
    multipleOf: 0.5,
  },
  code: {
    $schema: DRAFT,
    type: "string",
    minLength: 3,
    maxLength: 8,
    pattern: "^[A-Z0-9]+$",
  },
  status: {
    $schema: DRAFT,
    type: "string",
    enum: ["active", "paused", "archived"],
  },
  settings: {
    $schema: DRAFT,
    type: "object",
    properties: {
      theme: { type: "string", enum: ["light", "dark"] },
      notifications: { type: "boolean" },
    },
    required: ["theme"],
    additionalProperties: true,
  },
  scores: {
    $schema: DRAFT,
    type: "array",
    items: { type: "integer", minimum: 0 },
    minItems: 1,
    maxItems: 5,
    uniqueItems: true,
  },
  address: {
    $schema: DRAFT,
    type: "object",
    properties: {
      street: { type: "string" },
      city: { type: "string" },
      zip: { type: "string", pattern: "^[0-9]{5}$" },
    },
    required: ["street", "city"],
  },
  choice: {
    $schema: DRAFT,
    anyOf: [{ type: "string" }, { type: "integer", minimum: 0 }],
  },
  kinded: {
    $schema: DRAFT,
    type: "object",
    properties: {
      kind: { const: "user" },
      id: { type: "integer" },
    },
    required: ["kind", "id"],
  },
  tuple: {
    $schema: DRAFT,
    type: "array",
    prefixItems: [{ type: "string" }, { type: "integer" }],
    items: false,
  },
  kwfields: {
    $schema: DRAFT,
    type: "object",
    properties: {
      patternProperties: { type: "string" },
      type: { type: "string" },
      properties: { type: "integer" },
    },
    required: ["patternProperties"],
  },
  union: {
    $schema: DRAFT,
    type: ["integer", "string"],
  },
  allofBase: {
    $schema: DRAFT,
    allOf: [
      {
        type: "object",
        properties: { a: { type: "string" } },
        required: ["a"],
      },
      { type: "object", properties: { b: { type: "integer" } } },
    ],
  },
  nested: {
    $schema: DRAFT,
    type: "object",
    properties: {
      user: {
        type: "object",
        properties: {
          id: { type: "integer" },
          role: { type: "string" },
        },
        required: ["id", "role"],
        additionalProperties: false,
      },
      tags: {
        type: "array",
        items: { type: "string", minLength: 2 },
      },
    },
    required: ["user"],
  },
};

// ---------------------------------------------------------------------------
// Preserving transforms (left -> right keeps the accepted set)
// ---------------------------------------------------------------------------

/** Reverse object key order recursively (array order untouched). */
function reorderKeysDeep(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(reorderKeysDeep);
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).reverse();
    const out: SchemaObject = {};
    for (const [key, entry] of entries) {
      out[key] = reorderKeysDeep(entry);
    }
    return out;
  }
  return value;
}

/** Add / change annotation-only keywords (no validation effect). */
function addAnnotations(schema: JsonValue, tag: string): JsonValue {
  const copy = clone(asObject(schema));
  copy.title = `Schema ${tag}`;
  copy.description = `Synthetic fixture ${tag}; annotation only.`;
  copy.$comment = `fixture-${tag}`;
  copy.default = null;
  copy.examples = ["example"];
  return copy;
}

/**
 * Reverse `required` / `enum` / `type`-array order recursively.
 * `prefixItems` / `allOf` order is NOT touched here (prefixItems order
 * is significant; allOf reversal has its own pair below).
 */
function reorderArrays(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(reorderArrays);
  }
  if (typeof value === "object" && value !== null) {
    const out: SchemaObject = {};
    for (const [key, entry] of Object.entries(value)) {
      if (
        (key === "required" || key === "enum") &&
        Array.isArray(entry)
      ) {
        out[key] = [...entry].reverse();
      } else if (key === "type" && Array.isArray(entry)) {
        out[key] = [...entry].reverse();
      } else {
        out[key] = reorderArrays(entry);
      }
    }
    return out;
  }
  return value;
}

/** Wrap a schema in a single-branch allOf. */
function wrapAllOf(schema: JsonValue): JsonValue {
  return { $schema: DRAFT, allOf: [withoutDraft(schema)] };
}

/** Duplicate a schema as two identical anyOf branches. */
function duplicateAnyOf(schema: JsonValue): JsonValue {
  const inner = withoutDraft(schema);
  return { $schema: DRAFT, anyOf: [clone(inner), clone(inner)] };
}

/** Wrap a schema in a single-branch oneOf. */
function wrapOneOf(schema: JsonValue): JsonValue {
  return { $schema: DRAFT, oneOf: [withoutDraft(schema)] };
}

/** Replace a schema by a `$defs` entry + `$ref` to it. */
function defsRef(schema: JsonValue, name: string): JsonValue {
  return {
    $schema: DRAFT,
    $defs: { [name]: withoutDraft(schema) },
    $ref: `#/$defs/${name}`,
  };
}

/** Set the root `type` keyword (single value or array). */
function setRootType(schema: JsonValue, type: JsonValue): JsonValue {
  const copy = clone(asObject(schema));
  copy.type = type;
  return copy;
}

// ---------------------------------------------------------------------------
// Mutation helpers (each changes the accepted set in a known direction)
// ---------------------------------------------------------------------------

function dropRequired(schema: JsonValue, field: string): JsonValue {
  const copy = clone(asObject(schema));
  if (Array.isArray(copy.required)) {
    copy.required = (copy.required as JsonValue[]).filter(
      (entry) => entry !== field,
    );
  }
  return copy;
}

function dropRequiredInBranch(
  schema: JsonValue,
  branchIndex: number,
  field: string,
): JsonValue {
  const copy = clone(asObject(schema));
  const branches = copy.allOf as SchemaObject[];
  branches[branchIndex] = dropRequired(branches[branchIndex], field) as SchemaObject;
  copy.allOf = branches;
  return copy;
}

function setProp(
  schema: JsonValue,
  prop: string,
  patch: (sub: SchemaObject) => void,
): JsonValue {
  const copy = clone(asObject(schema));
  const props = copy.properties as Record<string, SchemaObject>;
  patch(props[prop]);
  return copy;
}

function setPropKeyword(
  schema: JsonValue,
  prop: string,
  keyword: string,
  value: JsonValue,
): JsonValue {
  return setProp(schema, prop, (sub) => {
    sub[keyword] = value;
  });
}

function setRootKeyword(
  schema: JsonValue,
  keyword: string,
  value: JsonValue,
): JsonValue {
  const copy = clone(asObject(schema));
  copy[keyword] = value;
  return copy;
}

function removeEnumValue(schema: JsonValue, value: string): JsonValue {
  const copy = clone(asObject(schema));
  copy.enum = (copy.enum as string[]).filter((entry) => entry !== value);
  return copy;
}

function removePropEnumValue(
  schema: JsonValue,
  prop: string,
  value: string,
): JsonValue {
  return setProp(schema, prop, (sub) => {
    sub.enum = (sub.enum as string[]).filter((entry) => entry !== value);
  });
}

function addPropEnumValue(
  schema: JsonValue,
  prop: string,
  value: string,
): JsonValue {
  return setProp(schema, prop, (sub) => {
    sub.enum = [...(sub.enum as string[]), value];
  });
}

// ---------------------------------------------------------------------------
// Fixture pairs
// ---------------------------------------------------------------------------

function preserving(
  fixtureId: string,
  transformation: string,
  left: JsonValue,
  right: JsonValue,
  notes: string,
): FixturePair {
  return {
    fixtureId,
    category: "semantic-preserving",
    transformation,
    mutationType: null,
    expectedDirection: "NO_KNOWN_DIFFERENCE",
    seed: FIXTURE_SEED,
    leftSchema: left,
    rightSchema: right,
    notes,
  };
}

function mutated(
  fixtureId: string,
  transformation: string,
  mutationType: string,
  expectedDirection: "LEFT_ONLY" | "RIGHT_ONLY",
  left: JsonValue,
  right: JsonValue,
  notes: string,
): FixturePair {
  return {
    fixtureId,
    category: "known-mutation",
    transformation,
    mutationType,
    expectedDirection,
    seed: FIXTURE_SEED,
    leftSchema: left,
    rightSchema: right,
    notes,
  };
}

const PRESERVING_BASES = [
  "user",
  "product",
  "score",
  "code",
  "status",
  "settings",
  "scores",
  "address",
  "choice",
  "kinded",
  "tuple",
  "kwfields",
] as const;

export const PAIRS: FixturePair[] = [
  // --- F001–F012: object key reordering (12 pairs) ---
  ...PRESERVING_BASES.map((name, index) =>
    preserving(
      `P039-F${String(index + 1).padStart(3, "0")}`,
      "key-reorder",
      clone(BASES[name]),
      reorderKeysDeep(clone(BASES[name])),
      `Object keys reversed at every level of the ${name} schema; the accepted set is unchanged.`,
    ),
  ),

  // --- F013–F024: annotation-only changes (12 pairs) ---
  ...PRESERVING_BASES.map((name, index) =>
    preserving(
      `P039-F${String(index + 13).padStart(3, "0")}`,
      "annotation-only",
      clone(BASES[name]),
      addAnnotations(clone(BASES[name]), `F${index + 13}`),
      `Only title/description/$comment/default/examples changed on the ${name} schema; annotations do not affect validity.`,
    ),
  ),

  // --- F025–F032: required / enum / type-array reordering (8 pairs) ---
  preserving(
    "P039-F025",
    "array-reorder",
    clone(BASES.user),
    reorderArrays(clone(BASES.user)),
    "required array of the user schema reversed.",
  ),
  preserving(
    "P039-F026",
    "array-reorder",
    clone(BASES.settings),
    reorderArrays(clone(BASES.settings)),
    "required array of the settings schema reversed.",
  ),
  preserving(
    "P039-F027",
    "array-reorder",
    clone(BASES.address),
    reorderArrays(clone(BASES.address)),
    "required array of the address schema reversed.",
  ),
  preserving(
    "P039-F028",
    "array-reorder",
    clone(BASES.kinded),
    reorderArrays(clone(BASES.kinded)),
    "required array of the kinded schema reversed.",
  ),
  preserving(
    "P039-F029",
    "array-reorder",
    clone(BASES.status),
    reorderArrays(clone(BASES.status)),
    "enum array of the status schema reversed.",
  ),
  preserving(
    "P039-F030",
    "array-reorder",
    clone(BASES.settings),
    (() => {
      const copy = clone(asObject(BASES.settings));
      const props = copy.properties as Record<string, SchemaObject>;
      props.theme.enum = [...(props.theme.enum as string[])].reverse();
      return copy;
    })(),
    "Only the nested theme enum of the settings schema reversed (required order kept).",
  ),
  preserving(
    "P039-F031",
    "array-reorder",
    clone(BASES.union),
    reorderArrays(clone(BASES.union)),
    "Type array [integer, string] reversed to [string, integer].",
  ),
  preserving(
    "P039-F032",
    "array-reorder",
    (() => {
      const copy = clone(asObject(BASES.allofBase));
      copy.allOf = [...(copy.allOf as JsonValue[])].reverse();
      return copy;
    })(),
    clone(BASES.allofBase),
    "allOf branches of the allofBase schema in the opposite order.",
  ),

  // --- F033–F042: redundant combinations (10 pairs) ---
  preserving(
    "P039-F033",
    "redundant-combination",
    clone(BASES.user),
    wrapAllOf(clone(BASES.user)),
    "User schema wrapped in a single-branch allOf.",
  ),
  preserving(
    "P039-F034",
    "redundant-combination",
    clone(BASES.score),
    wrapAllOf(clone(BASES.score)),
    "Score schema wrapped in a single-branch allOf.",
  ),
  preserving(
    "P039-F035",
    "redundant-combination",
    clone(BASES.code),
    wrapAllOf(clone(BASES.code)),
    "Code schema wrapped in a single-branch allOf.",
  ),
  preserving(
    "P039-F036",
    "redundant-combination",
    clone(BASES.status),
    wrapAllOf(clone(BASES.status)),
    "Status schema wrapped in a single-branch allOf.",
  ),
  preserving(
    "P039-F037",
    "redundant-combination",
    clone(BASES.choice),
    duplicateAnyOf(clone(BASES.choice)),
    "Choice schema duplicated as two identical anyOf branches.",
  ),
  preserving(
    "P039-F038",
    "redundant-combination",
    clone(BASES.union),
    duplicateAnyOf(clone(BASES.union)),
    "Union schema duplicated as two identical anyOf branches.",
  ),
  preserving(
    "P039-F039",
    "redundant-combination",
    clone(BASES.code),
    setRootType(clone(BASES.code), ["string"]),
    "Code type written as a single-element type array.",
  ),
  preserving(
    "P039-F040",
    "redundant-combination",
    clone(BASES.score),
    setRootType(clone(BASES.score), ["number"]),
    "Score type written as a single-element type array.",
  ),
  preserving(
    "P039-F041",
    "redundant-combination",
    clone(BASES.status),
    wrapOneOf(clone(BASES.status)),
    "Status schema wrapped in a single-branch oneOf.",
  ),
  preserving(
    "P039-F042",
    "redundant-combination",
    clone(BASES.product),
    wrapOneOf(clone(BASES.product)),
    "Product schema wrapped in a single-branch oneOf.",
  ),

  // --- F043–F050: $defs / $ref vs inlined schema (8 pairs) ---
  ...(
    [
      "user",
      "product",
      "score",
      "code",
      "status",
      "settings",
      "address",
      "choice",
    ] as const
  ).map((name, index) =>
    preserving(
      `P039-F${String(index + 43).padStart(3, "0")}`,
      "defs-ref-vs-inline",
      defsRef(clone(BASES[name]), "thing"),
      clone(BASES[name]),
      `The ${name} schema reached through $defs + $ref on the left, inlined on the right.`,
    ),
  ),
];

// --- F051–F060: required-field drops (10 pairs) ---
const MUTATION_DEFS: FixturePair[] = [
  mutated(
    "P039-F051",
    "required-drop",
    "required",
    "RIGHT_ONLY",
    clone(BASES.user),
    dropRequired(clone(BASES.user), "role"),
    "Right drops required role: an object with id only is accepted on the right.",
  ),
  mutated(
    "P039-F052",
    "required-drop",
    "required",
    "LEFT_ONLY",
    dropRequired(clone(BASES.user), "id"),
    clone(BASES.user),
    "Left drops required id: an object with role only is accepted on the left.",
  ),
  mutated(
    "P039-F053",
    "required-drop",
    "required",
    "RIGHT_ONLY",
    clone(BASES.settings),
    dropRequired(clone(BASES.settings), "theme"),
    "Right drops required theme: the empty object is accepted on the right.",
  ),
  mutated(
    "P039-F054",
    "required-drop",
    "required",
    "LEFT_ONLY",
    dropRequired(clone(BASES.address), "city"),
    clone(BASES.address),
    "Left drops required city: an object with street only is accepted on the left.",
  ),
  mutated(
    "P039-F055",
    "required-drop",
    "required",
    "RIGHT_ONLY",
    clone(BASES.kinded),
    dropRequired(clone(BASES.kinded), "kind"),
    "Right drops required kind: an object with id only is accepted on the right.",
  ),
  mutated(
    "P039-F056",
    "required-drop",
    "required",
    "LEFT_ONLY",
    dropRequired(clone(BASES.product), "price"),
    clone(BASES.product),
    "Left drops required price: an object with name only is accepted on the left.",
  ),
  mutated(
    "P039-F057",
    "required-drop",
    "required",
    "RIGHT_ONLY",
    clone(BASES.nested),
    dropRequired(clone(BASES.nested), "user"),
    "Right drops required user: an object with tags only is accepted on the right.",
  ),
  mutated(
    "P039-F058",
    "required-drop",
    "required",
    "LEFT_ONLY",
    dropRequired(clone(BASES.kwfields), "patternProperties"),
    clone(BASES.kwfields),
    "Left drops required patternProperties: the empty object is accepted on the left.",
  ),
  mutated(
    "P039-F059",
    "required-drop",
    "required",
    "RIGHT_ONLY",
    clone(BASES.allofBase),
    dropRequiredInBranch(clone(BASES.allofBase), 0, "a"),
    "Right drops required a from the first allOf branch: an object with b only is accepted on the right.",
  ),
  mutated(
    "P039-F060",
    "required-drop",
    "required",
    "RIGHT_ONLY",
    clone(BASES.address),
    dropRequired(clone(BASES.address), "street"),
    "Right drops required street: an object with city only is accepted on the right.",
  ),

  // --- F061–F068: type changes (8 pairs) ---
  mutated(
    "P039-F061",
    "type-change",
    "type",
    "LEFT_ONLY",
    clone(BASES.code),
    setRootType(clone(BASES.code), "integer"),
    "Right changes the code type from string to integer: strings such as ABC are accepted on the left only.",
  ),
  mutated(
    "P039-F062",
    "type-change",
    "type",
    "LEFT_ONLY",
    clone(BASES.score),
    setRootType(clone(BASES.score), "integer"),
    "Right changes the score type from number to integer: 0.5 is accepted on the left only.",
  ),
  mutated(
    "P039-F063",
    "type-change",
    "type",
    "RIGHT_ONLY",
    setRootType(clone(BASES.union), "string"),
    clone(BASES.union),
    "Left narrows the union to string only: integers are accepted on the right only.",
  ),
  mutated(
    "P039-F064",
    "type-change",
    "type",
    "RIGHT_ONLY",
    clone(BASES.scores),
    (() => {
      const copy = clone(asObject(BASES.scores));
      const items = copy.items as SchemaObject;
      items.type = "number";
      return copy;
    })(),
    "Right changes array items from integer to number: [1.5] is accepted on the right only.",
  ),
  mutated(
    "P039-F065",
    "type-change",
    "type",
    "LEFT_ONLY",
    setPropKeyword(clone(BASES.product), "price", "type", "string"),
    clone(BASES.product),
    "Left changes price from number to string: an object with a string price is accepted on the left only.",
  ),
  mutated(
    "P039-F066",
    "type-change",
    "type",
    "LEFT_ONLY",
    clone(BASES.address),
    setPropKeyword(clone(BASES.address), "zip", "type", "integer"),
    "Right changes zip from string to integer: an object with zip 12345 as a string is accepted on the left only.",
  ),
  mutated(
    "P039-F067",
    "type-change",
    "type",
    "RIGHT_ONLY",
    clone(BASES.kwfields),
    setPropKeyword(clone(BASES.kwfields), "type", "type", "integer"),
    "Right changes the field literally named type from string to integer: an object with a numeric type field is accepted on the right only.",
  ),
  mutated(
    "P039-F068",
    "type-change",
    "type",
    "LEFT_ONLY",
    clone(BASES.choice),
    (() => {
      const copy = clone(asObject(BASES.choice));
      copy.anyOf = [{ type: "string" }];
      return copy;
    })(),
    "Right drops the integer branch from anyOf: integers are accepted on the left only.",
  ),

  // --- F069–F072: enum changes (4 pairs) ---
  mutated(
    "P039-F069",
    "enum-change",
    "enum",
    "LEFT_ONLY",
    clone(BASES.status),
    removeEnumValue(clone(BASES.status), "archived"),
    "Right removes archived from the enum: archived is accepted on the left only.",
  ),
  mutated(
    "P039-F070",
    "enum-change",
    "enum",
    "RIGHT_ONLY",
    clone(BASES.settings),
    addPropEnumValue(clone(BASES.settings), "theme", "auto"),
    "Right adds auto to the theme enum: an object with theme auto is accepted on the right only.",
  ),
  mutated(
    "P039-F071",
    "enum-change",
    "enum",
    "RIGHT_ONLY",
    removeEnumValue(clone(BASES.status), "paused"),
    clone(BASES.status),
    "Left removes paused from the enum: paused is accepted on the right only.",
  ),
  mutated(
    "P039-F072",
    "enum-change",
    "enum",
    "LEFT_ONLY",
    clone(BASES.settings),
    removePropEnumValue(clone(BASES.settings), "theme", "dark"),
    "Right removes dark from the theme enum: an object with theme dark is accepted on the left only.",
  ),

  // --- F073–F074: const changes (2 pairs; first-mismatch direction is
  // --- recorded from the frozen generator run — see module docstring) ---
  mutated(
    "P039-F073",
    "const-change",
    "const",
    "LEFT_ONLY",
    clone(BASES.kinded),
    setPropKeyword(clone(BASES.kinded), "kind", "const", "admin"),
    "Right changes kind const from user to admin: an object with kind user is accepted on the left only.",
  ),
  mutated(
    "P039-F074",
    "const-change",
    "const",
    "RIGHT_ONLY",
    setPropKeyword(clone(BASES.kinded), "kind", "const", "admin"),
    clone(BASES.kinded),
    "Left changes kind const from user to admin: an object with kind admin is accepted on the right only.",
  ),

  // --- F075–F084: numeric bounds (10 pairs) ---
  mutated(
    "P039-F075",
    "numeric-bound",
    "minimum",
    "LEFT_ONLY",
    clone(BASES.score),
    setRootKeyword(clone(BASES.score), "minimum", 10),
    "Right raises minimum from 0 to 10: 0 is accepted on the left only.",
  ),
  mutated(
    "P039-F076",
    "numeric-bound",
    "maximum",
    "RIGHT_ONLY",
    setRootKeyword(clone(BASES.score), "maximum", 90),
    clone(BASES.score),
    "Left lowers maximum from 100 to 90: 100 is accepted on the right only.",
  ),
  mutated(
    "P039-F077",
    "numeric-bound",
    "exclusiveMinimum",
    "LEFT_ONLY",
    clone(BASES.score),
    setRootKeyword(clone(BASES.score), "exclusiveMinimum", 50),
    "Right adds exclusiveMinimum 50: 50 is accepted on the left only.",
  ),
  mutated(
    "P039-F078",
    "numeric-bound",
    "minimum",
    "RIGHT_ONLY",
    setPropKeyword(clone(BASES.product), "price", "minimum", 5),
    clone(BASES.product),
    "Left raises the price minimum from 0 to 5: an object with price 0 is accepted on the right only.",
  ),
  mutated(
    "P039-F079",
    "numeric-bound",
    "minimum",
    "LEFT_ONLY",
    clone(BASES.scores),
    (() => {
      const copy = clone(asObject(BASES.scores));
      const items = copy.items as SchemaObject;
      items.minimum = 3;
      return copy;
    })(),
    "Right raises the items minimum from 0 to 3: [0] is accepted on the left only.",
  ),
  mutated(
    "P039-F080",
    "numeric-bound",
    "multipleOf",
    "LEFT_ONLY",
    clone(BASES.score),
    setRootKeyword(clone(BASES.score), "multipleOf", 2),
    "Right changes multipleOf from 0.5 to 2: 0.5 is accepted on the left only.",
  ),
  mutated(
    "P039-F081",
    "numeric-bound",
    "maximum",
    "LEFT_ONLY",
    clone(BASES.product),
    setPropKeyword(clone(BASES.product), "price", "maximum", 100),
    "Right adds a price maximum of 100: an object with price 101 is accepted on the left only.",
  ),
  mutated(
    "P039-F082",
    "numeric-bound",
    "minimum",
    "LEFT_ONLY",
    setRootKeyword(clone(BASES.score), "minimum", -10),
    clone(BASES.score),
    "Left loosens minimum from 0 to -10: -1 is accepted on the left only.",
  ),
  mutated(
    "P039-F083",
    "numeric-bound",
    "maximum",
    "RIGHT_ONLY",
    clone(BASES.score),
    setRootKeyword(clone(BASES.score), "maximum", 200),
    "Right loosens maximum from 100 to 200: 101 is accepted on the right only.",
  ),
  mutated(
    "P039-F084",
    "numeric-bound",
    "minLength",
    "LEFT_ONLY",
    clone(BASES.nested),
    (() => {
      const copy = clone(asObject(BASES.nested));
      const props = copy.properties as Record<string, SchemaObject>;
      const tags = props.tags as SchemaObject;
      const items = tags.items as SchemaObject;
      items.minLength = 5;
      return copy;
    })(),
    "Right raises the tags items minLength from 2 to 5: an object with tags [aa] is accepted on the left only.",
  ),

  // --- F085–F090: additionalProperties (6 pairs) ---
  mutated(
    "P039-F085",
    "additionalProperties-change",
    "additionalProperties",
    "RIGHT_ONLY",
    clone(BASES.user),
    setRootKeyword(clone(BASES.user), "additionalProperties", true),
    "Right loosens additionalProperties from false to true: an object with an extra field is accepted on the right only.",
  ),
  mutated(
    "P039-F086",
    "additionalProperties-change",
    "additionalProperties",
    "LEFT_ONLY",
    clone(BASES.settings),
    setRootKeyword(clone(BASES.settings), "additionalProperties", false),
    "Right tightens additionalProperties from true to false: an object with an extra field is accepted on the left only.",
  ),
  mutated(
    "P039-F087",
    "additionalProperties-change",
    "additionalProperties",
    "LEFT_ONLY",
    clone(BASES.product),
    setRootKeyword(clone(BASES.product), "additionalProperties", false),
    "Right adds additionalProperties false: an object with an extra field is accepted on the left only.",
  ),
  mutated(
    "P039-F088",
    "additionalProperties-change",
    "additionalProperties",
    "LEFT_ONLY",
    setRootKeyword(clone(BASES.address), "additionalProperties", true),
    setRootKeyword(clone(BASES.address), "additionalProperties", false),
    "Left loosens additionalProperties from false to true: an object with an extra field is accepted on the left only.",
  ),
  mutated(
    "P039-F089",
    "additionalProperties-change",
    "additionalProperties",
    "RIGHT_ONLY",
    setRootKeyword(clone(BASES.kinded), "additionalProperties", false),
    clone(BASES.kinded),
    "Left adds additionalProperties false: an object with an extra field is accepted on the right only.",
  ),
  mutated(
    "P039-F090",
    "additionalProperties-change",
    "additionalProperties",
    "RIGHT_ONLY",
    clone(BASES.nested),
    (() => {
      const copy = clone(asObject(BASES.nested));
      const props = copy.properties as Record<string, SchemaObject>;
      const user = props.user as SchemaObject;
      user.additionalProperties = true;
      return copy;
    })(),
    "Right loosens the nested user additionalProperties from false to true: an object whose user has an extra field is accepted on the right only.",
  ),

  // --- F091–F094: items / prefixItems (4 pairs) ---
  mutated(
    "P039-F091",
    "items-change",
    "items",
    "LEFT_ONLY",
    clone(BASES.scores),
    (() => {
      const copy = clone(asObject(BASES.scores));
      copy.items = { type: "string" };
      return copy;
    })(),
    "Right changes array items from integer to string: [0] is accepted on the left only.",
  ),
  mutated(
    "P039-F092",
    "items-change",
    "prefixItems",
    "RIGHT_ONLY",
    (() => {
      const copy = clone(asObject(BASES.tuple));
      const prefix = copy.prefixItems as SchemaObject[];
      prefix[1] = { type: "string" };
      return copy;
    })(),
    clone(BASES.tuple),
    "Left changes the second tuple position from integer to string. Both [example, example] (left only) and [example, 1] (right only) are witnesses; the frozen generator + seed 39001 yields the right-side tuple first, so the recorded first-mismatch direction is RIGHT_ONLY.",
  ),
  mutated(
    "P039-F093",
    "items-change",
    "minItems",
    "LEFT_ONLY",
    clone(BASES.scores),
    setRootKeyword(clone(BASES.scores), "minItems", 3),
    "Right raises minItems from 1 to 3: [0] is accepted on the left only.",
  ),
  mutated(
    "P039-F094",
    "items-change",
    "maxItems",
    "RIGHT_ONLY",
    setRootKeyword(clone(BASES.scores), "maxItems", 2),
    clone(BASES.scores),
    "Left lowers maxItems from 5 to 2: [0, 0, 0] is accepted on the right only.",
  ),

  // --- F095–F100: string / array length bounds (6 pairs) ---
  mutated(
    "P039-F095",
    "length-bound",
    "minLength",
    "LEFT_ONLY",
    clone(BASES.code),
    setRootKeyword(clone(BASES.code), "minLength", 6),
    "Right raises minLength from 3 to 6: aaa is accepted on the left only.",
  ),
  mutated(
    "P039-F096",
    "length-bound",
    "maxLength",
    "RIGHT_ONLY",
    setRootKeyword(clone(BASES.code), "maxLength", 5),
    clone(BASES.code),
    "Left lowers maxLength from 8 to 5: aaaaaa is accepted on the right only.",
  ),
  mutated(
    "P039-F097",
    "length-bound",
    "minLength",
    "LEFT_ONLY",
    clone(BASES.product),
    setPropKeyword(clone(BASES.product), "name", "minLength", 3),
    "Right raises the name minLength from 1 to 3: an object with name aa is accepted on the left only.",
  ),
  mutated(
    "P039-F098",
    "length-bound",
    "uniqueItems",
    "RIGHT_ONLY",
    clone(BASES.scores),
    setRootKeyword(clone(BASES.scores), "uniqueItems", false),
    "Right drops uniqueItems: [0, 0] is accepted on the right only.",
  ),
  mutated(
    "P039-F099",
    "length-bound",
    "pattern",
    "LEFT_ONLY",
    clone(BASES.address),
    setPropKeyword(clone(BASES.address), "zip", "pattern", "^[0-9]{3}$"),
    "Right narrows the zip pattern from five digits to three: an object with zip 12345 is accepted on the left only.",
  ),
  mutated(
    "P039-F100",
    "length-bound",
    "items",
    "RIGHT_ONLY",
    clone(BASES.tuple),
    (() => {
      const copy = clone(asObject(BASES.tuple));
      copy.items = { type: "string" };
      return copy;
    })(),
    "Right changes items after the tuple from false to string: [example, 1, extra] is accepted on the right only.",
  ),
];

PAIRS.push(...MUTATION_DEFS);

/** Preserving pairs (50): no known difference. */
export const PRESERVING_PAIRS: FixturePair[] = PAIRS.filter(
  (pair) => pair.category === "semantic-preserving",
);

/** Known-mutation pairs (50): each has at least one known witness. */
export const MUTATION_PAIRS: FixturePair[] = PAIRS.filter(
  (pair) => pair.category === "known-mutation",
);

export function getPair(fixtureId: string): FixturePair | undefined {
  return PAIRS.find((pair) => pair.fixtureId === fixtureId);
}
