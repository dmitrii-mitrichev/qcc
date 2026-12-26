// Widths are kept within bounds so a stale or hand-edited value cannot hide the thread or squeeze
// a side to nothing.

export type Bounds = { min: number; max: number; initial: number };

export const SIDEBAR: Bounds = { min: 200, max: 520, initial: 280 };
/** The collapsed sidebar: a rail of icons, its right border included. */
export const RAIL_WIDTH = 46;

/** Diffs want room, so it may grow wide. */
export const SIDE_PANEL_WIDTH: Bounds = { min: 260, max: 1000, initial: 300 };

/**
 * A phone's screen: one column, the thread list or what was opened from it. The desktop
 * window never gets this narrow (its minimum width is larger).
 */
export const NARROW = "(max-width: 720px)";

/** What the thread keeps at least when a side panel beside it grows. */
export const THREAD_MIN = 420;

/** Anything that is not a number is the initial width. */
export function clampWidth(value: unknown, bounds: Bounds): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return bounds.initial;
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, value)));
}

/** `edge` is the side the handle is on: the left edge grows with the pointer moving left. */
export function draggedWidth(start: number, startX: number, x: number, edge: "left" | "right", bounds: Bounds): number {
  const delta = edge === "right" ? x - startX : startX - x;
  return clampWidth(start + delta, bounds);
}
