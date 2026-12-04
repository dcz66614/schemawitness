/**
 * P039 SchemaWitness — deterministic probe generator (SPEC 1.0.0, T004).
 *
 * Generates a fixed, reproducible sequence of JSON probe instances for one
 * compiled schema pair, following PROJECT_BOOK.md §6.3:
 *
 *   1. Boundary candidates are extracted from the *types and keywords* of
 *      both schemas (left and right pooled together, so a constraint that
 *      exists on only one side still contributes its boundary values).
 *   2. Every JSON base type gets generic candidates.
 *   3. Numbers get boundary values, off-by-one neighbours and `multipleOf`
 *      multiples / non-multiples.
 *   4. Strings get the empty string, short strings, length-boundary
 *      strings and pattern-guided candidates.
 *   5. Objects get the empty object, required-field subsets (each
 *      required field missing once), extra-field variants and
 *      keyword-named fields.
 *   6. Arrays get the empty array, length-boundary arrays, duplicate
 *      elements and `prefixItems` / `items` candidates.
 *   7. Combinator (`allOf` / `anyOf` / `oneOf` / `not`) branches each
 *      contribute their own candidates.
 *   8. Candidates are de-duplicated by canonical JSON serialisation and
 *      then ordered deterministically (see ordering below).
 *
 * PRNG (FROZEN): Mulberry32, seeded only by the caller's `seed`. The
 * generator never reads `Math.random`, the clock, or any other entropy
 * source, so the same pair + seed + count always yields the identical
 * probe sequence. If the PRNG ever has to change, the change must be
 * recorded here and in the task handoff, and the frozen seed corpus in
 * `src/data/synthetic/manifest.json` must be regenerated.
 *
 * Deterministic ordering: candidates carry a *rank* (how targeted the
 * candidate is at a stated constraint) and, inside a rank, a
 * seed-dependent 32-bit hash of the candidate's canonical JSON. The
 * sequence is sorted by (rank ascending, seed-hash ascending). Ranks put
 * constraint-targeted values first — exact `const` / `enum` values,
 * numeric and string boundaries, required-missing and extra-field
 * objects, array length boundaries — and generic base values last. This
 * keeps the small fixed corpora (20 probes per fixture pair, seed 39001)
 * discriminating while remaining fully seed-determined: two runs with the
 * same seed produce the same order, and a different seed produces a
 * different order inside each rank.
 *
 * Schema/Data boundary (book §6.1): candidate extraction walks
 * schema-valued positions ONLY (`properties` / `patternProperties`
 * values, `additionalProperties` / `items` schemas, `prefixItems`,
 * `allOf` / `anyOf` / `oneOf`, `not`, `$defs`). The values under
 * `const` / `enum` / `default` / `examples` are used as candidate
 * *instances* (they are data the schema accepts or pins), but they are
 * never recursed as schemas. A property literally named e.g.
 * `"patternProperties"` under `properties` is an ordinary field name:
 * candidates for it are built from its own subschema like any other
 * field. `$ref` targets are resolved with `resolveLocalPointer` and
 * walked once (cycle-safe: a `$ref` already on the walk stack is
 * skipped, so a cyclic reference can never loop the generator; such
 * schemas are UNSUPPORTED upstream in any case).
 *
 * Scope note: this generator is structural only. It reads
 * `pair.leftSchema` / `pair.rightSchema` and never calls
 * `pair.validateLeft` / `pair.validateRight` — generation does not depend
 * on T003's validator implementation, and this module imports nothing
 * from it. The real wiring (`compilePair` -> `generateProbes` ->
 * `runDifferential`) happens at T005 integration. A `CompiledPair`
 * built by T003's `compilePair` is the only supported input shape; the
 * tests in this task construct stub pairs with a small test helper
 * (`tests/helpers/compiled-pair-stub.ts`) that implements the frozen
 * `CompiledPair` interface directly.
 *
 * Honesty rule (book §3.3): a probe corpus with no mismatch is reported
 * upstream as NO_DIFFERENCE_FOUND — "no witness was found in the finite
 * probe corpus" — never as a claim that the two schemas accept the same
 * instances. Nothing in this module words it otherwise.
 */

import {
  resolveLocalPointer,
  type CompiledPair,
  type JsonValue,
} from "./types.js";
import { LIMITS, MAX_CASE_COUNT } from "./support-profile.js";

// ---------------------------------------------------------------------------
// PRNG: Mulberry32 (frozen choice — see module docstring)
// ---------------------------------------------------------------------------

/** Mulberry32 state. Seeded from the caller's `seed` only. */
export type Mulberry32State = { a: number };

/**
 * Create a Mulberry32 generator from a 32-bit seed. The output stream is a
 * pure function of the seed: same seed, same stream, on every run.
 */
export function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Canonical JSON (stable serialisation for dedup and hashing)
// ---------------------------------------------------------------------------

/**
 * Serialise a JSON value with object keys sorted recursively, so two
 * structurally identical values always produce the same string. Numbers
 * use `JSON.stringify` semantics (`-0` becomes `0`, non-finite numbers
 * are out of scope: probe values are always finite).
 */
export function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) as string;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  const parts = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`,
  );
  return `{${parts.join(",")}}`;
}

/**
 * FNV-1a 32-bit hash of a string, returned as an unsigned 32-bit number.
 * Used only for deterministic seed-dependent ordering inside a rank and
 * for the lightweight probe-sequence hash; it is not a cryptographic
 * commitment (the fixture manifest records SHA-256 instead).
 */
export function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Lightweight deterministic hash of a whole probe sequence (FNV-1a over
 * the canonical JSON of each probe, chained). Two runs with the same
 * input, seed and version must produce identical hashes; the regression
 * suite asserts exactly that.
 */
export function hashProbeSequence(probes: readonly JsonValue[]): string {
  let hash = 0x811c9dc5;
  for (const probe of probes) {
    const text = canonicalJson(probe);
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= 0x2c; // "," separator between probes
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------------------
// Candidate ranks (lower = more targeted at a stated constraint)
// ---------------------------------------------------------------------------

const RANK_EXACT_VALUE = 0; // const / enum values (top-level schema only)
const RANK_NUMERIC_BOUNDARY = 1; // minimum/maximum/exclusive/multipleOf edges (top level)
const RANK_STRING_BOUNDARY = 2; // minLength/maxLength edges, pattern candidates (top level)
const RANK_OBJECT_SHAPE = 3; // required-missing, extra-field, keyword-named fields, property-boundary full objects
const RANK_ARRAY_SHAPE = 4; // length boundaries, duplicates, prefixItems/items
const RANK_BRANCH = 5; // combinator branch candidates, nested-schema shapes, single-property partial objects
const RANK_GENERIC = 6; // base-type values, bare values from nested schemas

/**
 * Ranks are top-level-relative: a bare scalar boundary is only a
 * discriminating probe when the *root* schema is a scalar schema. The
 * same boundary buried inside an object property is useful only embedded
 * in a full object (rank 3), so nested bare values are demoted to
 * generic / branch rank instead of consuming the small fixed corpora
 * (20 probes per fixture pair). `collectFromSchema` receives
 * `topLevel` for exactly this distinction.
 */

type RankedCandidate = {
  value: JsonValue;
  rank: number;
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isPlainObject(
  value: JsonValue,
): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** UTF-8 byte length of a probe's canonical JSON (limit guard). */
function probeByteLength(value: JsonValue): number {
  return new TextEncoder().encode(canonicalJson(value)).length;
}

/** Depth of a JSON value (root counts as 1). */
function probeDepth(value: JsonValue): number {
  if (Array.isArray(value)) {
    let max = 0;
    for (const item of value) {
      max = Math.max(max, probeDepth(item));
    }
    return 1 + max;
  }
  if (isPlainObject(value)) {
    let max = 0;
    for (const key of Object.keys(value)) {
      max = Math.max(max, probeDepth(value[key]));
    }
    return 1 + max;
  }
  return 1;
}

/** Keep only probes inside the frozen instance limits (book §5.3). */
function withinInstanceLimits(value: JsonValue): boolean {
  return (
    probeByteLength(value) <= LIMITS.instanceMaxBytes &&
    probeDepth(value) <= LIMITS.maxDepth
  );
}

/** The type names a `type` keyword value denotes (single or array). */
function typeNames(typeKeyword: JsonValue): string[] {
  if (typeof typeKeyword === "string") {
    return [typeKeyword];
  }
  if (Array.isArray(typeKeyword)) {
    return typeKeyword.filter(
      (entry): entry is string => typeof entry === "string",
    );
  }
  return [];
}

/** Clamp a generated string length so boundary strings stay reasonable. */
function repeatChar(char: string, length: number): string {
  if (length <= 0) {
    return "";
  }
  // A boundary string longer than this is still a valid probe in
  // principle, but capping keeps corpora small; the cap is far above
  // every fixture boundary used in this project.
  const capped = Math.min(length, 1050);
  return char.repeat(capped);
}

// ---------------------------------------------------------------------------
// Candidate extraction
// ---------------------------------------------------------------------------

type WalkContext = {
  /** Ref targets already on the walk stack (cycle guard). */
  refStack: string[];
  /** Remaining recursion depth for nested schemas. */
  depth: number;
  /** Document root for `$ref` resolution (the side schema being walked). */
  rootDocument: JsonValue;
};

const MAX_WALK_DEPTH = 4;
/** Hard cap on the ranked candidate pool before ordering (deterministic). */
const MAX_CANDIDATE_POOL = 10_000;

/**
 * Collect ranked candidates from one schema node. `out` is appended in a
 * deterministic traversal order (object keys in insertion order, array
 * items in index order); final ordering happens in `generateProbes`.
 * `topLevel` is true only for the root schema of a side: bare scalar
 * boundaries keep their targeted ranks there, and are demoted when
 * nested (see the rank note above).
 */
function collectFromSchema(
  schema: JsonValue,
  ctx: WalkContext,
  out: RankedCandidate[],
  topLevel: boolean,
): void {
  if (ctx.depth <= 0 || out.length >= MAX_CANDIDATE_POOL) {
    return;
  }
  if (typeof schema === "boolean") {
    // A boolean schema accepts (true) or rejects (false) everything; the
    // generic base candidates already cover both sides.
    return;
  }
  if (!isPlainObject(schema)) {
    return;
  }

  // $ref: resolve locally and walk the target once (cycle-guarded).
  if (typeof schema.$ref === "string") {
    const ref = schema.$ref;
    if (
      (ref === "#" || ref.startsWith("#/")) &&
      !ctx.refStack.includes(ref)
    ) {
      const target = resolveLocalPointer(ctx.rootDocument, ref);
      if (target !== undefined) {
        collectFromSchema(target, {
          refStack: [...ctx.refStack, ref],
          depth: ctx.depth - 1,
          rootDocument: ctx.rootDocument,
        }, out, topLevel);
      }
    }
    // Siblings of $ref are still walked below (2020-12: $ref composes
    // with its siblings).
  }

  const childCtx: WalkContext = { ...ctx, depth: ctx.depth - 1 };
  // Ranks for this level: targeted ranks only at the top level; nested
  // bare values are demoted (see the rank note above). Object/array
  // shapes built at a nested level are branch-ranked: only the full
  // root object embedding them (built by the top-level call) is rank 3.
  const exactRank = topLevel ? RANK_EXACT_VALUE : RANK_GENERIC;
  const numericRank = topLevel ? RANK_NUMERIC_BOUNDARY : RANK_GENERIC;
  const stringRank = topLevel ? RANK_STRING_BOUNDARY : RANK_GENERIC;
  const shapeRank = topLevel ? RANK_OBJECT_SHAPE : RANK_BRANCH;
  const arrayRank = topLevel ? RANK_ARRAY_SHAPE : RANK_BRANCH;

  // --- Exact values: const / enum (data used as candidate instances). ---
  if ("const" in schema) {
    out.push({ value: schema.const, rank: exactRank });
  }
  if (Array.isArray(schema.enum)) {
    for (const entry of schema.enum) {
      out.push({ value: entry, rank: exactRank });
    }
  }

  // --- One representative per declared type (discriminates type changes
  // --- at the root; nested, the same values surface via full objects).
  for (const typeName of typeNames(schema.type)) {
    out.push({
      value: representativeValue({ type: typeName }),
      rank: topLevel ? RANK_BRANCH : RANK_GENERIC,
    });
  }

  // --- Numeric boundaries. ---
  const numericValues = new Set<number>();
  const addNumeric = (n: number): void => {
    if (Number.isFinite(n)) {
      numericValues.add(n);
    }
  };
  if (isFiniteNumber(schema.minimum)) {
    const m = schema.minimum;
    addNumeric(m);
    addNumeric(m - 1);
    addNumeric(m + 1);
    if (Number.isInteger(m)) {
      addNumeric(m - 0.5);
      addNumeric(m + 0.5);
    }
  }
  if (isFiniteNumber(schema.maximum)) {
    const m = schema.maximum;
    addNumeric(m);
    addNumeric(m - 1);
    addNumeric(m + 1);
    if (Number.isInteger(m)) {
      addNumeric(m - 0.5);
      addNumeric(m + 0.5);
    }
  }
  if (isFiniteNumber(schema.exclusiveMinimum)) {
    const m = schema.exclusiveMinimum;
    addNumeric(m);
    addNumeric(m + 1);
    addNumeric(m - 1);
    if (Number.isInteger(m)) {
      addNumeric(m + 0.5);
    }
  }
  if (isFiniteNumber(schema.exclusiveMaximum)) {
    const m = schema.exclusiveMaximum;
    addNumeric(m);
    addNumeric(m - 1);
    addNumeric(m + 1);
    if (Number.isInteger(m)) {
      addNumeric(m - 0.5);
    }
  }
  if (isFiniteNumber(schema.multipleOf) && schema.multipleOf > 0) {
    const k = schema.multipleOf;
    addNumeric(0);
    addNumeric(k);
    addNumeric(-k);
    addNumeric(2 * k);
    addNumeric(k + 1);
    addNumeric(k - 1);
    if (Number.isInteger(k) && k > 1) {
      addNumeric(1);
    }
  }
  for (const n of numericValues) {
    out.push({ value: n, rank: numericRank });
  }

  // --- String boundaries. ---
  const stringValues = new Set<string>();
  if (isFiniteNumber(schema.minLength) || isFiniteNumber(schema.maxLength)) {
    const min = isFiniteNumber(schema.minLength)
      ? Math.max(0, Math.floor(schema.minLength))
      : 0;
    const max = isFiniteNumber(schema.maxLength)
      ? Math.floor(schema.maxLength)
      : undefined;
    if (min > 0) {
      stringValues.add(repeatChar("a", min - 1));
      stringValues.add(repeatChar("a", min));
    } else {
      stringValues.add("");
    }
    stringValues.add(repeatChar("a", min + 1));
    if (max !== undefined) {
      if (max > 0) {
        stringValues.add(repeatChar("a", max - 1));
      }
      stringValues.add(repeatChar("a", max));
      stringValues.add(repeatChar("a", max + 1));
    }
  }
  if (typeof schema.pattern === "string") {
    for (const candidate of patternCandidates(schema.pattern)) {
      stringValues.add(candidate);
    }
  }
  for (const s of stringValues) {
    out.push({ value: s, rank: stringRank });
  }

  // --- Object shapes: required subsets, extra fields, keyword-named fields.
  const properties = isPlainObject(schema.properties)
    ? schema.properties
    : undefined;
  const required = Array.isArray(schema.required)
    ? schema.required.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  if (properties !== undefined || required.length > 0) {
    // One representative valid-looking value per declared property.
    const representative: { [key: string]: JsonValue } = {};
    if (properties !== undefined) {
      for (const [name, subSchema] of Object.entries(properties)) {
        representative[name] = representativeValue(subSchema);
      }
    }
    for (const name of required) {
      if (!(name in representative)) {
        representative[name] = 1;
      }
    }
    const full: { [key: string]: JsonValue } = {};
    for (const name of required) {
      full[name] = representative[name];
    }
    // Full required set (plus all declared properties when the schema
    // does not forbid extras — a realistic valid-looking object).
    const fullWithOptional: { [key: string]: JsonValue } = { ...representative };
    out.push({ value: full, rank: shapeRank });
    out.push({ value: fullWithOptional, rank: shapeRank });
    out.push({ value: {}, rank: shapeRank });
    // Each required field missing once (the other required fields kept).
    for (const missing of required) {
      const subset: { [key: string]: JsonValue } = {};
      for (const name of required) {
        if (name !== missing) {
          subset[name] = representative[name];
        }
      }
      out.push({ value: subset, rank: shapeRank });
    }
    // Extra field (discriminates additionalProperties) and a field whose
    // name collides with a schema keyword (book §6.1 boundary).
    out.push({
      value: { ...fullWithOptional, __extra_field: 1 },
      rank: shapeRank,
    });
    out.push({
      value: { ...fullWithOptional, __extra_field: "unexpected" },
      rank: shapeRank,
    });
    if (properties !== undefined && !("patternProperties" in properties)) {
      out.push({
        value: { ...fullWithOptional, patternProperties: "not-a-schema" },
        rank: shapeRank,
      });
    }
    if (properties !== undefined && !("type" in properties)) {
      out.push({
        value: { ...fullWithOptional, type: "string" },
        rank: shapeRank,
      });
    }
    // Full objects with one property at a boundary value: a nested
    // numeric/string/array bound only discriminates when the property
    // sits inside a complete object (a bare boundary scalar is invalid
    // for an object schema on both sides). At the top level these are
    // rank 3; nested, the same construction applies one level down.
    if (properties !== undefined) {
      for (const [name, subSchema] of Object.entries(properties)) {
        for (const boundary of boundaryValuesForSchema(subSchema)) {
          out.push({
            value: { ...fullWithOptional, [name]: boundary },
            rank: shapeRank,
          });
        }
      }
    }
  }

  // --- Array shapes. ---
  const itemsSchema = schema.items;
  const prefixItems = Array.isArray(schema.prefixItems)
    ? schema.prefixItems
    : undefined;
  const minItems = isFiniteNumber(schema.minItems)
    ? Math.max(0, Math.floor(schema.minItems))
    : 0;
  const maxItems = isFiniteNumber(schema.maxItems)
    ? Math.floor(schema.maxItems)
    : undefined;
  if (
    itemsSchema !== undefined ||
    prefixItems !== undefined ||
    minItems > 0 ||
    maxItems !== undefined ||
    schema.uniqueItems === true
  ) {
    const itemValue =
      itemsSchema !== undefined
        ? representativeValue(itemsSchema)
        : prefixItems !== undefined && prefixItems.length > 0
          ? representativeValue(prefixItems[0])
          : 1;
    // Length-boundary arrays use DISTINCT item values where possible:
    // repeating one value would trip `uniqueItems` on both sides and
    // hide the length boundary being probed. Duplicates get their own
    // explicit probe below.
    const sequence = (n: number): JsonValue[] =>
      distinctItemValues(itemsSchema, prefixItems, n, itemValue);
    out.push({ value: [], rank: arrayRank });
    const lengths = new Set<number>([1, minItems, minItems + 1]);
    if (minItems > 0) {
      lengths.add(minItems - 1);
    }
    if (maxItems !== undefined) {
      lengths.add(maxItems - 1);
      lengths.add(maxItems);
      lengths.add(maxItems + 1);
    }
    for (const n of lengths) {
      if (n >= 0 && n <= 12) {
        out.push({ value: sequence(n), rank: arrayRank });
      }
    }
    // Duplicate elements (discriminates uniqueItems).
    out.push({ value: [itemValue, itemValue], rank: arrayRank });
    // PrefixItems: one candidate per position, plus the full tuple.
    if (prefixItems !== undefined) {
      const tuple: JsonValue[] = prefixItems.map((sub) =>
        representativeValue(sub),
      );
      out.push({ value: tuple, rank: arrayRank });
      prefixItems.forEach((sub, index) => {
        const partial: JsonValue[] = tuple.slice(0, index + 1);
        out.push({ value: partial, rank: arrayRank });
        // Wrong-typed value at this position (from the generic pool).
        const wrong = [...tuple];
        wrong[index] =
          typeof representativeValue(sub) === "number" ? "x" : 0;
        out.push({ value: wrong, rank: RANK_BRANCH });
      });
      // One element past the tuple (discriminates `items` after prefixItems).
      out.push({ value: [...tuple, itemValue], rank: arrayRank });
      out.push({ value: [...tuple, "extra"], rank: arrayRank });
    }
    if (itemsSchema !== undefined) {
      out.push({ value: [representativeValue(itemsSchema)], rank: RANK_BRANCH });
    }
  }

  // --- Combinators: each branch contributes its own candidates. ---
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    const branches = schema[keyword];
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        const before = out.length;
        collectFromSchema(branch, childCtx, out, false);
        // Candidates contributed by a branch are branch candidates unless
        // a more specific rank was already assigned by the recursion.
        for (let i = before; i < out.length; i += 1) {
          if (out[i].rank === RANK_GENERIC) {
            out[i] = { value: out[i].value, rank: RANK_BRANCH };
          }
        }
        // A representative value for the branch itself.
        out.push({ value: representativeValue(branch), rank: RANK_BRANCH });
      }
    }
  }
  if (schema.not !== undefined) {
    // Values satisfying the `not` subschema are invalid here; values
    // outside it are valid. Both directions are useful probes.
    out.push({ value: representativeValue(schema.not), rank: RANK_BRANCH });
    collectFromSchema(schema.not, childCtx, out, false);
  }

  // --- Recurse into nested property / $defs schemas for their own
  // --- boundary candidates (object values built from them come along).
  if (properties !== undefined) {
    for (const subSchema of Object.values(properties)) {
      collectFromSchema(subSchema, childCtx, out, false);
    }
    // Objects built from each single property's candidates: an object
    // holding one property at a boundary value discriminates property
    // subschemas (e.g. a string-length bound on one field).
    for (const [name, subSchema] of Object.entries(properties)) {
      const singles = singlePropertyCandidates(name, subSchema);
      for (const value of singles) {
        out.push({ value, rank: RANK_BRANCH });
      }
    }
  }
  if (isPlainObject(schema.patternProperties)) {
    for (const subSchema of Object.values(schema.patternProperties)) {
      collectFromSchema(subSchema, childCtx, out, false);
      // A key that plausibly matches the pattern, holding a boundary value.
      out.push({
        value: { matched_key: representativeValue(subSchema) },
        rank: RANK_BRANCH,
      });
    }
  }
  if (
    (isPlainObject(schema.additionalProperties) ||
      typeof schema.additionalProperties === "boolean") &&
    schema.additionalProperties !== true
  ) {
    if (isPlainObject(schema.additionalProperties)) {
      collectFromSchema(schema.additionalProperties, childCtx, out, false);
    }
  }
  if (isPlainObject(schema.$defs)) {
    for (const subSchema of Object.values(schema.$defs)) {
      collectFromSchema(subSchema, childCtx, out, false);
    }
  }
}

/**
 * Distinct item values for length-boundary arrays. Length probes must
 * not be masked by `uniqueItems`: an array of n identical items is
 * invalid wherever uniqueItems holds, on both sides, so it can never
 * witness a minItems/maxItems change. Values are derived from the items
 * schema (enum cycle, integer run from `minimum`, distinct short
 * strings, alternating booleans) and fall back to repeating the
 * representative value when no distinct source exists.
 */
function distinctItemValues(
  itemsSchema: JsonValue | undefined,
  prefixItems: JsonValue[] | undefined,
  n: number,
  fallback: JsonValue,
): JsonValue[] {
  if (n <= 0) {
    return [];
  }
  const itemSchema =
    itemsSchema !== undefined
      ? itemsSchema
      : prefixItems !== undefined && prefixItems.length > 0
        ? prefixItems[0]
        : undefined;
  if (itemSchema !== undefined && isPlainObject(itemSchema)) {
    const enumValues = itemSchema.enum;
    if (Array.isArray(enumValues) && enumValues.length > 0) {
      return Array.from(
        { length: n },
        (_, i) => enumValues[i % enumValues.length],
      );
    }
    const types = typeNames(itemSchema.type);
    if (
      (types.includes("integer") || types.includes("number")) &&
      isFiniteNumber(itemSchema.minimum)
    ) {
      const start = Math.ceil(itemSchema.minimum);
      return Array.from({ length: n }, (_, i) =>
        types.includes("integer") ? start + i : start + i * 0.5,
      );
    }
    if (types.includes("integer") || types.includes("number")) {
      return Array.from({ length: n }, (_, i) => i);
    }
    if (types.includes("string")) {
      const min = isFiniteNumber(itemSchema.minLength)
        ? Math.max(1, Math.floor(itemSchema.minLength))
        : 1;
      const alphabet = "abcdefghij";
      return Array.from({ length: n }, (_, i) =>
        alphabet[i % alphabet.length].repeat(min),
      );
    }
    if (types.includes("boolean")) {
      return Array.from({ length: n }, (_, i) => i % 2 === 0);
    }
  }
  return Array.from({ length: n }, () => fallback);
}

/**
 * One small representative value for a schema: used to build
 * valid-looking objects/arrays. Never recursed as a schema itself.
 */
export function representativeValue(schema: JsonValue): JsonValue {
  if (typeof schema === "boolean") {
    return schema ? 1 : null;
  }
  if (!isPlainObject(schema)) {
    return 1;
  }
  if ("const" in schema) {
    return schema.const;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum[0];
  }
  const types = typeNames(schema.type);
  const pick = types.length > 0 ? types[0] : undefined;
  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    // Merge the branch representatives (object branches contribute
    // their fields; scalar branches contribute the first value).
    const merged: { [key: string]: JsonValue } = {};
    let scalar: JsonValue | undefined;
    for (const branch of schema.allOf) {
      const rep = representativeValue(branch);
      if (isPlainObject(rep)) {
        Object.assign(merged, rep);
      } else if (scalar === undefined) {
        scalar = rep;
      }
    }
    return Object.keys(merged).length > 0 ? merged : (scalar ?? 1);
  }
  if (pick === "string") {
    if (isFiniteNumber(schema.minLength) && schema.minLength > 0) {
      return repeatChar("a", Math.min(Math.floor(schema.minLength), 8));
    }
    if (typeof schema.pattern === "string") {
      const candidates = patternCandidates(schema.pattern);
      if (candidates.length > 0) {
        return candidates[0];
      }
    }
    return "example";
  }
  if (pick === "integer" || pick === "number") {
    if (isFiniteNumber(schema.minimum)) {
      return schema.minimum;
    }
    if (isFiniteNumber(schema.exclusiveMinimum)) {
      return schema.exclusiveMinimum + 1;
    }
    if (isFiniteNumber(schema.maximum)) {
      return schema.maximum;
    }
    return pick === "integer" ? 1 : 1.5;
  }
  if (pick === "boolean") {
    return true;
  }
  if (pick === "array") {
    if (Array.isArray(schema.prefixItems) && schema.prefixItems.length > 0) {
      return schema.prefixItems.map((sub) => representativeValue(sub));
    }
    if (schema.items !== undefined) {
      return [representativeValue(schema.items)];
    }
    return [];
  }
  if (pick === "object") {
    const obj: { [key: string]: JsonValue } = {};
    if (isPlainObject(schema.properties)) {
      for (const [name, sub] of Object.entries(schema.properties)) {
        obj[name] = representativeValue(sub);
      }
    }
    return obj;
  }
  if (pick === "null") {
    return null;
  }
  // No explicit type: prefer a value from the most specific keyword.
  if (isFiniteNumber(schema.minimum) || isFiniteNumber(schema.maximum)) {
    return isFiniteNumber(schema.minimum) ? schema.minimum : 1;
  }
  if (
    isFiniteNumber(schema.minLength) ||
    isFiniteNumber(schema.maxLength) ||
    typeof schema.pattern === "string"
  ) {
    return "example";
  }
  if (isPlainObject(schema.properties)) {
    const obj: { [key: string]: JsonValue } = {};
    for (const [name, sub] of Object.entries(schema.properties)) {
      obj[name] = representativeValue(sub);
    }
    return obj;
  }
  return 1;
}

/**
 * Single-property objects holding boundary values for one property's
 * subschema (e.g. `{ "price": -1 }` for a `minimum: 0` field). Limited to
 * a handful of values per property so the pool stays small.
 */
function singlePropertyCandidates(
  name: string,
  subSchema: JsonValue,
): JsonValue[] {
  const values: JsonValue[] = [];
  if (!isPlainObject(subSchema)) {
    return values;
  }
  if ("const" in subSchema) {
    values.push({ [name]: subSchema.const });
  }
  if (Array.isArray(subSchema.enum)) {
    for (const entry of subSchema.enum.slice(0, 4)) {
      values.push({ [name]: entry });
    }
  }
  if (isFiniteNumber(subSchema.minimum)) {
    values.push({ [name]: subSchema.minimum - 1 });
    values.push({ [name]: subSchema.minimum });
  }
  if (isFiniteNumber(subSchema.maximum)) {
    values.push({ [name]: subSchema.maximum });
    values.push({ [name]: subSchema.maximum + 1 });
  }
  if (isFiniteNumber(subSchema.multipleOf) && subSchema.multipleOf > 0) {
    values.push({ [name]: 1 });
    values.push({ [name]: subSchema.multipleOf });
  }
  if (isFiniteNumber(subSchema.minLength)) {
    values.push({ [name]: repeatChar("a", Math.max(0, Math.floor(subSchema.minLength) - 1)) });
    values.push({ [name]: repeatChar("a", Math.floor(subSchema.minLength)) });
  }
  if (isFiniteNumber(subSchema.maxLength)) {
    values.push({ [name]: repeatChar("a", Math.floor(subSchema.maxLength)) });
    values.push({ [name]: repeatChar("a", Math.floor(subSchema.maxLength) + 1) });
  }
  if (typeof subSchema.pattern === "string") {
    for (const candidate of patternCandidates(subSchema.pattern).slice(0, 2)) {
      values.push({ [name]: candidate });
    }
  }
  return values;
}

/**
 * Heuristic pattern-guided string candidates. This is NOT a regex
 * solver: it recognises the common character-class shorthands that
 * appear in synthetic fixtures and emits one plausibly-matching and one
 * plausibly-non-matching string for each. A pattern it cannot interpret
 * still yields generic strings, so generation never depends on solving
 * an arbitrary regex. When the pattern pins a digit run to an exact
 * length (`{n}`), a digit string of exactly that length comes first, so
 * it is also the representative value for the field.
 */
export function patternCandidates(pattern: string): string[] {
  const out: string[] = [];
  const lower = pattern.toLowerCase();
  const exactDigitRun = pattern.match(/\[0-9\]\{(\d+)\}|\\d\{(\d+)\}/);
  if (exactDigitRun !== null) {
    const n = Number(exactDigitRun[1] ?? exactDigitRun[2]);
    if (Number.isInteger(n) && n >= 1 && n <= 32) {
      out.push("1234567890".repeat(Math.ceil(n / 10)).slice(0, n));
      out.push("1".repeat(Math.max(1, n - 1)));
    }
  }
  if (lower.includes("a-z")) {
    out.push("abc");
    out.push("ABC");
  }
  if (pattern.includes("A-Z") && pattern.includes("0-9")) {
    out.push("ABC123");
  }
  if (lower.includes("a-z") && lower.includes("0-9")) {
    out.push("abc123");
  }
  if (lower.includes("0-9") || lower.includes("\\d")) {
    out.push("123");
    out.push("12345");
    out.push("abc");
  }
  if (lower.includes("a-f")) {
    out.push("deadbeef");
  }
  if (pattern.includes("@")) {
    out.push("user@example.com");
    out.push("not-an-email");
  }
  if (pattern.includes("^") && pattern.includes("$")) {
    // Anchored pattern: a short alphanumeric string is a reasonable
    // generic attempt, plus a string with a character outside [A-Za-z0-9].
    out.push("abc123");
    out.push("!!!___");
  }
  out.push("aaa");
  out.push("");
  // De-duplicate, preserving order.
  return [...new Set(out)];
}

/**
 * Boundary values for one (sub)schema, used to build full objects with
 * a single property at a boundary value. Covers const/enum, numeric and
 * string bounds, pattern-guided strings, boolean values, array shapes
 * and object representatives. Capped at 8 values so the full-object pool
 * stays small. This is a value-level helper only: it never treats data
 * under const/enum as schemas.
 */
export function boundaryValuesForSchema(schema: JsonValue): JsonValue[] {
  if (typeof schema === "boolean") {
    return schema ? [1] : [null];
  }
  if (!isPlainObject(schema)) {
    return [];
  }
  const values: JsonValue[] = [];
  const push = (value: JsonValue): void => {
    const key = canonicalJson(value);
    if (!values.some((existing) => canonicalJson(existing) === key)) {
      values.push(value);
    }
  };
  if ("const" in schema) {
    push(schema.const);
  }
  if (Array.isArray(schema.enum)) {
    for (const entry of schema.enum.slice(0, 4)) {
      push(entry);
    }
  }
  if (isFiniteNumber(schema.minimum)) {
    push(schema.minimum - 1);
    push(schema.minimum);
  }
  if (isFiniteNumber(schema.maximum)) {
    push(schema.maximum);
    push(schema.maximum + 1);
  }
  if (isFiniteNumber(schema.exclusiveMinimum)) {
    push(schema.exclusiveMinimum);
    push(schema.exclusiveMinimum + 1);
  }
  if (isFiniteNumber(schema.exclusiveMaximum)) {
    push(schema.exclusiveMaximum);
    push(schema.exclusiveMaximum - 1);
  }
  if (isFiniteNumber(schema.multipleOf) && schema.multipleOf > 0) {
    push(1);
    push(schema.multipleOf);
  }
  if (isFiniteNumber(schema.minLength)) {
    push(repeatChar("a", Math.max(0, Math.floor(schema.minLength) - 1)));
    push(repeatChar("a", Math.floor(schema.minLength)));
  }
  if (isFiniteNumber(schema.maxLength)) {
    push(repeatChar("a", Math.floor(schema.maxLength)));
    push(repeatChar("a", Math.floor(schema.maxLength) + 1));
  }
  if (typeof schema.pattern === "string") {
    for (const candidate of patternCandidates(schema.pattern).slice(0, 3)) {
      push(candidate);
    }
  }
  const types = typeNames(schema.type);
  if (types.includes("boolean")) {
    push(true);
    push(false);
  }
  if (
    types.includes("array") ||
    schema.items !== undefined ||
    Array.isArray(schema.prefixItems)
  ) {
    const itemSchema =
      schema.items !== undefined
        ? schema.items
        : Array.isArray(schema.prefixItems) && schema.prefixItems.length > 0
          ? schema.prefixItems[0]
          : true;
    const item = representativeValue(itemSchema);
    push([]);
    push([item]);
    push([item, item]);
  }
  if (types.includes("object") || isPlainObject(schema.properties)) {
    const rep = representativeValue(schema);
    push(rep);
    if (isPlainObject(rep)) {
      push({ ...rep, __extra_field: 1 });
    }
  }
  if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
    const branches = (schema.anyOf ?? schema.oneOf) as JsonValue[];
    for (const branch of branches.slice(0, 2)) {
      for (const value of boundaryValuesForSchema(branch).slice(0, 2)) {
        push(value);
      }
    }
  }
  return values.slice(0, 8);
}

/** Generic base-type candidates, always included (rank: generic). Kept
 *  small (12 values) so the fixed 20-probe corpora are spent on
 *  constraint-targeted candidates first. */
function genericCandidates(): RankedCandidate[] {
  const values: JsonValue[] = [
    null,
    true,
    false,
    0,
    1,
    -1,
    0.5,
    "",
    "a",
    "example",
    [],
    {},
  ];
  return values.map((value) => ({ value, rank: RANK_GENERIC }));
}

/**
 * Collect the ranked, de-duplicated candidate pool for one compiled
 * pair (both sides pooled). Exported for tests and for T005 diagnostics;
 * `generateProbes` is the frozen entry point.
 */
export function collectCandidates(pair: CompiledPair): JsonValue[] {
  return collectRankedCandidates(pair).map((candidate) => candidate.value);
}

/**
 * Ranked candidate pool with ranks attached (same pool as
 * `collectCandidates`, but ranks preserved for ordering in
 * `generateProbes` and for tests that assert rank behaviour).
 */
export function collectRankedCandidates(
  pair: CompiledPair,
): RankedCandidate[] {
  const ranked: RankedCandidate[] = [];
  for (const schema of [pair.leftSchema, pair.rightSchema]) {
    const ctx: WalkContext = {
      refStack: [],
      depth: MAX_WALK_DEPTH,
      rootDocument: schema,
    };
    collectFromSchema(schema, ctx, ranked, true);
  }
  ranked.push(...genericCandidates());
  const byCanonical = new Map<string, RankedCandidate>();
  for (const candidate of ranked) {
    if (!withinInstanceLimits(candidate.value)) {
      continue;
    }
    const key = canonicalJson(candidate.value);
    const existing = byCanonical.get(key);
    if (existing === undefined || candidate.rank < existing.rank) {
      byCanonical.set(key, candidate);
    }
  }
  return [...byCanonical.values()];
}

// ---------------------------------------------------------------------------
// Random top-up generation (only when the candidate pool is smaller than
// the requested count). Values are drawn from the seeded PRNG only.
// ---------------------------------------------------------------------------

/** Pick a random declared type name from a schema, if any. */
function randomValueForSchema(
  schema: JsonValue,
  rand: () => number,
  depth: number,
): JsonValue {
  if (depth <= 0) {
    return 1;
  }
  if (typeof schema === "boolean") {
    return schema ? 1 : null;
  }
  if (!isPlainObject(schema)) {
    return 1;
  }
  if ("const" in schema && rand() < 0.5) {
    return schema.const;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0 && rand() < 0.5) {
    return schema.enum[Math.floor(rand() * schema.enum.length)];
  }
  const types = typeNames(schema.type);
  const type =
    types.length > 0
      ? types[Math.floor(rand() * types.length)]
      : ["null", "boolean", "number", "string", "array", "object"][
          Math.floor(rand() * 6)
        ];
  switch (type) {
    case "null":
      return null;
    case "boolean":
      return rand() < 0.5;
    case "integer": {
      const lo = isFiniteNumber(schema.minimum)
        ? Math.ceil(schema.minimum)
        : -10;
      const hi = isFiniteNumber(schema.maximum)
        ? Math.floor(schema.maximum)
        : 10;
      const span = Math.max(1, hi - lo + 1);
      return lo + Math.floor(rand() * span);
    }
    case "number": {
      const lo = isFiniteNumber(schema.minimum) ? schema.minimum : -10;
      const hi = isFiniteNumber(schema.maximum) ? schema.maximum : 10;
      return lo + rand() * (hi - lo);
    }
    case "string": {
      const alphabet = "abcXYZ019";
      const min = isFiniteNumber(schema.minLength)
        ? Math.floor(schema.minLength)
        : 0;
      const max = isFiniteNumber(schema.maxLength)
        ? Math.floor(schema.maxLength)
        : 8;
      const len = min + Math.floor(rand() * (Math.max(0, max - min) + 3));
      let out = "";
      for (let i = 0; i < Math.min(len, 32); i += 1) {
        out += alphabet[Math.floor(rand() * alphabet.length)];
      }
      return out;
    }
    case "array": {
      const len = Math.floor(rand() * 4);
      const itemSchema =
        schema.items !== undefined
          ? schema.items
          : Array.isArray(schema.prefixItems) && schema.prefixItems.length > 0
            ? schema.prefixItems[0]
            : true;
      return Array.from({ length: len }, () =>
        randomValueForSchema(itemSchema, rand, depth - 1),
      );
    }
    case "object": {
      const obj: { [key: string]: JsonValue } = {};
      if (isPlainObject(schema.properties)) {
        for (const [name, sub] of Object.entries(schema.properties)) {
          if (rand() < 0.7) {
            obj[name] = randomValueForSchema(sub, rand, depth - 1);
          }
        }
      }
      return obj;
    }
    default:
      return 1;
  }
}

// ---------------------------------------------------------------------------
// Frozen entry point (book §7.3)
// ---------------------------------------------------------------------------

/**
 * Generate `count` deterministic probe instances for a compiled pair.
 *
 * - `count` must be an integer in [1, MAX_CASE_COUNT (5000)]; otherwise a
 *   `RangeError` is thrown (callers map it to RESOURCE_LIMIT upstream).
 * - The returned sequence is a pure function of (leftSchema, rightSchema,
 *   seed, count): same inputs always give the same sequence, in the same
 *   order.
 * - When the ranked candidate pool holds at least `count` distinct
 *   values, the first `count` in (rank, seed-hash) order are returned.
 * - When the pool is smaller, the remainder is filled with seeded
 *   pseudo-random values guided by the two schemas, de-duplicated against
 *   the pool, until `count` is reached or the attempt budget (20x the
 *   shortfall) is exhausted; if the budget is exhausted first, the
 *   returned array is shorter than `count` and the shortfall is the
 *   caller's signal that the pair's value space is too small to fill
 *   (e.g. a bare `{"const": 1}` pair). Fixture pairs in this project are
 *   designed so the pool always covers the requested count.
 */
export function generateProbes(
  pair: CompiledPair,
  seed: number,
  count: number,
): JsonValue[] {
  if (!Number.isInteger(count) || count < 1 || count > MAX_CASE_COUNT) {
    throw new RangeError(
      `Probe count must be an integer in [1, ${MAX_CASE_COUNT}]; got ${String(count)}.`,
    );
  }
  if (!Number.isFinite(seed)) {
    throw new RangeError(`Seed must be a finite number; got ${String(seed)}.`);
  }

  const ranked = collectRankedCandidates(pair);
  const rand = createMulberry32(seed);
  // Seed-hash order inside each rank: the hash mixes the seed with the
  // candidate's canonical JSON, so the order is seed-dependent but
  // stable across runs.
  const ordered = [...ranked].sort((a, b) => {
    if (a.rank !== b.rank) {
      return a.rank - b.rank;
    }
    const ha = fnv1a32(`${seed}:${canonicalJson(a.value)}`);
    const hb = fnv1a32(`${seed}:${canonicalJson(b.value)}`);
    if (ha !== hb) {
      return ha - hb;
    }
    // Final tie-break: canonical JSON order (deterministic, seed-free).
    const ca = canonicalJson(a.value);
    const cb = canonicalJson(b.value);
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });

  const seen = new Set<string>();
  const probes: JsonValue[] = [];
  for (const candidate of ordered) {
    const key = canonicalJson(candidate.value);
    if (!seen.has(key)) {
      seen.add(key);
      probes.push(candidate.value);
      if (probes.length >= count) {
        return probes;
      }
    }
  }

  // Top-up with seeded pseudo-random values guided by either schema.
  const schemas = [pair.leftSchema, pair.rightSchema];
  let attempts = 0;
  const maxAttempts = Math.max(100, 20 * (count - probes.length));
  while (probes.length < count && attempts < maxAttempts) {
    attempts += 1;
    const schema = schemas[Math.floor(rand() * schemas.length)];
    const value = randomValueForSchema(schema, rand, 3);
    if (!withinInstanceLimits(value)) {
      continue;
    }
    const key = canonicalJson(value);
    if (!seen.has(key)) {
      seen.add(key);
      probes.push(value);
    }
  }
  return probes;
}
