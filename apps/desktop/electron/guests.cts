// The pages of the in-app browser. This is the one place that holds their web contents, by the
// thread each belongs to: the window's page asks here for everything it cannot do with the
// `<webview>` element itself, and whoever else is to work with a thread's page finds it here.

import { app, session, webContents, type NativeImage, type Session, type WebContents, type WebPreferences } from "electron";
import { connect } from "node:net";
import { join } from "node:path";

import type { ColorScheme, PageFailure, PageProblem, PageState, Picture } from "./bridge.cjs";
import type { AgentPage, Agents, Holder } from "./agent.cjs";
import type { KeyEvent, Modifier } from "./drive.cjs";
import { type Box, type Inspected, callOf, inspectAt, scrollAt, sourceAt } from "./inspect.cjs";
import {
  browserPartition,
  isBrowserPartition,
  isPageUrl,
  lockGuestPreferences,
  mayGuestNavigate,
  mayGuestUse,
} from "./policy.cjs";
import { isLoopbackHost, pressesShortcut } from "./shared.mjs";

const MAX_PROBLEMS = 100;
const MAX_PROBLEM_TEXT = 1000;
/** A page may be stuck in a loop of its own, and then it answers nothing. */
const ANSWER_MS = 3000;
const SERVER_CHECK_MS = 1000;
/** For the window to let go of a page. */
const LEAVE_MS = 2000;
/** Changes of a page's state come in bursts. */
const TELL_AFTER_MS = 30;
/** Our questions to a page run in a world its scripts do not see. */
const WORLD = 1001;
/** The longer side of a picture sent to an agent. */
const MAX_PICTURE_SIDE = 2000;

/** Chromium's codes for a server that is not there (yet). */
const CLOSED = "the page was closed";
const NO_ANSWER = new Set([-7, -100, -101, -102, -104, -105, -106, -109, -118, -324]);
const ABORTED = -3;

/** Chromium's names of keys that Electron calls otherwise. */
const KEY_CODES: Record<string, string> = {
  Enter: "Return", " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
};

type Input = { type: string; key: string; code: string; control: boolean; meta: boolean; shift: boolean; alt: boolean; isAutoRepeat: boolean };

function within<T>(answer: Promise<T>, limitMs = ANSWER_MS): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail("the page does not answer"), limitMs);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

function picture(image: NativeImage): Picture {
  return { ...image.getSize(), mime: "image/png", data: image.toPNG().toString("base64") };
}

function cut(text: string): string {
  return text.length > MAX_PROBLEM_TEXT ? `${text.slice(0, MAX_PROBLEM_TEXT)}…` : text;
}

class Guest implements AgentPage {
  thread: string | null = null;
  private wrong: PageFailure | null = null;
  private crashed = false;
  private problems: PageProblem[] = [];
  private found: { active: number; total: number } | null = null;
  private scheme: ColorScheme = "system";
  private nextProblem = 1;
  private readonly held = new Set<string>();
  private telling: NodeJS.Timeout | null = null;
  private checking: NodeJS.Timeout | null = null;
  private holder: Holder | null = null;
  /** Keys the user pressed while a press of the agent's had the focus here. */
  private borrowed: Input[] | null = null;
  private left = 0;

  constructor(
    readonly contents: WebContents,
    private readonly send: (event: "browser-page" | "browser-key", payload: unknown) => void,
    private readonly shortcuts: () => readonly string[],
  ) {
    const tell = () => this.tell();
    contents.on("did-start-loading", tell);
    contents.on("did-stop-loading", tell);
    contents.on("page-title-updated", tell);
    contents.on("devtools-opened", tell);
    contents.on("devtools-closed", tell);
    contents.on("did-navigate-in-page", tell);
    contents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      this.problems = [];
      this.left++;
    });
    contents.on("did-navigate", () => {
      this.wrong = null;
      this.crashed = false;
      this.found = null;
      this.stopChecking();
      // A page that crashed took the debugger along, and with it the color scheme.
      if (!contents.debugger.isAttached()) {
        if (this.scheme !== "system") void this.setScheme(this.scheme).catch(() => {});
        if (this.holder) void this.hold(this.holder).catch(() => {});
      }
      this.tell();
    });
    contents.on("did-fail-load", (_, code, text, url, mainFrame) => {
      if (!mainFrame || code === ABORTED) return;
      this.failed(code, text, url);
    });
    contents.on("render-process-gone", (_, { reason }) => {
      if (reason === "clean-exit") return;
      this.crashed = true;
      this.tell();
    });
    contents.on("console-message", ({ level, message, sourceId, lineNumber }) => {
      if (level === "error") this.problem("console", message, sourceId ? `${sourceId}:${lineNumber}` : "");
    });
    contents.on("found-in-page", (_, { activeMatchOrdinal, matches }) => {
      this.found = { active: activeMatchOrdinal, total: matches };
      this.tell();
    });
    contents.on("before-input-event", (event, input) => this.pressed(event, input));

    const guard = (event: { url: string; isMainFrame: boolean; preventDefault: () => void }) => {
      if (!mayGuestNavigate(event.url, event.isMainFrame)) return event.preventDefault();
      if (!event.isMainFrame || !this.holder || this.holder.mayGo(event.url)) return;
      event.preventDefault();
      this.holder.stopped(event.url);
    };
    contents.debugger.on("message", (_, method, params: { type?: string }) => {
      if (method !== "Page.javascriptDialogOpening") return;
      // `beforeunload` has the user's word for leaving already.
      const accept = params.type === "beforeunload" || (this.holder?.dialog(params.type ?? "dialog") ?? false);
      contents.debugger.sendCommand("Page.handleJavaScriptDialog", { accept }).catch(() => {});
    });
    contents.on("will-frame-navigate", guard);
    contents.on("will-redirect", guard);
    // A page is asked no questions when it is left, as there is no dialog to answer them in.
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    // A link meant for a window of its own opens in this one.
    contents.setWindowOpenHandler(({ url }) => {
      if (!isPageUrl(url) || url === "about:blank") return { action: "deny" };
      if (this.holder && !this.holder.mayGo(url)) this.holder.stopped(url);
      else setImmediate(() => this.load(url));
      return { action: "deny" };
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.on("select-bluetooth-device", (event, _, choose) => {
      event.preventDefault();
      choose("");
    });
    contents.once("destroyed", () => {
      this.stopChecking();
      if (this.telling) clearTimeout(this.telling);
    });
  }

  private get gone(): boolean {
    return this.contents.isDestroyed();
  }

  state(): PageState {
    const { contents } = this;
    return {
      thread: this.thread ?? "",
      contents: contents.id,
      url: contents.getURL(),
      title: contents.getTitle(),
      loading: contents.isLoadingMainFrame(),
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
      failure: this.wrong,
      crashed: this.crashed,
      devTools: contents.isDevToolsOpened(),
      scheme: this.scheme,
      problems: this.problems,
      found: this.found,
    };
  }

  tell(): void {
    if (this.telling) return;
    this.telling = setTimeout(() => {
      this.telling = null;
      if (this.thread !== null && !this.gone) this.send("browser-page", this.state());
    }, TELL_AFTER_MS);
  }

  load(url: string): void {
    void this.open(url);
  }

  async open(url: string): Promise<void> {
    if (this.gone || !isPageUrl(url)) return;
    this.stopChecking();
    // It rejects with what `did-fail-load` tells.
    await this.contents.loadURL(url).catch(() => {});
    if (this.gone) return;
    // The blank page an agent's begins with is nothing to go back to.
    const { navigationHistory: history } = this.contents;
    if (history.getActiveIndex() > 0 && history.getEntryAtIndex(0)?.url === "about:blank") history.removeEntryAtIndex(0);
  }

  go(action: string): void {
    const { contents } = this;
    if (action === "back") contents.navigationHistory.goBack();
    else if (action === "forward") contents.navigationHistory.goForward();
    else if (action === "reload") contents.reload();
    else if (action === "reload-all") contents.reloadIgnoringCache();
    else if (action === "stop") contents.stop();
    else throw `no such move: ${action}`;
  }

  private failed(code: number, text: string, url: string): void {
    const noAnswer = NO_ANSWER.has(code);
    const { hostname, port, protocol } = URL.canParse(url) ? new URL(url) : new URL("about:blank");
    const retrying = noAnswer && isLoopbackHost(hostname);
    this.wrong = { url, text, noAnswer, retrying };
    this.tell();
    if (retrying) this.check(hostname, Number(port) || (protocol === "https:" ? 443 : 80));
  }

  /** Asks whether the server is back without a request it would see. */
  private check(hostname: string, port: number): void {
    this.stopChecking();
    const host = hostname.endsWith("localhost") ? "localhost" : hostname.replace(/^\[|\]$/g, "");
    this.checking = setTimeout(() => {
      const socket = connect({ host, port });
      const settle = (answers: boolean) => {
        socket.destroy();
        if (this.gone || this.wrong === null || this.checking === null) return;
        if (answers) this.contents.reload();
        else this.check(hostname, port);
      };
      socket.setTimeout(SERVER_CHECK_MS, () => settle(false));
      socket.once("connect", () => settle(true));
      socket.once("error", () => settle(false));
    }, SERVER_CHECK_MS);
  }

  private stopChecking(): void {
    if (this.checking) clearTimeout(this.checking);
    this.checking = null;
  }

  problem(kind: PageProblem["kind"], text: string, where: string): void {
    const last = this.problems.at(-1);
    const said = { kind, text: cut(text), where: cut(where) };
    if (last && last.kind === kind && last.text === said.text && last.where === said.where) {
      this.problems = [...this.problems.slice(0, -1), { ...last, count: last.count + 1 }];
    } else {
      this.problems = [...this.problems, { id: this.nextProblem++, count: 1, ...said }].slice(-MAX_PROBLEMS);
    }
    this.tell();
  }

  clearProblems(): void {
    this.problems = [];
    this.tell();
  }

  /** The window has the first word on its own keys; it gets them as if they were pressed there. */
  private pressed(event: { preventDefault: () => void }, input: Input): void {
    if (this.thread === null) return;
    if (this.borrowed) {
      event.preventDefault();
      this.borrowed.push(input);
      return;
    }
    const { type, key, code, control, meta, shift, alt } = input;
    const known = this.shortcuts().some((shortcut) => pressesShortcut(input, shortcut));
    // Whoever listens for a key held down has to hear it let go.
    if (type === "keyDown" ? !known : !this.held.delete(code)) {
      // What the user types would end up in what the agent is typing.
      if (this.holder) event.preventDefault();
      return;
    }
    if (type === "keyDown") this.held.add(code);
    event.preventDefault();
    this.send("browser-key", { thread: this.thread, type, key, code, control, meta, shift, alt, repeat: input.isAutoRepeat });
  }

  find(text: string, forward: boolean, next: boolean): void {
    if (text !== "") return void this.contents.findInPage(text, { forward, findNext: !next });
    this.contents.stopFindInPage("clearSelection");
    this.found = null;
    this.tell();
  }

  async setScheme(scheme: ColorScheme): Promise<void> {
    this.scheme = scheme;
    const { debugger: tools } = this.contents;
    if (scheme === "system" && !tools.isAttached()) return;
    if (!tools.isAttached()) tools.attach("1.3");
    const value = scheme === "system" ? "" : scheme;
    await within(tools.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] }));
    this.tell();
  }

  ask(code: string): Promise<unknown> {
    if (this.gone) throw CLOSED;
    return within(this.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]));
  }

  // ----- what an agent needs (`agent.cts`) -----

  get id(): number {
    return this.contents.id;
  }

  url(): string {
    return this.wrong?.url ?? (this.gone ? "" : this.contents.getURL());
  }

  title(): string {
    return this.gone ? "" : this.contents.getTitle();
  }

  isLoading(): boolean {
    return !this.gone && this.contents.isLoadingMainFrame();
  }

  isCrashed(): boolean {
    return this.crashed;
  }

  failure(): PageFailure | null {
    return this.wrong;
  }

  problemsNow(): readonly PageProblem[] {
    return this.problems;
  }

  documents(): number {
    return this.left;
  }

  historyUrl(step: -1 | 1): string | null {
    const { navigationHistory: history } = this.contents;
    return history.getEntryAtIndex(history.getActiveIndex() + step)?.url ?? null;
  }

  /** Commands of the DevTools protocol. The developer tools may be open meanwhile: Chromium lets both in. */
  async cdp(method: string, params: Record<string, unknown> = {}, limitMs = ANSWER_MS): Promise<any> {
    if (this.gone) throw CLOSED;
    const { debugger: tools } = this.contents;
    try {
      if (!tools.isAttached()) tools.attach("1.3");
    } catch (error) {
      throw `the page cannot be controlled now: ${(error as Error).message}. Ask the user to close its developer tools or to reload it`;
    }
    return within(tools.sendCommand(method, params), limitMs);
  }

  key({ type, keyCode, modifiers }: KeyEvent): void {
    // Electron hands a key the page has no use for to the window otherwise, whose shortcut it may be.
    this.contents.sendInputEvent({ type, keyCode, modifiers, skipIfUnhandled: true } as Electron.KeyboardInputEvent);
  }

  insertText(text: string): Promise<void> {
    return within(this.contents.insertText(text));
  }

  async hold(by: Holder | null): Promise<void> {
    this.holder = by;
    if (this.gone || (!by && !this.contents.debugger.isAttached())) return;
    // The page behaves as if it had the focus, which stays where the user has it.
    await this.cdp("Emulation.setFocusEmulationEnabled", { enabled: by !== null });
    // While this is on, the page's dialogs are ours to answer; off, they are the user's again.
    await this.cdp(by ? "Page.enable" : "Page.disable");
  }

  borrowFocus(): () => void {
    this.borrowed = [];
    return () => {
      const keys = this.borrowed ?? [];
      this.borrowed = null;
      const window = this.gone ? null : this.contents.hostWebContents;
      for (const { type, key, control, meta, shift, alt } of window ? keys : []) {
        const modifiers: Modifier[] = [];
        if (control) modifiers.push("control");
        if (meta) modifiers.push("meta");
        if (shift) modifiers.push("shift");
        if (alt) modifiers.push("alt");
        const event = { keyCode: KEY_CODES[key] ?? key, modifiers };
        window!.sendInputEvent({ ...event, type: type === "keyUp" ? "keyUp" : "keyDown" });
        const writes = key === "Enter" ? "\r" : key.length === 1 && !control && !meta ? key : null;
        if (type === "keyDown" && writes) window!.sendInputEvent({ ...event, type: "char", keyCode: writes });
      }
    };
  }

  inspect(x: number, y: number): Promise<Inspected | null> {
    return this.ask(callOf(inspectAt, x, y)) as Promise<Inspected | null>;
  }

  async source(x: number, y: number): Promise<string | null> {
    const file: unknown = await within(this.contents.executeJavaScript(callOf(sourceAt, x, y)));
    return typeof file === "string" ? file.slice(0, 400) : null;
  }

  async scroll(x: number, y: number, byX: number, byY: number): Promise<void> {
    await this.ask(callOf(scrollAt, x, y, byX, byY));
  }

  /** Until the page has drawn two frames: the first may have been begun before what it is to show. */
  async drawn(): Promise<void> {
    await this.ask("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  }

  /** The page as it is drawn, whole or a part of it with a little of what is around. */
  async capture(box: Box | null): Promise<Picture> {
    let image = await within(this.contents.capturePage());
    // The size is in the screen's pixels, whatever the scale of the window.
    const { width, height } = image.getSize();
    if (width === 0 || height === 0) throw "the page is not drawn";
    if (box) {
      const around = 8 * (width / 1280);
      const left = Math.max(0, Math.floor(box.x * width - around));
      const top = Math.max(0, Math.floor(box.y * height - around));
      const right = Math.min(width, Math.ceil((box.x + box.width) * width + around));
      const bottom = Math.min(height, Math.ceil((box.y + box.height) * height + around));
      if (right <= left || bottom <= top) throw "this is not in view";
      image = image.crop({ x: left, y: top, width: right - left, height: bottom - top });
    }
    const size = image.getSize();
    if (Math.max(size.width, size.height) > MAX_PICTURE_SIDE) {
      image = image.resize(size.width >= size.height ? { width: MAX_PICTURE_SIDE } : { height: MAX_PICTURE_SIDE });
    }
    return picture(image);
  }
}

export class Guests {
  private readonly guests = new Map<number, Guest>();
  /** The partitions the window asked for: a page of any other is not let in. */
  private readonly prepared = new Set<string>();
  private shortcuts: readonly string[] = [];
  private readonly drawn = new Set<string>();

  constructor(
    private readonly send: (event: "browser-page" | "browser-key", payload: unknown) => void,
    private readonly closed: (thread: string, id: number) => void,
  ) {}

  find(thread: string): Guest | null {
    for (const guest of this.guests.values()) if (guest.thread === thread) return guest;
    return null;
  }

  /** The page of a thread, but only one with these cookies: it may be on its way out for another. */
  at(thread: string, jar: string): Guest | null {
    const guest = this.find(thread);
    return guest && guest.contents.session === this.session(jar) ? guest : null;
  }

  /** The page of a thread, if it is loaded. */
  of(thread: string): Guest {
    const guest = this.find(thread);
    if (!guest) throw "this thread has no page open";
    return guest;
  }

  /** `site` is an origin. What only goes over TLS counts too: the site sends who comes there. */
  async hasCookies(jar: string, site: string): Promise<boolean> {
    const { cookies } = this.session(jar);
    return (await cookies.get({ url: site.replace(/^http:/, "https:") })).length > 0 || (await cookies.get({ url: site })).length > 0;
  }

  /** Lets the window's page have the browser's pages in it, and nothing else. */
  watch(window: WebContents): void {
    window.on("will-attach-webview", (event, preferences: WebPreferences, params) => {
      const { partition, src } = params;
      if (!isBrowserPartition(partition) || !this.prepared.has(partition) || !isPageUrl(src ?? "")) {
        event.preventDefault();
        return;
      }
      lockGuestPreferences(preferences, partition);
    });
    window.on("did-attach-webview", (_, contents) => {
      const { id } = contents;
      this.guests.set(id, new Guest(contents, this.send, () => this.shortcuts));
      contents.once("destroyed", () => {
        const thread = this.guests.get(id)?.thread;
        this.guests.delete(id);
        if (thread) this.closed(thread, id);
      });
    });
  }

  /**
   * A window that is minimized or covered draws nothing, and neither do the pages in it. While an
   * agent works with one, both go on.
   */
  keepDrawing(thread: string, on: boolean): void {
    if (on) this.drawn.add(thread);
    else this.drawn.delete(thread);
    const contents = this.find(thread)?.contents;
    contents?.setBackgroundThrottling(!on);
    contents?.hostWebContents?.setBackgroundThrottling(this.drawn.size === 0);
  }

  /** The session with the cookies of `jar` (`cookieJar` in `shared.mts`). */
  session(jar: string): Session {
    return session.fromPartition(this.prepare(jar));
  }

  /** Sets up the session before a page of it is made. */
  prepare(jar: string): string {
    const partition = browserPartition(jar);
    if (this.prepared.has(partition)) return partition;
    this.restrict(session.fromPartition(partition));
    this.prepared.add(partition);
    return partition;
  }

  private restrict(pages: Session): void {
    pages.setPermissionRequestHandler((_, permission, grant) => grant(mayGuestUse(permission)));
    pages.setPermissionCheckHandler((_, permission) => mayGuestUse(permission));
    pages.setDevicePermissionHandler(() => false);
    pages.setDisplayMediaRequestHandler((_, answer) => answer({}));
    // Sites serve their ordinary pages to an ordinary Chrome.
    pages.setUserAgent(pages.getUserAgent().replace(/ (Electron|qcc[\w-]*)\/\S+/g, ""));
    pages.on("will-download", (event, item) => {
      // Asks where to save, and only for what the user clicked.
      if (!item.hasUserGesture()) return event.preventDefault();
      item.setSaveDialogOptions({ defaultPath: join(app.getPath("downloads"), item.getFilename()) });
    });
    const told = (contents: number | undefined, text: string, url: string) => {
      if (contents !== undefined && !url.endsWith("/favicon.ico")) this.guests.get(contents)?.problem("request", text, url);
    };
    pages.webRequest.onCompleted(({ statusCode, method, url, webContentsId }) => {
      if (statusCode >= 400) told(webContentsId, `${method} ${statusCode}`, url);
    });
    pages.webRequest.onErrorOccurred(({ error, method, url, webContentsId, resourceType }) => {
      // A page that does not open says so itself; what was called off is no failure.
      if (resourceType === "mainFrame" || /ERR_(ABORTED|CACHE_MISS)$/.test(error)) return;
      told(webContentsId, `${method} ${error.replace(/^net::/, "")}`, url);
    });
  }

  /** The window says which thread the page in its element belongs to. */
  bind(window: WebContents | undefined, thread: string, id: number): void {
    const contents = webContents.fromId(id);
    const guest = this.guests.get(id);
    if (!guest || !contents || contents.hostWebContents !== window) throw "no such page";
    for (const other of this.guests.values()) if (other.thread === thread) other.thread = null;
    guest.thread = thread;
    guest.tell();
  }

  setShortcuts(shortcuts: readonly string[]): void {
    this.shortcuts = shortcuts;
  }

  async clear(jar: string): Promise<void> {
    const pages = this.session(jar);
    await Promise.all([pages.clearStorageData(), pages.clearCache(), pages.clearAuthCache()]);
    this.reload(jar, () => true);
  }

  /** Loads the pages anew that `which` says of their hosts, once their cookies are others. */
  reload(jar: string, which: (host: string) => boolean): void {
    const pages = this.session(jar);
    for (const { contents } of this.guests.values()) {
      const url = contents.session === pages ? contents.getURL() : "";
      if (URL.canParse(url) && which(new URL(url).hostname)) contents.reload();
    }
  }

  /**
   * Erases a jar for good. The window lets its pages go by itself; one that stays is closed, as it
   * would write into what is being erased.
   */
  async erase(jar: string): Promise<void> {
    const pages = this.session(jar);
    const open = () => [...this.guests.values()].filter(({ contents }) => contents.session === pages);
    for (let waited = 0; open().length > 0 && waited < LEAVE_MS; waited += 50) await new Promise((done) => setTimeout(done, 50));
    for (const { contents } of open()) contents.close();
    await Promise.all([pages.clearStorageData(), pages.clearCache(), pages.clearAuthCache()]);
    await pages.cookies.flushStore();
  }
}

type Args = Record<string, unknown>;

function text(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw `${key} is not a string`;
  return value;
}

function number(args: Args, key: string): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw `${key} is not a number`;
  return value;
}

function box(value: unknown): Box | null {
  if (value === null || value === undefined) return null;
  const args = value as Args;
  return { x: number(args, "x"), y: number(args, "y"), width: number(args, "width"), height: number(args, "height") };
}

/** What the window's page may ask about the browser's pages. */
export function browserCommands(guests: Guests, agents: Agents, window: () => WebContents | undefined): Record<string, (args: Args) => unknown> {
  const page = (args: Args) => guests.of(text(args, "thread"));
  return {
    browser_prepare: (args) => guests.prepare(text(args, "jar")),
    browser_bind: (args) => guests.bind(window(), text(args, "thread"), number(args, "contents")),
    browser_load: (args) => {
      const url = text(args, "url");
      if (!isPageUrl(url)) throw `not a page to open: ${url}`;
      const guest = page(args);
      // Who uses the bar has the page: the agent would find itself elsewhere.
      agents.takeOver(text(args, "thread"));
      guest.load(url);
    },
    browser_go: (args) => {
      const guest = page(args);
      agents.takeOver(text(args, "thread"));
      guest.go(text(args, "action"));
    },
    browser_find: (args) => page(args).find(text(args, "text").slice(0, 500), args.forward !== false, args.next === true),
    browser_scheme: (args) => {
      const scheme = text(args, "scheme");
      if (scheme !== "system" && scheme !== "light" && scheme !== "dark") throw "no such color scheme";
      return page(args).setScheme(scheme);
    },
    browser_devtools: (args) => {
      const { contents } = page(args);
      if (contents.isDevToolsOpened()) contents.closeDevTools();
      // Beside the page there is no room for them, and Electron docks them only in windows.
      else contents.openDevTools({ mode: "detach" });
    },
    browser_inspect: (args) => page(args).inspect(number(args, "x"), number(args, "y")),
    browser_source: (args) => page(args).source(number(args, "x"), number(args, "y")),
    browser_scroll: (args) =>
      page(args).scroll(number(args, "x"), number(args, "y"), number(args, "byX"), number(args, "byY")),
    browser_drawn: (args) => page(args).drawn(),
    browser_still: async (args) => {
      const [part, contents] = [box(args.box), window()];
      if (!part || !contents) throw "no part of the window";
      const image = await within(contents.capturePage());
      const { width, height } = image.getSize();
      const { x, y } = part;
      const cut = { x, y, width: Math.min(part.width, width - x), height: Math.min(part.height, height - y) };
      if (x < 0 || y < 0 || cut.width <= 0 || cut.height <= 0) throw "this is not in the window";
      return picture(image.crop(cut));
    },
    browser_capture: (args) => page(args).capture(box(args.box)),
    browser_clear_problems: (args) => page(args).clearProblems(),
    browser_clear: (args) => guests.clear(text(args, "jar")),
    browser_shortcuts: (args) => {
      const { shortcuts } = args;
      if (!Array.isArray(shortcuts) || !shortcuts.every((each) => typeof each === "string")) throw "no list of shortcuts";
      guests.setShortcuts(shortcuts.slice(0, 200));
    },
    browser_agents: () => agents.states(),
    browser_take_over: (args) => agents.takeOver(text(args, "thread")),
    browser_hand_back: (args) => agents.handBack(text(args, "thread"), text(args, "note").slice(0, 2000)),
    browser_close: (args) => agents.closed(text(args, "thread")),
    browser_dismiss: (args) => agents.dismiss(text(args, "thread")),
    browser_answer_site: (args) => {
      const answer = text(args, "answer");
      if (answer !== "thread" && answer !== "always" && answer !== "deny") throw "no such answer";
      agents.answerSite(text(args, "thread"), number(args, "question"), answer);
    },
  };
}
