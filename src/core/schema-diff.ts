/**
 * P039 SchemaWitness — schema-path difference hints for a witness
 * (SPEC 1.0.0, T007).
 *
 * Authority: PROJECT_BOOK.md §6.6 (structural explanation — three
 * evidence classes), §7 (Witness.failingSideErrors), §8.1 (worked
 * example: {id: 7}, #/required); IMPLEMENTATION_PLAN.md §0, §4
 * P039-T007 card.
 *
 * This module turns a witness into readable clues. It produces exactly
 * the three evidence classes of book §6.6:
 *   1. the instance path, from the failing side's Ajv errors;
 *   2. the schema path and keyword, from the failing side;
 *   3. candidate related structural changes between S1 and S2 (JSON
 *      Pointer diffs adjacent to or corresponding with the failure
 *      path).
 *
 * Honesty rule — hints only, never a root-cause claim (book §6.6,
 * FR09): the third class is labelled "related hints, not a causal
 * proof" in the type docs, in every hint note, and in every rendered
 * line. The system never infers that one schema change is the unique
 * unique origin of the difference. When no adjacent structural change
 * can be found, the hint says so explicitly ("no related structural
 * change identified") and never invents one.
 *
 * Scope of the structural diff: only schema-valued positions are
 * compared as structure (book §6.1 boundary). The values of
 * data-valued keywords (`const`, `enum`, `default`, `examples`) are
 * compared wholesale at their keyword pointer — a changed `const`
 * value is reported at e.g. `/properties/payload/const` — but the
 * diff never descends INTO those values, so a `properties` key inside
 * a `const` object is never reported as a schema location. Schema
 * nodes reached only through `$ref` are not descended into either;
 * the `$ref` value itself is compared as a scalar.
 *
 * Adjacency rule (deterministic, documented here and asserted by
 * test): a structural change at pointer C is related to a failure
 * pointer F when C equals F, C is an ancestor of F, F is an ancestor
 * of C, or C and F share the same parent pointer (siblings under the
 * same schema node). The same rule is applied against the schema
 * pointer derived from the failing instance path (instance tokens
 * mapped through `properties` / `prefixItems` / `items` /
 * `additionalProperties` of the failing schema), when that mapping
 * resolves.
 *
 * No network, no telemetry; synthetic data only. This module never
 * claims NO_DIFFERENCE_FOUND means the two schemas accept the same
 * instances, and never uses sameness-claim wording.
 */

import { collectSchemaNodes } from "./schema-walker.js";
import {
  joinPointer,
  parsePointer,
  resolveLocalPointer,
  type CompiledPair,
  type JsonValue,
  type SchemaSide,
  type Witness,
} from "./types.js";

// ---------------------------------------------------------------------------
// Qualification — carried by every hint note and every rendered line.
// ---------------------------------------------------------------------------

/**
 * The mandatory qualification for the third evidence class (book
 * §6.6 / FR09). Every SchemaDiffHint.note and every line formatHint()
 * emits about related changes contains this exact string.
 */
export const SCHEMA_DIFF_QUALIFIER =
  "Related hints, not a causal proof." as const;

/** Note text used when no adjacent structural change can be found. */
export const NO_RELATED_CHANGE_NOTE =
  `No related structural change identified adjacent to this failure path. ${SCHEMA_DIFF_QUALIFIER}` as const;

// ---------------------------------------------------------------------------
// Structural diff between S1 and S2
// ---------------------------------------------------------------------------

/** How one schema location differs between the two sides. */
export type SchemaChangeKind = "added" | "removed" | "changed";

/**
 * One structural difference between the left and right schemas, at a
 * JSON Pointer (RFC 6901) into the schema document.
 *
 * - `side` names where the change lives: "LEFT" for a location present
 *   only in the left schema (removed), "RIGHT" for one present only
 *   in the right schema (added), "BOTH" for a location present in
 *   both schemas whose value differs (changed).
 * - `keyword`, when set, is the schema keyword whose value was
 *   added, removed or changed at `pointer` (e.g. pointer
 *   "/required", keyword "required"). When unset, the whole schema
 *   node at `pointer` was added or removed.
 * - A change is a candidate clue only: it does not by itself prove
 *   that this change produced any witnessed difference. See
 *   SCHEMA_DIFF_QUALIFIER.
 */
export type SchemaChange = {
  side: "LEFT" | "RIGHT" | "BOTH";
  pointer: string;
  change: SchemaChangeKind;
  keyword?: string;
};

/** Keywords whose values are schemas (or arrays/maps of schemas). */
const SCHEMA_VALUED_KEYWORDS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "additionalProperties",
  "items",
  "not",
  "prefixItems",
  "allOf",
  "anyOf",
  "oneOf",
]);

function isPlainObject(
  value: JsonValue | undefined,
): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Deep equality for JSON values: object key order is insignificant,
 * array order is significant. Used only to compare scalar / data
 * keyword values at one pointer; it never descends into a value and
 * reports inner pointers.
 */
export function jsonDeepEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== typeof b) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      return false;
    }
    if (a.length !== b.length) {
      return false;
    }
    return a.every((value, index) => jsonDeepEqual(value, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) {
      return false;
    }
    return aKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        jsonDeepEqual(a[key], b[key]),
    );
  }
  return false;
}

/**
 * Keywords whose array values are order-insensitive (book §1.3:
 * `required` and `enum` order changes do not change the accepted
 * set; a `type` array is likewise an unordered set of types). A
 * reorder of one of these arrays is not a structural change.
 */
const ORDER_INSENSITIVE_ARRAY_KEYWORDS: ReadonlySet<string> = new Set([
  "required",
  "enum",
  "type",
]);

/** Compare two values of one schema keyword, honouring order-insensitivity above. */
function keywordValuesEqual(
  keyword: string,
  a: JsonValue,
  b: JsonValue,
): boolean {
  if (
    ORDER_INSENSITIVE_ARRAY_KEYWORDS.has(keyword) &&
    Array.isArray(a) &&
    Array.isArray(b)
  ) {
    if (a.length !== b.length) {
      return false;
    }
    const bStrings = b.map((value) => JSON.stringify(value));
    return a.every((value) => {
      const s = JSON.stringify(value);
      const index = bStrings.indexOf(s);
      if (index === -1) {
        return false;
      }
      bStrings.splice(index, 1);
      return true;
    });
  }
  return jsonDeepEqual(a, b);
}
function isAncestorOrSelf(ancestor: string, pointer: string): boolean {
  if (ancestor === "") {
    return true;
  }
  return pointer === ancestor || pointer.startsWith(`${ancestor}/`);
}

/** Parent pointer of `pointer`; null for the root (""). */
function parentPointer(pointer: string): string | null {
  if (pointer === "") {
    return null;
  }
  const slash = pointer.lastIndexOf("/");
  return slash === 0 ? "" : pointer.slice(0, slash);
}

/**
 * Compute the structural differences between two schemas as JSON
 * Pointer diffs.
 *
 * Method: collect the schema nodes of each side (schema-valued
 * positions only, per book §6.1 — see schema-walker.ts), then compare
 * the union of node pointers in document order (left order first,
 * then right-only pointers in right order):
 *   - a node present on one side only is reported once, at its
 *     topmost such pointer (descendants are covered by the ancestor
 *     and are not reported separately);
 *   - a node present on both sides is compared keyword by keyword,
 *     excluding schema-valued keywords (their sub-schemas are
 *     separate nodes and are compared at their own pointers). A
 *     keyword present on one side only, or with a differing value,
 *     is reported at `<node pointer>/<keyword>`. Data-valued
 *     keywords (`const`, `enum`, `default`, ...) are compared
 *     wholesale: the diff never descends into their values.
 *   - a boolean schema node versus an object node at the same
 *     pointer is reported as a change at that pointer.
 *
 * The result is deterministic: same inputs give the same list in the
 * same order. An empty list means no structural difference was found
 * at schema-valued positions — it is not a claim about the schemas
 * accepting the same instances.
 */
export function diffSchemas(
  leftSchema: JsonValue,
  rightSchema: JsonValue,
): SchemaChange[] {
  const leftNodes = new Map(
    collectSchemaNodes(leftSchema).map((n) => [n.pointer, n.node] as const),
  );
  const rightNodes = new Map(
    collectSchemaNodes(rightSchema).map((n) => [n.pointer, n.node] as const),
  );

  const changes: SchemaChange[] = [];

  // Union of pointers in deterministic order: left document order,
  // then right-only pointers in right document order.
  const pointers: string[] = [...leftNodes.keys()];
  for (const pointer of rightNodes.keys()) {
    if (!leftNodes.has(pointer)) {
      pointers.push(pointer);
    }
  }

  // Pointers present on exactly one side, for the topmost-only rule.
  const leftOnly = new Set(
    pointers.filter((p) => leftNodes.has(p) && !rightNodes.has(p)),
  );
  const rightOnly = new Set(
    pointers.filter((p) => rightNodes.has(p) && !leftNodes.has(p)),
  );

  /** True when a proper ancestor of `pointer` is in `sideOnly`. */
  const hasSingleSideAncestor = (
    pointer: string,
    sideOnly: ReadonlySet<string>,
  ): boolean => {
    let parent = parentPointer(pointer);
    while (parent !== null) {
      if (sideOnly.has(parent)) {
        return true;
      }
      parent = parentPointer(parent);
    }
    return false;
  };

  for (const pointer of pointers) {
    const leftNode = leftNodes.get(pointer);
    const rightNode = rightNodes.get(pointer);
    const onLeft = leftNode !== undefined;
    const onRight = rightNode !== undefined;

    if (onLeft && !onRight) {
      // Whole node removed — report only the topmost such node.
      if (!hasSingleSideAncestor(pointer, leftOnly)) {
        changes.push({ side: "LEFT", pointer, change: "removed" });
      }
      continue;
    }
    if (onRight && !onLeft) {
      if (!hasSingleSideAncestor(pointer, rightOnly)) {
        changes.push({ side: "RIGHT", pointer, change: "added" });
      }
      continue;
    }
    // Both sides have a node here.
    if (leftNode === rightNode) {
      continue;
    }
    if (typeof leftNode === "boolean" || typeof rightNode === "boolean") {
      // Boolean schema vs object schema (or differing booleans, the
      // `leftNode === rightNode` check above already excluded equal
      // booleans): one change at the node pointer itself.
      changes.push({ side: "BOTH", pointer, change: "changed" });
      continue;
    }
    if (!isPlainObject(leftNode) || !isPlainObject(rightNode)) {
      // A malformed would-be schema node on one side (collectSchemaNodes
      // visits those too): report the node itself as changed.
      changes.push({ side: "BOTH", pointer, change: "changed" });
      continue;
    }
    // Object vs object: compare keyword by keyword, skipping
    // schema-valued keywords (covered as child nodes).
    const keywords = new Set([
      ...Object.keys(leftNode),
      ...Object.keys(rightNode),
    ]);
    for (const keyword of keywords) {
      if (SCHEMA_VALUED_KEYWORDS.has(keyword)) {
        continue;
      }
      const keywordPointer = joinPointer(pointer, keyword);
      const inLeft = Object.prototype.hasOwnProperty.call(leftNode, keyword);
      const inRight = Object.prototype.hasOwnProperty.call(rightNode, keyword);
      if (inLeft && !inRight) {
        changes.push({
          side: "LEFT",
          pointer: keywordPointer,
          change: "removed",
          keyword,
        });
      } else if (inRight && !inLeft) {
        changes.push({
          side: "RIGHT",
          pointer: keywordPointer,
          change: "added",
          keyword,
        });
      } else if (!keywordValuesEqual(keyword, leftNode[keyword], rightNode[keyword])) {
        changes.push({
          side: "BOTH",
          pointer: keywordPointer,
          change: "changed",
          keyword,
        });
      }
    }
  }

  return changes;
}

// ---------------------------------------------------------------------------
// Hints
// ---------------------------------------------------------------------------

/**
 * One structural-explanation hint for a single failing-side Ajv error
 * (book §6.6, three evidence classes).
 *
 * - `instancePath`, `schemaPath`, `keyword` are copied verbatim from
 *   the failing side's Ajv error (classes 1 and 2).
 * - `failingSide` is the side that rejected the instance: the
 *   opposite of the witness direction's accepting side (a LEFT_ONLY
 *   witness failed on the RIGHT, and vice versa).
 * - `relatedPointers` holds the candidate related structural changes
 *   (class 3): JSON Pointer diffs between S1 and S2 adjacent to or
 *   corresponding with the failure path. These are RELATED HINTS, NOT
 *   A CAUSAL PROOF — the system does not infer that any one of them
 *   is the unique origin of the difference. An empty list means
 *   no adjacent structural change was identified; nothing is
 *   invented to fill it.
 * - `note` always carries the SCHEMA_DIFF_QUALIFIER wording, and
 *   states explicitly when no related structural change was found.
 */
export type SchemaDiffHint = {
  instancePath: string;
  schemaPath: string;
  keyword: string;
  failingSide: SchemaSide;
  relatedPointers: SchemaChange[];
  note: string;
};

/**
 * Strip the "#" fragment marker from an Ajv schemaPath to get a plain
 * JSON Pointer ("" for the root). Ajv schemaPaths look like
 * "#/required" or "#/properties/id/type". A value that is not a
 * fragment pointer is returned unchanged when it already looks like
 * a pointer, and "" otherwise.
 */
export function schemaPathToPointer(schemaPath: string): string {
  if (schemaPath === "#") {
    return "";
  }
  if (schemaPath.startsWith("#/")) {
    return schemaPath.slice(1);
  }
  if (schemaPath === "" || schemaPath.startsWith("/")) {
    return schemaPath;
  }
  return "";
}

/**
 * Map a failing instance path to the corresponding schema pointer in
 * the FAILING schema, by walking the schema along the instance
 * tokens: an object token maps through `properties/<token>`, an
 * array index maps through `prefixItems/<index>` when present and
 * otherwise through `items`, and an object token with no matching
 * property maps through `additionalProperties` when that is a schema.
 * The walk stops at the first token it cannot resolve (e.g. a
 * `patternProperties` match, which needs the instance value, not
 * just the path), and returns the pointer reached so far. Returns
 * null for a malformed instance path.
 *
 * The returned pointer is a correspondence clue for adjacency, not a
 * claim that the schema node at that pointer rejected the instance.
 */
export function instancePathToSchemaPointer(
  failingSchema: JsonValue,
  instancePath: string,
): string | null {
  const tokens = parsePointer(instancePath);
  if (tokens === null) {
    return null;
  }
  let pointer = "";
  for (const token of tokens) {
    const node = resolveLocalPointer(failingSchema, pointer);
    if (!isPlainObject(node)) {
      break;
    }
    if (
      isPlainObject(node["properties"]) &&
      Object.prototype.hasOwnProperty.call(node["properties"], token)
    ) {
      pointer = joinPointer(joinPointer(pointer, "properties"), token);
      continue;
    }
    const index = Number(token);
    if (
      Number.isInteger(index) &&
      index >= 0 &&
      Array.isArray(node["prefixItems"]) &&
      index < node["prefixItems"].length
    ) {
      pointer = joinPointer(
        joinPointer(pointer, "prefixItems"),
        String(index),
      );
      continue;
    }
    if (node["items"] !== undefined) {
      pointer = joinPointer(pointer, "items");
      continue;
    }
    if (node["additionalProperties"] !== undefined) {
      pointer = joinPointer(pointer, "additionalProperties");
      continue;
    }
    break;
  }
  return pointer;
}

/**
 * Adjacency test between one structural-change pointer and one
 * failure pointer: equal, ancestor/descendant, or siblings under the
 * same parent pointer (same schema node). This is the definition of
 * "adjacent to or corresponding with" used by explainWitness().
 */
export function isRelatedPointer(
  changePointer: string,
  failurePointer: string,
): boolean {
  if (
    isAncestorOrSelf(changePointer, failurePointer) ||
    isAncestorOrSelf(failurePointer, changePointer)
  ) {
    return true;
  }
  const changeParent = parentPointer(changePointer);
  const failureParent = parentPointer(failurePointer);
  return (
    changeParent !== null &&
    failureParent !== null &&
    changeParent === failureParent
  );
}

/**
 * Explain one witness as a list of structural hints — one hint per
 * failing-side Ajv error, in the witness's error order.
 *
 * Each hint carries the error's instancePath / schemaPath / keyword
 * verbatim, the failing side, and the structural changes between the
 * two schemas that are adjacent to (or correspond with) that error's
 * failure path. A hint with no adjacent change carries an empty
 * `relatedPointers` list and the explicit "no related structural
 * change identified" note — no change is ever invented.
 *
 * Every hint note carries the "related hints, not a causal proof"
 * qualification. No hint states or implies a single origin.
 */
export function explainWitness(
  pair: CompiledPair,
  witness: Witness,
): SchemaDiffHint[] {
  const failingSide: SchemaSide =
    witness.direction === "LEFT_ONLY" ? "RIGHT" : "LEFT";
  const failingSchema =
    failingSide === "LEFT" ? pair.leftSchema : pair.rightSchema;
  const changes = diffSchemas(pair.leftSchema, pair.rightSchema);

  return witness.failingSideErrors.map((error) => {
    const failurePointer = schemaPathToPointer(error.schemaPath);
    const instancePointer = instancePathToSchemaPointer(
      failingSchema,
      error.instancePath,
    );
    const relatedPointers = changes.filter(
      (change) =>
        isRelatedPointer(change.pointer, failurePointer) ||
        // The instance-derived pointer only adds signal when the walk
        // resolved at least one token: an empty ("") pointer is the
        // schema root, an ancestor of every change, so using it would
        // relate every change to every root-instance failure.
        (instancePointer !== null &&
          instancePointer !== "" &&
          isRelatedPointer(change.pointer, instancePointer)),
    );
    const note =
      relatedPointers.length === 0
        ? NO_RELATED_CHANGE_NOTE
        : `${relatedPointers.length} related structural change${relatedPointers.length === 1 ? "" : "s"} adjacent to this failure path. ${SCHEMA_DIFF_QUALIFIER}`;
    return {
      instancePath: error.instancePath,
      schemaPath: error.schemaPath,
      keyword: error.keyword,
      failingSide,
      relatedPointers,
      note,
    };
  });
}

// ---------------------------------------------------------------------------
// Rendering (UI-facing copy — the qualification travels with it)
// ---------------------------------------------------------------------------

/**
 * Render one hint as human-readable text for the evidence panel.
 * Every line about related changes carries the "related hints, not a
 * causal proof" qualification; when no related change was found the
 * text says so instead of guessing one. The rendered text never
 * states a single origin and never uses sameness-claim wording.
 */
export function formatHint(hint: SchemaDiffHint): string {
  const lines: string[] = [
    `Failure: keyword "${hint.keyword}" at instance path "${hint.instancePath}" ` +
      `(schema path "${hint.schemaPath}", failing side ${hint.failingSide}).`,
  ];
  if (hint.relatedPointers.length === 0) {
    lines.push(
      `No related structural change identified. ${SCHEMA_DIFF_QUALIFIER}`,
    );
  } else {
    lines.push(
      `Related structural changes (${SCHEMA_DIFF_QUALIFIER}):`,
    );
    for (const change of hint.relatedPointers) {
      const keywordSuffix =
        change.keyword !== undefined ? ` (keyword "${change.keyword}")` : "";
      lines.push(
        `  - [${change.side}] ${change.change} ${change.pointer}${keywordSuffix}`,
      );
    }
  }
  return lines.join("\n");
}
