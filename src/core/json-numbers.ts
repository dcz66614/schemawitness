/**
 * P039 SchemaWitness — lexical number-precision scanner (FIX-R1-03).
 *
 * Authority: PROJECT_BOOK.md §5.3 ("All numbers must lie in the
 * implementation's finite precision domain; over-limit input returns
 * UNSUPPORTED") and §10/§12 risk row "large-integer / high-precision
 * decimal behaviour differs" — the fix for R1 P1-R1-03.
 *
 * Why lexical: JSON.parse discards the literal. Two distinct source
 * literals can parse to the same double — JSON.parse(
 * '{"const":9007199254740992}') and JSON.parse(
 * '{"const":9007199254740993}') both yield 9007199254740992 — so a
 * post-parse scan can never tell them apart, and the pair was reported
 * NO_DIFFERENCE_FOUND. The literal must therefore be checked in the
 * raw text, before JSON.parse runs, at every text-parse entry point
 * (CLI readSchemaFile, UI parseJson). This module is the ONE shared
 * implementation of that check; entry points must not re-implement it.
 *
 * Precision domain (the definition; the gates below enforce it, in
 * this order — the consistency check first, the safe-integer range
 * second — for every finite non-zero literal):
 *   1. Every finite non-zero literal must first survive the
 *      shortest-double round trip: let d = Number(literal) and s =
 *      String(d) (the shortest decimal that parses back to d). The
 *      literal is in the domain iff the decimal value it spells and
 *      the decimal value s spells are the same decimal (compared
 *      canonically, ignoring trailing zeros and exponent spelling).
 *      This check applies to ALL finite non-zero literals, including
 *      integer-valued ones: 1.00000000000000001 parses to 1 and
 *      9007199254740990.9 parses to 9007199254740991, so a
 *      lossy decimal that rounds to a safe integer would scan clean
 *      if the integer check were allowed to return early. So 0.1
 *      passes (String(0.1) is "0.1"), 0.10 passes (same decimal
 *      value), 1.0 and 1e0 pass (both spell the same decimal as
 *      "1"), 1.0000000000000002 passes, but 0.1234567890123456789
 *      is flagged (it parses to a double whose shortest spelling
 *      is 0.12345678901234568 — the trailing digits were silently
 *      dropped). This rule deliberately does NOT demand that the
 *      decimal equals the double's exact binary value: no finite
 *      decimal other than a dyadic one could meet that, and
 *      ordinary literals such as 0.1 would be rejected. The domain
 *      is "the literal survives a parse/serialize round trip with
 *      its decimal value intact", not "the decimal is exactly a
 *      double". A plain integer literal is checked exactly with
 *      BigInt before this rule (see rule 2); that path gives the
 *      better reason message, and a plain integer literal always
 *      round-trips identically when it is in the safe range.
 *   2. Integer-valued numbers must be safe integers: |value| <=
 *      2^53 - 1 (9007199254740991), checked AFTER the consistency
 *      check of rule 1. A plain integer literal is checked exactly
 *      with BigInt, so 9007199254740993 is caught even though it
 *      parses to the representable 9007199254740992. An
 *      integer-valued literal in exponent form (e.g. 9.007199254740992e15,
 *      which is 2^53) is checked against the parsed double with
 *      Number.isSafeInteger. Consequence: very large integer-valued
 *      doubles such as 1e308 are also outside the domain — their
 *      neighbouring integers are not distinguishable as doubles, so a
 *      const of 1e308 and a const of 1e308 + 1 would merge exactly
 *      like the GPT counterexample. That is a deliberate fail-closed
 *      narrowing, not a silent one.
 *   3. A literal that parses to a non-finite double (e.g. 1e999 ->
 *      Infinity) is outside the domain, as is a nonzero decimal that
 *      underflows to 0 (e.g. 1e-325): the parsed value no longer
 *      carries the literal's value at all.
 *
 * What this scanner does NOT do: it cannot judge a number that
 * reaches the core as an already-parsed double (programmatic input,
 * worker messages). That case is covered by the post-parse backstop
 * in schema-walker.ts (findNonFiniteNumbers for non-finite values,
 * findUnsafeIntegers for integer-valued doubles outside the safe
 * range); a lossy non-integer decimal is undetectable once parsed,
 * which is exactly why the lexical gate at the text entries is the
 * primary gate and must run before JSON.parse.
 *
 * Determinism: pure functions of the input text; no locale, no
 * randomness, no I/O. Malformed JSON is not this scanner's problem:
 * callers run it only after JSON.parse has succeeded (or treat a
 * parse failure as the error); on malformed text it returns whatever
 * it found before the malformed point and never throws.
 */

/** One number literal outside the precision domain, with its JSON Pointer. */
export type UnsafeNumberLiteral = {
  /** JSON Pointer to the literal ("" for a root-level number). */
  pointer: string;
  /** The literal exactly as spelled in the source text. */
  literal: string;
  /** Why the literal is outside the domain (mentions the literal). */
  reason: string;
};

/** Largest safe integer: 2^53 - 1. */
export const MAX_SAFE_INTEGER = 9007199254740991n;

/** JSON number grammar (RFC 8259 §6), anchored at the scan position. */
const NUMBER_PATTERN = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** A decimal as (significant digits, power of ten): value = 0.digits * 10^exp10... precisely digits * 10^exp10. */
type CanonicalDecimal = {
  /** Significant digits, no leading/trailing zeros ("0" for zero). */
  digits: string;
  /** Power of ten applied to the digit string as an integer. */
  exp10: number;
};

/**
 * Reduce a decimal spelling (plain or exponent form, as written or as
 * produced by String(double)) to canonical form: leading zeros and
 * trailing zeros stripped, the exponent adjusted to match. Two
 * spellings name the same decimal value iff their canonical forms
 * are equal. Zero collapses to { digits: "0", exp10: 0 }.
 */
function canonicalDecimal(spelling: string): CanonicalDecimal {
  const match = /^(-?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(spelling);
  if (match === null) {
    return { digits: "0", exp10: 0 };
  }
  const intPart = match[2] ?? "";
  const fracPart = match[3] ?? "";
  const expPart = match[4] === undefined ? 0 : Number.parseInt(match[4], 10);
  const rawDigits = `${intPart}${fracPart}`.replace(/^0+/, "");
  const exp10 = expPart - fracPart.length;
  const stripped = rawDigits.replace(/0+$/, "");
  if (stripped === "") {
    return { digits: "0", exp10: 0 };
  }
  return { digits: stripped, exp10: exp10 + (rawDigits.length - stripped.length) };
}

/** True when two decimal spellings name the same decimal value. */
function sameDecimalValue(a: string, b: string): boolean {
  const ca = canonicalDecimal(a);
  const cb = canonicalDecimal(b);
  return ca.digits === cb.digits && ca.exp10 === cb.exp10;
}

/** True when the literal spells the decimal value zero (any spelling). */
function isZeroLiteral(literal: string): boolean {
  return canonicalDecimal(literal).digits === "0";
}

/**
 * Check one number literal against the precision domain. Returns the
 * reason it is outside the domain, or null when it is inside.
 * Pure function of the literal spelling; see the module header for
 * the domain definition.
 */
export function numberLiteralIssue(literal: string): string | null {
  const value = Number(literal);
  if (!Number.isFinite(value)) {
    return (
      `Number literal "${literal}" parses to ${String(value)} (not finite); ` +
      `all numbers must lie in the implementation's finite precision domain (book §5.3).`
    );
  }
  if (value === 0) {
    if (!isZeroLiteral(literal)) {
      return (
        `Number literal "${literal}" underflows to 0; ` +
        `all numbers must lie in the implementation's finite precision domain (book §5.3).`
      );
    }
    return null;
  }
  // FIX-R2-01: the consistency check (rule 1) runs FIRST for every
  // finite non-zero literal, including integer-valued ones. The old
  // code returned early for safe integers here, so a lossy decimal
  // that rounds to a safe integer (1.00000000000000001 -> 1,
  // 9007199254740990.9 -> 9007199254740991) scanned clean. Only a
  // plain integer literal may return before the consistency check:
  // it is checked exactly with BigInt below, and a plain integer in
  // the safe range always round-trips identically.
  if (/^-?\d+$/.test(literal)) {
    // Exact check: BigInt sees the literal JSON.parse cannot.
    const exact = BigInt(literal);
    if (exact > MAX_SAFE_INTEGER || exact < -MAX_SAFE_INTEGER) {
      return (
        `Number literal "${literal}" is an integer outside the safe-integer domain ` +
        `(|value| > 2^53-1 = 9007199254740991); ` +
        `all numbers must lie in the implementation's finite precision domain (book §5.3).`
      );
    }
    return null;
  }
  if (!sameDecimalValue(literal, String(value))) {
    return (
      `Number literal "${literal}" is not exactly representable as an IEEE-754 double: ` +
      `parsing it and re-serializing gives "${String(value)}", a different decimal value; ` +
      `all numbers must lie in the implementation's finite precision domain (book §5.3).`
    );
  }
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    return (
      `Number literal "${literal}" is an integer outside the safe-integer domain ` +
      `(|value| > 2^53-1 = 9007199254740991); ` +
      `all numbers must lie in the implementation's finite precision domain (book §5.3).`
    );
  }
  return null;
}

/** Escape one JSON Pointer segment (RFC 6901: ~ -> ~0, / -> ~1). */
function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

type ObjectFrame = {
  kind: "object";
  /** "key" | "colon" | "value" | "after"; segment is the current key. */
  state: "key" | "colon" | "value" | "after";
  segment: string | null;
};

type ArrayFrame = {
  kind: "array";
  /** "value" | "after"; segment is the current element index. */
  state: "value" | "after";
  segment: string;
};

type Frame = ObjectFrame | ArrayFrame;

/** Skip a JSON string starting at `start` (text[start] === '"'). Returns the index just past the closing quote, or text.length when unterminated. */
function skipString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === '"') {
      return i + 1;
    }
    i += 1;
  }
  return text.length;
}

/** Read a JSON string starting at `start` and return its decoded value plus the index just past the closing quote. */
function readString(text: string, start: number): { value: string; next: number } {
  const end = skipString(text, start);
  try {
    return { value: JSON.parse(text.slice(start, end)) as string, next: end };
  } catch {
    return { value: "", next: end };
  }
}

/**
 * Scan raw JSON text for number literals outside the precision domain.
 * String contents are never scanned (a number inside a string is data,
 * not a number). Each hit carries the JSON Pointer of the literal and
 * the literal as spelled, so callers can report UNSUPPORTED with the
 * offending literal. Returns [] when every literal is in the domain.
 * Never throws on malformed input; see the module header.
 */
export function scanJsonNumberLiterals(text: string): UnsafeNumberLiteral[] {
  const found: UnsafeNumberLiteral[] = [];
  const frames: Frame[] = [];

  const pointerOf = (): string =>
    frames
      .map((frame) => `/${escapePointerSegment(frame.segment ?? "")}`)
      .join("");

  /** A value just completed at the current depth: advance the parent frame. */
  const valueCompleted = (): void => {
    const parent = frames[frames.length - 1];
    if (parent === undefined) {
      return;
    }
    if (parent.kind === "object" && parent.state === "value") {
      parent.state = "after";
    } else if (parent.kind === "array" && parent.state === "value") {
      parent.state = "after";
    }
  };

  let i = 0;
  // The loop parses exactly one root value; trailing characters after
  // it are ignored here because JSON.parse (the caller's gate) rejects
  // trailing garbage. A malformed document ends the scan early with
  // whatever was found — the caller's parse failure is the error.
  let rootDone = false;
  while (i < text.length && !rootDone) {
    const c = text[i] as string;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i += 1;
      continue;
    }
    const top = frames[frames.length - 1];
    if (top !== undefined && top.kind === "object" && top.state === "key") {
      if (c === "}") {
        frames.pop();
        valueCompleted();
        if (frames.length === 0) {
          rootDone = true;
        }
        i += 1;
        continue;
      }
      if (c !== '"') {
        return found;
      }
      const { value, next } = readString(text, i);
      top.segment = value;
      top.state = "colon";
      i = next;
      continue;
    }
    if (top !== undefined && top.kind === "object" && top.state === "colon") {
      if (c !== ":") {
        return found;
      }
      top.state = "value";
      i += 1;
      continue;
    }
    if (top !== undefined && top.state === "after") {
      if (c === ",") {
        if (top.kind === "object") {
          top.state = "key";
          top.segment = null;
        } else {
          top.state = "value";
          top.segment = String(Number(top.segment) + 1);
        }
        i += 1;
        continue;
      }
      if ((top.kind === "object" && c === "}") || (top.kind === "array" && c === "]")) {
        frames.pop();
        valueCompleted();
        if (frames.length === 0) {
          rootDone = true;
        }
        i += 1;
        continue;
      }
      return found;
    }
    // Here: expecting a value (root, an object "value" state, or an
    // array "value" state — including an empty array's closing bracket).
    if (c === '"') {
      i = skipString(text, i);
      valueCompleted();
      if (frames.length === 0) {
        rootDone = true;
      }
      continue;
    }
    if (c === "{") {
      frames.push({ kind: "object", state: "key", segment: null });
      i += 1;
      continue;
    }
    if (c === "[") {
      frames.push({ kind: "array", state: "value", segment: "0" });
      i += 1;
      continue;
    }
    if (c === "]" && top !== undefined && top.kind === "array" && top.state === "value") {
      frames.pop();
      valueCompleted();
      if (frames.length === 0) {
        rootDone = true;
      }
      i += 1;
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      NUMBER_PATTERN.lastIndex = i;
      const match = NUMBER_PATTERN.exec(text);
      if (match === null) {
        return found;
      }
      const literal = match[0];
      const issue = numberLiteralIssue(literal);
      if (issue !== null) {
        found.push({ pointer: pointerOf(), literal, reason: issue });
      }
      i += literal.length;
      valueCompleted();
      if (frames.length === 0) {
        rootDone = true;
      }
      continue;
    }
    if (c === "t" || c === "f" || c === "n") {
      // true / false / null: skip the word.
      const word = c === "t" ? "true" : c === "f" ? "false" : "null";
      if (!text.startsWith(word, i)) {
        return found;
      }
      i += word.length;
      valueCompleted();
      if (frames.length === 0) {
        rootDone = true;
      }
      continue;
    }
    return found;
  }
  return found;
}
