// Where the user has been, for going back and forward as in a browser: the threads
// and screens, and in a thread the tab it showed (a block, or a tab the user opened
// with its parameters: a file at a line), so going back from a definition comes back
// to the file and line it was left at.

import type { ThreadId } from "../api/protocol.gen";
import type { TabParams } from "./openTabs";

/**
 * A tab of a thread's view: a block's by its id, or an open tab's with what opens it
 * again (`kind`, `key`, `params`) should it have been closed since.
 */
export type TabPlace = { id: string; open?: { kind: string; key: string; params: TabParams } };

/**
 * A thread, or one of the app's screens when no thread is open. In a thread, `tab`
 * is the tab it showed (null: its first block); absent, the thread as it is.
 */
export type Place = { thread: ThreadId | null; view: string | null; tab?: TabPlace | null };

export type History = { readonly places: readonly Place[]; readonly index: number };

export const LIMIT = 100;

export const startHistory: History = { places: [{ thread: null, view: null }], index: 0 };

/** The same thread or screen, on the same tab; the tab's parameters aside. */
export function sameTab(a: Place | undefined, b: Place): boolean {
  if (a === undefined || a.thread !== b.thread) return false;
  if (a.thread === null) return a.view === b.view;
  return (a.tab?.id ?? null) === (b.tab?.id ?? null);
}

/** The same place: the same tab with the same parameters (a file at the same line). */
export function samePlace(a: Place | undefined, b: Place): boolean {
  return sameTab(a, b) && sameParams(a?.tab?.open?.params, b.tab?.open?.params);
}

function sameParams(a: TabParams | undefined, b: TabParams | undefined): boolean {
  return a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Going somewhere new drops the places ahead, as a browser does. */
export function visit(history: History, place: Place): History {
  if (samePlace(history.places[history.index], place)) return history;
  const places = [...history.places.slice(0, history.index + 1), place].slice(-LIMIT);
  return { places, index: places.length - 1 };
}

/**
 * The place the user is at now, the moment before going elsewhere: on the tab of the
 * current place it takes that place's room (the file scrolled or clicked further
 * down), anywhere else it is a place of its own (a tab shown without going there,
 * as when the one shown was closed).
 */
export function settle(history: History, here: Place): History {
  const current = history.places[history.index];
  if (samePlace(current, here)) return history;
  if (!sameTab(current, here)) return visit(history, here);
  const places = [...history.places];
  places[history.index] = here;
  return { ...history, places };
}

/**
 * Like `settle`, but only on the current place's own tab: going back and forward
 * keeps the places ahead, so nothing is added.
 */
export function amend(history: History, here: Place): History {
  return sameTab(history.places[history.index], here) ? settle(history, here) : history;
}

/** One step back (`-1`) or forward (`1`); null when there is nowhere to go. */
export function step(history: History, by: -1 | 1): { history: History; place: Place } | null {
  const index = history.index + by;
  const place = history.places[index];
  return place ? { history: { ...history, index }, place } : null;
}
