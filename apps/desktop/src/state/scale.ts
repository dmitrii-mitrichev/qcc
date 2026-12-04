/** A window preference that moves through fixed steps, such as the interface scale. */
export interface Scale {
  readonly levels: readonly number[];
  readonly min: number;
  readonly max: number;
  clamp(value: number): number;
  /** A value between steps goes to the nearest step above it. */
  up(value: number): number;
  /** A value between steps goes to the nearest step below it. */
  down(value: number): number;
  /** Storage can be missing or refuse, which means 100%. */
  load(storage: Pick<Storage, "getItem"> | undefined): number;
  save(storage: Pick<Storage, "setItem"> | undefined, value: number): void;
}

export function stepScale(levels: readonly number[], storageKey: string): Scale {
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
    load(storage) {
      try {
        const saved = storage?.getItem(storageKey);
        return saved ? clamp(Number(saved)) : 1;
      } catch {
        return 1;
      }
    },
    save(storage, value) {
      try {
        storage?.setItem(storageKey, String(value));
      } catch {
        // A value that is not remembered still applies to this session.
      }
    },
  };
}

export function formatScale(value: number): string {
  return `${Math.round(value * 100)}%`;
}
