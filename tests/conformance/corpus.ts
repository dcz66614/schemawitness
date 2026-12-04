/**
 * P039 SchemaWitness — conformance corpus (FIX-T011-01).
 *
 * A curated Draft 2020-12 subset corpus, driven through the public core
 * API (`compareSchemas`) by `conformance.test.ts`. Authority:
 * IMPLEMENTATION_PLAN.md §6.1 item 2 (schema-semantics conformance) and
 * PROJECT_BOOK.md §11.2 (release gates).
 *
 * Every expected outcome is derived from the JSON Schema Draft 2020-12
 * semantics by hand and recorded in `specNote` next to the case — no
 * expectation is copied from whatever the implementation happens to
 * return. Cases asserting a difference also pin the witness direction(s)
 * and, where the boundary is exact, a predicate every witness must
 * satisfy (e.g. a `minimum` shift may only be witnessed by numbers in
 * the half-open interval the shift opens up).
 *
 * Cases asserting no difference are pairs whose acceptance sets are the
 * same by the spec (annotation-only changes, a bound restated through
 * `allOf`, disjoint branches restated as a type union, double negation,
 * unreferenced `$defs`, `true` vs `{}`). A finite probe corpus finding
 * no witness is never presented as a proof about all instances — the
 * report itself carries that limitation.
 *
 * No network, no external test-suite download: the corpus is hand
 * curated in this file. Synthetic data only.
 */

import type {
  JsonValue,
  RunStatus,
  Witness,
  WitnessDirection,
} from "../../src/core/types.js";

/** Expected outcome of one corpus case. */
export type ConformanceExpectation = {
  /** Expected report status from `compareSchemas`. */
  status: RunStatus;
  /**
   * For DIFFERENCE_FOUND: every witness direction must be in this set,
   * and each listed direction must occur at least once.
   */
  directions?: readonly WitnessDirection[];
  /**
   * For DIFFERENCE_FOUND: every witness must satisfy this predicate.
   * The predicate is stated from the spec (e.g. the exact interval a
   * bound shift opens), never from observed output.
   */
  witnessCheck?: (witness: Witness) => boolean;
  witnessCheckNote?: string;
};

/** One curated conformance case. */
export type ConformanceCase = {
  id: string;
  family: string;
  /** Draft 2020-12 reasoning for the expected outcome, in plain words. */
  specNote: string;
  left: JsonValue;
  right: JsonValue;
  expect: ConformanceExpectation;
};

const isNumber = (value: JsonValue): value is number =>
  typeof value === "number";
const isString = (value: JsonValue): value is string =>
  typeof value === "string";

export const CONFORMANCE_CORPUS: readonly ConformanceCase[] = [
  // ------------------------------------------------------------------
  // Family: type
  // ------------------------------------------------------------------
  {
    id: "type-narrow-string-integer",
    family: "type",
    specNote:
      "A string is accepted left and rejected right; an integer is accepted right and rejected left.",
    left: { type: "string" },
    right: { type: "integer" },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "type-union-subset",
    family: "type",
    specNote:
      "The union adds integers, so only integer witnesses are possible: accepted left, rejected right.",
    left: { type: ["string", "integer"] },
    right: { type: "string" },
    expect: { status: "DIFFERENCE_FOUND", directions: ["LEFT_ONLY"] },
  },
  {
    id: "type-missing-vs-string",
    family: "type",
    specNote:
      "An absent `type` constrains nothing, so every non-string is accepted left and rejected right.",
    left: {},
    right: { type: "string" },
    expect: { status: "DIFFERENCE_FOUND", directions: ["LEFT_ONLY"] },
  },
  {
    id: "type-true-vs-empty",
    family: "type",
    specNote:
      "Boolean schema `true` and the empty schema both accept every instance.",
    left: true,
    right: {},
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "type-false-vs-not-empty",
    family: "type",
    specNote:
      "`false` accepts nothing; `not: {}` also accepts nothing because `{}` accepts everything.",
    left: false,
    right: { not: {} },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "type-number-vs-integer",
    family: "type",
    specNote:
      "Non-integers such as 1.5 are numbers but not integers, so they are accepted left and rejected right; every witness must be a non-integer number.",
    left: { type: "number" },
    right: { type: "integer" },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        isNumber(w.minimizedInstance) &&
        !Number.isInteger(w.minimizedInstance),
      witnessCheckNote: "every witness is a non-integer number",
    },
  },
  {
    id: "type-integer-vs-multiple-of-one",
    family: "type",
    specNote:
      "A number is a multiple of 1 exactly when it is an integer, so the two schemas accept the same instances.",
    left: { type: "integer" },
    right: { type: "number", multipleOf: 1 },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "type-null-vs-boolean",
    family: "type",
    specNote:
      "`null` is accepted left and rejected right; booleans are accepted right and rejected left.",
    left: { type: "null" },
    right: { type: "boolean" },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },

  // ------------------------------------------------------------------
  // Family: properties-required
  // ------------------------------------------------------------------
  {
    id: "req-missing-field",
    family: "properties-required",
    specNote:
      "Only the left schema requires `a`, so an object without `a` is accepted right and rejected left.",
    left: { properties: { a: { type: "string" } }, required: ["a"] },
    right: { properties: { a: { type: "string" } } },
    expect: { status: "DIFFERENCE_FOUND", directions: ["RIGHT_ONLY"] },
  },
  {
    id: "additional-false-vs-open",
    family: "properties-required",
    specNote:
      "Only the left schema forbids undeclared properties, so an object with an extra field is accepted right and rejected left.",
    left: {
      properties: { a: { type: "string" } },
      additionalProperties: false,
    },
    right: { properties: { a: { type: "string" } } },
    expect: { status: "DIFFERENCE_FOUND", directions: ["RIGHT_ONLY"] },
  },
  {
    id: "prop-subschema-type",
    family: "properties-required",
    specNote:
      "Property `a` must be a string left and an integer right, so both directions are witnessed.",
    left: { properties: { a: { type: "string" } } },
    right: { properties: { a: { type: "integer" } } },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "prop-named-pattern-properties",
    family: "properties-required",
    specNote:
      "A property literally named `patternProperties` is a field name, not the keyword; its subschema still constrains the field value, so a string value is accepted left and an integer right.",
    left: { properties: { patternProperties: { type: "string" } } },
    right: { properties: { patternProperties: { type: "integer" } } },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "prop-named-type",
    family: "properties-required",
    specNote:
      "A property literally named `type` is a field name, not the keyword; its subschema constrains the field value in both directions.",
    left: { properties: { type: { type: "string" } } },
    right: { properties: { type: { type: "integer" } } },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "req-allof-split",
    family: "properties-required",
    specNote:
      "Requiring `a` and `b` together is the same as requiring each through its own `allOf` branch.",
    left: { required: ["a", "b"] },
    right: { allOf: [{ required: ["a"] }, { required: ["b"] }] },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "additional-true-is-default",
    family: "properties-required",
    specNote:
      "`additionalProperties: true` states the default, so it changes nothing.",
    left: {
      properties: { a: { type: "string" } },
      additionalProperties: true,
    },
    right: { properties: { a: { type: "string" } } },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },

  // ------------------------------------------------------------------
  // Family: enum-const
  // ------------------------------------------------------------------
  {
    id: "enum-subset",
    family: "enum-const",
    specNote:
      "`\"b\"` is in the left enum and not in the right one, so it is accepted left and rejected right.",
    left: { enum: ["a", "b"] },
    right: { enum: ["a"] },
    expect: { status: "DIFFERENCE_FOUND", directions: ["LEFT_ONLY"] },
  },
  {
    id: "const-vs-enum-superset",
    family: "enum-const",
    specNote:
      "`\"b\"` is in the right enum but is not the left const value, so it is accepted right and rejected left.",
    left: { const: "a" },
    right: { enum: ["a", "b"] },
    expect: { status: "DIFFERENCE_FOUND", directions: ["RIGHT_ONLY"] },
  },
  {
    id: "const-data-unsupported-keyword",
    family: "enum-const",
    specNote:
      "A `format` key inside a `const` value is data, not a keyword, so it is never flagged as unsupported; the two const values differ, so each is accepted on its own side only.",
    left: { const: { format: "email" } },
    right: { const: { format: "date" } },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "enum-numeric-subset",
    family: "enum-const",
    specNote:
      "`3` is in the right enum and not in the left one.",
    left: { enum: [1, 2] },
    right: { enum: [1, 2, 3] },
    expect: { status: "DIFFERENCE_FOUND", directions: ["RIGHT_ONLY"] },
  },
  {
    id: "const-one-vs-one-point-zero",
    family: "enum-const",
    specNote:
      "JSON numbers have no int/float distinction, so `1` and `1.0` are the same const value.",
    left: { const: 1 },
    right: { const: 1.0 },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "enum-single-vs-const",
    family: "enum-const",
    specNote:
      "A one-element enum and the same const value accept exactly the same instances.",
    left: { enum: ["a"] },
    right: { const: "a" },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },

  // ------------------------------------------------------------------
  // Family: numeric
  // ------------------------------------------------------------------
  {
    id: "num-minimum-shift",
    family: "numeric",
    specNote:
      "No `type` is given, so only numbers are discriminated; the shift opens [5, 10), and every witness must be a number in that interval.",
    left: { minimum: 5 },
    right: { minimum: 10 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        isNumber(w.minimizedInstance) &&
        w.minimizedInstance >= 5 &&
        w.minimizedInstance < 10,
      witnessCheckNote: "every witness is a number in [5, 10)",
    },
  },
  {
    id: "num-maximum-shift",
    family: "numeric",
    specNote:
      "The shift opens (5, 10]; every witness must be a number in that interval.",
    left: { maximum: 10 },
    right: { maximum: 5 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        isNumber(w.minimizedInstance) &&
        w.minimizedInstance > 5 &&
        w.minimizedInstance <= 10,
      witnessCheckNote: "every witness is a number in (5, 10]",
    },
  },
  {
    id: "num-minimum-vs-exclusive",
    family: "numeric",
    specNote:
      "`minimum: 5` accepts 5 while `exclusiveMinimum: 5` rejects it; every other number is treated the same by both, so every witness must be exactly 5.",
    left: { minimum: 5 },
    right: { exclusiveMinimum: 5 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) => w.minimizedInstance === 5,
      witnessCheckNote: "every witness is exactly 5",
    },
  },
  {
    id: "num-multiple-of",
    family: "numeric",
    specNote:
      "Even numbers that are not multiples of 4 (2, 6, 10, ...) are accepted left and rejected right; every witness must be such a number.",
    left: { multipleOf: 2 },
    right: { multipleOf: 4 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        isNumber(w.minimizedInstance) &&
        w.minimizedInstance % 2 === 0 &&
        w.minimizedInstance % 4 !== 0,
      witnessCheckNote: "every witness is even but not a multiple of 4",
    },
  },
  {
    id: "num-range-vs-allof",
    family: "numeric",
    specNote:
      "A range written flat and the same range split across two `allOf` branches accept the same numbers.",
    left: { minimum: 0, maximum: 10 },
    right: { allOf: [{ minimum: 0 }, { maximum: 10 }] },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "num-tight-upper",
    family: "numeric",
    specNote:
      "Numbers above 5 are accepted left and rejected right.",
    left: { type: "number", minimum: 5 },
    right: { type: "number", minimum: 5, maximum: 5 },
    expect: { status: "DIFFERENCE_FOUND", directions: ["LEFT_ONLY"] },
  },
  {
    id: "num-exclusive-vs-inclusive-fraction",
    family: "numeric",
    specNote:
      "For integers the two ranges agree (1..9), but fractions in (0, 1) or (9, 10) are accepted left and rejected right; every witness must be such a fraction.",
    left: { exclusiveMinimum: 0, exclusiveMaximum: 10 },
    right: { minimum: 1, maximum: 9 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        isNumber(w.minimizedInstance) &&
        ((w.minimizedInstance > 0 && w.minimizedInstance < 1) ||
          (w.minimizedInstance > 9 && w.minimizedInstance < 10)),
      witnessCheckNote: "every witness is a fraction in (0, 1) or (9, 10)",
    },
  },

  // ------------------------------------------------------------------
  // Family: string
  // ------------------------------------------------------------------
  {
    id: "str-min-length-shift",
    family: "string",
    specNote:
      "The shift opens strings of length 2..4; every witness must be such a string.",
    left: { minLength: 2 },
    right: { minLength: 5 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        isString(w.minimizedInstance) &&
        w.minimizedInstance.length >= 2 &&
        w.minimizedInstance.length < 5,
      witnessCheckNote: "every witness is a string of length 2..4",
    },
  },
  {
    id: "str-max-length-shift",
    family: "string",
    specNote:
      "The shift opens strings of length 2..3; every witness must be such a string.",
    left: { maxLength: 3 },
    right: { maxLength: 1 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        isString(w.minimizedInstance) &&
        w.minimizedInstance.length > 1 &&
        w.minimizedInstance.length <= 3,
      witnessCheckNote: "every witness is a string of length 2..3",
    },
  },
  {
    id: "str-pattern-digit-run",
    family: "string",
    specNote:
      "`\"123\"` matches the three-digit pattern only; `\"1234\"` matches the four-digit pattern only.",
    left: { pattern: "^[0-9]{3}$" },
    right: { pattern: "^[0-9]{4}$" },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "str-pattern-letter-class",
    family: "string",
    specNote:
      "`\"aaa\"` matches `^a+$` only and `\"b\"` / `\"bb\"` match `^b+$` only, so both directions are witnessed.",
    left: { pattern: "^a+$" },
    right: { pattern: "^b+$" },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "str-minlength-vs-pattern",
    family: "string",
    specNote:
      "A one-character string other than `a` (e.g. `\"b\"`) satisfies `minLength: 1` but not `^a+$`, so it is accepted left and rejected right.",
    left: { type: "string", minLength: 1 },
    right: { type: "string", pattern: "^a+$" },
    expect: { status: "DIFFERENCE_FOUND", directions: ["LEFT_ONLY"] },
  },
  {
    id: "str-pattern-redundant-minlength",
    family: "string",
    specNote:
      "`^a+$` already requires at least one character, so adding `minLength: 1` changes nothing.",
    left: { pattern: "^a+$" },
    right: { pattern: "^a+$", minLength: 1 },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "str-minlength-allof-split",
    family: "string",
    specNote:
      "`minLength: 2` stated flat and the same bound split across `allOf` (with a weaker bound) accept the same strings.",
    left: { minLength: 2 },
    right: { allOf: [{ minLength: 1 }, { minLength: 2 }] },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },

  // ------------------------------------------------------------------
  // Family: array
  // ------------------------------------------------------------------
  {
    id: "arr-min-items-shift",
    family: "array",
    specNote:
      "Two-element arrays are accepted left and rejected right; every witness must be a two-element array.",
    left: { type: "array", minItems: 2 },
    right: { type: "array", minItems: 3 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        Array.isArray(w.minimizedInstance) &&
        w.minimizedInstance.length === 2,
      witnessCheckNote: "every witness is a two-element array",
    },
  },
  {
    id: "arr-max-items-shift",
    family: "array",
    specNote:
      "Two-element arrays are accepted left and rejected right; every witness must be a two-element array.",
    left: { type: "array", maxItems: 2 },
    right: { type: "array", maxItems: 1 },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) =>
        Array.isArray(w.minimizedInstance) &&
        w.minimizedInstance.length === 2,
      witnessCheckNote: "every witness is a two-element array",
    },
  },
  {
    id: "arr-unique-items",
    family: "array",
    specNote:
      "An array with a repeated element is rejected left (`uniqueItems`) and accepted right.",
    left: { type: "array", uniqueItems: true },
    right: { type: "array" },
    expect: { status: "DIFFERENCE_FOUND", directions: ["RIGHT_ONLY"] },
  },
  {
    id: "arr-items-type",
    family: "array",
    specNote:
      "An array of strings is accepted left and rejected right; an array of integers the other way round.",
    left: { type: "array", items: { type: "string" } },
    right: { type: "array", items: { type: "integer" } },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "arr-prefix-items-extra-position",
    family: "array",
    specNote:
      "The left schema leaves index 1 unconstrained while the right schema requires an integer there, so `[\"a\", \"x\"]` is accepted left and rejected right.",
    left: { type: "array", prefixItems: [{ type: "string" }] },
    right: {
      type: "array",
      prefixItems: [{ type: "string" }, { type: "integer" }],
    },
    expect: { status: "DIFFERENCE_FOUND", directions: ["LEFT_ONLY"] },
  },
  {
    id: "arr-bounds-vs-allof",
    family: "array",
    specNote:
      "Array length bounds stated flat and the same bounds split across `allOf` accept the same arrays.",
    left: { type: "array", minItems: 1, maxItems: 3 },
    right: {
      allOf: [
        { type: "array", minItems: 1 },
        { type: "array", maxItems: 3 },
      ],
    },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "arr-items-false-without-type",
    family: "array",
    specNote:
      "`items` is vacuous for non-arrays, so a non-array is accepted left (no `type`) and rejected right (`type: array`); every witness must be a non-array. The `items: false` part rejects every non-empty array on both sides.",
    left: { items: false },
    right: { type: "array", items: false },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY"],
      witnessCheck: (w) => !Array.isArray(w.minimizedInstance),
      witnessCheckNote: "every witness is a non-array",
    },
  },

  // ------------------------------------------------------------------
  // Family: object-bounds
  // ------------------------------------------------------------------
  {
    id: "obj-min-properties-shift",
    family: "object-bounds",
    specNote:
      "One-property objects are accepted right and rejected left; every witness must be a one-property object. The declared properties exist so the probe corpus contains one-property objects at all (bare object bounds with no declared properties produce no object probes).",
    left: {
      type: "object",
      properties: { a: { minLength: 1 }, b: { minLength: 1 } },
      minProperties: 2,
    },
    right: {
      type: "object",
      properties: { a: { minLength: 1 }, b: { minLength: 1 } },
      minProperties: 1,
    },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["RIGHT_ONLY"],
      witnessCheck: (w) =>
        typeof w.minimizedInstance === "object" &&
        w.minimizedInstance !== null &&
        !Array.isArray(w.minimizedInstance) &&
        Object.keys(w.minimizedInstance).length === 1,
      witnessCheckNote: "every witness is a one-property object",
    },
  },
  {
    id: "obj-max-properties-shift",
    family: "object-bounds",
    specNote:
      "Two-property objects are accepted right and rejected left (only the left schema caps the count at 1); every witness must be a two-property object. The declared properties exist so the probe corpus contains two-property objects at all.",
    left: {
      type: "object",
      properties: { a: { minLength: 1 }, b: { minLength: 1 } },
      maxProperties: 1,
    },
    right: {
      type: "object",
      properties: { a: { minLength: 1 }, b: { minLength: 1 } },
      maxProperties: 2,
    },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["RIGHT_ONLY"],
      witnessCheck: (w) =>
        typeof w.minimizedInstance === "object" &&
        w.minimizedInstance !== null &&
        !Array.isArray(w.minimizedInstance) &&
        Object.keys(w.minimizedInstance).length === 2,
      witnessCheckNote: "every witness is a two-property object",
    },
  },
  {
    id: "obj-pattern-properties-type",
    family: "object-bounds",
    specNote:
      "A key starting with `m` must hold a string left and an integer right, so both directions are witnessed. The pattern is `^m` because the probe corpus builds the matching-key object from the key `matched_key`.",
    left: { patternProperties: { "^m": { type: "string" } } },
    right: { patternProperties: { "^m": { type: "integer" } } },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "obj-max-properties-vs-open",
    family: "object-bounds",
    specNote:
      "Only the left schema caps the property count at 1, so any object with 2 or more properties is accepted right and rejected left; every witness must have at least 2 properties. The declared properties exist so the probe corpus contains multi-property objects at all.",
    left: {
      type: "object",
      properties: { a: { minLength: 1 }, b: { minLength: 1 } },
      minProperties: 1,
      maxProperties: 1,
    },
    right: {
      type: "object",
      properties: { a: { minLength: 1 }, b: { minLength: 1 } },
      minProperties: 1,
    },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["RIGHT_ONLY"],
      witnessCheck: (w) =>
        typeof w.minimizedInstance === "object" &&
        w.minimizedInstance !== null &&
        !Array.isArray(w.minimizedInstance) &&
        Object.keys(w.minimizedInstance).length >= 2,
      witnessCheckNote: "every witness has at least 2 properties",
    },
  },
  {
    id: "obj-additional-properties-type",
    family: "object-bounds",
    specNote:
      "Undeclared properties must hold strings left and integers right, so both directions are witnessed. The declared property exists so the probe corpus contains objects with an extra field at all.",
    left: {
      properties: { a: { const: 1 } },
      additionalProperties: { type: "string" },
    },
    right: {
      properties: { a: { const: 1 } },
      additionalProperties: { type: "integer" },
    },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },

  // ------------------------------------------------------------------
  // Family: combinators
  // ------------------------------------------------------------------
  {
    id: "comb-allof-vs-flat",
    family: "combinators",
    specNote:
      "Two constraints joined by `allOf` accept the same instances as the same two constraints stated flat.",
    left: { allOf: [{ type: "string" }, { minLength: 2 }] },
    right: { type: "string", minLength: 2 },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "comb-anyof-vs-union-type",
    family: "combinators",
    specNote:
      "`anyOf` over string/integer branches accepts exactly the strings and integers a union `type` accepts.",
    left: { anyOf: [{ type: "string" }, { type: "integer" }] },
    right: { type: ["string", "integer"] },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "comb-oneof-disjoint-vs-union-type",
    family: "combinators",
    specNote:
      "The branches are disjoint (no value is both a string and an integer), so `oneOf` over them accepts exactly what the union `type` accepts.",
    left: { oneOf: [{ type: "string" }, { type: "integer" }] },
    right: { type: ["string", "integer"] },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "comb-not-string-vs-type-union",
    family: "combinators",
    specNote:
      "`not: {type: string}` accepts every non-string; the six-type union lists every JSON type except string (number already covers integers).",
    left: { not: { type: "string" } },
    right: {
      type: ["integer", "number", "boolean", "object", "array", "null"],
    },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "comb-anyof-vs-single",
    family: "combinators",
    specNote:
      "Integers match the second `anyOf` branch left but match nothing right, so they are accepted left and rejected right.",
    left: { anyOf: [{ type: "string" }, { type: "integer" }] },
    right: { type: "string" },
    expect: { status: "DIFFERENCE_FOUND", directions: ["LEFT_ONLY"] },
  },
  {
    id: "comb-oneof-overlap-rejects-middle",
    family: "combinators",
    specNote:
      "A value is rejected left when it matches both `oneOf` branches (numbers in [5, 10]) or neither branch (every non-number: strings, booleans, null, objects, arrays); the open right schema accepts all of them. Every witness is therefore a non-number or a number in [5, 10], accepted right only.",
    left: { oneOf: [{ minimum: 5 }, { maximum: 10 }] },
    right: {},
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["RIGHT_ONLY"],
      witnessCheck: (w) =>
        !isNumber(w.minimizedInstance) ||
        (w.minimizedInstance >= 5 && w.minimizedInstance <= 10),
      witnessCheckNote:
        "every witness is a non-number or a number in [5, 10]",
    },
  },
  {
    id: "comb-not-string-vs-open",
    family: "combinators",
    specNote:
      "Strings are rejected left (`not: {type: string}`) and accepted right.",
    left: { not: { type: "string" } },
    right: {},
    expect: { status: "DIFFERENCE_FOUND", directions: ["RIGHT_ONLY"] },
  },
  {
    id: "comb-allof-disjoint-vs-false",
    family: "combinators",
    specNote:
      "`allOf` over disjoint types accepts nothing, exactly like the boolean schema `false`.",
    left: { allOf: [{ type: "string" }, { type: "integer" }] },
    right: false,
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "comb-anyof-const-vs-enum",
    family: "combinators",
    specNote:
      "`anyOf` over two const branches accepts exactly the two values the enum lists.",
    left: { anyOf: [{ const: 1 }, { const: 2 }] },
    right: { enum: [1, 2] },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "comb-double-negation",
    family: "combinators",
    specNote:
      "Negating `not: {type: string}` twice restores the string type exactly.",
    left: { not: { not: { type: "string" } } },
    right: { type: "string" },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "comb-oneof-overlap-short-strings",
    family: "combinators",
    specNote:
      "A string of length 2 or more matches both `oneOf` branches (string type and `minLength: 2`) and is rejected left, while the right schema accepts every string. A non-string matches only the `minLength` branch — that keyword is vacuous off strings — so it is accepted left and rejected right. Both directions are therefore witnessed.",
    left: { oneOf: [{ type: "string" }, { minLength: 2 }] },
    right: { type: "string" },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },

  // ------------------------------------------------------------------
  // Family: ref-defs
  // ------------------------------------------------------------------
  {
    id: "ref-defs-same-target",
    family: "ref-defs",
    specNote:
      "A local `$ref` into `$defs` resolves to the string schema, which is what the right schema states directly.",
    left: { $defs: { s: { type: "string" } }, $ref: "#/$defs/s" },
    right: { type: "string" },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "ref-defs-target-type-change",
    family: "ref-defs",
    specNote:
      "The two sides resolve the same reference to different subschemas (string vs integer), so both directions are witnessed.",
    left: { $defs: { s: { type: "string" } }, $ref: "#/$defs/s" },
    right: { $defs: { s: { type: "integer" } }, $ref: "#/$defs/s" },
    expect: {
      status: "DIFFERENCE_FOUND",
      directions: ["LEFT_ONLY", "RIGHT_ONLY"],
    },
  },
  {
    id: "ref-unreferenced-defs-ignored",
    family: "ref-defs",
    specNote:
      "Unreferenced `$defs` entries are never applied as constraints, so changing one changes nothing.",
    left: { $defs: { unused: { type: "string" } }, type: "integer" },
    right: { $defs: { unused: { type: "boolean" } }, type: "integer" },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "ref-nested-property",
    family: "ref-defs",
    specNote:
      "A property subschema given through a local `$ref` enforces the same constraint as the same subschema written inline.",
    left: {
      $defs: { x: { type: "string" } },
      properties: { a: { $ref: "#/$defs/x" } },
    },
    right: { properties: { a: { type: "string" } } },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "ref-dangling",
    family: "ref-defs",
    specNote:
      "A `$ref` to a missing `$defs` entry cannot resolve, so the pair fails closed as an invalid schema.",
    left: { $ref: "#/$defs/missing" },
    right: {},
    expect: { status: "INVALID_SCHEMA" },
  },
  {
    id: "ref-remote",
    family: "ref-defs",
    specNote:
      "Remote `$ref` targets are never fetched (no network), so the pair fails closed as unsupported.",
    left: { $ref: "https://example.com/schema.json" },
    right: {},
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "ref-cyclic",
    family: "ref-defs",
    specNote:
      "A `$ref` cycle never terminates, so the pair fails closed as unsupported.",
    left: { $defs: { a: { $ref: "#/$defs/a" } }, $ref: "#/$defs/a" },
    right: {},
    expect: { status: "UNSUPPORTED" },
  },

  // ------------------------------------------------------------------
  // Family: unsupported (fail-closed)
  // ------------------------------------------------------------------
  {
    id: "unsup-format-email",
    family: "unsupported",
    specNote:
      "`format` is unsupported in this subset (book §5.2): no best-effort validation, so the pair fails closed instead of being compared.",
    left: { type: "string", format: "email" },
    right: { type: "string" },
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-format-both-sides",
    family: "unsupported",
    specNote:
      "Both sides carry `format`, but that does not make the pair comparable: the keyword is unsupported on either side, so the run still fails closed.",
    left: { type: "string", format: "email" },
    right: { type: "string", format: "date-time" },
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-if-then",
    family: "unsupported",
    specNote:
      "`if` / `then` are unsupported in this subset, so the pair fails closed.",
    left: { if: { type: "string" }, then: { minLength: 2 } },
    right: {},
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-contains",
    family: "unsupported",
    specNote:
      "`contains` is unsupported in this subset, so the pair fails closed.",
    left: { type: "array", contains: { type: "integer" } },
    right: { type: "array" },
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-dependent-required",
    family: "unsupported",
    specNote:
      "`dependentRequired` is unsupported in this subset, so the pair fails closed.",
    left: { dependentRequired: { a: ["b"] } },
    right: {},
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-property-names",
    family: "unsupported",
    specNote:
      "`propertyNames` is unsupported in this subset, so the pair fails closed.",
    left: { propertyNames: { maxLength: 3 } },
    right: {},
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-unevaluated-properties",
    family: "unsupported",
    specNote:
      "`unevaluatedProperties` is unsupported in this subset, so the pair fails closed.",
    left: { type: "object", unevaluatedProperties: false },
    right: {},
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-format-in-unreferenced-defs",
    family: "unsupported",
    specNote:
      "An unsupported keyword inside an unreferenced `$defs` entry is still scanned and flagged, so the pair fails closed even though the entry is never applied as a constraint.",
    left: { $defs: { x: { format: "email" } }, type: "string" },
    right: { type: "string" },
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-unknown-keyword",
    family: "unsupported",
    specNote:
      "Unknown/custom keywords are unsupported in this subset (fail-closed), so the pair is never compared.",
    left: { type: "string", "x-custom": true },
    right: { type: "string" },
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-wrong-dialect",
    family: "unsupported",
    specNote:
      "A draft-07 `$schema` URI is not the supported 2020-12 dialect, so the pair fails closed.",
    left: { $schema: "http://json-schema.org/draft-07/schema#", type: "string" },
    right: { type: "string" },
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-dynamic-ref",
    family: "unsupported",
    specNote:
      "`$dynamicRef` is unsupported in this subset, so the pair fails closed.",
    left: { $dynamicRef: "#foo" },
    right: {},
    expect: { status: "UNSUPPORTED" },
  },
  {
    id: "unsup-format-in-const-data-is-data",
    family: "unsupported",
    specNote:
      "Boundary case: a `format` key inside a `const` value is data, not a keyword, so identical consts are comparable and no difference is found.",
    left: { const: { format: "email" } },
    right: { const: { format: "email" } },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },

  // ------------------------------------------------------------------
  // Family: invalid
  // ------------------------------------------------------------------
  {
    id: "invalid-unknown-type",
    family: "invalid",
    specNote:
      "`bogus` is not a JSON Schema type name, so the schema cannot compile.",
    left: { type: "bogus" },
    right: {},
    expect: { status: "INVALID_SCHEMA" },
  },
  {
    id: "invalid-bad-pattern",
    family: "invalid",
    specNote:
      "`(` is not a valid regular expression, so the schema cannot compile; the pattern is never silently relaxed.",
    left: { pattern: "(" },
    right: {},
    expect: { status: "INVALID_SCHEMA" },
  },
  {
    id: "invalid-type-not-string",
    family: "invalid",
    specNote:
      "`type` must be a string or an array of strings, so a numeric `type` cannot compile.",
    left: { type: 123 },
    right: {},
    expect: { status: "INVALID_SCHEMA" },
  },

  // ------------------------------------------------------------------
  // Family: annotations
  // ------------------------------------------------------------------
  {
    id: "annot-title-diff",
    family: "annotations",
    specNote:
      "`title` is an annotation with no validation effect, so changing it changes nothing.",
    left: { type: "string", title: "A" },
    right: { type: "string", title: "B" },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "annot-default-ignored",
    family: "annotations",
    specNote:
      "`default` never fills in missing values (no defaults are applied), so adding one changes nothing.",
    left: { type: "integer", default: 99 },
    right: { type: "integer" },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "annot-description-examples",
    family: "annotations",
    specNote:
      "`description` and `examples` are annotations with no validation effect.",
    left: { type: "string", description: "x", examples: ["a"] },
    right: { type: "string" },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },

  // ------------------------------------------------------------------
  // Family: boundary (adversarial pairs)
  // ------------------------------------------------------------------
  {
    id: "bound-empty-vs-all-types",
    family: "boundary",
    specNote:
      "The union of all seven JSON types accepts every instance, exactly like the empty schema.",
    left: {},
    right: {
      type: ["string", "integer", "number", "boolean", "object", "array", "null"],
    },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "bound-not-plus-type",
    family: "boundary",
    specNote:
      "Integers are never strings, so `not: {type: string}` adds nothing to `type: integer`.",
    left: { not: { type: "string" }, type: "integer" },
    right: { type: "integer" },
    expect: { status: "NO_DIFFERENCE_FOUND" },
  },
  {
    id: "bound-additional-props-false-vs-typed",
    family: "boundary",
    specNote:
      "Only the right schema allows extra string-valued properties, so `{a: \"x\", b: \"y\"}` is accepted right and rejected left.",
    left: {
      type: "object",
      properties: { a: { type: "string" } },
      required: ["a"],
      additionalProperties: false,
    },
    right: {
      type: "object",
      properties: { a: { type: "string" } },
      required: ["a"],
      additionalProperties: { type: "string" },
    },
    expect: { status: "DIFFERENCE_FOUND", directions: ["RIGHT_ONLY"] },
  },
  {
    id: "bound-required-plus-additional",
    family: "boundary",
    specNote:
      "Only the right schema requires `a`, so `{}` is accepted left and rejected right.",
    left: {
      properties: { a: { type: "string" } },
      additionalProperties: false,
    },
    right: {
      properties: { a: { type: "string" } },
      required: ["a"],
      additionalProperties: false,
    },
    expect: { status: "DIFFERENCE_FOUND", directions: ["LEFT_ONLY"] },
  },
];

/** Distinct families covered by the corpus. */
export const CONFORMANCE_FAMILIES: readonly string[] = [
  ...new Set(CONFORMANCE_CORPUS.map((c) => c.family)),
];

