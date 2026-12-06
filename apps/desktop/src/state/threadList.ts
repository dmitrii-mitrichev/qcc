// What the sidebar's thread list shows: a filter by state, a search over every thread (the
// archived too), threads and groups pinned to the top, and what is running or waiting
// across all projects. The choices are this window's, kept in local storage.

import { useSyncExternalStore } from "react";

import type { Thread, ThreadId } from "../api/protocol.gen";
import { baseName } from "../util/format";
import { readJson, saveJson } from "../util/storage";
import type { History } from "./history";
import { attentionOf, folderOf, threadProject, threadTitle, type ThreadGroup } from "./selectors";

export type ThreadFilter = "all" | "running" | "attention";

export const THREAD_FILTERS: readonly ThreadFilter[] = ["all", "running", "attention"];

export const threadFilterLabel: Record<ThreadFilter, string> = {
  all: "All",
  running: "Running",
  attention: "Needs attention",
};

/** Needing attention: the agent waits for an answer, or its session or last turn failed. */
export function matchesFilter(thread: Thread, filter: ThreadFilter): boolean {
  if (filter === "all") return true;
  const attention = attentionOf(thread);
  return filter === "running" ? attention === "active" : attention === "waiting" || attention === "failed";
}

export function filterCounts(threads: readonly Thread[]): Record<ThreadFilter, number> {
  const counts = { all: 0, running: 0, attention: 0 };
  for (const thread of threads) {
    if (thread.archived) continue;
    counts.all++;
    if (matchesFilter(thread, "running")) counts.running++;
    if (matchesFilter(thread, "attention")) counts.attention++;
  }
  return counts;
}

/** Words of the query may come in any order; each must be found in the title, the folder or the worktree. */
export function matchesQuery(thread: Thread, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [threadTitle(thread), thread.cwd, folderOf(thread), thread.environment?.base ?? ""]
    .join("\n")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** Most recently updated first; a title match ranks above one found only in a path. */
export function searchThreads(threads: readonly Thread[], query: string, filter: ThreadFilter): Thread[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const inTitle = (thread: Thread) => {
    const title = threadTitle(thread).toLowerCase();
    return words.every((word) => title.includes(word));
  };
  return threads
    .filter((thread) => matchesQuery(thread, query) && matchesFilter(thread, filter))
    .sort((a, b) => Number(inTitle(b)) - Number(inTitle(a)) || b.updated_at - a.updated_at);
}

/** Groups keep their threads that pass; a group left without any is dropped, a project too. */
export function filterGroups(groups: readonly ThreadGroup[], filter: ThreadFilter): ThreadGroup[] {
  if (filter === "all") return [...groups];
  return groups
    .map((group) => ({ ...group, threads: group.threads.filter((thread) => matchesFilter(thread, filter)) }))
    .filter((group) => group.threads.length > 0);
}

export type Pins = { threads: ReadonlySet<ThreadId>; groups: ReadonlySet<string> };

/** Pinned groups first, each side in the order it came. */
export function pinnedFirst(groups: readonly ThreadGroup[], pinned: ReadonlySet<string>): ThreadGroup[] {
  return [...groups.filter((group) => pinned.has(group.key)), ...groups.filter((group) => !pinned.has(group.key))];
}

/** Forgets pins of what no longer exists, so they do not pile up. */
export function togglePin(pins: ReadonlySet<string>, key: string, existing: ReadonlySet<string> | null): Set<string> {
  const next = new Set(pins);
  if (!next.delete(key)) next.add(key);
  if (existing) for (const each of next) if (!existing.has(each)) next.delete(each);
  return next;
}

/** What a group's heading already says about where its threads work. */
export type GroupPlace = { name: string; folders: readonly string[] };

export function groupPlace(group: ThreadGroup): GroupPlace {
  return group.kind === "project"
    ? { name: group.project.name, folders: group.project.folders }
    : { name: baseName(group.folder), folders: [group.folder] };
}

/**
 * A row's project or folder is left out when it only repeats its group's heading: in
 * "home-repo" every thread of home-repo would say so, and so would every thread of a
 * project made of that one folder. Null: the row is listed outside any group.
 */
export function showsProjectLabel(thread: Thread, place: GroupPlace | null): boolean {
  if (place === null) return true;
  const project = threadProject(thread);
  return project.name !== place.name && !(place.folders.length === 1 && place.folders[0] === project.path);
}

export type Activity = { running: Thread[]; waiting: Thread[] };

/** Waiting first: an agent stopped for the user. A plugin's hidden threads and archived ones are left out. */
export function activityOf(threads: readonly Thread[]): Activity {
  const running: Thread[] = [];
  const waiting: Thread[] = [];
  for (const thread of threads) {
    if (thread.hidden) continue;
    const attention = attentionOf(thread);
    if (attention === "waiting") waiting.push(thread);
    else if (attention === "active") running.push(thread);
  }
  const recent = (a: Thread, b: Thread) => b.updated_at - a.updated_at;
  return { running: running.sort(recent), waiting: waiting.sort(recent) };
}

export function activityText({ running, waiting }: { running: number; waiting: number }): string {
  const parts = [];
  if (running > 0) parts.push(`${running} ${running === 1 ? "agent" : "agents"} running`);
  if (waiting > 0) parts.push(`${waiting} waiting`);
  return parts.join(" · ");
}

/** The thread last open: the one still selected, or the latest one the history went through. */
export function lastThread(history: History, selected: ThreadId | null): ThreadId | null {
  if (selected) return selected;
  for (let index = history.index; index >= 0; index--) {
    const thread = history.places[index]?.thread;
    if (thread) return thread;
  }
  return null;
}

const PINNED_THREADS = "qcc.pinned-threads";
const PINNED_GROUPS = "qcc.pinned-groups";
const FILTER = "qcc.thread-filter";

export type ListPrefs = {
  pins: Pins;
  filter: ThreadFilter;
  /** Null while the search is closed; not remembered. */
  query: string | null;
  /** Bumped to move the focus into the search field. */
  focusSearch: number;
};

function readSet(key: string): Set<string> {
  const saved = readJson(key);
  return new Set(Array.isArray(saved) ? saved.filter((each): each is string => typeof each === "string") : []);
}

export function parseFilter(saved: unknown): ThreadFilter {
  return THREAD_FILTERS.includes(saved as ThreadFilter) ? (saved as ThreadFilter) : "all";
}

let prefs: ListPrefs = {
  pins: { threads: readSet(PINNED_THREADS), groups: readSet(PINNED_GROUPS) },
  filter: parseFilter(readJson(FILTER)),
  query: null,
  focusSearch: 0,
};
const listeners = new Set<() => void>();

function update(patch: Partial<ListPrefs>) {
  prefs = { ...prefs, ...patch };
  listeners.forEach((listener) => listener());
}

export const listPrefs = {
  get: () => prefs,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  setFilter(filter: ThreadFilter) {
    saveJson(FILTER, filter);
    update({ filter });
  },
  setQuery(query: string | null) {
    update({ query });
  },
  openSearch() {
    update({ query: prefs.query ?? "", focusSearch: prefs.focusSearch + 1 });
  },
  pinThread(id: ThreadId, existing: ReadonlySet<string> | null) {
    const threads = togglePin(prefs.pins.threads, id, existing);
    saveJson(PINNED_THREADS, [...threads]);
    update({ pins: { ...prefs.pins, threads } });
  },
  pinGroup(key: string, existing: ReadonlySet<string> | null) {
    const groups = togglePin(prefs.pins.groups, key, existing);
    saveJson(PINNED_GROUPS, [...groups]);
    update({ pins: { ...prefs.pins, groups } });
  },
};

export function useListPrefs<T>(select: (prefs: ListPrefs) => T): T {
  return useSyncExternalStore(listPrefs.subscribe, () => select(prefs));
}
