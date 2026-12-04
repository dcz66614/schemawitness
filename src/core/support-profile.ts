/**
 * P039 SchemaWitness — frozen support profile (SPEC 1.0.0, T002).
 *
 * The ONLY authority for supported/unsupported keywords is
 * PROJECT_BOOK.md §5.1/§5.2. This module is the single source of truth for
 * that matrix: later tasks (notably T003's schema-walker) must classify
 * keywords through these tables, never through a private copy.
 *
 * Fail-closed rule (plan §0 rule 3): any keyword that is not in
 * SUPPORTED_KEYWORDS is UNSUPPORTED — including unknown/custom keywords.
 * A support check never silently skips a keyword.
 *
 * `format` is UNSUPPORTED: no best-effort validation (book §5.2).
 *
 * Schema/Data boundary (book §6.1): the scanner in analyzeSupport only
 * recurses schema-valued positions. const/enum/default/examples values
 * are DATA and are never scanned as schemas — even when they contain
 * objects that look like schemas. Likewise a property literally named
 * "patternProperties" under `properties` is an ordinary field name, not
 * the keyword.
 */

import {
  joinPointer,
  resolveLocalPointer,
  type JsonValue,
  type SchemaSide,
  type SupportIssue,
} from "./types.js";

// ---------------------------------------------------------------------------
// Frozen resource limits (book §5.3) and defaults (book §4.1)
// ---------------------------------------------------------------------------

export const LIMITS = {
  /** Maximum size of one schema document, UTF-8 bytes. */
  schemaMaxBytes: 256 * 1024,
  /** Maximum size of one probe instance, UTF-8 bytes. */
  instanceMaxBytes: 64 * 1024,
  /** Maximum nesting depth of a schema or instance (root counts as 1). */
  maxDepth: 64,
  /** Maximum number of JSON nodes in one schema document. */
  schemaMaxNodes: 10_000,
  /** Maximum length of a `pattern` regex, in characters. */
  regexMaxChars: 128,
  /** Default number of probe instances per comparison. */
  defaultCaseCount: 2000,
  /** Hard cap on probe instances per comparison. */
  maxCaseCount: 5000,
  /** Shrinker budget (book §6.5): max shrink evaluations per witness. */
  shrinkMaxEvaluations: 1000,
  /** Shrinker budget (book §6.5): max wall-clock ms per witness. */
  shrinkBudgetMs: 2000,
} as const;

/** Default PRNG seed (book §4.1, plan §1.2). Frozen; never change silently. */
export const DEFAULT_SEED = 39001 as const;

/** Default probe count (book §5.3). */
export const DEFAULT_CASE_COUNT = LIMITS.defaultCaseCount;

/** Hard cap on probe count (book §5.3). */
export const MAX_CASE_COUNT = LIMITS.maxCaseCount;

/** The only supported dialect (book §5.1/§5.2). */
export const SUPPORTED_DIALECT = "2020-12" as const;

/** Canonical $schema URI for Draft 2020-12. */
export const DIALECT_2020_12_URI =
  "https://json-schema.org/draft/2020-12/schema" as const;

/** $schema URIs of dialects that are explicitly unsupported (book §5.2). */
export const UNSUPPORTED_DIALECT_URIS: readonly string[] = [
  "http://json-schema.org/draft-04/schema#",
  "http://json-schema.org/draft-06/schema#",
  "http://json-schema.org/draft-07/schema#",
  "https://json-schema.org/draft/2019-09/schema",
] as const;

// ---------------------------------------------------------------------------
// Keyword tables (book §5.1 supported / §5.2 unsupported)
// ---------------------------------------------------------------------------

/**
 * Supported keywords (book §5.1), keyword-for-keyword.
 *
 * Categories:
 * - Root: $schema ($id/$anchor are UNSUPPORTED — see ADR-001
 *   amendment 2026-12-04: PROJECT_BOOK §5.1 is the sole authority for
 *   the support matrix and names neither; a nested $id would change
 *   the resolution base for inner $refs, which the frozen resolver
 *   does not model, so both keywords fail closed instead)
 * - Type: type
 * - Value: const, enum
 * - Numeric: minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf
 * - String: minLength, maxLength, pattern
 * - Array: prefixItems, items, minItems, maxItems, uniqueItems
 * - Object: properties, patternProperties, required, additionalProperties,
 *   minProperties, maxProperties
 * - Composition: allOf, anyOf, oneOf, not
 * - Reference: $defs, $ref (local JSON Pointer only, acyclic)
 * - Annotation (no validation effect; values are DATA, never scanned):
 *   title, description, $comment, default, examples, deprecated,
 *   readOnly, writeOnly
 *
 * Boolean schemas (true/false as a whole schema) are supported; they carry
 * no keywords.
 */
export const SUPPORTED_KEYWORDS: ReadonlySet<string> = new Set([
  // Root / core identifiers.
  "$schema",
  // Type.
  "type",
  // Value constraints.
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
  // Annotation (no validation effect).
  "title",
  "description",
  "$comment",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

/**
 * Explicitly unsupported keywords (book §5.2), keyword-for-keyword:
 * $dynamicRef, $dynamicAnchor, unevaluatedProperties, unevaluatedItems,
 * if, then, else, contains, minContains, maxContains, dependentSchemas,
 * dependentRequired, propertyNames, format — plus the neighbouring
 * not-2020-12 / out-of-scope keywords $recursiveRef, $recursiveAnchor,
 * $vocabulary, contentEncoding, contentMediaType, contentSchema, which
 * are likewise unsupported (a $vocabulary / content keyword is never a
 * supported assertion in this MVP).
 *
 * $id / $anchor are explicitly unsupported (ADR-001 amendment
 * 2026-12-04, FIX-R1-02): PROJECT_BOOK §5.1 is the sole authority for
 * the support matrix (IMPLEMENTATION_PLAN §1.2) and names neither. A
 * nested $id creates a new Schema Resource that changes the resolution
 * base for inner #/$defs/... $refs, while the frozen ref checks always
 * resolve JSON Pointers from the document root — so accepting $id
 * would let a reachable $ref cycle pass all three checks (R1 P1-R1-02).
 * Both keywords fail closed as UNSUPPORTED instead of building a
 * nested-resource resolver in scope. NOTE: this rejects $id/$anchor
 * only in schema (keyword) positions; a field literally named "$id"
 * under `properties` is an ordinary property name, not a keyword, and
 * is still accepted (book §6.1).
 */
export const UNSUPPORTED_KEYWORDS: ReadonlySet<string> = new Set([
  "$id",
  "$anchor",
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
  "$recursiveRef",
  "$recursiveAnchor",
  "$vocabulary",
  "contentEncoding",
  "contentMediaType",
  "contentSchema",
]);

/**
 * Keywords whose values are schemas (or arrays/maps of schemas) and are
 * therefore recursed by the scanner (book §6.1).
 * `additionalProperties` is schema-valued only when its value is a schema
 * (object or boolean); a boolean value carries no keywords.
 */
export const SCHEMA_VALUED_KEYWORDS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "additionalProperties",
  "items",
  "prefixItems",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "$defs",
]);

/**
 * Keywords whose values are plain DATA and must never be recursed as
 * schemas (book §6.1): const, enum, default, examples — plus the scalar
 * parameters (required, type, minLength, ...) which are not schemas
 * either. Only the four data-carrying keywords are listed here because
 * they are the ones that can contain objects that look like schemas.
 */
export const DATA_VALUED_KEYWORDS: ReadonlySet<string> = new Set([
  "const",
  "enum",
  "default",
  "examples",
]);

/** Annotation keywords: supported, no validation effect (book §5.1). */
export const ANNOTATION_KEYWORDS: ReadonlySet<string> = new Set([
  "title",
  "description",
  "$comment",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

// ---------------------------------------------------------------------------
// Keyword classification
// ---------------------------------------------------------------------------

export type KeywordClassification =
  | "supported"
  | "unsupported"
  | "unknown-custom";

/**
 * Classify one keyword name. "unknown-custom" covers unregistered/custom
 * keywords: per book §5.2 they are UNSUPPORTED, and callers must treat
 * them exactly like "unsupported" (fail closed, never skip silently).
 */
export function classifyKeyword(keyword: string): KeywordClassification {
  if (SUPPORTED_KEYWORDS.has(keyword)) {
    return "supported";
  }
  if (UNSUPPORTED_KEYWORDS.has(keyword)) {
    return "unsupported";
  }
  return "unknown-custom";
}

export function isSupportedKeyword(keyword: string): boolean {
  return SUPPORTED_KEYWORDS.has(keyword);
}

export function isUnsupportedKeyword(keyword: string): boolean {
  return UNSUPPORTED_KEYWORDS.has(keyword);
}

// ---------------------------------------------------------------------------
// Resource-limit violations
// ---------------------------------------------------------------------------

export type ResourceLimitKind =
  | "SCHEMA_BYTES"
  | "SCHEMA_DEPTH"
  | "SCHEMA_NODES"
  | "INSTANCE_BYTES"
  | "INSTANCE_DEPTH"
  | "CASE_COUNT"
  | "REGEX_LENGTH";

export type LimitViolation = {
  limit: ResourceLimitKind;
  /** JSON Pointer to the offending node ("" for whole-document limits). */
  pointer: string;
  detail: string;
};

/** Synthetic keyword marking a resource-boundary SupportIssue (see below). */
export const RESOURCE_ISSUE_KEYWORD = "$resource" as const;

/**
 * Map a LimitViolation to a SupportIssue so that resource boundaries are
 * representable in the book's SupportIssue type (which has no status
 * field). The keyword is the synthetic marker "$resource" and the reason
 * always starts with "RESOURCE_LIMIT: ". Callers use
 * `isResourceLimitIssue` / `supportStatusForIssues` to recover the
 * RESOURCE_LIMIT status. This mapping is recorded in ADR-001.
 */
export function limitViolationToSupportIssue(
  violation: LimitViolation,
  side: SchemaSide,
): SupportIssue {
  return {
    side,
    schemaPointer: violation.pointer,
    keyword: RESOURCE_ISSUE_KEYWORD,
    reason: `RESOURCE_LIMIT: ${violation.limit} — ${violation.detail}`,
  };
}

export function isResourceLimitIssue(issue: SupportIssue): boolean {
  return issue.keyword === RESOURCE_ISSUE_KEYWORD;
}

export type SupportCheckStatus = "SUPPORTED" | "UNSUPPORTED" | "RESOURCE_LIMIT";

/**
 * Overall support verdict for a set of issues. RESOURCE_LIMIT wins over
 * UNSUPPORTED when both are present: a run that cannot even be bounded
 * must not be reported as merely unsupported.
 */
export function supportStatusForIssues(
  issues: readonly SupportIssue[],
): SupportCheckStatus {
  if (issues.some(isResourceLimitIssue)) {
    return "RESOURCE_LIMIT";
  }
  if (issues.length > 0) {
    return "UNSUPPORTED";
  }
  return "SUPPORTED";
}

// ---------------------------------------------------------------------------
// Limit checks (book §5.3)
// ---------------------------------------------------------------------------

function utf8ByteLength(value: JsonValue): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function measureDepthAndNodes(
  value: JsonValue,
): { depth: number; nodes: number } {
  // Iterative walk: depth of the root is 1; each nested level adds 1.
  let nodes = 0;
  let maxDepth = 0;
  const stack: Array<{ value: JsonValue; depth: number }> = [
    { value, depth: 1 },
  ];
  while (stack.length > 0) {
    const { value: current, depth } = stack.pop()!;
    nodes += 1;
    if (depth > maxDepth) {
      maxDepth = depth;
    }
    if (Array.isArray(current)) {
      for (const item of current) {
        stack.push({ value: item, depth: depth + 1 });
      }
    } else if (typeof current === "object" && current !== null) {
      for (const key of Object.keys(current)) {
        stack.push({ value: current[key], depth: depth + 1 });
      }
    }
  }
  return { depth: maxDepth, nodes };
}

/** Check whole-document schema limits: size, depth, node count. */
export function checkSchemaLimits(schema: JsonValue): LimitViolation[] {
  const violations: LimitViolation[] = [];
  const bytes = utf8ByteLength(schema);
  if (bytes > LIMITS.schemaMaxBytes) {
    violations.push({
      limit: "SCHEMA_BYTES",
      pointer: "",
      detail: `Schema is ${bytes} UTF-8 bytes; limit is ${LIMITS.schemaMaxBytes}.`,
    });
  }
  const { depth, nodes } = measureDepthAndNodes(schema);
  if (depth > LIMITS.maxDepth) {
    violations.push({
      limit: "SCHEMA_DEPTH",
      pointer: "",
      detail: `Schema depth is ${depth}; limit is ${LIMITS.maxDepth}.`,
    });
  }
  if (nodes > LIMITS.schemaMaxNodes) {
    violations.push({
      limit: "SCHEMA_NODES",
      pointer: "",
      detail: `Schema has ${nodes} nodes; limit is ${LIMITS.schemaMaxNodes}.`,
    });
  }
  return violations;
}

/** Check one probe instance against the instance limits. */
export function checkInstanceLimits(instance: JsonValue): LimitViolation[] {
  const violations: LimitViolation[] = [];
  const bytes = utf8ByteLength(instance);
  if (bytes > LIMITS.instanceMaxBytes) {
    violations.push({
      limit: "INSTANCE_BYTES",
      pointer: "",
      detail: `Instance is ${bytes} UTF-8 bytes; limit is ${LIMITS.instanceMaxBytes}.`,
    });
  }
  const { depth } = measureDepthAndNodes(instance);
  if (depth > LIMITS.maxDepth) {
    violations.push({
      limit: "INSTANCE_DEPTH",
      pointer: "",
      detail: `Instance depth is ${depth}; limit is ${LIMITS.maxDepth}.`,
    });
  }
  return violations;
}

/** Check a requested case count against the hard cap (book §5.3). */
export function checkCaseCount(count: number): LimitViolation[] {
  if (!Number.isInteger(count) || count < 1) {
    return [
      {
        limit: "CASE_COUNT",
        pointer: "",
        detail: `Case count must be an integer >= 1; got ${String(count)}.`,
      },
    ];
  }
  if (count > LIMITS.maxCaseCount) {
    return [
      {
        limit: "CASE_COUNT",
        pointer: "",
        detail: `Case count ${count} exceeds the hard cap of ${LIMITS.maxCaseCount}.`,
      },
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Support analysis (book §5, §6.1, §7.3)
// ---------------------------------------------------------------------------
//
// analyzeSupport walks schema-valued positions ONLY:
//   properties / patternProperties values, additionalProperties (schema),
//   items, prefixItems, allOf / anyOf / oneOf, not, $defs values.
// It does NOT recurse const / enum / default / examples (DATA), and it
// treats a property literally named e.g. "patternProperties" under
// `properties` as an ordinary field name, not as the keyword.
//
// $ref handling: only local JSON Pointers ("#" or "#/...") are supported.
// A remote $ref, a plain-name fragment $ref ("#foo"), $dynamicRef and
// $dynamicAnchor are UNSUPPORTED. A $ref cycle (A -> B -> A, or a schema
// referencing itself) is UNSUPPORTED. The full ref-graph analysis and the
// authoritative boundary scanner live in T003's schema-walker.ts, which
// must reuse the tables and classification in this module.
//

function isPlainObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Collect every $ref value in the schema with its pointer. */
function collectRefs(
  schema: JsonValue,
  pointer: string,
  out: Array<{ pointer: string; ref: string }>,
): void {
  if (Array.isArray(schema)) {
    schema.forEach((item, index) => {
      collectRefs(item, joinPointer(pointer, String(index)), out);
    });
    return;
  }
  if (!isPlainObject(schema)) {
    return;
  }
  for (const [key, value] of Object.entries(schema)) {
    const childPointer = joinPointer(pointer, key);
    if (key === "$ref" && typeof value === "string") {
      out.push({ pointer: childPointer, ref: value });
    }
    if (key === "$defs" || key === "properties" || key === "patternProperties") {
      // Map of names -> schemas; recurse into each value.
      if (isPlainObject(value)) {
        for (const [name, subSchema] of Object.entries(value)) {
          collectRefs(subSchema, joinPointer(childPointer, name), out);
        }
      }
    } else if (SCHEMA_VALUED_KEYWORDS.has(key)) {
      collectRefs(value, childPointer, out);
    }
    // DATA_VALUED_KEYWORDS and scalar parameters are never recursed.
  }
}

/**
 * Find $refs that participate in a reference cycle. The ref graph maps a
 * $ref's target pointer to the target node's own $refs; a cycle exists
 * when following targets returns to a pointer already on the chain.
 * Unresolvable targets are not cycles — they are INVALID_SCHEMA at
 * compile time (T003), not a support issue here.
 */
function findCyclicRefPointers(schema: JsonValue): string[] {
  const refs = collectRefsInto(schema);
  const byTarget = new Map<string, string[]>();
  for (const { ref } of refs) {
    if (!ref.startsWith("#/") && ref !== "#") {
      continue;
    }
    const targetPointer = ref === "#" ? "" : ref.slice(1);
    const target = resolveLocalPointer(schema, ref);
    if (target === undefined || !isPlainObject(target)) {
      continue;
    }
    const outgoing: string[] = [];
    for (const [key, value] of Object.entries(target)) {
      if (key === "$ref" && typeof value === "string") {
        outgoing.push(value);
      }
    }
    byTarget.set(targetPointer, outgoing);
  }
  const cyclic = new Set<string>();
  const visit = (refValue: string, chain: string[]): void => {
    const targetPointer = refValue === "#" ? "" : refValue.slice(1);
    if (chain.includes(targetPointer)) {
      for (const p of chain.slice(chain.indexOf(targetPointer))) {
        cyclic.add(p);
      }
      cyclic.add(targetPointer);
      return;
    }
    const next = byTarget.get(targetPointer);
    if (next === undefined) {
      return;
    }
    for (const n of next) {
      if (n.startsWith("#/") || n === "#") {
        visit(n, [...chain, targetPointer]);
      }
    }
  };
  for (const { ref } of refs) {
    if (ref.startsWith("#/") || ref === "#") {
      visit(ref, []);
    }
  }
  // Map cyclic target pointers back to the $ref pointers that point at them.
  const out: string[] = [];
  for (const { pointer, ref } of refs) {
    const targetPointer = ref === "#" ? "" : ref.startsWith("#/") ? ref.slice(1) : null;
    if (targetPointer !== null && cyclic.has(targetPointer)) {
      out.push(pointer);
    }
  }
  return out;
}

function collectRefsInto(
  schema: JsonValue,
): Array<{ pointer: string; ref: string }> {
  const out: Array<{ pointer: string; ref: string }> = [];
  collectRefs(schema, "", out);
  return out;
}

/**
 * Analyze one schema for support issues (book §7.3).
 *
 * NOTE on the signature: book §7.3 shows analyzeSupport(schema) with one
 * argument, but SupportIssue (§7.1) requires a `side`. The frozen form
 * therefore takes the side explicitly; see ADR-001. Use
 * analyzeSupportPair (below) for a two-schema comparison.
 *
 * Resource limits are NOT reported here: use checkSchemaLimits and map
 * violations with limitViolationToSupportIssue.
 */
export function analyzeSupport(schema: JsonValue, side: SchemaSide): SupportIssue[] {
  const issues: SupportIssue[] = [];
  const push = (schemaPointer: string, keyword: string, reason: string): void => {
    issues.push({ side, schemaPointer, keyword, reason });
  };

  const walk = (node: JsonValue, pointer: string): void => {
    if (typeof node === "boolean") {
      return; // Boolean schema: supported, no keywords.
    }
    if (!isPlainObject(node)) {
      // A schema node must be an object or a boolean; anything else is
      // malformed and belongs to T003 compile-time INVALID_SCHEMA, but a
      // non-object where a schema is expected is also reported here as an
      // unsupported shape so the pre-check fails closed.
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
          for (const [name, subSchema] of Object.entries(value)) {
            if (name.length > LIMITS.regexMaxChars) {
              push(
                joinPointer(childPointer, name),
                "patternProperties",
                `Regular expression is ${name.length} characters; limit is ${LIMITS.regexMaxChars} (book §5.3).`,
              );
            }
            walk(subSchema, joinPointer(childPointer, name));
          }
        }
        continue;
      }
      if (key === "$defs" || key === "properties") {
        // Map of names -> schemas. The names themselves are ordinary
        // strings, never keywords — even "patternProperties" as a
        // property name (book §6.1 example).
        if (isPlainObject(value)) {
          for (const [name, subSchema] of Object.entries(value)) {
            walk(subSchema, joinPointer(childPointer, name));
          }
        }
        continue;
      }
      if (key === "additionalProperties" || key === "items" || key === "not") {
        if (isPlainObject(value) || typeof value === "boolean") {
          walk(value, childPointer);
        }
        continue;
      }
      if (key === "prefixItems" || key === "allOf" || key === "anyOf" || key === "oneOf") {
        if (Array.isArray(value)) {
          value.forEach((subSchema, index) => {
            walk(subSchema, joinPointer(childPointer, String(index)));
          });
        }
        continue;
      }
      // DATA_VALUED_KEYWORDS (const/enum/default/examples) and scalar
      // parameters (type, required, minimum, ...) are never recursed.
    }
  };

  walk(schema, "");

  for (const refPointer of findCyclicRefPointers(schema)) {
    push(
      refPointer,
      "$ref",
      "Cyclic $ref: the reference graph contains a cycle (book §5.2).",
    );
  }

  return issues;
}

/**
 * Analyze both sides of a comparison. Issues carry their own side, so the
 * caller can report LEFT/RIGHT separately in the UI and the report.
 */
export function analyzeSupportPair(
  leftSchema: JsonValue,
  rightSchema: JsonValue,
): SupportIssue[] {
  return [
    ...analyzeSupport(leftSchema, "LEFT"),
    ...analyzeSupport(rightSchema, "RIGHT"),
  ];
}

/**
 * Full pre-check for one comparison: support issues for both sides plus
 * schema resource-limit issues (as "$resource" SupportIssues). The
 * returned status is RESOURCE_LIMIT if any limit is hit, else UNSUPPORTED
 * if any support issue exists, else SUPPORTED.
 */
export function precheckPair(
  leftSchema: JsonValue,
  rightSchema: JsonValue,
): { issues: SupportIssue[]; status: SupportCheckStatus } {
  const issues: SupportIssue[] = [
    ...analyzeSupportPair(leftSchema, rightSchema),
    ...checkSchemaLimits(leftSchema).map((v) => limitViolationToSupportIssue(v, "LEFT")),
    ...checkSchemaLimits(rightSchema).map((v) => limitViolationToSupportIssue(v, "RIGHT")),
  ];
  return { issues, status: supportStatusForIssues(issues) };
}
