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
  | "browser-key";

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

/** Base64. */
export type Picture = { mime: string; data: string; width: number; height: number };

export type DesktopBridge = {
  invoke(command: string, args: Record<string, unknown>): Promise<Reply>;
  /** Returns a function that stops the listening. */
  on(event: EventName, handler: (payload: unknown) => void): () => void;
  /** Where a dropped file is on disk; empty for one that is not. */
  pathForFile(file: File): string;
};
