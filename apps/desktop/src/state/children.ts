// Kept apart from the views so other counts (the composer's tally in `lineage.ts`) sort
// threads into the same states the Agents tab does.

import { useSyncExternalStore } from "react";

import type { Thread } from "../api/protocol.gen";
import { readJson, saveJson } from "../util/storage";

/**
 * Finer than `attentionOf`: an idle thread whose last turn completed is done, one
 * that never ran or was stopped is only idle. Archiving is a separate filter.
 */
export type ChildState = "waiting" | "working" | "failed" | "done" | "idle";

/** Also the order a status sort uses. */
export const CHILD_STATES: readonly ChildState[] = ["waiting", "failed", "working", "idle", "done"];

export const childStateLabel: Record<ChildState, string> = {
  waiting: "Waiting",
  working: "Working",
  idle: "Idle",
  done: "Done",
  failed: "Failed",
};

export function childState(thread: Thread): ChildState {
  if ((thread.pending_interactions ?? []).length > 0) return "waiting";
  if (thread.status === "active") return "working";
  if (thread.status === "failed" || thread.last_turn_status === "failed") return "failed";
  if (thread.last_turn_status === "completed") return "done";
  return "idle";
}

/** A guard against a cycle of parents, not a limit anyone reaches. */
const MAX_DEPTH = 32;

function childIndex(threads: readonly Thread[]): Map<string, Thread[]> {
  const byParent = new Map<string, Thread[]>();
  for (const thread of threads) {
    if (!thread.parent || thread.hidden) continue;
    const siblings = byParent.get(thread.parent) ?? [];
    siblings.push(thread);
    byParent.set(thread.parent, siblings);
  }
  for (const siblings of byParent.values()) siblings.sort((a, b) => a.created_at - b.created_at);
  return byParent;
}

function emptyStates(): Record<ChildState, number> {
  return { waiting: 0, working: 0, failed: 0, done: 0, idle: 0 };
}

export type ChildSort = "started" | "recent" | "status";

export const childSortLabel: Record<ChildSort, string> = {
  started: "Order started",
  recent: "Recently active",
  status: "Status",
};

export type ChildDepth = "direct" | "all";

/** Empty `states` or `providers` means any. */
export type ChildFilter = {
  states: readonly ChildState[];
  providers: readonly string[];
  query: string;
  archived: boolean;
  depth: ChildDepth;
  sort: ChildSort;
};

export const DEFAULT_CHILD_FILTER: ChildFilter = {
  states: [],
  providers: [],
  query: "",
  archived: false,
  depth: "all",
  sort: "started",
};

export function isNarrowed(filter: ChildFilter): boolean {
  return filter.states.length > 0 || filter.providers.length > 0 || filter.query.trim() !== "";
}

export function clearNarrowing(filter: ChildFilter): ChildFilter {
  return { ...filter, states: [], providers: [], query: "" };
}

export type ChildRow = {
  thread: Thread;
  depth: number;
  /** False for a thread kept only as the path to a match below it; the view dims it. */
  match: boolean;
  children: number;
};

export type ChildList = {
  rows: ChildRow[];
  /** Archived included. */
  total: number;
  archived: number;
  /** Excludes rows kept only for their path. */
  shown: number;
  /** Only then is the depth a choice. */
  nested: boolean;
  /** Counts for the filter's options: archive and depth applied, the other filters not. */
  states: Record<ChildState, number>;
  providers: Map<string, number>;
};

const URGENCY = Object.fromEntries(CHILD_STATES.map((state, index) => [state, index])) as Record<ChildState, number>;

/** `urgency` ranks a thread by its whole branch. */
function comparer(sort: ChildSort, urgency: (thread: Thread) => number): (a: Thread, b: Thread) => number {
  switch (sort) {
    case "started":
      return (a, b) => a.created_at - b.created_at;
    case "recent":
      return (a, b) => b.updated_at - a.updated_at;
    case "status":
      return (a, b) => urgency(a) - urgency(b) || Number(!!a.archived) - Number(!!b.archived) || b.updated_at - a.updated_at;
  }
}

/** A thread that does not match is kept when something under it does, so a match never loses its place. */
export function childList(threads: readonly Thread[], id: string, filter: ChildFilter): ChildList {
  const byParent = childIndex(threads);
  const reach = filter.depth === "direct" ? 1 : MAX_DEPTH;
  const query = filter.query.trim().toLocaleLowerCase();
  const states = new Set(filter.states);
  // By status, a branch ranks by the most pressing thread in it, so a grandchild
  // waiting for an answer brings its parent up rather than waiting below it.
  const branchUrgency = new Map<string, number>();
  const urgency = (thread: Thread, depth = 0): number => {
    let rank = branchUrgency.get(thread.id);
    if (rank === undefined) {
      rank = thread.archived && !filter.archived ? CHILD_STATES.length : URGENCY[childState(thread)];
      if (depth + 1 < reach) {
        for (const child of byParent.get(thread.id) ?? []) rank = Math.min(rank, urgency(child, depth + 1));
      }
      branchUrgency.set(thread.id, rank);
    }
    return rank;
  };
  const providers = new Set(filter.providers);

  const list: ChildList = {
    rows: [],
    total: 0,
    archived: 0,
    shown: 0,
    nested: false,
    states: emptyStates(),
    providers: new Map(),
  };
  const matches = (thread: Thread): boolean => {
    if (thread.archived && !filter.archived) return false;
    if (states.size > 0 && !states.has(childState(thread))) return false;
    if (providers.size > 0 && !providers.has(thread.provider)) return false;
    return !query || (thread.title ?? "").toLocaleLowerCase().includes(query);
  };

  const visit = (parent: string, depth: number): ChildRow[] => {
    if (depth >= reach) return [];
    const compare = comparer(filter.sort, (thread) => urgency(thread, depth));
    const siblings = [...(byParent.get(parent) ?? [])].sort((a, b) => compare(a, b) || a.created_at - b.created_at);
    const rows: ChildRow[] = [];
    for (const thread of siblings) {
      const own = byParent.get(thread.id)?.length ?? 0;
      list.total++;
      if (own > 0) list.nested = true;
      if (thread.archived) list.archived++;
      if (!thread.archived || filter.archived) {
        list.states[childState(thread)]++;
        list.providers.set(thread.provider, (list.providers.get(thread.provider) ?? 0) + 1);
      }
      const match = matches(thread);
      const below = visit(thread.id, depth + 1);
      if (match) list.shown++;
      if (match || below.length > 0) rows.push({ thread, depth, match, children: own }, ...below);
    }
    return rows;
  };
  list.rows = visit(id, 0);
  return list;
}

// How the list is viewed (archive, depth, order) persists across threads and restarts.
// What narrows it (states, providers, search) is kept per parent only while the window
// lives, so a narrowing forgotten last week never hides agents from a new thread.

const VIEW_KEY = "qcc.agents-view";

type ViewPrefs = Pick<ChildFilter, "archived" | "depth" | "sort">;

export function parseViewPrefs(saved: unknown): ViewPrefs {
  const { archived, depth, sort } = DEFAULT_CHILD_FILTER;
  const prefs: ViewPrefs = { archived, depth, sort };
  if (!saved || typeof saved !== "object") return prefs;
  const value = saved as Record<string, unknown>;
  if (typeof value.archived === "boolean") prefs.archived = value.archived;
  if (value.depth === "direct" || value.depth === "all") prefs.depth = value.depth;
  if (value.sort === "started" || value.sort === "recent" || value.sort === "status") prefs.sort = value.sort;
  return prefs;
}

type Narrowing = Pick<ChildFilter, "states" | "providers" | "query">;

export class ChildFilters {
  private prefs: ViewPrefs;
  private narrowing = new Map<string, Narrowing>();
  private cache = new Map<string, ChildFilter>();
  private listeners = new Set<() => void>();

  constructor(private readonly persist: { load(): unknown; save(prefs: ViewPrefs): void }) {
    this.prefs = parseViewPrefs(persist.load());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The same object until something changes, as `useSyncExternalStore` needs. */
  get(parent: string): ChildFilter {
    let filter = this.cache.get(parent);
    if (!filter) {
      const narrowing = this.narrowing.get(parent) ?? { states: [], providers: [], query: "" };
      filter = { ...this.prefs, ...narrowing };
      this.cache.set(parent, filter);
    }
    return filter;
  }

  set(parent: string, change: Partial<ChildFilter>): void {
    const next = { ...this.get(parent), ...change };
    const prefs: ViewPrefs = { archived: next.archived, depth: next.depth, sort: next.sort };
    if (prefs.archived !== this.prefs.archived || prefs.depth !== this.prefs.depth || prefs.sort !== this.prefs.sort) {
      this.prefs = prefs;
      this.persist.save(prefs);
      this.cache.clear();
    }
    this.narrowing.set(parent, { states: next.states, providers: next.providers, query: next.query });
    this.cache.delete(parent);
    for (const listener of this.listeners) listener();
  }
}

export const childFilters = new ChildFilters({
  load: () => readJson(VIEW_KEY),
  save: (prefs) => saveJson(VIEW_KEY, prefs),
});

export function useChildFilter(parent: string): [ChildFilter, (change: Partial<ChildFilter>) => void] {
  const filter = useSyncExternalStore(childFilters.subscribe, () => childFilters.get(parent));
  return [filter, (change) => childFilters.set(parent, change)];
}
