// What the preload script puts on `window.qccDesktop`. Types only: a sandboxed preload
// cannot load modules of its own, and the frontend imports this too.

export type CommandError = { code: number; message: string; data?: unknown } | string;

/** Errors travel as values: one thrown across the context bridge keeps only its message. */
export type Reply = { ok: true; value: unknown } | { ok: false; error: CommandError };

export type EventName =
  | "daemon-state"
  | "daemon-notification"
  | "notification-clicked"
  | "browser-page"
  | "browser-key"
  | "browser-agent"
  | "browser-ask"
  | "browser-profiles";

export type ColorScheme = "system" | "light" | "dark";

/** Why the page asked for is not there. `retrying`: it comes back by itself. */
export type PageFailure = { url: string; text: string; noAnswer: boolean; retrying: boolean };

/** An error of the console or a request that failed. Its text is the page's: never trusted. */
export type PageProblem = { id: number; kind: "console" | "request"; text: string; where: string; count: number };

/** `browser-page`: how a thread's page in the browser stands. */
export type PageState = {
  thread: string;
  /** Tells one page of a thread from the next. */
  contents: number;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  failure: PageFailure | null;
  crashed: boolean;
  devTools: boolean;
  scheme: ColorScheme;
  problems: readonly PageProblem[];
  found: { active: number; total: number } | null;
};

/** `browser-key`: one of the window's shortcuts, pressed while a page had the focus. */
export type PageKey = {
  thread: string;
  type: string;
  key: string;
  code: string;
  control: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
  repeat: boolean;
};

/** What an agent may do with a profile's pages: ask about each site, or nothing at all. */
export type AgentRule = "ask" | "never";

/** Which links of a thread open beside it: those to this computer, all, or none. */
export type LinkRule = "local" | "all" | "none";

/** A profile of another browser. No paths: `profile` is an id of ours. */
export type ImportSource = { browser: string; browserName: string; profile: string; profileName: string };

/** A set of cookies with a name, which any thread may use. */
export type BrowserProfile = {
  id: string;
  name: string;
  /** Which of the window's icons and colors it has. */
  look: number;
  agents: AgentRule;
  /** Null for one that began empty. */
  imported: { from: ImportSource; sites: "all" | readonly string[]; at: string } | null;
};

/** `browser-profiles`: the profiles, who uses which, and what the user has set for the browser. */
export type BrowserProfiles = {
  /** Besides "Separate for each project", which is always there (`EACH_PROJECT`). */
  named: readonly BrowserProfile[];
  default: string;
  projects: Readonly<Record<string, string>>;
  threads: Readonly<Record<string, string>>;
  /** Whether agents may use the browser at all. */
  agents: boolean;
  links: LinkRule;
  /** Of a page whose thread has not chosen its own. */
  size: "fit" | "desktop" | "tablet" | "phone";
};

/**
 * Why a cookie was left behind. `apart`: of a container or of a site inside another. `bound`: only
 * the other browser itself can open it. `no-key`: the system's keyring did not give the key.
 */
export type MissedReason = "expired" | "apart" | "bound" | "no-key" | "unreadable" | "refused";

export type ImportSites = {
  sites: readonly string[];
  /** Sites that cannot be imported, as only the other browser itself can open their cookies. */
  bound: number;
};

export type ImportReport = {
  profile: string;
  sites: number;
  cookies: number;
  /** Of these, how many have no date to end on and go when qcc closes. */
  session: number;
  missed: readonly { reason: MissedReason; count: number }[];
};

/** `thread`: until the app closes. `always`: in every thread of the project with the same profile. */
export type SiteAnswer = "thread" | "always" | "deny";

export type SitePermission = { site: string; scope: "thread" | "always" };

/** A site allowed for good. */
export type AllowedSite = { site: string; project: string; profile: string };

/** An agent waits for the user to say whether it may use a site. */
export type SiteQuestion = {
  id: number;
  /** An origin: `https://gitlab.com`. */
  site: string;
  /** `open`: the agent named the address. `led`: the page went there. `read`: it is there already. */
  reason: "open" | "led" | "read";
  /** The host that led there. */
  from: string | null;
  /** The profile keeps cookies of the site. */
  cookies: boolean;
  /** The id of the profile the page has. */
  profile: string;
};

/** `browser-agent`: what the agent of a thread has to do with its page. */
export type PageAgent = {
  thread: string;
  /** Who acts on the page while the agent uses it; null when it does not. */
  control: "agent" | "user" | null;
  /** The agent's pointer, in fractions of the page's viewport. */
  cursor: { x: number; y: number } | null;
  /** Goes up with every click, to be shown. */
  presses: number;
  question: SiteQuestion | null;
  /**
   * The user has the page and nothing of the agent's waits for it: it stays theirs only for what they
   * are writing to go with handing it back. With nothing written the window dismisses it.
   */
  dismissible: boolean;
};

/** `browser-ask`: what the main process needs of the window to run an agent's command. */
export type WindowRequest =
  /** Of a thread and its page: `ThreadPage`. */
  | { ask: "page"; thread: string }
  /** Have the page's element, blank if it is new, and keep the address: nothing. */
  | { ask: "make"; thread: string; url: string }
  /** Have the page drawn though it is out of view, until told otherwise: whether it is in view. */
  | { ask: "wake"; thread: string }
  | { ask: "sleep"; thread: string }
  | { ask: "size"; thread: string; size: "fit" | "desktop" | "tablet" | "phone" }
  /** The page in its full detail, or a part of it: `Picture`. */
  | { ask: "picture"; thread: string; box: { x: number; y: number; width: number; height: number } | null }
  /** Before and after a press of the agent's, which would take the focus from where the user types. */
  | { ask: "hold-focus"; thread: string }
  | { ask: "give-focus-back"; thread: string };

export type ThreadPage = {
  /** The project whose cookies it has, unless a profile is chosen. */
  project: string;
  /** The address the thread's page has or had last; empty for none. */
  url: string;
  /** Its element is there. */
  loaded: boolean;
};

/** Base64. */
export type Picture = { mime: string; data: string; width: number; height: number };

export type DesktopBridge = {
  invoke(command: string, args: Record<string, unknown>): Promise<Reply>;
  /** Returns a function that stops the listening. */
  on(event: EventName, handler: (payload: unknown) => void): () => void;
  /** Where a dropped file is on disk; empty for one that is not. */
  pathForFile(file: File): string;
};
