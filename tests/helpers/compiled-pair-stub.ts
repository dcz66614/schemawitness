/**
 * Test-only stub `CompiledPair` builder (P039-T004).
 *
 * This helper exists ONLY so T004's generator and fixture tests can run
 * without T003's `compilePair` (which is being built in parallel in a
 * sibling worktree and does not exist in this worktree yet). It implements
 * the FROZEN `CompiledPair` interface from `src/core/types.ts` directly,
 * using two isolated Ajv 2020-12 instances with the frozen options
 * (`coerceTypes: false`, `useDefaults: false`, `removeAdditional: false`,
 * no custom formats, no custom keywords).
 *
 * This is NOT T003's implementation and must never be imported by
 * `src/core/*`. The real wiring (`compilePair` -> `generateProbes` ->
 * `runDifferential`) happens at T005 integration. The generator under
 * test never calls the validators — it only reads the schemas — so this
 * stub is used here purely to (a) satisfy the `generateProbes` signature
 * and (b) check, in regression tests, whether a generated probe is
 * accepted differently by the two sides.
 */
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import type {
  CompiledPair,
  JsonValue,
  ValidationResult,
} from "../../src/core/types.js";

type CompileArg = Parameters<Ajv2020["compile"]>[0];

function toValidationResult(
  validate: ValidateFunction,
  instance: JsonValue,
): ValidationResult {
  const valid = validate(instance);
  const errors = (validate.errors ?? []).map((error) => ({
    instancePath: error.instancePath,
    schemaPath: error.schemaPath,
    keyword: error.keyword,
    message: error.message,
  }));
  return { valid, errors };
}

/**
 * Build a stub `CompiledPair` from two schemas. Throws if either schema
 * fails to compile under Ajv 2020-12 (all T004 fixtures are designed to
 * compile; a throw here is a fixture bug, not a product verdict).
 */
export function makeStubPair(
  leftSchema: JsonValue,
  rightSchema: JsonValue,
): CompiledPair {
  const leftAjv = new Ajv2020({
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
    strict: false,
  });
  const rightAjv = new Ajv2020({
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
    strict: false,
  });
  const validateLeftFn = leftAjv.compile(leftSchema as CompileArg);
  const validateRightFn = rightAjv.compile(rightSchema as CompileArg);
  return {
    leftSchema,
    rightSchema,
    dialect: "2020-12",
    validateLeft: (instance: JsonValue) =>
      toValidationResult(validateLeftFn, instance),
    validateRight: (instance: JsonValue) =>
      toValidationResult(validateRightFn, instance),
  };
}

/** Run both stub validators over one instance. */
export function validateBoth(
  pair: CompiledPair,
  instance: JsonValue,
): { leftValid: boolean; rightValid: boolean; differs: boolean } {
  const leftValid = pair.validateLeft(instance).valid;
  const rightValid = pair.validateRight(instance).valid;
  return { leftValid, rightValid, differs: leftValid !== rightValid };
}
