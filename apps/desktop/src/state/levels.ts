// How strong an effort level or a permission mode is, for drawing it at a glance: a count of
// bars and a tone from the app's palette. The count and the label carry the meaning; the tone
// only repeats it.

import type { ModelInfo, PermissionMode, Thread } from "../api/protocol.gen";
import { chosenModel, effortOptions } from "./models";
import { MODE_ORDER, modeChoices } from "./selectors";

export type Tone = "neutral" | "teal" | "blue" | "violet" | "pink" | "green" | "yellow" | "orange" | "red";

export const BARS = 4;

export type Strength = { bars: number; tone: Tone };

/** Cool to vivid: more thinking is not riskier, only stronger. */
const EFFORT_TONES: readonly Tone[] = ["teal", "blue", "violet", "pink"];

/**
 * The rank comes from where the level stands in the model's list, least thinking first, so a
 * provider's own names work too. Null for a level the model does not list.
 */
export function effortStrength(levels: readonly string[], level: string): Strength | null {
  const index = levels.indexOf(level);
  if (index < 0) return null;
  const share = levels.length === 1 ? 1 : index / (levels.length - 1);
  const bars = 1 + Math.round(share * (BARS - 1));
  return { bars, tone: EFFORT_TONES[bars - 1]! };
}

const EFFORT_DETAILS: Readonly<Record<string, string>> = {
  none: "No extended thinking",
  minimal: "Barely thinks; fastest",
  low: "Quick answers, little thinking",
  medium: "Balanced thinking and speed",
  high: "Thinks it through; slower",
  xhigh: "Thinks harder still; slower and costlier",
  max: "Thinks as much as it can; slowest and costliest",
};

export type LevelChoice<V> = {
  value: V | null;
  label: string;
  detail: string;
  /** Null: nothing to rank, drawn neutral and empty. */
  strength: Strength | null;
};

/**
 * The chip's options: the default first, neutral but ranked as the level it resolves to when the
 * model says which. Empty when effort cannot be chosen.
 */
export function effortChoices(
  models: readonly ModelInfo[],
  model: string | null,
  current: string | null,
  /** The level the session said it runs when none is chosen: the default, as it is. */
  running: string | null = null,
): LevelChoice<string>[] {
  const info = chosenModel(models, model);
  const levels = info?.efforts ?? [];
  const fallback = running ?? info?.default_effort ?? null;
  return effortOptions(models, model, current).map((option) => {
    if (option.value === null) {
      const resolved = fallback ? effortStrength(levels, fallback) : null;
      return {
        value: null,
        label: fallback ? `Default effort (${fallback})` : "Default effort",
        detail: fallback ? `The model's own: ${fallback}` : "The model's own level",
        strength: resolved && { bars: resolved.bars, tone: "neutral" },
      };
    }
    const index = levels.indexOf(option.value);
    return {
      value: option.value,
      label: `${option.value} effort`,
      detail:
        EFFORT_DETAILS[option.value] ??
        (index < 0 ? "Not among this model's levels" : `Level ${index + 1} of ${levels.length}`),
      strength: effortStrength(levels, option.value),
    };
  });
}

/** Safe to risky. */
const MODE_TONES: Readonly<Record<PermissionMode, Tone>> = {
  "read-only": "green",
  ask: "blue",
  "accept-edits": "yellow",
  auto: "orange",
  full: "red",
};

const MODE_DETAILS: Readonly<Record<PermissionMode, string>> = {
  "read-only": "Only reads and looks; changes are refused",
  ask: "Every action that needs approval asks you",
  "accept-edits": "File edits go through; anything else asks",
  auto: "The agent's own reviewer decides; you are not asked",
  full: "Nothing is asked, no sandbox",
};

/** `bars` is the plain rank, safest 1; modes are drawn with an icon each rather than bars. */
export function modeStrength(mode: PermissionMode): Strength {
  return { bars: MODE_ORDER.indexOf(mode) + 1, tone: MODE_TONES[mode] };
}

/** `modeChoices` with what each mode means; the default stays neutral, as its effect is unknown. */
export function modeLevelChoices(
  modes: readonly PermissionMode[],
  parent: Thread | undefined,
): LevelChoice<PermissionMode>[] {
  return modeChoices(modes, parent).map((choice) =>
    choice.value === null
      ? { value: null, label: "Default permissions", detail: "The agent's own configuration decides", strength: null }
      : { ...choice, value: choice.value, detail: MODE_DETAILS[choice.value], strength: modeStrength(choice.value) },
  );
}
