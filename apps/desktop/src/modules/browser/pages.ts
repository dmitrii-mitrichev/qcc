// The pages of the window's threads: which are loaded, where the one shown stands, and what is
// open over it. The rules are in `state/browser.ts`.

import { useSyncExternalStore } from "react";

import { type PageAgent, type PageState, browser, pageOf } from "../../api/browser";
import type { Thread } from "../../api/protocol.gen";
import {
  type Fitted,
  type PageSize,
  type Room,
  type SavedPage,
  type SavedPages,
  NEW_PAGE,
  fitPage,
  keptPages,
  parsePages,
  profileOf,
} from "../../state/browser";
import { store } from "../../state/store";
import { showThreadBlock } from "../../ui/blocks";
import { errorMessage } from "../../util/format";
import { readJson, saveJson } from "../../util/storage";

export const BROWSER_BLOCK = "browser.page";
const SAVED = "qcc.browser-pages";

/**
 * One element with a page in it. `first` is where it starts; later addresses go through `pageOf`.
 * `made`: for an agent, whose address the main process loads itself.
 */
export type LoadedPage = { thread: string; key: string; partition: string; profile: string; first: string; made: boolean };

/** What is open over a page. */
export type Tools = { picking: boolean; finding: boolean; errors: boolean };

const NO_TOOLS: Tools = { picking: false, finding: false, errors: false };

/** Where the browser's block is drawn. */
type Place = { thread: string; room: Room };

/** A picture of the window where a page stands, from the corner of the page's frame. */
export type Still = { url: string; left: number; top: number; width: number; height: number };

/** How a page is drawn while its picture is taken. `full`: at its own size, though shown scaled. */
export type Drawing = { still: Still | null; full: boolean };

type State = {
  saved: SavedPages;
  /** In the order they were loaded: moving an element in the document would load its page anew. */
  loaded: readonly LoadedPage[];
  pages: Readonly<Record<string, PageState>>;
  place: Place | null;
  tools: Readonly<Record<string, Tools>>;
  drawing: Readonly<Record<string, Drawing>>;
  /** Threads whose agents use their pages, or wait for the user to allow a site. */
  agents: Readonly<Record<string, PageAgent>>;
  /** Threads whose pages are drawn though nobody sees them. */
  awake: ReadonlySet<string>;
};

let state: State = { saved: parsePages(readJson(SAVED)), loaded: [], pages: {}, place: null, tools: {}, drawing: {}, agents: {}, awake: new Set() };
/** The threads whose pages were shown, the latest first. */
let recent: readonly string[] = [];
/** The web contents of each thread's page: news of one that was replaced is dropped. */
const contents = new Map<string, number>();
const loading = new Set<string>();
/** Who waits for the page of a thread to have its element. */
const binding = new Map<string, { bound: () => void; failed: (error: unknown) => void }>();
const watchers = new Set<() => void>();
let counter = 0;

function set(patch: Partial<State>): void {
  if (patch.saved && patch.saved !== state.saved) saveJson(SAVED, patch.saved);
  state = { ...state, ...patch };
  for (const watcher of watchers) watcher();
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

/** `select` must give the same value for the same state. */
export function usePages<T>(select: (state: State) => T): T {
  return useSyncExternalStore(watch, () => select(state));
}

export const savedPage = (from: State, thread: string): SavedPage => from.saved[thread] ?? NEW_PAGE;
export const toolsOf = (from: State, thread: string): Tools => from.tools[thread] ?? NO_TOOLS;

function save(thread: string, patch: Partial<SavedPage>): void {
  const current = savedPage(state, thread);
  const next = { ...current, ...patch };
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  set({ saved: { ...state.saved, [thread]: next } });
}

function without<T>(record: Readonly<Record<string, T>>, keys: ReadonlySet<string>): Readonly<Record<string, T>> {
  if (![...keys].some((key) => key in record)) return record;
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.has(key)));
}

/** Lets pages go; their addresses stay. */
function unload(threads: ReadonlySet<string>): void {
  if (!state.loaded.some((page) => threads.has(page.thread))) return;
  for (const thread of threads) contents.delete(thread);
  set({
    loaded: state.loaded.filter((page) => !threads.has(page.thread)),
    pages: without(state.pages, threads),
    tools: without(state.tools, threads),
  });
}

function trim(): void {
  const used = new Set([...state.awake, ...Object.keys(state.agents)]);
  const kept = keptPages(state.loaded.map((page) => page.thread), recent, used);
  unload(new Set(state.loaded.map((page) => page.thread).filter((thread) => !kept.has(thread))));
}

function fail(error: unknown): void {
  store().showError(`The browser: ${errorMessage(error)}`);
}

async function load(threadId: string, url: string, made = false): Promise<void> {
  const { threads } = store().getState();
  const thread = threads[threadId];
  if (!thread || loading.has(threadId)) return;
  loading.add(threadId);
  try {
    const profile = profileOf(thread, threads);
    const partition = await browser.prepare(profile);
    const page: LoadedPage = { thread: threadId, key: `page-${++counter}`, partition, profile, first: url, made };
    contents.delete(threadId);
    set({
      loaded: [...state.loaded.filter((each) => each.thread !== threadId), page],
      pages: without(state.pages, new Set([threadId])),
    });
    trim();
  } catch (error) {
    if (made) throw error;
    fail(error);
  } finally {
    loading.delete(threadId);
  }
}

/** `url` must be an address `toAddress` gave. */
export function openPage(thread: string, url: string): void {
  save(thread, { url });
  if (contents.has(thread)) pageOf(thread).load(url).catch(fail);
  // One being made goes to the address saved last once it is there (`bindPage`).
  else if (!state.loaded.some((page) => page.thread === thread)) void load(thread, url);
}

/** Opens a link of a thread and brings the browser into view, where the layout has it. */
export function openLink(thread: string, url: string): void {
  openPage(thread, url);
  if (store().getState().selected !== thread) store().select(thread);
  // Hidden or beside the composer, it has no place of its own to be shown in.
  if (!showThreadBlock(BROWSER_BLOCK)) store().expandBlock(thread, BROWSER_BLOCK);
}

/** The block of a thread is drawn, in `room`; the page comes back if it was let go. */
export function showPlace(thread: Thread, room: Room): void {
  const last = state.place;
  const first = last?.thread !== thread.id;
  if (first) recent = [thread.id, ...recent.filter((each) => each !== thread.id)].slice(0, 50);
  if (first || last.room.width !== room.width || last.room.height !== room.height) {
    set({ place: { thread: thread.id, room } });
  }
  if (!first) return;
  const page = state.loaded.find((each) => each.thread === thread.id);
  const { url } = savedPage(state, thread.id);
  // A thread moved to another project gets that one's cookies.
  if (url !== "" && page?.profile !== profileOf(thread, store().getState().threads)) void load(thread.id, url);
  else trim();
}

export function leavePlace(thread: string): void {
  if (state.place?.thread !== thread) return;
  set({ place: null });
  setTools(thread, { picking: false });
}

export function setTools(thread: string, patch: Partial<Tools>): void {
  const current = toolsOf(state, thread);
  const next = { ...current, ...patch };
  if (next.picking === current.picking && next.finding === current.finding && next.errors === current.errors) return;
  set({ tools: { ...state.tools, [thread]: next } });
}

export function setSize(thread: string, size: PageSize, expanded: boolean): void {
  save(thread, expanded ? { expandedSize: size } : { size });
}

export function setScheme(thread: string, scheme: SavedPage["scheme"]): void {
  save(thread, { scheme });
  if (contents.has(thread)) pageOf(thread).setScheme(scheme).catch(fail);
}

export function shownSize(from: State, thread: string, expanded: boolean): PageSize {
  const page = savedPage(from, thread);
  return expanded ? page.expandedSize : page.size;
}

/** How the page of the thread shown stands in its place. */
export function fittedIn(place: Place | null, size: PageSize): Fitted {
  return fitPage(size, place?.room ?? { width: 1, height: 1 });
}

export const isExpanded = (thread: string): boolean => store().getState().expanded[thread] === BROWSER_BLOCK;

/** Of the page of a thread as it stands now; 1 for one that is not shown. */
export function drawnScale(thread: string): number {
  if (state.place?.thread !== thread) return 1;
  return fittedIn(state.place, shownSize(state, thread, isExpanded(thread))).scale;
}

export function setDrawing(thread: string, drawing: Drawing | null): void {
  const others = without(state.drawing, new Set([thread]));
  set({ drawing: drawing ? { ...others, [thread]: drawing } : others });
}

/** The page is there to be looked at, not failed, crashed or yet to come. */
export function hasView(page: PageState | undefined): boolean {
  return page !== undefined && page.failure === null && !page.crashed;
}

/** An element has its page. */
export async function bindPage(page: LoadedPage, id: number): Promise<void> {
  if (contents.get(page.thread) === id || !state.loaded.includes(page)) return;
  contents.set(page.thread, id);
  try {
    await browser.bind(page.thread, id);
    const { url, scheme } = savedPage(state, page.thread);
    if (scheme !== "system") await pageOf(page.thread).setScheme(scheme);
    // Another address was asked for while the page was being made.
    if (!page.made && url !== "" && url !== page.first) await pageOf(page.thread).load(url);
    binding.get(page.thread)?.bound();
  } catch (error) {
    if (page.made) binding.get(page.thread)?.failed(error);
    else fail(error);
  }
}

// ----- agents at work on pages (`electron/agent.cts`) -----

export const agentOf = (from: State, thread: string): PageAgent | null => from.agents[thread] ?? null;

export function setAgent(agent: PageAgent): void {
  const others = without(state.agents, new Set([agent.thread]));
  set({ agents: agent.control || agent.question ? { ...others, [agent.thread]: agent } : others });
}

export function setAgents(agents: readonly PageAgent[]): void {
  set({ agents: Object.fromEntries(agents.map((agent) => [agent.thread, agent])) });
}

/** The page of a thread as an agent's command finds it. */
export function pageFor(threadId: string): { profile: string; url: string; loaded: boolean } {
  const { threads } = store().getState();
  const thread = threads[threadId];
  if (!thread || thread.archived) throw new Error("the app does not know this thread");
  const profile = profileOf(thread, threads);
  const page = state.loaded.find((each) => each.thread === threadId);
  return { profile, url: savedPage(state, threadId).url, loaded: page?.profile === profile && contents.has(threadId) };
}

/** Resolves once the thread's page has its element: blank if it is new, for `url` to be loaded into. */
export async function makePage(thread: string, url: string): Promise<void> {
  const { loaded } = pageFor(thread);
  save(thread, { url });
  if (loaded) return;
  const bound = new Promise<void>((done, fail) => binding.set(thread, { bound: done, failed: fail }));
  try {
    await load(thread, "about:blank", true);
    await bound;
  } finally {
    binding.delete(thread);
  }
}

/** Whether the page is in view. */
export function wakePage(thread: string): boolean {
  const shown = state.place?.thread === thread;
  recent = [...recent.slice(0, 1), thread, ...recent.slice(1).filter((each) => each !== thread)].slice(0, 50);
  if (!state.awake.has(thread)) set({ awake: new Set(state.awake).add(thread) });
  return shown;
}

export function sleepPage(thread: string): void {
  if (!state.awake.has(thread)) return;
  set({ awake: new Set([...state.awake].filter((each) => each !== thread)) });
}

export function clearProfile(thread: Thread): void {
  browser.clear(profileOf(thread, store().getState().threads)).then(
    () => store().notify("The browser data of this project is cleared."),
    fail,
  );
}

/** Pages of threads that are archived or gone go with them. */
function forgetGone(): void {
  const { threads, settings, daemon } = store().getState();
  // The threads are listed by the time the settings are there.
  if (daemon.status !== "connected" || settings === null) return;
  const gone = new Set(Object.keys(state.saved).filter((id) => !threads[id] || threads[id].archived));
  if (gone.size === 0) return;
  unload(gone);
  set({ saved: without(state.saved, gone) });
}

/** Follows the pages and the threads; returns how to stop. */
export function startPages(): () => void {
  const stopPages = browser.onPage((page) => {
    if (contents.get(page.thread) !== page.contents) return;
    set({ pages: { ...state.pages, [page.thread]: page } });
    if (/^https?:/.test(page.url)) save(page.thread, { url: page.url });
  });
  let threads = store().getState().threads;
  const stopStore = store().subscribe(() => {
    const next = store().getState().threads;
    if (next === threads) return;
    threads = next;
    forgetGone();
  });
  return () => {
    stopPages();
    stopStore();
  };
}
