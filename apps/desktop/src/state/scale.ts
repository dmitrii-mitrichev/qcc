/** A preference that moves through fixed steps, such as the interface scale. */
export interface Scale {
  readonly levels: readonly number[];
  readonly min: number;
  readonly max: number;
  clamp(value: number): number;
  /** A value between steps goes to the nearest step above it. */
  up(value: number): number;
  /** A value between steps goes to the nearest step below it. */
  down(value: number): number;
}

export function stepScale(levels: readonly number[]): Scale {
  const min = levels[0]!;
  const max = levels[levels.length - 1]!;
  const clamp = (value: number) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 1);
  return {
    levels,
    min,
    max,
    clamp,
    up: (value) => levels.find((level) => level > value + 1e-6) ?? max,
    down: (value) => [...levels].reverse().find((level) => level < value - 1e-6) ?? min,
  };
}

export function formatScale(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** Settings keep scales as whole percents; 100% is the default and kept as none. */
export function fromPercent(scale: Scale, percent: number | null | undefined): number {
  return percent ? scale.clamp(percent / 100) : 1;
}

export function toPercent(value: number): number | null {
  const percent = Math.round(value * 100);
  return percent === 100 ? null : percent;
}
