// Widths are kept within bounds so a stale or hand-edited value cannot hide the thread or squeeze
// a side to nothing.

export type Bounds = { min: number; max: number; initial: number };

export const SIDEBAR: Bounds = { min: 200, max: 520, initial: 280 };
/** The collapsed sidebar: a rail of icons, its right border included. */
export const RAIL_WIDTH = 46;

/** Diffs want room, so it may grow wide. Until the user chooses a width it is `panelWidth`. */
export const SIDE_PANEL_WIDTH: Bounds = { min: 260, max: 1000, initial: 440 };

/**
 * A phone's screen: one column, the thread list or what was opened from it. The desktop
 * window never gets this narrow (its minimum width is larger).
 */
export const NARROW = "(max-width: 720px)";

/** What the thread keeps at least when a side panel beside it grows. */
export const THREAD_MIN = 420;

/** With less than this left to it, the side panel covers the thread instead of standing beside it. */
const PANEL_BESIDE_MIN = 320;

/** What is left of the window beside the list of threads; `sidebar` is the width that takes. */
export function threadRoom(window: number, sidebar: number): number {
  return Math.max(0, window - sidebar);
}

export function panelFitsBeside(room: number): boolean {
  return room >= THREAD_MIN + PANEL_BESIDE_MIN;
}

/**
 * `chosen`: the width the user gave it, null while they have not: half of the room, or, where it
 * covers the thread and need not leave it any, the initial one.
 */
export function panelWidth(chosen: number | null, room: number): number {
  return chosen ?? clampWidth(panelFitsBeside(room) ? Math.min(room / 2, room - THREAD_MIN) : SIDE_PANEL_WIDTH.initial, SIDE_PANEL_WIDTH);
}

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
