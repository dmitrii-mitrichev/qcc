// Agents at work on their threads' pages. A command comes from the daemon with a number and is
// answered by it; one thread's commands run one after another. The rules are here: which tab a
// command is for, which sites the agent may use, and who acts on a page, the agent or the user. How
// it is done is in `drive.cts`.

import type {
  PageAgent, PageFailure, PageProblem, PageRef, Picture, SiteAnswer, SiteQuestion, ThreadAgent, ThreadPage, ThreadPages, WindowRequest,
} from "./bridge.cjs";
import type { Command, Outcome, Report, Request, Tab as ListedTab } from "./commands.cjs";
import * as drive from "./drive.cjs";
import type { Box } from "./inspect.cjs";
import { type Permissions, type Place, isFree, samePlace, siteOf } from "./permissions.cjs";
import { RefNumbers, Refs } from "./snapshot.cjs";
import { type Moved, handBackMessage, sameAddress, toAddress } from "./shared.mjs";

/** A thread's page as an agent's command needs it; `Guest` is one. */
export interface AgentPage extends drive.Drivable {
  readonly id: number;
  url(): string;
  title(): string;
  failure(): PageFailure | null;
  isCrashed(): boolean;
  problemsNow(): readonly PageProblem[];
  /** Goes up whenever the page is left for another. */
  documents(): number;
  /** Where a step through the history leads; null for nowhere. */
  historyUrl(step: -1 | 1): string | null;
  /** Resolves when the page is there or has failed. */
  open(url: string): Promise<void>;
  go(action: "back" | "forward" | "reload" | "reload-all"): void;
  /** From here on the agent acts on the page, or null: nobody but the user does. */
  hold(by: Holder | null): Promise<void>;
  /** Only where the page goes is watched, until the user does something there. */
  watch(by: Holder | null): void;
  /** It has a window of its own, as it goes on speaking with the page that opened it. */
  readonly apart: boolean;
  isGone(): boolean;
  close(): void;
  /** What the agent does next may open a tab, as a click may. */
  allowOpening(): void;
  capture(box: Box | null): Promise<Picture>;
  /** The keys the user presses go back to where they type, the window or a page, while the agent has this one's focus. */
  borrowFocus(from: PageRef | null): () => void;
}

export type Holder = {
  /** Whether the page may go there. */
  mayGo(url: string): boolean;
  /** It wanted to go where it may not, and stayed. */
  stopped(url: string): void;
  /** A dialog of the page: whether to say yes to it. */
  dialog(kind: string): boolean;
  /**
   * What the agent did opens another page: in a tab still to be made, or in `popup`, which waits for
   * the address. Whoever is to watch where that one goes.
   */
  opens(url: string, popup: AgentPage | null): Holder;
};

export type Surroundings = {
  /** The profile a thread of a project uses now, by the user's choice. */
  profileOf: (thread: string, project: string) => string;
  /** Why no agent may use pages with this profile; null if one may. */
  closed: (profile: string) => string | null;
  /** Null when it is not loaded, or has other cookies than the place's. */
  page: (place: Place, page: string) => AgentPage | null;
  permissions: Permissions;
  hasCookies: (place: Place, site: string) => Promise<boolean>;
  ask: (request: WindowRequest) => Promise<unknown>;
  tell: (agent: ThreadAgent) => void;
  /** A message of the user's to the thread, into the running turn where its agent takes that. */
  send: (thread: string, text: string) => Promise<unknown>;
  answer: (request: number, outcome: Outcome) => void;
};

const TAKEN =
  "the user took over the page. Do not go around that: go on with what does not need the page, in another tab if you like, or end your turn and say " +
  "what is left to do there; a message tells you if they hand it back. Reading it still works (snapshot, screenshot, console, wait)";

const SWITCHED =
  "the user switched this page to another browser profile, with other cookies and sign-ins, and has the page now. What you " +
  "were doing was cut short. Go on with what does not need the page, or end your turn and say what is left to do there; a " +
  "message tells you if they hand it back. Reading the page still works, but sites may have to be allowed anew";

const CLOSED_BY_USER =
  "the user closed this page. Go on without it; open one again (`qcc browser open <address>`) only if what they asked for " +
  "cannot be done otherwise. `qcc browser tabs` lists what else is open";

const NO_PAGE = "this thread has no page open. Open one: `qcc browser open <address>`";

/** These leave the page as it is, and work while the user has it. */
const READS: ReadonlySet<Command["do"]> = new Set(["status", "tabs", "use", "snapshot", "screenshot", "console", "wait"]);
/** With a page that did not open. */
const STILL_WORKS: ReadonlySet<Command["do"]> = new Set(["use", "wait", "reload", "back", "forward", "size"]);
/** Of the time the daemon waits, kept to say how it ended before the daemon does. */
const RESERVE_MS = 1500;
const LOAD_MS = 30_000;
/** For what a click sets off to begin. */
const SETTLE_MS = 120;
/** A page led from site to site is asked about each, but not for ever. */
const MAX_HOPS = 5;
/** The pointer is seen to move there before it presses. */
const POINTER_MS = 180;
const SLEEP_AFTER_MS = 8000;
/** A command from outside a turn has no end of a turn to let go of the page. */
const IDLE_MS = 10_000;
const IDLE_TAKEN_MS = 60_000;
const IDLE_ASKED_MS = 300_000;
const ENDED = "the turn ended, and the page went back to the user";
const ARCHIVED = "the thread was archived";

/** Of a page the user has in place of the agent. */
type Taken = {
  /** Where it was when they got it; empty if the thread had no page yet. */
  url: string;
  /**
   * A command of the agent's was refused or cut short, or it was told that it has not the page: the
   * page waits for the user. Not so any more once what kept the agent from it has lost its meaning.
   */
  hindered: boolean;
  /** The turn is over, and the page waits for the user to hand it back. */
  ended: boolean;
};

/** A page the agent's click opened, until the command that did it has seen to it. */
type Opening = { url: string; popup: AgentPage | null; watched: Watched };

/** What is heard of a page that is watched. */
type Watched = Pick<Tab, "stopped" | "dialogs" | "openings">;

/** One page of a thread, as far as the agent has to do with it. */
class Tab {
  control: PageAgent["control"] | null = null;
  cursor: PageAgent["cursor"] = null;
  presses = 0;
  /** While `control` is the user's. */
  taken: Taken | null = null;
  /** Where the page wanted to go and may not yet. */
  stopped: { url: string; from: string } | null = null;
  readonly dialogs: string[] = [];
  readonly openings: Opening[] = [];
  document: string | null = null;
  held: AgentPage | null = null;
  /** `held` is held in full, not only watched. */
  entered = false;
  sleeping: NodeJS.Timeout | null = null;
  /** The tab whose page opened this one's window. */
  opener: string | null = null;

  constructor(
    readonly page: string,
    readonly refs: Refs,
  ) {}
}

class Session {
  readonly tabs = new Map<string, Tab>();
  readonly refs = new RefNumbers();
  /** The tab commands are for, once one was chosen; until the end of the turn. */
  current: string | null = null;
  question: SiteQuestion | null = null;
  /** Whose cookies the last command was for. */
  place: Place | null = null;
  /** Settles the wait for the answer to `question`. */
  answered: ((answer: SiteAnswer) => void) | null = null;
  /** Sites the user refused, until the turn ends. */
  readonly refused = new Set<string>();
  accept = false;
  queue: Promise<void> = Promise.resolve();
  /** `page`: the tab it is about; null while there is none yet. */
  running: { stop: AbortController; reads: boolean; page: string | null } | null = null;
  /** The user has closed the tab the agent was on, and it has not gone to another in this turn. */
  closed = false;
  /** Goes up with the end of a turn. */
  turns = 0;
  idle: NodeJS.Timeout | null = null;

  constructor(readonly thread: string) {}

  tab(page: string): Tab {
    let tab = this.tabs.get(page);
    if (!tab) this.tabs.set(page, (tab = new Tab(page, new Refs(page, this.refs))));
    return tab;
  }

  /** The one the agent acts on. */
  get acting(): Tab | null {
    return [...this.tabs.values()].find(({ control }) => control === "agent") ?? null;
  }
}

type Run = {
  session: Session;
  /** Stays as it was when the command began: a run is stopped when the user chooses another profile. */
  place: Place;
  command: Command;
  deadline: number;
  signal: AbortSignal;
  /** The tab the command is about, for the answer to name. */
  tab: Tab | null;
  /** How many tabs the thread has. */
  count: number;
  /** What the page has opened meanwhile, in our words. */
  opened: string[];
};

const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);

/** Without what may hold a token: the query, the fragment and a name with a password. */
function bare(url: string): string {
  const { origin, pathname } = new URL(url);
  const address = `${origin}${pathname}`;
  return address.length > 500 ? `${address.slice(0, 500)}…` : address;
}

/** With the scheme only where it matters: it is not encrypted. */
const named = (site: string): string => (site.startsWith("https://") ? hostOf(site) : site);

export class Agents {
  private readonly sessions = new Map<string, Session>();
  private readonly requests = new Map<number, AbortController>();
  private nextQuestion = 1;

  constructor(private readonly around: Surroundings) {}

  private session(thread: string): Session {
    let session = this.sessions.get(thread);
    if (!session) this.sessions.set(thread, (session = new Session(thread)));
    return session;
  }

  private tell(session: Session): void {
    this.around.tell(this.state(session));
  }

  private state(session: Session): ThreadAgent {
    const pages = [...session.tabs.values()].flatMap((tab): PageAgent[] => {
      const { page, control, cursor, presses } = tab;
      return control ? [{ page, control, cursor, presses, dismissible: this.dismissible(session, tab) }] : [];
    });
    return { thread: session.thread, pages, question: session.question };
  }

  private dismissible({ question }: Session, { page, control, taken }: Tab): boolean {
    return control === "user" && taken?.ended === true && !taken.hindered && question?.page !== page;
  }

  /** For a window that has just opened. */
  states(): ThreadAgent[] {
    return [...this.sessions.values()].map((session) => this.state(session)).filter(({ pages, question }) => pages.length > 0 || question);
  }

  // ----- requests of the daemon -----

  request(request: Request): void {
    const session = this.session(request.thread_id);
    const stop = new AbortController();
    const { turns } = session;
    const deadline = performance.now() + Math.max(500, request.timeout_ms - RESERVE_MS);
    this.requests.set(request.request, stop);
    const run = async () => {
      if (session.idle) clearTimeout(session.idle);
      session.idle = null;
      session.running = { stop, reads: READS.has(request.command.do), page: null };
      const begun: Omit<Run, "place"> = {
        session, command: request.command, deadline, signal: stop.signal, tab: null, count: 1, opened: [],
      };
      let outcome: Outcome;
      try {
        outcome = await this.unlessStopped(stop.signal, this.perform(begun));
        if (outcome.outcome === "done") outcome = { ...outcome, report: this.named(begun, outcome.report) };
      } catch (error) {
        const which = begun.tab && begun.count > 1 ? `tab ${begun.tab.page}: ` : "";
        outcome = { outcome: "failed", message: `${which}${messageOf(error)}` };
      }
      session.running = null;
      session.accept = false;
      if (this.requests.delete(request.request)) this.around.answer(request.request, outcome);
      this.rest(session, request.in_turn && session.turns === turns);
    };
    // One command at a time: a second would act on a page the first is still changing.
    session.queue = session.queue.then(() => (stop.signal.aborted ? undefined : run()));
  }

  /** Every answer says which tab it is about. */
  private named({ tab, count, opened }: Pick<Run, "tab" | "count" | "opened">, report: Report): Report {
    return { ...report, message: [report.message, ...opened].join(" "), ...(tab && { tab: { id: tab.page, of: count } }) };
  }

  /** Nobody waits for it any more. */
  cancelled(request: number): void {
    const stop = this.requests.get(request);
    this.requests.delete(request);
    stop?.abort("nobody waits for this");
  }

  /** The agent's turn is over: the pages are the user's again, and the next one begins with what they look at. */
  done(thread: string): void {
    const session = this.sessions.get(thread);
    if (!session) return;
    session.turns++;
    session.closed = false;
    session.current = null;
    session.running?.stop.abort(ENDED);
    this.lapse(session);
  }

  /** The daemon is gone, and with it everyone who asked. */
  reset(): void {
    for (const request of [...this.requests.keys()]) this.cancelled(request);
    for (const session of this.sessions.values()) this.lapse(session);
  }

  // ----- what the user does -----

  takeOver(thread: string, page: string): void {
    const session = this.sessions.get(thread);
    const tab = session?.tabs.get(page);
    if (!session || tab?.control !== "agent") return;
    const taken = { url: this.addressOf(session, tab), hindered: false, ended: false };
    tab.taken = taken;
    tab.control = "user";
    tab.cursor = null;
    const { running } = session;
    // A command that only reads goes on, unless it waits for an answer nobody will give now.
    if (running?.page === page && (!running.reads || session.question)) {
      taken.hindered = true;
      running.stop.abort(TAKEN);
    }
    if (session.question?.page === page) this.drop(session);
    this.letGo(tab);
    this.tell(session);
  }

  /**
   * Gives the page back and tells the agent so, with what the user says about it. The message is the
   * only way the agent hears of it: in a running turn it is steered or queued, after one it starts
   * the next, and none of these loses it.
   */
  async handBack(thread: string, page: string, note: string): Promise<void> {
    const session = this.sessions.get(thread);
    const tab = session?.tabs.get(page);
    const taken = tab?.taken;
    if (!session || !tab || !taken || tab.control !== "user") return;
    // It may have gone on in another tab meanwhile, and is not taken from there.
    const here = session.current === null || session.current === page;
    const text = handBackMessage(page, here, note.trim(), this.moved(session, tab, taken.url));
    // Before it is sent: the agent may act on the page as soon as it reads it.
    tab.taken = null;
    tab.control = here && !taken.ended ? "agent" : null;
    tab.refs.clear();
    const before = session.current;
    if (here) session.current = page;
    const { turns } = session;
    try {
      await this.around.send(thread, text);
    } catch (error) {
      // Not heard of: it stays the user's, to try again, unless they have taken it anew.
      if (!tab.taken) {
        this.letGo(tab);
        tab.control = "user";
        tab.taken = { ...taken, ended: taken.ended || session.turns !== turns };
        session.current = before;
      }
      throw error;
    } finally {
      this.tell(session);
    }
  }

  /**
   * The user has written to the thread from this window. A page that waited for them after a turn
   * waits no longer, as the next turn is theirs and may need it; what they have begun to write to go
   * with handing it back stays. An agent that is at no page begins with the one this message is about.
   */
  userWrote(thread: string): void {
    const session = this.sessions.get(thread);
    if (!session) return;
    if (!session.acting && !session.running) session.current = null;
    for (const { taken } of session.tabs.values()) if (taken?.ended) this.unhinder(session, taken);
  }

  /** The window has nothing written under a page that nothing else holds. */
  dismiss(thread: string, page: string): void {
    const session = this.sessions.get(thread);
    const tab = session?.tabs.get(page);
    if (!session || !tab) return;
    if (this.dismissible(session, tab)) this.releaseTab(tab);
    // The window has taken the line away already: it is told what stays.
    this.tell(session);
  }

  archived(thread: string): void {
    const session = this.sessions.get(thread);
    if (!session) return;
    session.current = null;
    session.running?.stop.abort(ARCHIVED);
    this.release(session);
  }

  /** The user closes the page: whatever the agent was doing with it is over. The other tabs live on. */
  closed(thread: string, page: string): void {
    const session = this.sessions.get(thread);
    const tab = session?.tabs.get(page);
    if (!session || !tab) return;
    if (session.current === page || session.running?.page === page) session.closed = true;
    this.forget(session, tab);
    if (session.running?.page === page) session.running.stop.abort(CLOSED_BY_USER);
    if (session.question?.page === page) this.drop(session);
    this.tell(session);
  }

  private forget(session: Session, tab: Tab): void {
    this.releaseTab(tab, false);
    session.tabs.delete(tab.page);
    if (session.current === tab.page) session.current = null;
  }

  private addressOf(session: Session, tab: Tab): string {
    const page = tab.held ?? (session.place ? this.around.page(session.place, tab.page) : null);
    return page?.url() ?? "";
  }

  /** What became of the address while the user had the page. Handing it back allows no site. */
  private moved({ place }: Session, { page }: Tab, was: string): Moved {
    if (!place) return null;
    const now = this.around.page(place, page)?.url() ?? "";
    if (was === "" || now === "" || was === now) return null;
    const shown = (url: string) => {
      if (url === "about:blank") return "a blank page";
      return this.around.permissions.allows(place, url) ? `\`${bare(url)}\`` : "another site";
    };
    const moved = { was: shown(was), now: shown(now) };
    return moved.was === moved.now ? "unshown" : moved;
  }

  answerSite(thread: string, id: number, answer: SiteAnswer): void {
    const session = this.sessions.get(thread);
    if (!session?.question || session.question.id !== id) throw "this question is no longer open";
    const { site } = session.question;
    const { place } = session;
    // A thread may have been moved to another project meanwhile.
    if (!place || place.profile !== this.around.profileOf(thread, place.project)) throw "this question is no longer open";
    if (answer === "deny") session.refused.add(site);
    else this.around.permissions.allow(place, site, answer);
    session.question = null;
    session.answered?.(answer);
    session.answered = null;
    this.tell(session);
  }

  /**
   * The user has changed the profiles or who uses them. An agent's work was for the cookies it began
   * with: where they are others now its pages go to the user, and no answer, permission or refusal
   * given for the old ones is taken for the new.
   */
  profilesChanged(): void {
    for (const session of this.sessions.values()) {
      const { place } = session;
      if (!place) continue;
      const profile = this.around.profileOf(place.thread, place.project);
      const closed = this.around.closed(profile);
      if (profile !== place.profile) {
        this.switched(session, { ...place, profile });
        // What the agent was kept from after its turn was the page of the old cookies.
        for (const { taken } of session.tabs.values()) if (taken?.ended) this.unhinder(session, taken);
      }
      if (closed === null) continue;
      session.running?.stop.abort(closed);
      this.release(session);
    }
  }

  private switched(session: Session, place: Place): void {
    const { running } = session;
    const before = [...session.tabs.values()].map((tab) => ({ tab, url: this.addressOf(session, tab) }));
    session.place = place;
    session.refused.clear();
    // Reading too: what was read would be of the old page.
    running?.stop.abort(SWITCHED);
    for (const { tab, url } of before) {
      tab.refs.clear();
      if (tab.control) {
        tab.taken ??= { url, hindered: false, ended: false };
        tab.taken.hindered ||= running?.page === tab.page;
        tab.control = "user";
      }
      tab.cursor = null;
      this.letGo(tab);
    }
    this.drop(session);
    this.tell(session);
  }

  /** A page is gone, with whatever was done to it. */
  gone(thread: string, page: string, id: number, apart: boolean): void {
    const session = this.sessions.get(thread);
    const tab = session?.tabs.get(page);
    if (!session || !tab) return;
    if (apart) {
      this.leaveWindow(session, tab);
      return this.tell(session);
    }
    // Closed, not made anew: nothing of the agent's waits for it any more.
    if (tab.taken?.ended && session.place && !this.around.page(session.place, page)) this.unhinder(session, tab.taken);
    if (tab.held?.id !== id) return;
    tab.held = null;
    tab.refs.clear();
  }

  /** A window that is closed is gone for good, and the agent is back at the page that opened it. */
  private leaveWindow(session: Session, tab: Tab): void {
    const { opener } = tab;
    const here = session.current === tab.page;
    this.forget(session, tab);
    if (here && opener !== null && session.tabs.has(opener)) session.current = opener;
  }

  // ----- control -----

  private letGo(tab: Tab): void {
    const { held } = tab;
    tab.held = null;
    tab.entered = false;
    tab.stopped = null;
    tab.dialogs.length = 0;
    tab.openings.length = 0;
    void held?.hold(null).catch(() => {});
  }

  private releaseTab(tab: Tab, sleep = true): void {
    tab.control = null;
    tab.taken = null;
    tab.cursor = null;
    this.letGo(tab);
    if (tab.sleeping) clearTimeout(tab.sleeping);
    tab.sleeping = null;
    if (sleep) this.sleepSoon(tab, 0);
  }

  private release(session: Session): void {
    this.rested(session);
    const told = session.question !== null || this.state(session).pages.length > 0;
    for (const tab of session.tabs.values()) this.releaseTab(tab);
    this.drop(session);
    if (told) this.tell(session);
  }

  private rested(session: Session): void {
    if (session.idle) clearTimeout(session.idle);
    session.idle = null;
    session.refused.clear();
  }

  /**
   * The agent is through with its pages. One the user has is not taken from under their hands: it
   * stays theirs if the agent waits for it, or if the window finds something written under it.
   */
  private lapse(session: Session): void {
    this.rested(session);
    const told = session.question !== null || this.state(session).pages.length > 0;
    for (const tab of session.tabs.values()) {
      if (tab.control === "user" && tab.taken) {
        tab.taken.ended = true;
        this.sleepSoon(tab, 0);
      } else {
        this.releaseTab(tab);
      }
    }
    this.drop(session);
    if (told) this.tell(session);
  }

  private hinder(session: Session, { taken }: Tab): void {
    if (!taken || taken.hindered) return;
    taken.hindered = true;
    if (taken.ended) this.tell(session);
  }

  private unhinder(session: Session, taken: Taken): void {
    taken.hindered = false;
    this.tell(session);
  }

  /**
   * The user has the tab again, but what the agent has set off there, or does in a window that page has
   * opened, may still lead it to a site it may not use. So it is watched until the turn ends or the
   * user does something there.
   */
  private leave(session: Session, tab: Tab): void {
    const { held } = tab;
    this.releaseTab(tab);
    if (!held || !session.place || held.isGone()) return;
    tab.held = held;
    held.watch(this.holder(session, session.place, tab, held));
  }

  /** The agent goes on in this tab and leaves the one it was on to the user. */
  private goTo(session: Session, tab: Tab): void {
    session.current = tab.page;
    session.closed = false;
    if (session.running) session.running.page = tab.page;
    const { acting } = session;
    if (acting === tab || (tab.control === "user" && acting === null)) return;
    if (acting) this.leave(session, acting);
    tab.control ??= "agent";
    this.tell(session);
  }

  private drop(session: Session): void {
    session.question = null;
    session.answered = null;
  }

  private rest(session: Session, inTurn: boolean): void {
    if (session.idle) clearTimeout(session.idle);
    session.idle = null;
    const tabs = [...session.tabs.values()];
    for (const tab of tabs) if (tab.held || tab.control) this.sleepSoon(tab, SLEEP_AFTER_MS);
    // A page that waits for the user does so however long it takes.
    const waits = tabs.filter(({ control, taken }) => control !== null && !taken?.ended);
    if (inTurn || (waits.length === 0 && !session.question)) return;
    const taken = waits.some(({ control }) => control === "user");
    session.idle = setTimeout(() => this.lapse(session), session.question ? IDLE_ASKED_MS : taken ? IDLE_TAKEN_MS : IDLE_MS);
  }

  private sleepSoon(tab: Tab, after: number): void {
    const session = [...this.sessions.values()].find(({ tabs }) => tabs.get(tab.page) === tab);
    if (tab.sleeping) clearTimeout(tab.sleeping);
    tab.sleeping = !session ? null : setTimeout(() => {
      tab.sleeping = null;
      if (session.running?.page !== tab.page) void this.around.ask({ ask: "sleep", thread: session.thread, page: tab.page }).catch(() => {});
    }, after);
  }

  /** Whoever waits is told at once, whatever the command is stuck in. */
  private unlessStopped<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
    work.catch(() => {});
    return new Promise((done, fail) => {
      const stop = () => fail(signal.reason);
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      work.then(done, fail).finally(() => signal.removeEventListener("abort", stop));
    });
  }

  // ----- sites -----

  /** Returns once the agent may use the site of `url`; throws when it may not. */
  private async permit({ session, place, deadline, signal, tab }: Run, url: string, reason: SiteQuestion["reason"], from: string | null = null): Promise<void> {
    signal.throwIfAborted();
    const closed = this.around.closed(place.profile);
    if (closed !== null) throw closed;
    if (this.around.permissions.allows(place, url)) return;
    const site = siteOf(url);
    if (site === null) throw "only http and https pages can be used";
    const refusal =
      reason === "led"
        ? `the page wanted to go on to ${named(site)}, and the user did not allow that site. The page stayed where it was`
        : reason === "opened"
          ? `the page wanted to open ${named(site)} in a new tab, and the user did not allow that site. Nothing was opened`
        : `the user did not allow ${named(site)} for this thread. Do not try again or go around it; ask them in your reply if you need it`;
    if (session.refused.has(site)) throw refusal;

    if (session.question?.site !== site) {
      const cookies = await this.around.hasCookies(place, site).catch(() => false);
      signal.throwIfAborted();
      session.question = { id: this.nextQuestion++, page: tab?.page ?? null, site, reason, from, cookies, profile: place.profile };
      this.tell(session);
    }
    let late: NodeJS.Timeout | undefined;
    const answer = await this.unlessStopped(
      signal,
      new Promise<SiteAnswer | null>((done) => {
        session.answered = done;
        late = setTimeout(() => done(null), Math.max(0, deadline - performance.now()));
      }),
    ).finally(() => clearTimeout(late));
    if (answer === null) {
      throw (
        `the user has not answered yet whether you may use ${named(site)}. The question stays in the app until your turn ends: ` +
        "try the command again later, or go on without the site"
      );
    }
    if (answer === "deny") throw refusal;
  }

  // ----- running a command -----

  /** The same page, but nothing more is done to it once the run is stopped. */
  private guarded(page: AgentPage, signal: AbortSignal): AgentPage {
    const calls = new Set(["cdp", "ask", "key", "insertText", "open", "go", "allowOpening"]);
    return new Proxy(page, {
      get: (target, name) => {
        const value = Reflect.get(target, name) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (calls.has(String(name))) signal.throwIfAborted();
          return (value as (...args: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  }

  private async perform(begun: Omit<Run, "place">): Promise<Outcome> {
    const { session, command, signal } = begun;
    const { thread } = session;
    const about = (await this.around.ask({ ask: "pages", thread })) as ThreadPages;
    signal.throwIfAborted();
    const place = { thread, project: about.project, profile: this.around.profileOf(thread, about.project) };
    // The same object, as it says to the end which tab the command was about.
    const run: Run = Object.assign(begun, { place, count: about.pages.length });
    // A thread moved to another project: a question or a refusal was for the cookies of the old one.
    if (session.place && !samePlace(session.place, place)) {
      session.refused.clear();
      this.drop(session);
    }
    session.place = place;
    if (session.current !== null && !about.pages.some(({ page }) => page === session.current)) session.current = null;
    const closed = this.around.closed(place.profile);
    if (closed !== null) throw closed;
    switch (command.do) {
      case "tabs":
        return done(this.list(run, about));
      case "status":
        return done(await this.status(run, about));
      case "open":
        return done(await this.openAddress(run, about, command));
      case "close":
        return done(await this.close(run, about, command.tab ?? null));
      case "use":
        return this.inTab(run, this.tabNamed(about, command.tab));
      default: {
        if (session.closed) throw CLOSED_BY_USER;
        const page = this.pick(session, about, command);
        if (!page) throw NO_PAGE;
        return this.inTab(run, page);
      }
    }
  }

  /**
   * The tab a command is for: the one the agent is on. Before it is on any, the one its ref is of,
   * the one the user's message has a card of, and else what the user looks at.
   */
  private pick(session: Session, about: ThreadPages, command: Command): ThreadPage | null {
    const { element } = command as { element?: string | null };
    const wanted = [session.current, element ? session.refs.pageOf(element) : null, about.card, about.shown];
    for (const page of wanted) {
      const found = page === null ? undefined : about.pages.find((each) => each.page === page);
      if (found) return found;
    }
    return null;
  }

  private tabNamed(about: ThreadPages, named: string): ThreadPage {
    const page = /^\W*(?:tab\s*)?(\d+)\W*$/i.exec(named)?.[1];
    const found = about.pages.find((each) => each.page === page);
    if (found) return found;
    throw about.pages.length === 0 ? NO_PAGE : `there is no such tab. \`qcc browser tabs\` lists them with their numbers`;
  }

  /** Runs a command on a page that is open, after loading it if it is not. */
  private async inTab(run: Run, { page, url, loaded }: ThreadPage): Promise<Outcome> {
    const { session, place, command } = run;
    const tab = (run.tab = session.tab(page));
    if (tab.control === "user" && !READS.has(command.do)) {
      if (session.running) session.running.page = page;
      this.hinder(session, tab);
      throw TAKEN;
    }
    this.goTo(session, tab);
    // A thread moved to another project has a page of the old one's, with its cookies.
    let guest = loaded ? this.around.page(place, page) : null;
    try {
      if (!guest) {
        if (url === "") throw run.count > 1 ? `it is empty. Open an address: \`qcc browser open <address>\`` : NO_PAGE;
        await this.permit(run, url, "read");
        guest = await this.enter(run, tab, (await this.make(run, page, url)).guest);
        await this.load(run, tab, guest, url);
      }
      if (guest.isCrashed() && command.do !== "reload") throw "the page crashed. `qcc browser reload` opens it again";
      // Going back tells nothing of the page it leaves, which may be one the user refused.
      if (command.do !== "back" && command.do !== "forward") await this.permit(run, guest.url(), "read");
      guest = await this.enter(run, tab, guest);
      if (guest.failure() && !STILL_WORKS.has(command.do)) await this.arrived(guest, "");
      return await this.act(run, tab, guest);
    } catch (error) {
      if (guest?.apart && guest.isGone() && !run.signal.aborted) return done(this.windowClosed(run, tab));
      // The user refused it, or has not answered: it is theirs and stays free for them.
      if (!tab.held && tab.control === "agent") {
        this.releaseTab(tab);
        this.tell(session);
      }
      throw error;
    }
  }

  private windowClosed(run: Run, tab: Tab): Report {
    const { session } = run;
    const { opener } = tab;
    this.leaveWindow(session, tab);
    this.tell(session);
    run.count--;
    run.tab = session.current === null ? null : (session.tabs.get(session.current) ?? null);
    const back = opener !== null && session.current === opener ? ` You are on tab ${opener} again, whose page had opened it.` : "";
    return { message: `The window of tab ${tab.page} was closed, as windows for signing in do once they are done.${back}` };
  }

  /** `page`: null for one more tab, of the agent's own. A new element is blank: its address is loaded where redirects are watched. */
  private async make(run: Run, page: string | null, url: string): Promise<{ page: string; guest: AgentPage }> {
    const { place } = run;
    const made = (await this.around.ask({ ask: "make", thread: place.thread, page, url })) as string;
    if (page === null) run.count++;
    const guest = this.around.page(place, made);
    if (!guest) throw "the page could not be made";
    return { page: made, guest };
  }

  /**
   * A page that is open at the address already is taken as it is. Else the agent's own tab goes there,
   * or a new one: the user's are never led elsewhere.
   */
  private async openAddress(run: Run, about: ThreadPages, { address: typed, new: more }: Extract<Command, { do: "open" }>): Promise<Report> {
    const { session, place } = run;
    const address = toAddress(typed);
    if (address === null) throw "that is no web address. Examples: localhost:5173, https://example.com/docs";
    const free = (page: ThreadPage) => session.tabs.get(page.page)?.control !== "user";
    const at = about.pages.filter((page) => sameAddress(page.url, address));
    this.assertNotTaken(run, address, this.around.permissions.allows(place, address) ? at : []);
    const first = (pages: readonly ThreadPage[]) =>
      pages.find(({ page }) => page === session.current) ?? pages.find(({ own }) => own) ?? pages.find(({ page }) => page === about.shown) ?? pages[0];
    const led = about.pages.filter((page) => page.own && free(page) && !this.around.page(place, page.page)?.apart);
    const target = more ? undefined : (first(at.filter(free)) ?? first([...led].reverse()));
    if (target) {
      run.tab = session.tab(target.page);
      if (session.running) session.running.page = target.page;
    }
    await this.permit(run, address, "open");
    this.assertNotTaken(run, address, at);

    const there = target?.loaded ? this.around.page(place, target.page) : null;
    if (target && !target.own && there && !there.failure() && !there.isCrashed() && sameAddress(there.url(), address)) {
      const tab = session.tab(target.page);
      this.goTo(session, tab);
      const guest = await this.enter(run, tab, there);
      return this.arrived(guest, "This page was open already, in a tab of the user's: you are on it now, and it was not loaded anew (`qcc browser reload` does).");
    }
    const { page, guest } = await this.make(run, target?.page ?? null, address);
    const tab = (run.tab = session.tab(page));
    this.goTo(session, tab);
    const entered = await this.enter(run, tab, guest);
    tab.stopped = null;
    await this.load(run, tab, entered, address);
    return this.arrived(entered, "Opened the page.");
  }

  /** The same page in one more tab would be a way around the user who has taken it. */
  private assertNotTaken(run: Run, address: string, at: readonly ThreadPage[]): void {
    for (const tab of run.session.tabs.values()) {
      if (tab.control !== "user" || !tab.taken) continue;
      if (!sameAddress(tab.taken.url, address) && !at.some(({ page }) => page === tab.page)) continue;
      run.tab = null;
      this.hinder(run.session, tab);
      throw `the user took over this page, which is in tab ${tab.page}: opening it once more would go around that. Go on with what does not need it, or end your turn and say what is left to do there; a message tells you if they hand it back`;
    }
  }

  private async close(run: Run, about: ThreadPages, named: string | null): Promise<Report> {
    const { session, place } = run;
    if (named === null && session.current === null) throw "you are on no tab. Say which: `qcc browser close <number>`, as `qcc browser tabs` lists them";
    const { page, own } = this.tabNamed(about, named ?? session.current!);
    const tab = session.tab(page);
    if (!own) throw `tab ${page} is the user's: you can close only what you have opened yourself`;
    if (tab.control === "user") {
      run.tab = tab;
      this.hinder(session, tab);
      throw TAKEN;
    }
    const closed = await this.around.ask({ ask: "close", thread: place.thread, page });
    if (closed !== true) throw `the user is looking at tab ${page}, so it stays open`;
    this.forget(session, tab);
    this.tell(session);
    run.count--;
    run.tab = session.current === null ? null : (session.tabs.get(session.current) ?? null);
    return { message: `Closed tab ${page}.${run.tab || run.count === 0 ? "" : " You are on none now: without \`qcc browser use <number>\` a command takes what the user looks at."}` };
  }

  private list(run: Run, about: ThreadPages): Report {
    const { session, place } = run;
    const { pages, shown } = about;
    if (pages.length === 0) return { message: "This thread has no page open." };
    run.tab = session.current === null ? null : session.tab(session.current);
    const tabs = pages.map(({ page, url, own }): ListedTab => {
      const guest = this.around.page(place, page);
      const tab = session.tabs.get(page);
      const now = guest?.url() || url;
      const empty = now === "" || now === "about:blank";
      const allowed = this.around.permissions.allows(place, now);
      const notes = [
        page === session.current && "you are on it",
        own ? "opened by you" : "the user's",
        tab?.control === "user" && "the user took it over",
        page === shown && "the user looks at it, or did last",
        guest?.apart && `in a window of its own${tab?.opener ? `, opened by tab ${tab.opener}` : ""}`,
        empty && "empty",
        !allowed && "another site, which you have not been allowed: using it asks the user",
        guest?.failure() && "did not open",
      ].filter((note) => typeof note === "string");
      return { id: page, notes, ...(allowed && !empty && { address: now, title: guest?.title() ?? "" }) };
    });
    return { message: `${pages.length === 1 ? "1 tab" : `${pages.length} tabs`}. \`qcc browser use <number>\` goes to one.`, tabs };
  }

  private holder(session: Session, place: Place, tab: Watched, page: AgentPage): Holder {
    return {
      mayGo: (url) => this.around.permissions.allows(place, url),
      stopped: (url) => {
        tab.stopped = { url, from: page.url() };
      },
      dialog: (kind) => {
        const accept = session.accept && session.running !== null;
        tab.dialogs.push(`${kind}: ${accept ? "accepted" : "dismissed"}`);
        return accept;
      },
      opens: (url, popup) => {
        const opening = { url, popup, watched: { stopped: null, dialogs: [], openings: [] } as Watched };
        tab.openings.push(opening);
        return this.holder(session, place, opening.watched, popup ?? page);
      },
    };
  }

  /** The page is drawn and, unless the user has it, watched for where it goes. */
  private async enter(run: Run, tab: Tab, page: AgentPage): Promise<AgentPage> {
    const { session, place } = run;
    run.signal.throwIfAborted();
    if (tab.sleeping) clearTimeout(tab.sleeping);
    tab.sleeping = null;
    if (tab.control === "agent" && (tab.held?.id !== page.id || !tab.entered)) {
      tab.held = page;
      tab.entered = true;
      await page.hold(this.holder(session, place, tab, page));
    }
    await this.around.ask({ ask: "wake", thread: session.thread, page: tab.page });
    this.sameDocument(tab, page);
    return this.guarded(page, run.signal);
  }

  /** Refs end with the document they are of. */
  private sameDocument(tab: Tab, page: AgentPage): void {
    const document = `${page.id}:${page.documents()}`;
    if (tab.document !== document) tab.refs.clear();
    tab.document = document;
  }

  private async load(run: Run, tab: Tab, page: AgentPage, url: string): Promise<void> {
    const limit = Math.min(LOAD_MS, Math.max(0, run.deadline - performance.now()));
    await Promise.race([page.open(url), drive.sleep(limit)]);
    await this.settle(run, tab, page);
  }

  private async arrived(page: AgentPage, message: string): Promise<Report> {
    const failure = page.failure();
    if (failure) {
      const { noAnswer, text } = failure;
      const host = hostOf(failure.url);
      const why = noAnswer ? `${host} does not answer (${text})` : `cannot open ${host}: ${text}`;
      throw isFree(failure.url) && noAnswer ? `${why}. Is its server running? The page comes back by itself once it is up` : why;
    }
    return this.report(page, page.isLoading() ? `${message} It is still loading.` : message);
  }

  /** Waits for what the command set off, and asks about the sites it leads to. */
  private async settle(run: Run, tab: Tab, page: AgentPage): Promise<void> {
    await this.follow(run, tab, page, "led");
    if (page.isGone()) throw "the page was closed";
    for (const opening of tab.openings.splice(0)) await this.seeOpened(run, tab, page, opening);
    this.sameDocument(tab, page);
  }

  private async follow(run: Run, watched: Watched, page: AgentPage, reason: "led" | "opened"): Promise<void> {
    const loaded = Math.min(run.deadline, performance.now() + LOAD_MS);
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      await drive.sleep(SETTLE_MS);
      while (page.isLoading() && !watched.stopped && performance.now() < loaded) await drive.sleep(50);
      const { stopped } = watched;
      if (!stopped) break;
      watched.stopped = null;
      if (hop === MAX_HOPS) throw "the page leads from one site to the next without end";
      await this.permit(run, stopped.url, reason, hostOf(stopped.from) || null);
      await Promise.race([page.open(stopped.url), drive.sleep(Math.max(0, loaded - performance.now()))]);
    }
  }

  /** What the agent's click has opened is asked about like any other page, before anything of it is loaded. */
  private async seeOpened(run: Run, from: Tab, opener: AgentPage, { url, popup, watched }: Opening): Promise<void> {
    const { session, place } = run;
    const { thread } = place;
    let made: { page: string; guest: AgentPage } | null = null;
    try {
      if (popup) {
        const page = (await this.around.ask({ ask: "adopt", thread, contents: popup.id, own: true })) as string;
        run.count++;
        made = { page, guest: popup };
      } else {
        await this.permit(run, url, "opened", hostOf(opener.url()) || null);
        made = await this.make(run, null, url);
        made.guest.watch(this.holder(session, place, watched, made.guest));
        void made.guest.open(url);
      }
      const { page, guest } = made;
      await this.follow(run, watched, guest, "opened");
      if (guest.isGone()) {
        run.count--;
        run.opened.push("It opened a window, which was closed again.");
        return;
      }
      const tab = session.tab(page);
      tab.opener = popup ? from.page : null;
      // Until it is used or the turn ends, it goes nowhere the agent may not.
      tab.held = guest;
      guest.watch(this.holder(session, place, tab, guest));
      const site = siteOf(guest.url());
      run.opened.push(`It opened ${site ? hostOf(site) : "a blank page"} in tab ${page}${popup ? ", a window of its own" : ""}: \`qcc browser use ${page}\` goes there.`);
    } catch (error) {
      popup?.close();
      if (made && !popup) await this.around.ask({ ask: "close", thread, page: made.page }).catch(() => {});
      throw error;
    }
  }

  private async report(page: AgentPage, message: string, more: Partial<Report> = {}): Promise<Report> {
    const size = await drive.viewport(page).catch(() => ({ width: 0, height: 0 }));
    return { message, page: { address: page.url(), title: page.title(), loading: page.isLoading(), ...size }, ...more };
  }

  private async act(run: Run, tab: Tab, page: AgentPage): Promise<Outcome> {
    const { place, command } = run;
    const { refs } = tab;
    const at = { thread: place.thread, page: tab.page };
    const before = page.documents();
    let report: Report;
    let picture: Picture | null = null;
    switch (command.do) {
      case "use": {
        // It may have wanted to go on while the agent was elsewhere.
        await this.settle(run, tab, page);
        await this.permit(run, page.url(), "read");
        const who = tab.control === "user" ? " The user took it over: only reading works." : "";
        return done(await this.report(page, `You are on tab ${tab.page} now.${who}`));
      }
      case "snapshot": {
        const { text, cut } = await drive.snapshot(page, refs, command.element ?? null, (url) =>
          this.around.permissions.allows(place, url),
        );
        const rest = cut ? " It is cut: for the rest take a snapshot of one element by its ref." : "";
        report = await this.report(page, `A snapshot of the page.${rest}`, { content: text === "" ? "(nothing to read)" : text });
        break;
      }
      case "screenshot": {
        let box: Box | null = null;
        let element: string | null = null;
        if (command.element) {
          const found = await drive.locate(page, refs, command.element);
          const { width, height } = await drive.viewport(page);
          box = { x: found.box.x / width, y: found.box.y / height, width: found.box.width / width, height: found.box.height / height };
          element = refs.find(command.element).label;
        }
        picture = page.apart ? await page.capture(box) : ((await this.around.ask({ ask: "picture", ...at, box })) as Picture);
        report = await this.report(page, element ? "Took a picture of the element." : "Took a picture of the visible page.", { element });
        break;
      }
      case "console": {
        const problems = page.problemsNow();
        const lines = problems.map(({ kind, text, where, count }) => `${kind}: ${text}${where ? ` (${where})` : ""}${count > 1 ? ` ×${count}` : ""}`);
        const { text, cut } = drive.cutAnswer(lines.join("\n"));
        const said = lines.length === 0 ? "No errors and no failed requests since the page was opened." : `Errors and failed requests since the page was opened: ${lines.length}.`;
        report = await this.report(page, cut ? `${said} The list is cut.` : said, lines.length > 0 ? { content: text } : {});
        break;
      }
      case "wait": {
        const there = await drive.waitFor(page, command.until, run.deadline, () => page.failure() !== null);
        if (!there && page.failure()) await this.arrived(page, "");
        if (!there) throw NOT_THERE[command.until.for];
        report = await this.arrived(page, THERE[command.until.for]);
        break;
      }
      default:
        report = await this.change(run, tab, page, command);
        // The page may have gone on to a site of its own accord.
        await this.permit(run, page.url(), "read");
        return done(report);
    }
    if (page.documents() !== before && command.do !== "wait") throw "the page went elsewhere meanwhile. Try again";
    await this.permit(run, page.url(), "read");
    return done(report, picture);
  }

  /** What moves the pointer or presses it, seen by the user and without taking the focus they type in. */
  private async point<T>({ session }: Run, tab: Tab, page: AgentPage, at: drive.Point, presses: boolean, act: () => Promise<T>): Promise<T> {
    const { width, height } = await drive.viewport(page);
    tab.cursor = { x: at.x / width, y: at.y / height };
    this.tell(session);
    await drive.sleep(POINTER_MS);
    if (!presses) return act();
    tab.presses++;
    this.tell(session);
    return this.keepingFocus(session, tab, page, act);
  }

  private async keepingFocus<T>({ thread }: Session, { page: name }: Tab, page: AgentPage, act: () => Promise<T>): Promise<T> {
    // A window of its own takes the focus from nobody.
    if (page.apart) return act();
    const typedIn = (await this.around.ask({ ask: "hold-focus", thread, page: name })) as PageRef | null;
    const giveBack = page.borrowFocus(typedIn);
    try {
      return await act();
    } finally {
      await this.around.ask({ ask: "give-focus-back", thread, page: name }).catch(() => {});
      giveBack();
    }
  }

  private async change(run: Run, tab: Tab, page: AgentPage, command: Command): Promise<Report> {
    const { session } = run;
    const { refs } = tab;
    let message: string;
    let element: string | null = null;
    const label = (ref: string) => (element = refs.find(ref).label);
    const name = (ref: string) => /e\d+/.exec(ref)?.[0] ?? ref;
    switch (command.do) {
      case "click": {
        label(command.element);
        const found = await drive.locate(page, refs, command.element);
        await drive.assertUncovered(page, found);
        session.accept = command.accept === true;
        const [button, times] = [command.button ?? "left", command.double ? 2 : 1];
        await this.point(run, tab, page, found.at, true, async () => {
          await drive.movePointer(page, found.at);
          await drive.click(page, found.at, button, times);
        });
        message = `${command.double ? "Double-clicked" : button === "right" ? "Right-clicked" : "Clicked"} ${found.ref}.`;
        break;
      }
      case "hover": {
        label(command.element);
        const { at, ref } = await drive.locate(page, refs, command.element);
        await this.point(run, tab, page, at, false, () => drive.movePointer(page, at));
        message = `Moved the pointer over ${ref}.`;
        break;
      }
      case "type": {
        label(command.element);
        const { at, ref } = await drive.locate(page, refs, command.element);
        const holds = await this.point(run, tab, page, at, true, () => drive.type(page, refs, command));
        message = holds
          ? `Typed into ${ref}: it holds the text now.`
          : `Typed into ${ref}, but it does not hold exactly that text: the page may have changed or refused it. Take a screenshot to see.`;
        if (command.submit) {
          await this.keepingFocus(session, tab, page, () => drive.pressKey(page, "Enter"));
          message += " Pressed Enter.";
        }
        break;
      }
      case "press": {
        session.accept = command.accept === true;
        // Named wrong, it must not move the focus first.
        drive.keyEvents(command.key);
        const target = command.element ?? null;
        if (target !== null) label(target);
        await this.keepingFocus(session, tab, page, async () => {
          if (target !== null) await drive.focus(page, refs, target);
          await drive.pressKey(page, command.key);
        });
        message = target === null ? "Pressed the key." : `Pressed the key in ${name(target)}.`;
        break;
      }
      case "select":
        label(command.element);
        await drive.select(page, refs, command);
        message = `Chose the option in ${name(command.element)}.`;
        break;
      case "scroll": {
        const found = command.element ? await drive.locate(page, refs, command.element) : null;
        if (command.element) label(command.element);
        if (command.direction) message = `${await drive.scroll(page, found?.at ?? null, command.direction, command.amount ?? null)}.`;
        else message = `Brought ${found?.ref ?? "the element"} into view.`;
        break;
      }
      case "eval": {
        session.accept = false;
        page.allowOpening();
        const { text, failed } = await drive.evaluate(page, command.code, Math.max(1, run.deadline - performance.now()));
        const { text: content, cut } = drive.cutAnswer(text);
        await this.settle(run, tab, page);
        const said = failed ? "The code failed with an error." : "Ran the code.";
        return this.report(page, `${said}${cut ? " Its result is cut." : ""}${this.dialogsOf(tab)}`, { content });
      }
      case "reload":
        page.go(command.hard ? "reload-all" : "reload");
        await this.settle(run, tab, page);
        return this.arrived(page, "Reloaded the page.");
      case "back":
      case "forward": {
        const url = page.historyUrl(command.do === "back" ? -1 : 1);
        if (url === null) throw `there is nothing to go ${command.do} to`;
        await this.permit(run, url, "open");
        page.go(command.do);
        await this.settle(run, tab, page);
        return this.arrived(page, `Went ${command.do}.`);
      }
      case "size": {
        if (page.apart) throw "a window of its own has the size its page asked for";
        await this.around.ask({ ask: "size", thread: session.thread, page: tab.page, size: command.size });
        await drive.sleep(SETTLE_MS);
        const { width, height } = await drive.viewport(page);
        return this.report(page, `The page is ${width}x${height} now.`);
      }
      default:
        throw "this app does not know that command. Restart it after an update";
    }
    const left = page.documents();
    await this.settle(run, tab, page);
    const moved = page.documents() === left ? "" : " It led to another page.";
    const report = await this.arrived(page, `${message}${moved}${this.dialogsOf(tab)}`);
    return { ...report, element };
  }

  private dialogsOf(tab: Tab): string {
    const dialogs = tab.dialogs.splice(0);
    return dialogs.length === 0 ? "" : ` The page opened a dialog, answered at once (${dialogs.join(", ")}; --accept says yes).`;
  }

  private async status(run: Run, about: ThreadPages): Promise<Report> {
    const { session, place } = run;
    if (session.closed) return { message: "The user closed the page you were on. `qcc browser tabs` lists what else is open." };
    const picked = this.pick(session, about, run.command);
    if (!picked) return { message: "This thread has no page open." };
    const { page: name, url } = picked;
    const tab = (run.tab = session.tab(name));
    // It learns that it has not the page, and may end its turn over that.
    this.hinder(session, tab);
    const page = this.around.page(place, name);
    const current = page?.url() || url;
    if (current === "" || current === "about:blank") return { message: "This thread has no page open." };
    const site = siteOf(current);
    const who = tab.control === "user" ? " The user took it over: only reading works." : "";
    if (!this.around.permissions.allows(place, current)) {
      const refused = site !== null && session.refused.has(site);
      const asked = refused ? "did not allow" : "has not allowed yet: a command that reads or uses it asks them";
      return { message: `The page is on ${refused ? named(site) : "another site"}, which the user ${asked}.${who}` };
    }
    if (!page) {
      const message = `The page is not loaded; the next command loads it.${who}`;
      return { message, page: { address: current, title: "", loading: false, width: 0, height: 0 } };
    }
    const state = page.isCrashed() ? "crashed" : page.failure() ? "did not open" : page.isLoading() ? "is loading" : "is open";
    return this.report(page, `The page ${state}.${who}`);
  }
}

const THERE = { load: "The page has loaded.", text: "The text is there.", gone: "The text is gone.", selector: "It is there." };
const NOT_THERE = {
  load: "the page is still loading, and the time is out",
  text: "the text did not appear in time. Take a snapshot or a screenshot to see what is there",
  gone: "the text is still there, and the time is out",
  selector: "nothing visible matched the selector in time. Take a snapshot or a screenshot to see what is there",
};

const done = (report: Report, picture: Picture | null = null): Outcome =>
  picture
    ? { outcome: "done", report, picture: { data: picture.data, width: picture.width, height: picture.height } }
    : { outcome: "done", report };

function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  return error instanceof Error ? error.message : String(error);
}
