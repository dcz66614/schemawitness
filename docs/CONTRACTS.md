# P039 SchemaWitness — Frozen Contract (T002)

**SPEC_VERSION:** 1.0.0
**Status:** FROZEN by P039-T002 (branch `t002`, base `e955ce2`).
**Authority:** `PROJECT_BOOK.md` §5–§7; `IMPLEMENTATION_PLAN.md` §0, §7.1–§7.3.
**Single definition point:** `src/core/types.ts` (types, statuses, state machine,
exit codes, worker protocol, JSON Pointer conventions) and
`src/core/support-profile.ts` (keyword tables, limits, support check).
Later tasks import from these modules and must NOT redefine any result
state, report identifier, exit code, keyword table or pointer rule.

Interpretive decisions that go beyond the literal book text are recorded
in `docs/ADR-001.md`, not hidden in code.

---

## 1. Honesty rule (book §3.3, plan §0 rule 2)

`NO_DIFFERENCE_FOUND` means only **"no witness was found in the finite
probe corpus"**. It is never a claim that the two schemas accept the same
instances, and no status, type, comment, document or UI string in this
project may word it as one. Every report carries the limitations in §6.

---

## 2. Types (`src/core/types.ts`)

| Type | Definition (book) |
|---|---|
| `JsonValue` | `null \| boolean \| number \| string \| JsonValue[] \| { [key: string]: JsonValue }` (§7.1) |
| `CompareInput` | `{ leftSchema: JsonValue; rightSchema: JsonValue; dialect: "2020-12"; seed: number; caseCount: number }` (§7.1) |
| `SupportIssue` | `{ side: "LEFT" \| "RIGHT"; schemaPointer: string; keyword: string; reason: string }` (§7.1) |
| `RunStatus` | Exactly six: `DIFFERENCE_FOUND`, `NO_DIFFERENCE_FOUND`, `UNSUPPORTED`, `INVALID_SCHEMA`, `RESOURCE_LIMIT`, `INTERNAL_ERROR` (§7.2). No other status may be invented. |
| `WitnessDirection` | `LEFT_ONLY \| RIGHT_ONLY` (§7.2) |
| `ValidationError` | `{ instancePath: string; schemaPath: string; keyword: string; message?: string }` (§7.2) |
| `ValidationResult` | `{ valid: boolean; errors: ValidationError[] }` |
| `Witness` | `{ direction; originalInstance; minimizedInstance; shrinkStatus: MINIMIZED \| BUDGET_REACHED \| UNCHANGED; shrinkEvaluations: number; minimality: 1_MINIMAL_IN_SUPPORTED_OPERATORS \| NOT_MINIMIZED; leftValid; rightValid; failingSideErrors: ValidationError[] }` (§7.2). `minimality` claims at most 1-minimality inside the implemented shrink operators — never a globally smallest JSON value. |
| `CompareReport` | `{ schema: "schema-witness.report/v1"; toolVersion: string; status: RunStatus; seed: number; requestedCases: number; evaluatedCases: number; leftValidCount: number; rightValidCount: number; mismatchCount: number; supportIssues: SupportIssue[]; witnesses: Witness[]; limitations: string[] }` (§7.2) |
| `CompiledPair` | `{ leftSchema; rightSchema; dialect: "2020-12"; validateLeft: (instance) => ValidationResult; validateRight: (instance) => ValidationResult }` — two isolated Ajv 2020-12 instances with identical options (`coerceTypes=false`, `useDefaults=false`, `removeAdditional=false`, no custom formats/keywords). T003 owns the implementation. |
| `SchemaSide` | `"LEFT" \| "RIGHT"` |

Constants: `REPORT_SCHEMA_ID = "schema-witness.report/v1"`,
`TOOL_VERSION = "1.0.0"`, `RUN_STATUSES` (the six statuses, book order),
`RUN_STATUS_MEANINGS` (honest wording per status),
`REPORT_LIMITATIONS` (see §6).

### Core function signatures (book §7.3 — declarations in `types.ts`)

```ts
analyzeSupport(schema: JsonValue, side: SchemaSide): SupportIssue[];
compilePair(left: JsonValue, right: JsonValue): CompiledPair;
generateProbes(pair: CompiledPair, seed: number, count: number): JsonValue[];
runDifferential(pair: CompiledPair, probes: JsonValue[]): CompareReport;
minimizeWitness(pair: CompiledPair, witness: Witness): Witness;
exportJson(report: CompareReport): string;
exportMarkdown(report: CompareReport): string;
```

`analyzeSupport` is implemented in `support-profile.ts`; the rest are
implemented by T003–T006/T010. Note the signature difference from book
§7.3 (one argument): the frozen form takes `side` explicitly because
`SupportIssue.side` (§7.1) cannot be populated otherwise — see ADR-001.
`analyzeSupportPair(left, right)` and `precheckPair(left, right)` in
`support-profile.ts` are the two-schema conveniences.

All core functions run purely locally. Worker and CLI share this core;
neither may copy the algorithms (book §7.3).

---

## 3. Run lifecycle state machine

`RunStatus` values are terminal **outcomes**. The **lifecycle** of a run is
a separate phase machine. A run ends in phase `DONE` carrying exactly one
`RunStatus`. Phases never move backwards; `DONE` has no outgoing
transitions; `INTERNAL_ERROR` is reachable from every started phase.

```
IDLE -> SUPPORT_CHECK -> COMPILING -> GENERATING_PROBES
     -> RUNNING_DIFFERENTIAL -> SHRINKING -> DONE
```

| Phase | May go to | Terminal statuses it may emit on DONE |
|---|---|---|
| `IDLE` | `SUPPORT_CHECK` | — |
| `SUPPORT_CHECK` | `COMPILING`, `DONE` | `UNSUPPORTED`, `RESOURCE_LIMIT`, `INTERNAL_ERROR` |
| `COMPILING` | `GENERATING_PROBES`, `DONE` | `UNSUPPORTED`, `INVALID_SCHEMA`, `RESOURCE_LIMIT`, `INTERNAL_ERROR` |
| `GENERATING_PROBES` | `RUNNING_DIFFERENTIAL`, `DONE` | `RESOURCE_LIMIT`, `INTERNAL_ERROR` |
| `RUNNING_DIFFERENTIAL` | `SHRINKING`, `DONE` | `DIFFERENCE_FOUND`, `NO_DIFFERENCE_FOUND`, `RESOURCE_LIMIT`, `INTERNAL_ERROR` |
| `SHRINKING` | `DONE` | `DIFFERENCE_FOUND` normally; `INTERNAL_ERROR` if the shrinker itself fails (no trustworthy report can be produced from a crashed shrink) |
| `DONE` | — (terminal) | — |

Rules:

- `SHRINKING` is entered only from `RUNNING_DIFFERENTIAL` and only when
  at least one witness exists.
- A run that ends `UNSUPPORTED`, `INVALID_SCHEMA` or `RESOURCE_LIMIT`
  before any probe ran must report `evaluatedCases: 0` and must never
  report `NO_DIFFERENCE_FOUND` (fail-closed, book §6.4).
- `PRE_RUN_TERMINAL_STATUSES = [UNSUPPORTED, INVALID_SCHEMA,
  RESOURCE_LIMIT, INTERNAL_ERROR]` — the statuses a run may end with
  without having run a probe.
- The machine is encoded as `ALLOWED_PHASE_TRANSITIONS`,
  `PHASE_TERMINAL_STATUSES` and `canTransition(from, to)` in `types.ts`;
  tests assert the table, not a prose description.

---

## 4. JSON Pointer conventions (RFC 6901)

- The document root is the empty string `""`.
- Tokens are appended as `"/" + escaped token`.
- Escaping: `~` → `~0` first, then `/` → `~1`. Unescaping reverses it:
  `~1` → `/` first, then `~0` → `~`.
- A pointer that is neither `""` nor starting with `/` is malformed.
- `SupportIssue.schemaPointer` and Ajv `instancePath` / `schemaPath`
  follow this convention.
- Helpers in `types.ts`: `escapePointerToken`, `unescapePointerToken`,
  `joinPointer`, `parsePointer` (returns `null` when malformed),
  `resolveLocalPointer(document, ref)` (only `"#"`, `"#/..."`, `""`,
  `"/..."`; anything else returns `undefined` and is a remote reference).

### Schema/Data boundary (book §6.1)

The scanner recurses **only schema-valued positions**: values of
`properties`, `patternProperties`, `additionalProperties` (when a schema),
`items`, `prefixItems`, `allOf`, `anyOf`, `oneOf`, `not`, and `$defs`.

The following are **DATA** and are never recursed as schemas, even when
they contain objects that look like schemas:

- `const`, `enum`, `default`, `examples` values;
- scalar parameters (`required`, `type`, `minLength`, …);
- a property literally named e.g. `patternProperties` under `properties`
  — it is an ordinary field name, not the keyword (book §6.1 example);
- unreferenced `$defs` entries are still *scanned* for support issues
  (they are schemas), but they are never *applied* as constraints.

---

## 5. Support matrix (`src/core/support-profile.ts`)

Authority: book §5.1 (supported) / §5.2 (unsupported). The tables below
are reproduced keyword-for-keyword from the book; the code tables
`SUPPORTED_KEYWORDS` / `UNSUPPORTED_KEYWORDS` are the executable form.

### 5.1 Supported (book §5.1)

| Category | Keywords |
|---|---|
| Root | Boolean schema, object schema, `$schema` |
| Type | `type` (single type or type array) |
| Value | `const`, `enum` |
| Numeric | `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf` |
| String | `minLength`, `maxLength`, `pattern` |
| Array | `prefixItems`, `items`, `minItems`, `maxItems`, `uniqueItems` |
| Object | `properties`, `patternProperties`, `required`, `additionalProperties`, `minProperties`, `maxProperties` |
| Composition | `allOf`, `anyOf`, `oneOf`, `not` |
| Reference | `$defs`, local JSON Pointer `$ref` (acyclic) |
| Annotation (no validation effect; values are DATA) | `title`, `description`, `$comment`, `default`, `examples`, `deprecated`, `readOnly`, `writeOnly` |

Additional frozen decisions (ADR-001, as amended 2026-12-04): `$id`
and `$anchor` are UNSUPPORTED (FIX-R1-02 reverses the original §3
decision — see ADR-001 amendment 2026-12-04; a nested `$id` would
change the resolution base for inner `$ref`s, which the frozen
root-based ref checks do not model); a `$ref` to a
plain-name fragment (`#foo`) is unsupported because it is not a JSON
Pointer; an absent `$schema` is treated as Draft 2020-12; both
`https://json-schema.org/draft/2020-12/schema` and the same URI with a
trailing `#` are accepted as the 2020-12 dialect URI.

### 5.2 Unsupported (book §5.2) — all fail closed to `UNSUPPORTED`

- Dialects Draft-04, Draft-06, Draft-07, Draft 2019-09 (any `$schema`
  value other than the 2020-12 URI).
- `$dynamicRef`, `$dynamicAnchor`, remote `$ref`, cyclic references.
- `$id`, `$anchor` (UNSUPPORTED since ADR-001 amendment 2026-12-04,
  FIX-R1-02; see the frozen-decisions note in §5.1 above).
- `unevaluatedProperties`, `unevaluatedItems`.
- `if`, `then`, `else`.
- `contains`, `minContains`, `maxContains`.
- `dependentSchemas`, `dependentRequired`, `propertyNames`.
- `format` and custom-vocabulary assertion semantics. **`format` gets no
  best-effort validation.**
- Regex / numeric-precision / input-resource overruns (see §7).
- Unregistered custom keywords. **Fail-closed rule:** any keyword not in
  `SUPPORTED_KEYWORDS` is unsupported, including unknown ones.
  `classifyKeyword` returns `"supported" | "unsupported" |
  "unknown-custom"`; callers must treat `"unknown-custom"` exactly like
  `"unsupported"`.

Also unsupported (neighbouring non-2020-12 / out-of-scope keywords,
same fail-closed treatment): `$recursiveRef`, `$recursiveAnchor`,
`$vocabulary`, `contentEncoding`, `contentMediaType`, `contentSchema`.

### 5.3 Support-check interface (`support-profile.ts`)

```ts
classifyKeyword(keyword: string): "supported" | "unsupported" | "unknown-custom";
isSupportedKeyword(keyword: string): boolean;
isUnsupportedKeyword(keyword: string): boolean;
analyzeSupport(schema: JsonValue, side: SchemaSide): SupportIssue[];
analyzeSupportPair(left: JsonValue, right: JsonValue): SupportIssue[];
precheckPair(left: JsonValue, right: JsonValue): { issues: SupportIssue[]; status: SupportCheckStatus };
supportStatusForIssues(issues: readonly SupportIssue[]): "SUPPORTED" | "UNSUPPORTED" | "RESOURCE_LIMIT";
checkSchemaLimits(schema: JsonValue): LimitViolation[];
checkInstanceLimits(instance: JsonValue): LimitViolation[];
checkCaseCount(count: number): LimitViolation[];
```

`analyzeSupport` reports keyword/dialect/reference issues only.
Resource limits are checked separately (`checkSchemaLimits` /
`checkInstanceLimits` / `checkCaseCount`) and mapped to `SupportIssue`
with the synthetic keyword `"$resource"` and a reason starting with
`"RESOURCE_LIMIT: "` via `limitViolationToSupportIssue`, because the
book's `SupportIssue` type has no status field (ADR-001).
`isResourceLimitIssue` and `supportStatusForIssues` recover the status;
`RESOURCE_LIMIT` takes precedence over `UNSUPPORTED` when both occur.

A regex longer than 128 characters is reported by `analyzeSupport` as a
`pattern` issue (UNSUPPORTED class). Whether a regex *compiles* is a
T003 compile-time question, not a support-profile question.

---

## 6. Report

- Report schema identifier: `schema-witness.report/v1` (constant
  `REPORT_SCHEMA_ID`).
- `toolVersion`: `"1.0.0"`.
- Every report carries these limitations (`REPORT_LIMITATIONS`):

  1. "A found witness proves a difference for this instance."
  2. "No difference found in a finite corpus does not prove the two schemas accept the same instances."
  3. "Related schema changes are clues, not a proof of cause."

- `evaluatedCases` counts probes actually executed on both validators.
  `mismatchCount` counts probes where the two sides disagreed.
  `witnesses` are the (minimized) witnesses for the mismatches.
- `limitations` must always be present, including on
  `UNSUPPORTED` / `INVALID_SCHEMA` / `RESOURCE_LIMIT` reports.

Book §8.2 example report (required-field witness `{ "id": 7 }`,
direction `RIGHT_ONLY`, status `DIFFERENCE_FOUND`) is the reference
shape for `exportJson` / `exportMarkdown` (T010).

---

## 7. Resource limits (book §5.3, §6.5) — frozen numbers

| Limit | Value | Constant |
|---|---|---|
| One schema, max size | 256 KiB (UTF-8 bytes of canonical JSON) | `LIMITS.schemaMaxBytes` |
| One instance, max size | 64 KiB | `LIMITS.instanceMaxBytes` |
| Schema / instance max depth (root = 1) | 64 | `LIMITS.maxDepth` |
| Schema max nodes (every JSON value counts as 1) | 10,000 | `LIMITS.schemaMaxNodes` |
| Default probe count | 2,000 | `LIMITS.defaultCaseCount` / `DEFAULT_CASE_COUNT` |
| Hard cap probe count | 5,000 | `LIMITS.maxCaseCount` / `MAX_CASE_COUNT` |
| Regex max length | 128 chars | `LIMITS.regexMaxChars` |
| Shrinker budget | 1,000 evaluations or 2 s, whichever first | `LIMITS.shrinkMaxEvaluations` / `LIMITS.shrinkBudgetMs` |
| Default seed | 39001 | `DEFAULT_SEED` |

Exceeding a limit fails closed to `RESOURCE_LIMIT` (never a silent
skip, never a truncated comparison reported as a result). `$ref` must
be a local JSON Pointer and the reference graph must be acyclic.
Numbers must lie in the implementation's finite precision domain;
non-finite numbers are unsupported. Worker timeout / budget exhaustion
returns `RESOURCE_LIMIT` (T008).

---

## 8. CLI exit codes (plan §7.2 — frozen numbers)

| Exit code | Meaning | RunStatus |
|---:|---|---|
| 0 | No difference found in the finite corpus | `NO_DIFFERENCE_FOUND` |
| 1 | Difference found | `DIFFERENCE_FOUND` |
| 2 | Invalid input / invalid schema | `INVALID_SCHEMA` |
| 3 | Unsupported | `UNSUPPORTED` |
| 4 | Resource limit | `RESOURCE_LIMIT` |
| 5 | Internal error | `INTERNAL_ERROR` |

Encoded as `STATUS_EXIT_CODES` in `types.ts`, with
`exitCodeForStatus(status)` and `statusForExitCode(code)`. If an
implementation ever used different numbers, this table, the CLI docs
and the CLI tests would have to change together.

CLI target command (plan §7.2, shape frozen; implementation is T010):

```bash
node dist/cli/index.js compare \
  --left examples/original.schema.json \
  --right examples/converted.schema.json \
  --seed 39001 \
  --cases 2000 \
  --out artifacts/report.json
```

---

## 9. Worker protocol (plan §7.3 — frozen shapes)

One Dedicated Worker only. Messages must carry a request `id`; after a
cancel, a stale result must never overwrite the state of a newer input.
Types live in `types.ts`; T008 owns `src/worker/protocol.ts` and must
import them, not redefine them.

```ts
type WorkerRequest =
  | { id: string; type: "RUN"; input: CompareInput }
  | { id: string; type: "CANCEL" };

type WorkerResponse =
  | { id: string; type: "PROGRESS"; evaluated: number; total: number }
  | { id: string; type: "RESULT"; report: CompareReport }
  | { id: string; type: "ERROR"; status: RunStatus; message: string };
```

---

## 10. npm scripts (plan §7.1)

T001 scripts are unchanged except for the one line T002 is permitted to
add:

```json
{
  "test:contracts": "vitest run tests/unit/types.test.ts tests/unit/support-profile.test.ts"
}
```

Acceptance commands for this task: `npm run typecheck`,
`npm run test:contracts`, `npm test -- --run`. Raw logs are saved under
`docs/logs/`.

---

## 11. What T002 does NOT decide

- The full boundary scanner implementation (T003 `schema-walker.ts`;
  it must reuse the tables in `support-profile.ts`).
- Ajv compile details and regex-compilation failure classification
  (T003; a pattern that does not compile is `UNSUPPORTED` or
  `INVALID_SCHEMA` at compile time, never silently relaxed).
- Probe generation algorithms and PRNG choice (T004; seed 39001 and
  counts are frozen here, the generator is not).
- Report rendering (T005/T010).
- Worker implementation, UI, CLI (T008–T010).
