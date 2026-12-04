/**
 * P039 SchemaWitness — Schema/Data boundary scanner (SPEC 1.0.0, T003).
 *
 * Authority: PROJECT_BOOK.md §6.1 (the FIRST algorithm boundary), §5.1/§5.2
 * (support matrix), §5.3 (limits); IMPLEMENTATION_PLAN.md §0 rules 3 and 6;
 * docs/CONTRACTS.md §4/§5.3; docs/ADR-001.md.
 *
 * This module is the authoritative boundary scanner for the project
 * (CONTRACTS.md §11). It reuses the keyword tables and classification in
 * support-profile.ts — it never keeps a private copy of the matrix — and
 * it is the scanner compilePair() trusts before any Ajv compilation runs.
 *
 * Boundary rule (book §6.1): the scanner recurses ONLY schema-valued
 * positions:
 *   - values of `properties`, `patternProperties` and `$defs` (the map
 *     keys themselves are ordinary names, never keywords — a property
 *     literally named "patternProperties" is a field name, not the
 *     keyword);
 *   - the schema value of `additionalProperties`, `items` and `not`;
 *   - the elements of `prefixItems`, `allOf`, `anyOf` and `oneOf`.
 *
 * It NEVER recurses data-valued positions, even when the data looks like
 * a schema: `const`, `enum`, `default`, `examples` values, and scalar
 * parameters (`required`, `type`, `minLength`, ...). Unreferenced `$defs`
 * entries ARE scanned for support issues (they are schemas in the
 * document) but are never applied as constraints — that is the validator's
 * job, and Ajv only applies a `$defs` entry when a `$ref` reaches it.
 *
 * What scanSchema() reports (all fail-closed, all UNSUPPORTED class):
 *   - any keyword outside SUPPORTED_KEYWORDS (explicitly unsupported or
 *     unknown/custom — never silently skipped);
 *   - a `$schema` value other than the Draft 2020-12 URI (absent
 *     `$schema` is 2020-12 per ADR-001);
 *   - a `$ref` that is not a local JSON Pointer ("#" or "#/...");
 *   - a `pattern` longer than LIMITS.regexMaxChars, and a
 *     `patternProperties` key (a regular expression) longer than
 *     LIMITS.regexMaxChars (book §5.3);
 *   - a schema node that is not an object or a boolean (malformed shape);
 *   - a `$ref` cycle reachable from the root (book §5.2);
 *   - a non-finite number anywhere in the document (book §5.3: numbers
 *     must lie in the implementation's finite precision domain);
 *   - an integer-valued number outside the safe-integer domain
 *     (|value| > 2^53-1) anywhere in the document (book §5.3; FIX-R1-03).
 *     The post-parse scan can only catch integer-domain violations and
 *     non-finite values: a lossy non-integer decimal literal is
 *     undetectable once parsed, so the lexical check in
 *     src/core/json-numbers.ts runs at the text-parse entries before
 *     JSON.parse discards the literal, and is the primary gate.
 *
 * scanSchema() is a superset of T002's analyzeSupport(): every issue
 * analyzeSupport() reports is also reported here (asserted by test).
 * Two deliberate strengthenings, both fail-closed:
 *   1. Cycle detection follows the full reference graph (including
 *      cycles through `properties`/`items`/composition), where
 *      analyzeSupport() only follows chains of nodes whose own object
 *      carries a top-level `$ref`. Cycles purely inside unreferenced
 *      `$defs` entries are NOT reported: they are never reached during
 *      validation, and unreferenced `$defs` are not constraints.
 *   2. A malformed schema node is reported at every schema-valued
 *      position where analyzeSupport() reports one, and at the positions
 *      analyzeSupport() silently skips (e.g. a string
 *      `additionalProperties` value). Malformed containers — a
 *      non-object `properties` value, a non-array `allOf` value — are
 *      NOT reported by the scan, mirroring analyzeSupport(): Ajv's
 *      meta-schema validation rejects them at compile time as
 *      INVALID_SCHEMA. Either way the run fails closed before any
 *      validation; the status for a scan issue is UNSUPPORTED, while
 *      anything the scan misses and Ajv then rejects at compile time
 *      is INVALID_SCHEMA (see validator.ts).
 *
 * NOT reported by scanSchema() (compile-time INVALID_SCHEMA, validator.ts):
 *   - a `$ref` whose local target does not resolve to a schema node
 *     (dangling reference) — see findDanglingRefs();
 *   - a `pattern` (or `patternProperties` key) that does not compile as
 *     a regular expression, or any other keyword value Ajv's
 *     meta-schema validation rejects.
 *
 * The walk itself is iterative (explicit stack), so a hostile deep
 * document cannot overflow the call stack in the scanner. Resource
 * limits (size/depth/nodes) are checked by checkSchemaLimits() in
 * support-profile.ts and enforced by compilePair() before scanning.
 */

import {
  classifyKeyword,
  DIALECT_2020_12_URI,
  LIMITS,
} from "./support-profile.js";
import {
  joinPointer,
  parsePointer,
  resolveLocalPointer,
  type JsonValue,
  type SchemaSide,
  type SupportIssue,
} from "./types.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isPlainObject(
  value: JsonValue,
): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Map keywords whose values are maps of names -> schemas. */
const MAP_SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "$defs",
]);

/** Single-schema keywords. */
const SINGLE_SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "additionalProperties",
  "items",
  "not",
]);

/** Array-of-schemas keywords. */
const ARRAY_SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "prefixItems",
  "allOf",
  "anyOf",
  "oneOf",
]);

// ---------------------------------------------------------------------------
// walkSchema — the traversal primitive
// ---------------------------------------------------------------------------

/** One schema node found by the walk, with its JSON Pointer. */
export type SchemaNode = {
  pointer: string;
  node: JsonValue;
};

/** Called once per visited schema node, in document (pre-order) order. */
export type SchemaVisitor = (node: JsonValue, pointer: string) => void;

/**
 * Visit every node at a schema-valued position, starting with the root.
 *
 * A visited node is either a schema (object or boolean) or a malformed
 * value sitting where a schema is expected (e.g. `properties: {a:
 * "string"}` visits the string at "/properties/a"). The visitor decides
 * how to judge a malformed node; the walk never descends into one, and
 * never descends into data-valued positions at all. A malformed
 * container — a non-object `properties`/`patternProperties`/`$defs`
 * value, or a non-array `prefixItems`/`allOf`/`anyOf`/`oneOf` value —
 * holds no schema entries and is not visited: Ajv's meta-schema
 * validation rejects it at compile time (INVALID_SCHEMA), mirroring
 * analyzeSupport().
 *
 * `$defs` entries are visited (they are schemas in the document). `$ref`
 * targets are NOT descended into structurally — a reference is not a
 * structural child; see findCyclicRefs()/findDanglingRefs().
 */
export function walkSchema(schema: JsonValue, visitor: SchemaVisitor): void {
  const stack: SchemaNode[] = [{ node: schema, pointer: "" }];
  while (stack.length > 0) {
    const { node, pointer } = stack.pop()!;
    visitor(node, pointer);
    if (!isPlainObject(node)) {
      continue;
    }
    const children: SchemaNode[] = [];
    for (const [key, value] of Object.entries(node)) {
      const childPointer = joinPointer(pointer, key);
      if (MAP_SCHEMA_KEYWORDS.has(key)) {
        if (isPlainObject(value)) {
          for (const [name, subSchema] of Object.entries(value)) {
            children.push({
              node: subSchema,
              pointer: joinPointer(childPointer, name),
            });
          }
        }
        // A malformed map (not an object) holds no schema entries and
        // is not itself a schema node: nothing is visited here, and
        // Ajv's meta-schema validation rejects it at compile time
        // (INVALID_SCHEMA). This mirrors analyzeSupport().
      } else if (SINGLE_SCHEMA_KEYWORDS.has(key)) {
        children.push({ node: value, pointer: childPointer });
      } else if (ARRAY_SCHEMA_KEYWORDS.has(key)) {
        if (Array.isArray(value)) {
          value.forEach((subSchema, index) => {
            children.push({
              node: subSchema,
              pointer: joinPointer(childPointer, String(index)),
            });
          });
        }
        // A malformed list (not an array) likewise holds no schema
        // entries: nothing is visited; Ajv rejects it at compile time.
      }
      // Every other key is data or a scalar parameter: never descended.
    }
    // Push in reverse so the walk visits children in document order.
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
}

/** Collect every schema node (and malformed would-be schema node) in document order. */
export function collectSchemaNodes(schema: JsonValue): SchemaNode[] {
  const nodes: SchemaNode[] = [];
  walkSchema(schema, (node, pointer) => {
    nodes.push({ node, pointer });
  });
  return nodes;
}

// ---------------------------------------------------------------------------
// $ref collection
// ---------------------------------------------------------------------------

/** One `$ref` occurrence. `pointer` is the pointer of the `$ref` keyword itself. */
export type RefOccurrence = {
  pointer: string;
  ref: string;
  /**
   * The JSON Pointer the reference resolves to ("" for "#"), or null
   * when the value is not a local JSON Pointer at all (remote or
   * plain-name fragment).
   */
  targetPointer: string | null;
};

/**
 * Collect every `$ref` occurrence at schema-valued positions, in
 * document order. `$ref`s inside data values are never collected.
 */
export function collectRefs(schema: JsonValue): RefOccurrence[] {
  const refs: RefOccurrence[] = [];
  for (const { node, pointer } of collectSchemaNodes(schema)) {
    if (!isPlainObject(node)) {
      continue;
    }
    const ref = node["$ref"];
    if (typeof ref !== "string") {
      continue;
    }
    const targetPointer =
      ref === "#" ? "" : ref.startsWith("#/") ? ref.slice(1) : null;
    refs.push({ pointer: joinPointer(pointer, "$ref"), ref, targetPointer });
  }
  return refs;
}

// ---------------------------------------------------------------------------
// $ref cycle detection
// ---------------------------------------------------------------------------

/**
 * Find `$ref` occurrences implicated in a reference cycle reachable
 * from the root. Returns the offending `$ref` sites (pointer of the
 * `$ref` keyword, and its value).
 *
 * Graph: vertices are schema nodes. There is an edge P -> Q when
 * validating P directly needs Q — i.e. when a `$ref` to Q occurs in P's
 * own object or in P's schema-valued subtree, EXCLUDING any `$ref`
 * inside a `$defs` value (a `$defs` entry is only entered when a `$ref`
 * targets it, so its refs belong to the entry's own edges, not to its
 * ancestors'). Only cycles reachable from the root by following edges
 * are reported: a cycle purely inside unreferenced `$defs` entries is
 * never reached during validation and is not a constraint.
 *
 * Reported sites are every `$ref` on a reachable node that targets a
 * node on a cycle (including a ref that merely leads into a cycle from
 * outside it) — the same reporting shape as T002's analyzeSupport(),
 * so scanSchema() stays a superset of it.
 *
 * A cycle is UNSUPPORTED (book §5.2), even though Ajv could compile a
 * recursive schema: the frozen subset excludes cyclic references.
 */
export function findCyclicRefs(
  schema: JsonValue,
): Array<{ pointer: string; ref: string }> {
  const nodes = collectSchemaNodes(schema);
  const nodePointers = new Set(nodes.map((n) => n.pointer));

  // Outgoing edges per node: {target, sitePointer} for every $ref in the
  // node's subtree excluding $defs values, plus the node's own $ref.
  // Computed by a bounded subtree walk per node; total work is O(nodes *
  // depth), and depth is capped at 64 by checkSchemaLimits().
  const edges = new Map<
    string,
    Array<{ target: string; sitePointer: string }>
  >();
  for (const { node, pointer } of nodes) {
    const outgoing: Array<{ target: string; sitePointer: string }> = [];
    const seenSites = new Set<string>();
    const addRef = (refValue: string, sitePointer: string): void => {
      if (seenSites.has(sitePointer)) {
        return;
      }
      seenSites.add(sitePointer);
      const target =
        refValue === "#"
          ? ""
          : refValue.startsWith("#/")
            ? refValue.slice(1)
            : null;
      if (target !== null && nodePointers.has(target)) {
        outgoing.push({ target, sitePointer });
      }
    };
    // Walk the subtree of `node`, stopping descent into $defs values.
    const subStack: SchemaNode[] = [{ node, pointer }];
    while (subStack.length > 0) {
      const current = subStack.pop()!;
      if (!isPlainObject(current.node)) {
        continue;
      }
      const ownRef = current.node["$ref"];
      if (typeof ownRef === "string") {
        addRef(ownRef, joinPointer(current.pointer, "$ref"));
      }
      for (const [key, value] of Object.entries(current.node)) {
        const childPointer = joinPointer(current.pointer, key);
        if (key === "$defs") {
          continue; // Entries are entered only via $ref, not structurally.
        }
        if (MAP_SCHEMA_KEYWORDS.has(key)) {
          if (isPlainObject(value)) {
            for (const [name, subSchema] of Object.entries(value)) {
              subStack.push({
                node: subSchema,
                pointer: joinPointer(childPointer, name),
              });
            }
          }
        } else if (SINGLE_SCHEMA_KEYWORDS.has(key)) {
          subStack.push({ node: value, pointer: childPointer });
        } else if (ARRAY_SCHEMA_KEYWORDS.has(key)) {
          if (Array.isArray(value)) {
            value.forEach((subSchema, index) => {
              subStack.push({
                node: subSchema,
                pointer: joinPointer(childPointer, String(index)),
              });
            });
          }
        }
      }
    }
    edges.set(pointer, outgoing);
  }

  // Reachable subgraph from the root (iterative; a long flat $ref
  // chain must not overflow the call stack).
  const reachable = new Set<string>();
  const reachStack: string[] = [""];
  reachable.add("");
  while (reachStack.length > 0) {
    const current = reachStack.pop()!;
    for (const { target } of edges.get(current) ?? []) {
      if (!reachable.has(target)) {
        reachable.add(target);
        reachStack.push(target);
      }
    }
  }

  // Strongly connected components of the reachable subgraph
  // (Kosaraju, both passes iterative). A component is cyclic when it
  // has more than one node, or a single node with a self-edge.
  const finishOrder: string[] = [];
  const seenFirst = new Set<string>();
  for (const start of reachable) {
    if (seenFirst.has(start)) {
      continue;
    }
    const dfsStack: Array<{ pointer: string; nextEdge: number }> = [
      { pointer: start, nextEdge: 0 },
    ];
    seenFirst.add(start);
    while (dfsStack.length > 0) {
      const frame = dfsStack[dfsStack.length - 1];
      const outgoing = (edges.get(frame.pointer) ?? []).filter((e) =>
        reachable.has(e.target),
      );
      if (frame.nextEdge < outgoing.length) {
        const { target } = outgoing[frame.nextEdge];
        frame.nextEdge += 1;
        if (!seenFirst.has(target)) {
          seenFirst.add(target);
          dfsStack.push({ pointer: target, nextEdge: 0 });
        }
        continue;
      }
      finishOrder.push(frame.pointer);
      dfsStack.pop();
    }
  }
  const reversed = new Map<string, string[]>();
  for (const source of reachable) {
    for (const { target } of edges.get(source) ?? []) {
      if (!reachable.has(target)) {
        continue;
      }
      const list = reversed.get(target) ?? [];
      list.push(source);
      reversed.set(target, list);
    }
  }
  const component = new Map<string, number>();
  const componentMembers = new Map<number, string[]>();
  let nextComponent = 0;
  for (let i = finishOrder.length - 1; i >= 0; i -= 1) {
    const start = finishOrder[i];
    if (component.has(start)) {
      continue;
    }
    const id = nextComponent;
    nextComponent += 1;
    const members: string[] = [];
    const dfsStack: string[] = [start];
    component.set(start, id);
    while (dfsStack.length > 0) {
      const current = dfsStack.pop()!;
      members.push(current);
      for (const predecessor of reversed.get(current) ?? []) {
        if (!component.has(predecessor)) {
          component.set(predecessor, id);
          dfsStack.push(predecessor);
        }
      }
    }
    componentMembers.set(id, members);
  }
  const cyclicComponents = new Set<number>();
  for (const [id, members] of componentMembers) {
    if (members.length > 1) {
      cyclicComponents.add(id);
      continue;
    }
    const sole = members[0];
    if ((edges.get(sole) ?? []).some((e) => e.target === sole)) {
      cyclicComponents.add(id);
    }
  }

  // Report every $ref site on a reachable node whose target sits on a
  // cycle (a site on the cycle itself, or one leading into it).
  const refBySite = new Map(
    collectRefs(schema).map((r) => [r.pointer, r.ref] as const),
  );
  const cyclic: Array<{ pointer: string; ref: string }> = [];
  const reportedSites = new Set<string>();
  for (const source of reachable) {
    for (const { target, sitePointer } of edges.get(source) ?? []) {
      const targetComponent = component.get(target);
      if (
        targetComponent === undefined ||
        !cyclicComponents.has(targetComponent)
      ) {
        continue;
      }
      if (reportedSites.has(sitePointer)) {
        continue;
      }
      reportedSites.add(sitePointer);
      cyclic.push({
        pointer: sitePointer,
        ref: refBySite.get(sitePointer) ?? "",
      });
    }
  }
  // Document order for stable output.
  cyclic.sort((a, b) => (a.pointer < b.pointer ? -1 : 1));
  return cyclic;
}

// ---------------------------------------------------------------------------
// Dangling $refs (compile-time INVALID_SCHEMA, not a scan issue)
// ---------------------------------------------------------------------------

/**
 * Find `$ref` occurrences whose local JSON Pointer target does not
 * resolve to a schema node (object or boolean at a schema-valued
 * position, or the root). Remote and plain-name `$ref`s are NOT listed
 * here — scanSchema() reports those as UNSUPPORTED issues.
 *
 * A dangling target is INVALID_SCHEMA at compile time (support-profile.ts
 * comment on findCyclicRefPointers): the schema references a node that
 * does not exist or is data rather than a schema (e.g. `#/enum/0`,
 * `#/$defs/missing`, `#/properties` — the map itself, not a schema).
 */
export function findDanglingRefs(
  schema: JsonValue,
): Array<{ pointer: string; ref: string; reason: string }> {
  const schemaNodePointers = new Set(
    collectSchemaNodes(schema)
      .filter(({ node }) => isPlainObject(node) || typeof node === "boolean")
      .map((n) => n.pointer),
  );
  const dangling: Array<{ pointer: string; ref: string; reason: string }> = [];
  for (const { pointer, ref, targetPointer } of collectRefs(schema)) {
    if (targetPointer === null) {
      continue; // Remote / plain-name: a scanSchema() UNSUPPORTED issue.
    }
    if (!schemaNodePointers.has(targetPointer)) {
      const resolved = resolveLocalPointer(schema, ref);
      dangling.push({
        pointer,
        ref,
        reason:
          resolved === undefined
            ? `$ref "${ref}" does not resolve: no value exists at that JSON Pointer.`
            : `$ref "${ref}" resolves to a value that is not a schema (not an object or boolean schema node).`,
      });
    }
  }
  return dangling;
}

// ---------------------------------------------------------------------------
// Non-finite numbers (book §5.3)
// ---------------------------------------------------------------------------

/** One non-finite number in the document. `keyword` is the nearest enclosing keyword, or "$schema". */
export type NonFiniteNumber = {
  pointer: string;
  keyword: string;
  value: number;
};

/**
 * Find every non-finite number (Infinity, -Infinity, NaN) anywhere in
 * the document, including inside data values: book §5.3 requires ALL
 * numbers to lie in the implementation's finite precision domain.
 * JSON text cannot spell Infinity/NaN, but JSON.parse("1e999") yields
 * Infinity, and programmatic input can carry NaN — both fail closed
 * here rather than silently changing comparison semantics.
 *
 * This is the post-parse backstop for non-finite values only. It stays
 * alongside the lexical check in src/core/json-numbers.ts, which is
 * the primary gate: the lexical check runs on the raw text before
 * JSON.parse discards the literal.
 */
export function findNonFiniteNumbers(schema: JsonValue): NonFiniteNumber[] {
  const found: NonFiniteNumber[] = [];
  const stack: Array<{
    value: JsonValue;
    pointer: string;
    keyword: string;
  }> = [{ value: schema, pointer: "", keyword: "$schema" }];
  while (stack.length > 0) {
    const { value, pointer, keyword } = stack.pop()!;
    if (typeof value === "number" && !Number.isFinite(value)) {
      found.push({ pointer, keyword, value });
      continue;
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({
          value: value[i],
          pointer: joinPointer(pointer, String(i)),
          keyword,
        });
      }
    } else if (isPlainObject(value)) {
      const entries = Object.entries(value);
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const [key, child] = entries[i];
        stack.push({
          value: child,
          pointer: joinPointer(pointer, key),
          keyword: key,
        });
      }
    }
  }
  return found;
}

/** One integer-valued number outside the safe-integer domain. `keyword` is the nearest enclosing keyword, or "$schema". */
export type UnsafeInteger = {
  pointer: string;
  keyword: string;
  value: number;
};

/**
 * Find every integer-valued number outside the safe-integer domain
 * (|value| > 2^53-1) anywhere in the document, including inside data
 * values (FIX-R1-03, book §5.3).
 *
 * This corrects the T003 decision recorded in the old comment on
 * findNonFiniteNumbers: precision loss CAN produce a left/right
 * difference, because JSON.parse merges distinct literals —
 * '{"const":9007199254740992}' and '{"const":9007199254740993}' both
 * parse to 9007199254740992, so the two schemas compared as one and
 * the pair was reported NO_DIFFERENCE_FOUND. A parsed double at or
 * beyond 2^53 is therefore outside the domain even when it is exactly
 * representable as a double (2^53 itself is): its neighbouring
 * integers are not distinguishable, so a literal on either side may
 * already have been merged. Non-integer lossy decimals are NOT
 * detectable here — once parsed, the literal is gone — and are caught
 * only by the lexical check in src/core/json-numbers.ts at the
 * text-parse entries. findNonFiniteNumbers stays as the backstop for
 * non-finite values (programmatic input can still carry NaN, and
 * JSON.parse("1e999") yields Infinity).
 */
export function findUnsafeIntegers(schema: JsonValue): UnsafeInteger[] {
  const found: UnsafeInteger[] = [];
  const stack: Array<{
    value: JsonValue;
    pointer: string;
    keyword: string;
  }> = [{ value: schema, pointer: "", keyword: "$schema" }];
  while (stack.length > 0) {
    const { value, pointer, keyword } = stack.pop()!;
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      !Number.isSafeInteger(value)
    ) {
      found.push({ pointer, keyword, value });
      continue;
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({
          value: value[i],
          pointer: joinPointer(pointer, String(i)),
          keyword,
        });
      }
    } else if (isPlainObject(value)) {
      const entries = Object.entries(value);
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const [key, child] = entries[i];
        stack.push({
          value: child,
          pointer: joinPointer(pointer, key),
          keyword: key,
        });
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// scanSchema — the full support pre-check for one schema
// ---------------------------------------------------------------------------

/**
 * Analyze one schema for support issues (book §7.3 shape, with the
 * side made explicit per ADR-001). Every returned issue is UNSUPPORTED
 * class: the comparison must not run when any is present.
 *
 * This is a superset of analyzeSupport() in support-profile.ts (see the
 * header note): it reuses the same tables and classification, and adds
 * the full reference-graph cycle check, the non-finite-number check
 * and the unsafe-integer check (FIX-R1-03).
 * Resource limits are NOT reported here — use checkSchemaLimits() and
 * limitViolationToSupportIssue() (support-profile.ts).
 */
export function scanSchema(schema: JsonValue, side: SchemaSide): SupportIssue[] {
  const issues: SupportIssue[] = [];
  const push = (schemaPointer: string, keyword: string, reason: string): void => {
    issues.push({ side, schemaPointer, keyword, reason });
  };

  walkSchema(schema, (node, pointer) => {
    if (typeof node === "boolean") {
      return; // Boolean schema: supported, no keywords.
    }
    if (!isPlainObject(node)) {
      push(pointer, "$schema", "Schema node must be an object or a boolean.");
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      const childPointer = joinPointer(pointer, key);
      const classification = classifyKeyword(key);
      if (classification !== "supported") {
        const reason =
          classification === "unsupported"
            ? `Keyword "${key}" is explicitly unsupported in the frozen Draft 2020-12 subset (book §5.2).`
            : `Keyword "${key}" is not in the frozen supported subset; unregistered/custom keywords are unsupported (book §5.2).`;
        push(childPointer, key, reason);
        continue;
      }
      if (key === "$schema") {
        if (typeof value === "string") {
          if (
            value !== DIALECT_2020_12_URI &&
            value !== "https://json-schema.org/draft/2020-12/schema#"
          ) {
            push(
              childPointer,
              "$schema",
              `Dialect "${value}" is not Draft 2020-12; only Draft 2020-12 is supported (book §5.2).`,
            );
          }
        } else {
          push(childPointer, "$schema", "$schema must be a string URI.");
        }
        continue;
      }
      if (key === "$ref") {
        if (typeof value !== "string") {
          push(childPointer, "$ref", "$ref must be a string.");
        } else if (!value.startsWith("#/") && value !== "#") {
          push(
            childPointer,
            "$ref",
            `Only local JSON Pointer $ref ("#" or "#/...") is supported; "${value}" is a remote or plain-name reference (book §5.2/§5.3).`,
          );
        }
        continue;
      }
      if (key === "pattern") {
        if (typeof value === "string" && value.length > LIMITS.regexMaxChars) {
          push(
            childPointer,
            "pattern",
            `Regular expression is ${value.length} characters; limit is ${LIMITS.regexMaxChars} (book §5.3).`,
          );
        }
        continue;
      }
      if (key === "patternProperties") {
        // FIX-R1-01: patternProperties KEYS are regular expressions
        // (book §5.3), unlike properties/$defs names which are
        // ordinary strings — each key is checked against the same
        // 128-character limit as `pattern`. Previously only `pattern`
        // string values were checked, so a 129-char regex key sailed
        // through to Ajv compile.
        if (isPlainObject(value)) {
          for (const name of Object.keys(value)) {
            if (name.length > LIMITS.regexMaxChars) {
              push(
                joinPointer(childPointer, name),
                "patternProperties",
                `Regular expression is ${name.length} characters; limit is ${LIMITS.regexMaxChars} (book §5.3).`,
              );
            }
          }
        }
        continue;
      }
      // Schema-valued and data-valued keywords need no per-key action
      // here: the walk itself recurses only into schema-valued
      // positions, and never into const/enum/default/examples or
      // scalar parameters.
    }
  });

  for (const { pointer, ref } of findCyclicRefs(schema)) {
    push(
      pointer,
      "$ref",
      `Cyclic $ref "${ref}": the reference graph contains a cycle reachable from the root (book §5.2).`,
    );
  }

  for (const { pointer, keyword, value } of findNonFiniteNumbers(schema)) {
    push(
      pointer,
      keyword,
      `Number ${String(value)} is not finite; all numbers must lie in the implementation's finite precision domain (book §5.3).`,
    );
  }

  for (const { pointer, keyword, value } of findUnsafeIntegers(schema)) {
    push(
      pointer,
      keyword,
      `Number ${String(value)} is an integer outside the safe-integer domain (|value| > 2^53-1 = 9007199254740991); all numbers must lie in the implementation's finite precision domain (book §5.3).`,
    );
  }

  return issues;
}

/**
 * Scan both sides of a comparison. Issues carry their own side, so the
 * caller can report LEFT/RIGHT separately.
 */
export function scanSchemaPair(
  leftSchema: JsonValue,
  rightSchema: JsonValue,
): SupportIssue[] {
  return [
    ...scanSchema(leftSchema, "LEFT"),
    ...scanSchema(rightSchema, "RIGHT"),
  ];
}

/** True when a JSON Pointer string is a well-formed pointer ("" or starting with "/"). */
export function isWellFormedPointer(pointer: string): boolean {
  return parsePointer(pointer) !== null;
}
