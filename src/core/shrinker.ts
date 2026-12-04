/**
 * P039 SchemaWitness — bounded counterexample shrinker (SPEC 1.0.0, T006).
 *
 * Authority: PROJECT_BOOK.md §6.5 (shrinker), §7 (Witness /
 * minimizeWitness signature); IMPLEMENTATION_PLAN.md §4 (P039-T006 card),
 * §6.2 (benchmark acceptance).
 *
 * Contract:
 * - Input is one T005 witness: an instance already verified to differ
 *   between the two compiled validators, with a recorded direction
 *   (LEFT_ONLY / RIGHT_ONLY) and the failing side's errors.
 * - Every shrink candidate is re-validated with BOTH validators, and is
 *   accepted ONLY if the re-run keeps the ORIGINAL direction (the same
 *   leftValid / rightValid pattern). A candidate that flips the
 *   direction, or makes both sides agree, is never accepted.
 * - Complexity is measured lexicographically by (node count, UTF-8
 *   bytes, max depth). A candidate is accepted only if it keeps the
 *   direction and does not make the instance more complex under that
 *   measure, except for scalar simplifications (number toward 0/1/-1/
 *   integer, string toward a shorter value, boolean toward false),
 *   which may keep the node count and depth while strictly lowering a
 *   scalar-simplicity rank (this is what lets `true` -> `false` count
 *   as a simplification even though "false" is one byte longer, and
 *   `2` -> `1` even though both are one byte).
 * - Budget: by default at most 1,000 shrink evaluations or 2 seconds,
 *   whichever comes first (book §6.5). Budget exhaustion is reported
 *   honestly as shrinkStatus BUDGET_REACHED + minimality NOT_MINIMIZED
 *   — never as MINIMIZED.
 * - Minimality wording: the result may claim at most
 *   "1-minimal within the supported operator set"
 *   (1_MINIMAL_IN_SUPPORTED_OPERATORS), and only when a full pass over
 *   every supported operator produced no acceptable candidate. It is
 *   never "globally minimal" or "mathematically optimal": other
 *   operators, or a different greedy path, might shrink further.
 *
 * Supported operators (book §6.5):
 * - delete object fields (one at a time);
 * - delete array elements (one at a time), array slices, or all elements;
 * - recurse into nested objects / arrays (every operator above applies
 *   at every path, pre-order);
 * - simplify numbers toward 0, 1, -1 and integer boundaries
 *   (truncation / floor / ceiling);
 * - simplify strings toward the empty string, a single character, or a
 *   shorter prefix;
 * - try boolean false.
 *
 * Determinism: candidate order is fixed (deletions before scalar
 * simplifications, pre-order paths, fixed candidate order per node),
 * there is no randomness, and the greedy loop restarts from the first
 * accepted candidate. The only nondeterministic input is the wall-clock
 * budget, which only matters when a run actually exhausts it.
 *
 * The shrinker never mutates its input witness or the instance it
 * carries: every candidate is built on a fresh deep clone.
 */

import type {
  CompiledPair,
  JsonValue,
  ValidationError,
  Witness,
} from "./types.js";

// ---------------------------------------------------------------------------
// Budget (book §6.5: 1,000 evaluations or 2 seconds, whichever first)
// ---------------------------------------------------------------------------

/** Default maximum number of candidate re-validations per witness. */
export const DEFAULT_SHRINK_MAX_EVALUATIONS = 1000;

/** Default maximum wall-clock budget per witness, in milliseconds. */
export const DEFAULT_SHRINK_MAX_DURATION_MS = 2000;

/** Optional per-call shrink budget overrides. */
export type ShrinkOptions = {
  /** Maximum candidate re-validations (default 1,000). */
  maxEvaluations?: number;
  /** Maximum wall-clock budget in milliseconds (default 2,000). */
  maxDurationMs?: number;
};

// ---------------------------------------------------------------------------
// Complexity (book §6.5: lexicographic (node count, UTF-8 bytes, depth))
// ---------------------------------------------------------------------------

/** Complexity triple for one JSON value. */
export type Complexity = {
  /** Every JSON node counts: scalars, arrays, objects, each element. */
  nodeCount: number;
  /** UTF-8 byte length of the canonical JSON serialisation. */
  utf8Bytes: number;
  /** Max nesting depth: scalars are 0, a container is 1 + max child. */
  maxDepth: number;
};

/**
 * Measure the complexity of a JSON value as (node count, UTF-8 bytes,
 * max depth). Node counting: each scalar, array and object counts once,
 * plus all descendants. Depth: scalars are 0, a container is
 * 1 + max child depth (an empty container is depth 1).
 */
export function measureComplexity(value: JsonValue): Complexity {
  const counted = countNodes(value);
  const text = JSON.stringify(value) ?? "null";
  return {
    nodeCount: counted.nodeCount,
    utf8Bytes: new TextEncoder().encode(text).length,
    maxDepth: counted.maxDepth,
  };
}

function countNodes(value: JsonValue): Complexity {
  if (Array.isArray(value)) {
    let nodeCount = 1;
    let maxDepth = 1;
    for (const element of value) {
      const child = countNodes(element);
      nodeCount += child.nodeCount;
      maxDepth = Math.max(maxDepth, 1 + child.maxDepth);
    }
    return { nodeCount, utf8Bytes: 0, maxDepth };
  }
  if (typeof value === "object" && value !== null) {
    let nodeCount = 1;
    let maxDepth = 1;
    for (const key of Object.keys(value)) {
      const child = countNodes(value[key]);
      nodeCount += child.nodeCount;
      maxDepth = Math.max(maxDepth, 1 + child.maxDepth);
    }
    return { nodeCount, utf8Bytes: 0, maxDepth };
  }
  return { nodeCount: 1, utf8Bytes: 0, maxDepth: 0 };
}

/** Lexicographic comparison of two complexity triples. */
export function compareComplexity(a: Complexity, b: Complexity): number {
  if (a.nodeCount !== b.nodeCount) {
    return a.nodeCount < b.nodeCount ? -1 : 1;
  }
  if (a.utf8Bytes !== b.utf8Bytes) {
    return a.utf8Bytes < b.utf8Bytes ? -1 : 1;
  }
  if (a.maxDepth !== b.maxDepth) {
    return a.maxDepth < b.maxDepth ? -1 : 1;
  }
  return 0;
}

/**
 * Scalar-simplicity rank: the sum over every scalar leaf of a
 * well-founded "how far from canonical" score. Numbers score |v| plus 1
 * when non-integral (so 2 -> 1, 0.5 -> 0 and 1.5 -> 1 all lower it);
 * strings score their length; `true` scores 1 and `false` 0; null
 * scores 0. Every supported scalar operator strictly lowers this rank
 * (or lowers the complexity triple), so an accepted chain can never
 * cycle back to a value it already held.
 */
export function scalarRank(value: JsonValue): number {
  if (typeof value === "number") {
    return Math.abs(value) + (Number.isInteger(value) ? 0 : 1);
  }
  if (typeof value === "string") {
    return value.length;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (Array.isArray(value)) {
    return value.reduce<number>(
      (sum, element) => sum + scalarRank(element),
      0,
    );
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).reduce<number>(
      (sum, element) => sum + scalarRank(element),
      0,
    );
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Cloning and path surgery
// ---------------------------------------------------------------------------

/** Deep-clone a JSON value (no functions / undefined / cycles in JSON). */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function canonical(value: JsonValue): string {
  return JSON.stringify(value) ?? "null";
}

/** A JSON path as a list of object keys / array indices. */
type Path = Array<string | number>;

function getAt(root: JsonValue, path: Path): JsonValue {
  let current: JsonValue = root;
  for (const token of path) {
    if (Array.isArray(current) && typeof token === "number") {
      current = current[token];
    } else if (
      typeof current === "object" &&
      current !== null &&
      typeof token === "string"
    ) {
      current = (current as { [key: string]: JsonValue })[token];
    } else {
      throw new Error(`shrinker: path does not resolve: ${path.join("/")}`);
    }
  }
  return current;
}

/** Set the node at `path` to `replacement` in a fresh clone of `root`. */
function setAt(root: JsonValue, path: Path, replacement: JsonValue): JsonValue {
  const copy = cloneJson(root);
  if (path.length === 0) {
    return replacement;
  }
  let current: JsonValue = copy;
  for (let i = 0; i < path.length - 1; i += 1) {
    const token = path[i];
    current =
      Array.isArray(current) && typeof token === "number"
        ? current[token]
        : (current as { [key: string]: JsonValue })[token as string];
  }
  const last = path[path.length - 1];
  if (Array.isArray(current) && typeof last === "number") {
    current[last] = replacement;
  } else {
    (current as { [key: string]: JsonValue })[last as string] = replacement;
  }
  return copy;
}

/** Collect every path in the value, pre-order (parent before children). */
function collectPaths(value: JsonValue, base: Path, out: Path[]): void {
  out.push([...base]);
  if (Array.isArray(value)) {
    value.forEach((element, index) => {
      collectPaths(element, [...base, index], out);
    });
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value)) {
      collectPaths(value[key], [...base, key], out);
    }
  }
}

// ---------------------------------------------------------------------------
// Candidate generation (book §6.5 operator set, fixed order)
// ---------------------------------------------------------------------------

/** Scalar simplifications for one scalar node, in fixed try order. */
function scalarCandidates(node: JsonValue): JsonValue[] {
  if (typeof node === "number") {
    const out: JsonValue[] = [];
    for (const candidate of [
      0,
      1,
      -1,
      Math.trunc(node),
      Math.floor(node),
      Math.ceil(node),
    ]) {
      if (
        Number.isFinite(candidate) &&
        candidate !== node &&
        !out.includes(candidate)
      ) {
        out.push(candidate);
      }
    }
    return out;
  }
  if (typeof node === "string") {
    const out: JsonValue[] = [];
    for (const candidate of [
      "",
      node.slice(0, 1),
      node.slice(0, Math.max(0, node.length - 1)),
      node.slice(0, Math.floor(node.length / 2)),
    ]) {
      if (candidate !== node && !out.includes(candidate)) {
        out.push(candidate);
      }
    }
    return out;
  }
  if (node === true) {
    return [false];
  }
  return [];
}

/**
 * Generate every candidate reachable from `value` by one supported
 * operator, in fixed deterministic order: deletions first (pre-order
 * paths, object field deletions, then array whole / single-element /
 * slice deletions), then scalar simplifications (pre-order paths).
 * Duplicates (same canonical JSON) are removed; `value` itself is
 * never listed.
 */
export function shrinkCandidates(value: JsonValue): JsonValue[] {
  const paths: Path[] = [];
  collectPaths(value, [], paths);
  const seen = new Set<string>([canonical(value)]);
  const out: JsonValue[] = [];
  const push = (candidate: JsonValue): void => {
    const key = canonical(candidate);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(candidate);
    }
  };

  // Phase A — deletions, pre-order.
  for (const path of paths) {
    const node = getAt(value, path);
    if (typeof node === "object" && node !== null && !Array.isArray(node)) {
      for (const key of Object.keys(node)) {
        const copy = cloneJson(value);
        const target = getAt(copy, path) as { [key: string]: JsonValue };
        delete target[key];
        push(copy);
      }
    } else if (Array.isArray(node)) {
      if (node.length === 0) {
        continue;
      }
      // Delete all elements.
      push(setAt(value, path, []));
      // Delete one element at a time.
      for (let index = 0; index < node.length; index += 1) {
        const copy = cloneJson(node);
        copy.splice(index, 1);
        push(setAt(value, path, copy));
      }
      // Delete contiguous slices of length >= 2 (longest first).
      for (let length = node.length - 1; length >= 2; length -= 1) {
        for (let start = 0; start + length <= node.length; start += 1) {
          const copy = cloneJson(node);
          copy.splice(start, length);
          push(setAt(value, path, copy));
        }
      }
    }
  }

  // Phase B — scalar simplifications, pre-order.
  for (const path of paths) {
    const node = getAt(value, path);
    for (const simplified of scalarCandidates(node)) {
      push(setAt(value, path, simplified));
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// minimizeWitness — book §7.3
// ---------------------------------------------------------------------------

/**
 * Shrink a verified difference witness toward a 1-minimal witness in
 * the supported operator set (book §6.5, §7.3).
 *
 * Greedy first-improvement loop: generate the candidates for the
 * current instance in fixed order, re-validate each with both
 * validators, adopt the first candidate that keeps the original
 * direction without increasing complexity (or that strictly lowers
 * the scalar rank at equal node count / depth), then restart from the
 * new current instance. A full pass with no acceptable candidate means
 * the result is 1-minimal in the supported operators.
 *
 * Honesty rules:
 * - If the starting instance does not reproduce the witness's recorded
 *   direction when re-validated, the witness is returned untouched with
 *   shrinkStatus UNCHANGED and minimality NOT_MINIMIZED: the shrinker
 *   must not shrink a witness it cannot verify.
 * - If the budget (maxEvaluations or maxDurationMs) is hit before a
 *   full confirming pass completes, the best instance so far is
 *   returned with shrinkStatus BUDGET_REACHED and minimality
 *   NOT_MINIMIZED — never MINIMIZED.
 * - shrinkEvaluations counts candidate re-validations only (one per
 *   candidate tried, i.e. one paired left+right validation). The
 *   initial direction check is not a shrink evaluation.
 */
export function minimizeWitness(
  pair: CompiledPair,
  witness: Witness,
  options: ShrinkOptions = {},
): Witness {
  const maxEvaluations =
    options.maxEvaluations ?? DEFAULT_SHRINK_MAX_EVALUATIONS;
  const maxDurationMs =
    options.maxDurationMs ?? DEFAULT_SHRINK_MAX_DURATION_MS;
  const startedAt = Date.now();

  const originalInstance = cloneJson(witness.originalInstance);
  let current: JsonValue = cloneJson(witness.minimizedInstance);
  let evaluations = 0;
  let budgetReached = false;

  // Direction check on the starting instance (not a shrink evaluation):
  // the witness must reproduce its recorded direction, or we refuse to
  // touch it. A validator throwing here is also a refusal, not a
  // shrink result.
  let startErrors: ValidationError[];
  try {
    const left = pair.validateLeft(current);
    const right = pair.validateRight(current);
    if (
      left.valid !== witness.leftValid ||
      right.valid !== witness.rightValid
    ) {
      return {
        ...witness,
        originalInstance,
        minimizedInstance: current,
        shrinkStatus: "UNCHANGED",
        shrinkEvaluations: 0,
        minimality: "NOT_MINIMIZED",
      };
    }
    startErrors = witness.leftValid ? right.errors : left.errors;
  } catch {
    return {
      ...witness,
      originalInstance,
      minimizedInstance: current,
      shrinkStatus: "UNCHANGED",
      shrinkEvaluations: 0,
      minimality: "NOT_MINIMIZED",
    };
  }

  let failingSideErrors: ValidationError[] = startErrors.map((error) => ({
    ...error,
  }));

  const budgetExhausted = (): boolean =>
    evaluations >= maxEvaluations || Date.now() - startedAt >= maxDurationMs;

  // Greedy passes until a full pass accepts nothing.
  for (;;) {
    const currentComplexity = measureComplexity(current);
    const currentRank = scalarRank(current);
    const candidates = shrinkCandidates(current);
    let acceptedInPass = false;

    for (const candidate of candidates) {
      if (budgetExhausted()) {
        budgetReached = true;
        break;
      }
      let leftValid: boolean;
      let rightValid: boolean;
      let candidateErrors: ValidationError[];
      try {
        const left = pair.validateLeft(candidate);
        const right = pair.validateRight(candidate);
        leftValid = left.valid;
        rightValid = right.valid;
        candidateErrors = leftValid ? right.errors : left.errors;
      } catch {
        // A validator failure on a candidate is not a direction
        // preservation: the candidate is rejected, the evaluation
        // still counts (the validators were invoked for it).
        evaluations += 1;
        continue;
      }
      evaluations += 1;

      // Direction preservation is the only hard gate (book §6.5).
      if (
        leftValid !== witness.leftValid ||
        rightValid !== witness.rightValid
      ) {
        continue;
      }
      // Complexity gate: strictly simpler lexicographically, or equal
      // node count / no deeper with a strictly lower scalar rank.
      const candidateComplexity = measureComplexity(candidate);
      const simpler =
        compareComplexity(candidateComplexity, currentComplexity) < 0;
      const scalarSimpler =
        candidateComplexity.nodeCount === currentComplexity.nodeCount &&
        candidateComplexity.maxDepth <= currentComplexity.maxDepth &&
        scalarRank(candidate) < currentRank;
      if (!simpler && !scalarSimpler) {
        continue;
      }

      current = candidate;
      failingSideErrors = candidateErrors.map((error) => ({ ...error }));
      acceptedInPass = true;
      break; // Restart the pass from the new, smaller instance.
    }

    if (budgetReached) {
      break;
    }
    if (!acceptedInPass) {
      // A full pass over every supported operator accepted nothing:
      // 1-minimal in the supported operator set.
      return {
        ...witness,
        originalInstance,
        minimizedInstance: current,
        shrinkStatus: "MINIMIZED",
        shrinkEvaluations: evaluations,
        minimality: "1_MINIMAL_IN_SUPPORTED_OPERATORS",
        leftValid: witness.leftValid,
        rightValid: witness.rightValid,
        failingSideErrors,
      };
    }
  }

  return {
    ...witness,
    originalInstance,
    minimizedInstance: current,
    shrinkStatus: "BUDGET_REACHED",
    shrinkEvaluations: evaluations,
    minimality: "NOT_MINIMIZED",
    leftValid: witness.leftValid,
    rightValid: witness.rightValid,
    failingSideErrors,
  };
}
