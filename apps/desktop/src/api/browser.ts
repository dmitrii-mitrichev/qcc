// The narrow door to the pages of the in-app browser. Everything but the element that shows a
// page (`modules/browser/PageView.tsx`) speaks to it through this, so that what stands behind it,
// today Electron's `<webview>`, can be replaced.

import type {
  AgentRule,
  AllowedSite,
  BrowserProfile,
  BrowserProfiles,
  ColorScheme,
  ImportReport,
  ImportSites,
  ImportSource,
  LinkRule,
  MissedReason,
  PageAgent,
  PageKey,
  PageState,
  Picture,
  SiteAnswer,
  SitePermission,
  SiteQuestion,
  ThreadPage,
  WindowRequest,
} from "../../electron/bridge.cjs";
import type { Box, Inspected } from "../../electron/inspect.cjs";
import { errorMessage } from "../util/format";
import { invoke, subscribe } from "./invoke";

export type {
  AgentRule, AllowedSite, BrowserProfile, BrowserProfiles, ImportReport, ImportSites, ImportSource, LinkRule, MissedReason,
  Box, ColorScheme, Inspected, PageAgent, PageKey, PageState, Picture, SiteAnswer, SitePermission, SiteQuestion, ThreadPage, WindowRequest,
};

export type PageMove = "back" | "forward" | "reload" | "reload-all" | "stop";

/** Points and boxes are fractions of the page's viewport, whatever its size and scale. */
export interface PageControl {
  load(url: string): Promise<void>;
  go(move: PageMove): Promise<void>;
  /** An empty text ends the search. `next`: another match of the same text. */
  find(text: string, options?: { forward?: boolean; next?: boolean }): Promise<void>;
  setScheme(scheme: ColorScheme): Promise<void>;
  toggleDevTools(): Promise<void>;
  inspect(x: number, y: number): Promise<Inspected | null>;
  /** The file a development build says the element there comes from, as the build names it. */
  source(x: number, y: number): Promise<string | null>;
  scroll(x: number, y: number, byX: number, byY: number): Promise<void>;
  /** Resolves once the page has drawn what it was last asked for. */
  drawn(): Promise<void>;
  /** Only of a page that is drawn, and as sharp as it is drawn: `modules/browser/capture.ts` takes it in full. */
  capture(box?: Box): Promise<Picture>;
  clearProblems(): Promise<void>;
}

/** The page of a thread; every call fails while it has none loaded. */
export function pageOf(thread: string): PageControl {
  const ask = <T>(command: string, args: Record<string, unknown> = {}) => invoke<T>(command, { thread, ...args });
  return {
    load: (url) => ask("browser_load", { url }),
    go: (action) => ask("browser_go", { action }),
    find: (text, { forward = true, next = false } = {}) => ask("browser_find", { text, forward, next }),
    setScheme: (scheme) => ask("browser_scheme", { scheme }),
    toggleDevTools: () => ask("browser_devtools"),
    inspect: (x, y) => ask("browser_inspect", { x, y }),
    source: (x, y) => ask("browser_source", { x, y }),
    scroll: (x, y, byX, byY) => ask("browser_scroll", { x, y, byX, byY }),
    drawn: () => ask("browser_drawn"),
    capture: (box) => ask("browser_capture", { box: box ?? null }),
    clearProblems: () => ask("browser_clear_problems"),
  };
}

export const browser = {
  /** Sets up a set of cookies and storage (`cookieJar`); resolves to its partition. */
  prepare: (jar: string) => invoke<string>("browser_prepare", { jar }),
  /** Forgets everything sites have kept in a jar, and reloads its pages. */
  clear: (jar: string) => invoke<void>("browser_clear", { jar }),
  /** Says whose the page is that an element shows, by the id of its web contents. */
  bind: (thread: string, contents: number) => invoke<void>("browser_bind", { thread, contents }),
  /** What a part of the window looks like; `part` is in the screen's pixels. */
  still: (part: Box) => invoke<Picture>("browser_still", { box: part }),
  /** The keys pages give up to the window; they come back through `onKey`. */
  setShortcuts: (shortcuts: readonly string[]) => invoke<void>("browser_shortcuts", { shortcuts }),
  onPage: (handler: (page: PageState) => void) => subscribe("browser-page", handler),
  onKey: (handler: (key: PageKey) => void) => subscribe("browser-key", handler),
  /** Agents at work on pages, as they are now; what changes comes through `onAgent`. */
  agents: () => invoke<PageAgent[]>("browser_agents"),
  onAgent: (handler: (agent: PageAgent) => void) => subscribe("browser-agent", handler),
  takeOver: (thread: string) => invoke<void>("browser_take_over", { thread }),
  /** Sends the thread a message that the page is the agent's again, with the user's `note`. */
  handBack: (thread: string, note: string) => invoke<void>("browser_hand_back", { thread, note }),
  /** The user closes the page of a thread: an agent at work on it is told. The element goes after this. */
  close: (thread: string) => invoke<void>("browser_close", { thread }),
  /** Lets the line under a page go, once nothing is written there (`PageAgent.dismissible`). */
  dismiss: (thread: string) => invoke<void>("browser_dismiss", { thread }),
  answerSite: (thread: string, question: number, answer: SiteAnswer) =>
    invoke<void>("browser_answer_site", { thread, question, answer }),
  /** What agents may use with the thread's page as it is now. */
  sites: (thread: string, project: string) => invoke<SitePermission[]>("browser_sites", { thread, project }),
  revokeSite: (thread: string, project: string, { site, scope }: SitePermission) =>
    invoke<void>("browser_revoke_site", { thread, project, site, scope }),
  /** Does for the main process what only the window can; whatever `serve` throws, it is told. */
  serve: (serve: (request: WindowRequest) => Promise<unknown>) =>
    subscribe<{ id: number; request: WindowRequest }>("browser-ask", ({ id, request }) => {
      serve(request)
        .then((value) => ({ value }), (error: unknown) => ({ error: errorMessage(error) }))
        .then((answer) => invoke("browser_answered", { id, ...answer }))
        .catch((error) => console.error("the browser's answer:", error));
    }),
};

/** Profiles and what is set for the browser. The main process keeps them; every change comes back through `onChange`. */
export const profiles = {
  get: () => invoke<BrowserProfiles>("browser_profiles"),
  onChange: (handler: (profiles: BrowserProfiles) => void) => subscribe("browser-profiles", handler),
  choose: (thread: string, project: string, profile: string, scope: "thread" | "project") =>
    invoke<void>("browser_choose_profile", { thread, project, profile, scope }),
  /** Drops the choices of threads that are gone. */
  forgetThreads: (threads: readonly string[]) => invoke<void>("browser_forget_threads", { threads }),
  add: (name: string) => invoke<string>("browser_new_profile", { name }),
  rename: (profile: string, name: string) => invoke<void>("browser_rename_profile", { profile, name }),
  setDefault: (profile: string) => invoke<void>("browser_default_profile", { profile }),
  setAgents: (profile: string, agents: AgentRule) => invoke<void>("browser_profile_agents", { profile, agents }),
  /** With its cookies and what was allowed with it. */
  remove: (profile: string) => invoke<void>("browser_delete_profile", { profile }),
  set: (settings: Partial<Pick<BrowserProfiles, "agents" | "links" | "size">>) => invoke<void>("browser_set", settings),
  /** By profile, how many sites have cookies there. */
  sites: () => invoke<Record<string, number>>("browser_profile_sites"),
  allowed: () => invoke<AllowedSite[]>("browser_allowed_sites"),
  disallow: ({ site, project, profile }: AllowedSite) => invoke<void>("browser_disallow_site", { site, project, profile }),
  importSources: () => invoke<ImportSource[]>("browser_import_sources"),
  importSites: ({ browser, profile }: ImportSource) => invoke<ImportSites>("browser_import_sites", { browser, profile }),
  /** `into`: the profile to bring up to date; null for a new one called `name`. */
  import: ({ browser, profile }: ImportSource, sites: "all" | readonly string[], name: string, into: string | null) =>
    invoke<ImportReport>("browser_import", { browser, profile, sites, name, into }),
};
