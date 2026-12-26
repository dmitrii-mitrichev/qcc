// Back/forward history keeps a thread's tab with its parameters, so going back from a
// definition returns to the file and line it was left at.

import type { ThreadId } from "../api/protocol.gen";
import type { TabParams } from "./openTabs";

/** `open` reopens the tab should it have been closed since. */
export type TabPlace = { id: string; open?: { kind: string; key: string; params: TabParams } };

/** `tab` and `panel`: what the side panel shows, null its first page, and whether it is in view.
 *  `centre`: the tab over the conversation. Absent, the thread as it is. */
export type Place = {
  thread: ThreadId | null;
  view: string | null;
  tab?: TabPlace | null;
  centre?: string | null;
  panel?: boolean;
};

export type History = { readonly places: readonly Place[]; readonly index: number };

export const LIMIT = 100;

export const startHistory: History = { places: [{ thread: null, view: null }], index: 0 };

export function sameTab(a: Place | undefined, b: Place): boolean {
  if (a === undefined || a.thread !== b.thread) return false;
  if (a.thread === null) return a.view === b.view;
  return (a.tab?.id ?? null) === (b.tab?.id ?? null) && (a.centre ?? null) === (b.centre ?? null);
}

export function samePlace(a: Place | undefined, b: Place): boolean {
  return sameTab(a, b) && a?.panel === b.panel && sameParams(a?.tab?.open?.params, b.tab?.open?.params);
}

function sameParams(a: TabParams | undefined, b: TabParams | undefined): boolean {
  return a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function visit(history: History, place: Place): History {
  if (samePlace(history.places[history.index], place)) return history;
  const places = [...history.places.slice(0, history.index + 1), place].slice(-LIMIT);
  return { places, index: places.length - 1 };
}

/**
 * Called the moment before going elsewhere: on the current place's tab it replaces that
 * place (the file scrolled further down); on another tab it is a place of its own (a tab
 * shown without going there, as when the one shown was closed).
 */
export function settle(history: History, here: Place): History {
  const current = history.places[history.index];
  if (samePlace(current, here)) return history;
  if (!sameTab(current, here)) return visit(history, here);
  const places = [...history.places];
  places[history.index] = here;
  return { ...history, places };
}

/** Like `settle`, but never adds a place, so going back and forward keeps the places ahead. */
export function amend(history: History, here: Place): History {
  return sameTab(history.places[history.index], here) ? settle(history, here) : history;
}

export function step(history: History, by: -1 | 1): { history: History; place: Place } | null {
  const index = history.index + by;
  const place = history.places[index];
  return place ? { history: { ...history, index }, place } : null;
}
