// The pages of the window's threads: which are loaded, where the one shown stands, and what is
// open over it. The rules are in `state/browser.ts`.

import { useSyncExternalStore } from "react";

import { type BrowserProfiles, type PageAgent, type PageState, browser, pageOf, profiles as profilesApi } from "../../api/browser";
import type { Thread } from "../../api/protocol.gen";
import {
  type Fitted,
  type PageSize,
  type Room,
  type SavedPage,
  type SavedPages,
  NEW_PAGE,
  NO_PROFILES,
  chosenProfile,
  cookieJar,
  fitPage,
  keptPages,
  parsePages,
  projectKey,
} from "../../state/browser";
import { store } from "../../state/store";
import { holdsNothing } from "../../../electron/shared.mjs";
import { placementOf, standsByItself } from "../../state/blocks";
import { pageTab } from "../../state/openTabs";
import { openThreadBlock } from "../../ui/blocks";
import { ui } from "../../ui/registry";
import { errorMessage } from "../../util/format";
import { readJson, saveJson } from "../../util/storage";

export const BROWSER_BLOCK = "browser.page";
const SAVED = "qcc.browser-pages";

/**
 * One element with a page in it. `first` is where it starts; later addresses go through `pageOf`.
 * `made`: for an agent, whose address the main process loads itself.
 */
export type LoadedPage = { thread: string; key: string; partition: string; jar: string; first: string; made: boolean };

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
  /** What is written to go with handing a page back: the line it is typed in comes and goes with the view. */
  handBackNotes: Readonly<Record<string, string>>;
  /** Threads whose pages are drawn though nobody sees them. */
  awake: ReadonlySet<string>;
  profiles: BrowserProfiles;
};

let state: State = { saved: parsePages(readJson(SAVED)), loaded: [], pages: {}, place: null, tools: {}, drawing: {}, agents: {}, handBackNotes: {}, awake: new Set(), profiles: NO_PROFILES };
/** The threads whose pages were shown, the latest first. */
let recent: readonly string[] = [];
/** The web contents of each thread's page: news of one that was replaced is dropped. */
const contents = new Map<string, number>();
const loading = new Set<string>();
/** Who waits for the page of a thread to have its element. */
const binding = new Map<string, { bound: () => void; failed: (error: unknown) => void }>();
const watchers = new Set<() => void>();
let counter = 0;
/** No page is loaded before it is known with whose cookies. */
let known: () => void;
const profilesKnown = new Promise<void>((done) => (known = done));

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

export const browserProfiles = (): BrowserProfiles => state.profiles;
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

/** The profile the page of a thread has, or would have. */
export function profileFor(from: State, thread: Thread, threads: Readonly<Record<string, Thread>>): string {
  return chosenProfile(from.profiles, thread.id, projectKey(thread, threads));
}

function jarOf(thread: Thread): string {
  const { threads } = store().getState();
  return cookieJar(profileFor(state, thread, threads), projectKey(thread, threads));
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
  const thread = store().getState().threads[threadId];
  if (!thread || loading.has(threadId)) return;
  loading.add(threadId);
  try {
    await profilesKnown;
    const jar = jarOf(thread);
    const partition = await browser.prepare(jar);
    const page: LoadedPage = { thread: threadId, key: `page-${++counter}`, partition, jar, first: url, made };
    contents.delete(threadId);
    set({
      loaded: [...state.loaded.filter((each) => each.thread !== threadId), page],
      pages: without(state.pages, new Set([threadId])),
    });
    trim();
  } catch (error) {
    // Not to be tried again by itself.
    unload(new Set([threadId]));
    if (made) throw error;
    fail(error);
  } finally {
    loading.delete(threadId);
  }
  // Another profile was chosen meanwhile.
  followProfiles();
}

/**
 * Pages whose threads have other cookies now are made anew: an element keeps the partition it began
 * with. The one in view goes to the address it had; the others wait until they are shown.
 */
function followProfiles(): void {
  const { threads } = store().getState();
  const old = state.loaded.filter(({ thread, jar }) => !loading.has(thread) && threads[thread] && jarOf(threads[thread]) !== jar);
  const shown = (thread: string) => state.place?.thread === thread || state.awake.has(thread);
  const address = (thread: string) => savedPage(state, thread).url;
  unload(new Set(old.map(({ thread }) => thread).filter((thread) => !shown(thread) || address(thread) === "")));
  for (const { thread } of old) {
    if (!state.loaded.some((page) => page.thread === thread)) continue;
    binding.get(thread)?.failed("the page has another profile now");
    setTools(thread, { picking: false, finding: false, errors: false });
    void load(thread, address(thread));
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
  openThreadBlock(BROWSER_BLOCK, thread);
}

/** The user has placed the browser where it needs no tab: its tabs are not shown then. */
export function pageStandsElsewhere(): boolean {
  const block = ui.getSnapshot().blocks.find(({ id }) => id === BROWSER_BLOCK);
  return block !== undefined && standsByItself(placementOf(block, store().getState().blockLayout));
}

/** The user has closed the tab: the page goes, its address stays for when it is opened again. */
export function closePage(thread: string): void {
  const gone = () => unload(new Set([thread]));
  // Whoever works with the page is told why it is gone before it is.
  browser.close(thread).then(gone, (error) => {
    gone();
    fail(error);
  });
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
  if (url !== "" && page?.jar !== jarOf(thread)) void load(thread.id, url);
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
  save(thread, expanded ? { expandedSize: size } : { chosenSize: size });
}

export function setScheme(thread: string, scheme: SavedPage["scheme"]): void {
  save(thread, { scheme });
  if (contents.has(thread)) pageOf(thread).setScheme(scheme).catch(fail);
}

export function shownSize(from: State, thread: string, expanded: boolean): PageSize {
  const page = savedPage(from, thread);
  return expanded ? page.expandedSize : (page.chosenSize ?? from.profiles.size);
}

/** How the page of the thread shown stands in its place. */
export function fittedIn(place: Place | null, size: PageSize): Fitted {
  return fitPage(size, place?.room ?? { width: 1, height: 1 });
}

export const isExpanded = (thread: string): boolean => store().getState().expanded[thread] ?? false;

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
  const own = new Set([agent.thread]);
  const others = without(state.agents, own);
  // With the line go the field and the keys that could still write into it, all before another event.
  const dismissed = holdsNothing(agent, handBackNote(state, agent.thread));
  const kept = !dismissed && (agent.control !== null || agent.question !== null);
  set({
    agents: kept ? { ...others, [agent.thread]: agent } : others,
    // A note was for this time the user had the page.
    handBackNotes: kept && agent.control === "user" ? state.handBackNotes : without(state.handBackNotes, own),
  });
  if (dismissed) browser.dismiss(agent.thread).catch(fail);
}

export const handBackNote = (from: State, thread: string): string => from.handBackNotes[thread] ?? "";

export function setHandBackNote(thread: string, note: string): void {
  set({ handBackNotes: { ...state.handBackNotes, [thread]: note } });
}

export function setAgents(agents: readonly PageAgent[]): void {
  set({ agents: {} });
  agents.forEach(setAgent);
}

/** The user has left the field of the note: an empty one that only held the line takes it away. */
export function leaveHandBackNote(thread: string): void {
  const agent = agentOf(state, thread);
  if (agent && holdsNothing(agent, handBackNote(state, thread))) setAgent(agent);
}

/** The page of a thread as an agent's command finds it. */
export function pageFor(threadId: string): { project: string; url: string; loaded: boolean } {
  const { threads } = store().getState();
  const thread = threads[threadId];
  if (!thread || thread.archived) throw new Error("the app does not know this thread");
  const page = state.loaded.find((each) => each.thread === threadId);
  return { project: projectKey(thread, threads), url: savedPage(state, threadId).url, loaded: page?.jar === jarOf(thread) && contents.has(threadId) };
}

/** Resolves once the thread's page has its element: blank if it is new, for `url` to be loaded into. */
export async function makePage(thread: string, url: string): Promise<void> {
  const { loaded } = pageFor(thread);
  save(thread, { url });
  // The user finds the page there, and is not taken to it.
  store().addTab(thread, pageTab);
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

/** Of the profile the thread's page has. */
export function clearData(thread: Thread): void {
  browser.clear(jarOf(thread)).then(() => store().notify("The browser data is cleared."), fail);
}

export function chooseProfile(thread: Thread, profile: string, scope: "thread" | "project"): void {
  profilesApi.choose(thread.id, projectKey(thread, store().getState().threads), profile, scope).catch(fail);
}

/** Pages of threads that are archived or gone go with them. */
function forgetGone(): void {
  const { threads, settings, daemon } = store().getState();
  // The threads are listed by the time the settings are there.
  if (daemon.status !== "connected" || settings === null) return;
  const isGone = (id: string) => !threads[id] || threads[id].archived;
  const choices = Object.keys(state.profiles.threads).filter(isGone);
  if (choices.length > 0) profilesApi.forgetThreads(choices).catch((error) => console.error("the browser's profiles:", error));
  const gone = new Set(Object.keys(state.saved).filter(isGone));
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
  const profilesCame = (profiles: BrowserProfiles) => {
    set({ profiles });
    known();
    followProfiles();
  };
  const stopProfiles = profilesApi.onChange(profilesCame);
  profilesApi.get().then(profilesCame, fail);
  let threads = store().getState().threads;
  const stopStore = store().subscribe(() => {
    const next = store().getState().threads;
    if (next === threads) return;
    threads = next;
    forgetGone();
  });
  const stopTabs = store().onTabsClosed((thread, closed) => {
    if (closed.some(({ kind }) => kind === pageTab.kind) && !pageStandsElsewhere()) closePage(thread);
  });
  return () => {
    stopTabs();
    stopPages();
    stopProfiles();
    stopStore();
  };
}
