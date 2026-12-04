/**
 * P039 SchemaWitness — UI presets (SPEC 1.0.0, T009).
 *
 * Synthetic presets only (book §13.1: no real customer schemas, no
 * network). The comparison presets are the frozen synthetic fixture
 * pairs from src/data/synthetic/pairs.ts, so the UI demonstrates the
 * same inputs the regression benchmark covers:
 *
 * - P039-F051: the book §8.1 case (right drops `required: ["role"]`) —
 *   the default preset. Expected direction RIGHT_ONLY, minimal witness
 *   {"id": 7}.
 * - P039-F052: the mirror case (left drops `required: ["id"]`) —
 *   expected direction LEFT_ONLY.
 * - P039-F001: key-reorder preserving pair — no known difference, so
 *   the run reports NO_DIFFERENCE_FOUND with the mandatory limitation
 *   wording (book §9.2 rule 2).
 * - unsupported-format: the same user schema with `format: "email"`
 *   added on the right. `format` is UNSUPPORTED (book §5.2), so the
 *   formal Run button must be disabled with the reason shown
 *   (book §9.2 rule 1).
 *
 * Nothing here claims anything about all instances: the preserving
 * pair is described only as "no known difference in the finite probe
 * corpus".
 */
import type { JsonValue } from "../core/types.js";
import { BASES, getPair } from "../data/synthetic/pairs.js";

export type UiPreset = {
  id: string;
  label: string;
  description: string;
  leftSchema: JsonValue;
  rightSchema: JsonValue;
};

function cloneJson(value: JsonValue): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function presetFromFixture(
  fixtureId: string,
  id: string,
  label: string,
  description: string,
): UiPreset {
  const pair = getPair(fixtureId);
  if (pair === undefined) {
    throw new Error(`Preset fixture ${fixtureId} is missing from the synthetic dataset.`);
  }
  return {
    id,
    label,
    description,
    leftSchema: cloneJson(pair.leftSchema),
    rightSchema: cloneJson(pair.rightSchema),
  };
}

/** The user base schema with `format: "email"` on `role` (right side). */
function unsupportedFormatPreset(): UiPreset {
  const left = cloneJson(BASES.user);
  const right = cloneJson(BASES.user);
  const rightObject = right as { [key: string]: JsonValue };
  const properties = rightObject["properties"] as { [key: string]: JsonValue };
  const role = properties["role"] as { [key: string]: JsonValue };
  role["format"] = "email";
  return {
    id: "unsupported-format",
    label: "Unsupported: `format` on the right",
    description:
      "`format` is outside the frozen supported subset (book §5.2); the run must stay disabled with the reason shown.",
    leftSchema: left,
    rightSchema: right,
  };
}

export const UI_PRESETS: readonly UiPreset[] = [
  presetFromFixture(
    "P039-F051",
    "required-drop-right",
    "Required field dropped (book §8.1)",
    "Original requires id + role; converted drops role. Expected: RIGHT_ONLY, minimal witness {\"id\": 7}.",
  ),
  presetFromFixture(
    "P039-F052",
    "required-drop-left",
    "Required field dropped on the left",
    "Original drops required id; converted requires id + role. Expected: LEFT_ONLY.",
  ),
  presetFromFixture(
    "P039-F001",
    "no-known-difference",
    "Key reorder only (no known difference)",
    "Same accepted set, keys reordered. Expected: NO_DIFFERENCE_FOUND — finite corpus only, not a proof of sameness.",
  ),
  unsupportedFormatPreset(),
] as const;

export const DEFAULT_PRESET_ID = "required-drop-right" as const;

export function getPreset(id: string): UiPreset {
  const preset = UI_PRESETS.find((candidate) => candidate.id === id);
  if (preset === undefined) {
    throw new Error(`Unknown UI preset "${id}".`);
  }
  return preset;
}

/** Pretty-printed JSON for an editor pane. */
export function prettyJson(value: JsonValue): string {
  return JSON.stringify(value, null, 2);
}
