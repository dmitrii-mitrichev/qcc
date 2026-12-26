// Agents at work on their threads' pages. A command comes from the daemon with a number and is
// answered by it; one thread's commands run one after another. The rules are here: which sites the
// agent may use, and who acts on the page, the agent or the user. How it is done is in `drive.cts`.

import type { PageAgent, PageFailure, PageProblem, Picture, SiteAnswer, SiteQuestion, ThreadPage, WindowRequest } from "./bridge.cjs";
import type { Command, Outcome, Report, Request } from "./commands.cjs";
import * as drive from "./drive.cjs";
import type { Box } from "./inspect.cjs";
import { type Permissions, type Place, isFree, samePlace, siteOf } from "./permissions.cjs";
import { Refs } from "./snapshot.cjs";
import { type Moved, handBackMessage, toAddress } from "./shared.mjs";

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
  /** The keys the user presses go back to the window while the agent has the page's focus. */
  borrowFocus(): () => void;
}

export type Holder = {
  /** Whether the page may go there. */
  mayGo(url: string): boolean;
  /** It wanted to go where it may not, and stayed. */
  stopped(url: string): void;
  /** A dialog of the page: whether to say yes to it. */
  dialog(kind: string): boolean;
};

export type Surroundings = {
  /** The profile a thread of a project uses now, by the user's choice. */
  profileOf: (thread: string, project: string) => string;
  /** Why no agent may use pages with this profile; null if one may. */
  closed: (profile: string) => string | null;
  /** Null when the thread has none loaded, or one with other cookies than the place's. */
  page: (place: Place) => AgentPage | null;
  permissions: Permissions;
  hasCookies: (place: Place, site: string) => Promise<boolean>;
  ask: (request: WindowRequest) => Promise<unknown>;
  tell: (agent: PageAgent) => void;
  /** A message of the user's to the thread, into the running turn where its agent takes that. */
  send: (thread: string, text: string) => Promise<unknown>;
  answer: (request: number, outcome: Outcome) => void;
};

const TAKEN =
  "the user took over the page. Do not go around that: go on with what does not need the page, or end your turn and say " +
  "what is left to do there; a message tells you if they hand it back. Reading it still works (snapshot, screenshot, console, wait)";

const SWITCHED =
  "the user switched this page to another browser profile, with other cookies and sign-ins, and has the page now. What you " +
  "were doing was cut short. Go on with what does not need the page, or end your turn and say what is left to do there; a " +
  "message tells you if they hand it back. Reading the page still works, but sites may have to be allowed anew";

const CLOSED_BY_USER =
  "the user closed this page. Go on without it; open one again (`qcc browser open <address>`) only if what they asked for " +
  "cannot be done otherwise";

/** These leave the page as it is, and work while the user has it. */
const READS: ReadonlySet<Command["do"]> = new Set(["status", "snapshot", "screenshot", "console", "wait"]);
/** With a page that did not open. */
const STILL_WORKS: ReadonlySet<Command["do"]> = new Set(["wait", "reload", "back", "forward", "size"]);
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

class Session {
  readonly refs = new Refs();
  control: PageAgent["control"] = null;
  cursor: PageAgent["cursor"] = null;
  presses = 0;
  /** While `control` is the user's. */
  taken: Taken | null = null;
  question: SiteQuestion | null = null;
  /** Whose cookies the last command was for. */
  place: Place | null = null;
  /** Settles the wait for the answer to `question`. */
  answered: ((answer: SiteAnswer) => void) | null = null;
  /** Sites the user refused, until the turn ends. */
  readonly refused = new Set<string>();
  /** Where the page wanted to go and may not yet. */
  stopped: { url: string; from: string } | null = null;
  readonly dialogs: string[] = [];
  accept = false;
  queue: Promise<void> = Promise.resolve();
  running: { stop: AbortController; reads: boolean } | null = null;
  /** The user has closed the page, and no other was opened in this turn. */
  closed = false;
  /** Goes up with the end of a turn. */
  turns = 0;
  document: string | null = null;
  held: AgentPage | null = null;
  sleeping: NodeJS.Timeout | null = null;
  idle: NodeJS.Timeout | null = null;

  constructor(readonly thread: string) {}
}

type Run = {
  session: Session;
  /** Stays as it was when the command began: a run is stopped when the user chooses another profile. */
  place: Place;
  command: Command;
  deadline: number;
  signal: AbortSignal;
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

  private state(session: Session): PageAgent {
    const { thread, control, cursor, presses, question } = session;
    return { thread, control, cursor, presses, question, dismissible: this.dismissible(session) };
  }

  private dismissible({ control, taken, question }: Session): boolean {
    return control === "user" && taken?.ended === true && !taken.hindered && question === null;
  }

  /** For a window that has just opened. */
  states(): PageAgent[] {
    return [...this.sessions.values()].filter(({ control, question }) => control || question).map((session) => this.state(session));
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
      session.running = { stop, reads: READS.has(request.command.do) };
      let outcome: Outcome;
      try {
        outcome = await this.unlessStopped(stop.signal, this.perform({ session, command: request.command, deadline, signal: stop.signal }));
      } catch (error) {
        outcome = { outcome: "failed", message: messageOf(error) };
      }
      session.running = null;
      session.accept = false;
      if (this.requests.delete(request.request)) this.around.answer(request.request, outcome);
      this.rest(session, request.in_turn && session.turns === turns);
    };
    // One command at a time: a second would act on a page the first is still changing.
    session.queue = session.queue.then(() => (stop.signal.aborted ? undefined : run()));
  }

  /** Nobody waits for it any more. */
  cancelled(request: number): void {
    const stop = this.requests.get(request);
    this.requests.delete(request);
    stop?.abort("nobody waits for this");
  }

  /** The agent's turn is over: the page is the user's again. */
  done(thread: string): void {
    const session = this.sessions.get(thread);
    if (!session) return;
    session.turns++;
    session.closed = false;
    session.running?.stop.abort(ENDED);
    this.lapse(session);
  }

  /** The daemon is gone, and with it everyone who asked. */
  reset(): void {
    for (const request of [...this.requests.keys()]) this.cancelled(request);
    for (const session of this.sessions.values()) this.lapse(session);
  }

  // ----- what the user does -----

  takeOver(thread: string): void {
    const session = this.sessions.get(thread);
    if (session?.control !== "agent") return;
    const taken = { url: this.addressOf(session), hindered: false, ended: false };
    session.taken = taken;
    session.control = "user";
    session.cursor = null;
    // A command that only reads goes on, unless it waits for an answer nobody will give now.
    if (session.running && (!session.running.reads || session.question)) {
      taken.hindered = true;
      session.running.stop.abort(TAKEN);
    }
    this.drop(session);
    this.letGo(session);
    this.tell(session);
  }

  /**
   * Gives the page back and tells the agent so, with what the user says about it. The message is the
   * only way the agent hears of it: in a running turn it is steered or queued, after one it starts
   * the next, and none of these loses it.
   */
  async handBack(thread: string, note: string): Promise<void> {
    const session = this.sessions.get(thread);
    const taken = session?.taken;
    if (!session || !taken || session.control !== "user") return;
    const text = handBackMessage(note.trim(), this.moved(session, taken.url));
    // Before it is sent: the agent may act on the page as soon as it reads it.
    session.taken = null;
    session.control = taken.ended ? null : "agent";
    session.refs.clear();
    const { turns } = session;
    try {
      await this.around.send(thread, text);
    } catch (error) {
      // Not heard of: it stays the user's, to try again, unless they have taken it anew.
      if (!session.taken) {
        session.control = "user";
        session.taken = { ...taken, ended: taken.ended || session.turns !== turns };
      }
      throw error;
    } finally {
      this.tell(session);
    }
  }

  /**
   * The user has written to the thread from this window. A page that waited for them after a turn
   * waits no longer, as the next turn is theirs and may need it; what they have begun to write to go
   * with handing it back stays.
   */
  userWrote(thread: string): void {
    const session = this.sessions.get(thread);
    if (session?.taken?.ended) this.unhinder(session, session.taken);
  }

  /** The window has nothing written under a page that nothing else holds. */
  dismiss(thread: string): void {
    const session = this.sessions.get(thread);
    if (!session) return;
    if (this.dismissible(session)) this.release(session);
    // The window has taken the line away already: it is told that it stays.
    else if (session.taken) this.tell(session);
  }

  archived(thread: string): void {
    const session = this.sessions.get(thread);
    if (!session) return;
    session.running?.stop.abort(ARCHIVED);
    this.release(session);
  }

  /** The user closes the page: whatever the agent was doing with it is over. */
  closed(thread: string): void {
    const session = this.sessions.get(thread);
    if (!session) return;
    session.closed = true;
    session.running?.stop.abort(CLOSED_BY_USER);
    session.refs.clear();
    this.release(session);
  }

  private addressOf(session: Session): string {
    const page = session.held ?? (session.place ? this.around.page(session.place) : null);
    return page?.url() ?? "";
  }

  /** What became of the address while the user had the page. Handing it back allows no site. */
  private moved({ place }: Session, was: string): Moved {
    if (!place) return null;
    const now = this.around.page(place)?.url() ?? "";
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
   * with: where they are others now the page goes to the user, and no answer, permission or refusal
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
        if (session.taken?.ended) this.unhinder(session, session.taken);
      }
      if (closed === null) continue;
      session.running?.stop.abort(closed);
      if (session.control || session.question) this.release(session);
    }
  }

  private switched(session: Session, place: Place): void {
    const url = this.addressOf(session);
    const cut = session.running !== null;
    session.place = place;
    session.refused.clear();
    session.refs.clear();
    // Reading too: what was read would be of the old page.
    session.running?.stop.abort(SWITCHED);
    const { control, question } = session;
    if (control) {
      session.taken ??= { url, hindered: false, ended: false };
      session.taken.hindered ||= cut;
      session.control = "user";
    }
    session.cursor = null;
    this.drop(session);
    this.letGo(session);
    if (control || question) this.tell(session);
  }

  /** A page is gone, with whatever was done to it. */
  gone(thread: string, id: number): void {
    const session = this.sessions.get(thread);
    if (!session) return;
    // Closed, not made anew: nothing of the agent's waits for it any more.
    if (session.taken?.ended && session.place && !this.around.page(session.place)) this.unhinder(session, session.taken);
    if (session.held?.id !== id) return;
    session.held = null;
    session.refs.clear();
  }

  // ----- control -----

  private letGo(session: Session): void {
    const { held } = session;
    session.held = null;
    session.stopped = null;
    session.dialogs.length = 0;
    void held?.hold(null).catch(() => {});
  }

  private release(session: Session): void {
    if (session.idle) clearTimeout(session.idle);
    session.idle = null;
    session.refused.clear();
    const { control, question } = session;
    session.control = null;
    session.taken = null;
    session.cursor = null;
    this.drop(session);
    this.letGo(session);
    this.sleepSoon(session, 0);
    if (control || question) this.tell(session);
  }

  /**
   * The agent is through with the page. One the user has is not taken from under their hands: it
   * stays theirs if the agent waits for it, or if the window finds something written under it.
   */
  private lapse(session: Session): void {
    const { control, taken } = session;
    if (control !== "user" || !taken) return this.release(session);
    taken.ended = true;
    if (session.idle) clearTimeout(session.idle);
    session.idle = null;
    session.refused.clear();
    this.drop(session);
    this.sleepSoon(session, 0);
    this.tell(session);
  }

  private hinder(session: Session): void {
    const { taken } = session;
    if (!taken || taken.hindered) return;
    taken.hindered = true;
    if (taken.ended) this.tell(session);
  }

  private unhinder(session: Session, taken: Taken): void {
    taken.hindered = false;
    this.tell(session);
  }

  private drop(session: Session): void {
    session.question = null;
    session.answered = null;
  }

  private rest(session: Session, inTurn: boolean): void {
    if (session.idle) clearTimeout(session.idle);
    session.idle = null;
    this.sleepSoon(session, SLEEP_AFTER_MS);
    // A page that waits for the user does so however long it takes.
    if (inTurn || session.control === null || session.taken?.ended) return;
    const after = session.question ? IDLE_ASKED_MS : session.control === "user" ? IDLE_TAKEN_MS : IDLE_MS;
    session.idle = setTimeout(() => this.lapse(session), after);
  }

  private sleepSoon(session: Session, after: number): void {
    if (session.sleeping) clearTimeout(session.sleeping);
    session.sleeping = setTimeout(() => {
      session.sleeping = null;
      if (!session.running) void this.around.ask({ ask: "sleep", thread: session.thread }).catch(() => {});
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
  private async permit({ session, place, deadline, signal }: Run, url: string, reason: SiteQuestion["reason"], from: string | null = null): Promise<void> {
    signal.throwIfAborted();
    const closed = this.around.closed(place.profile);
    if (closed !== null) throw closed;
    if (this.around.permissions.allows(place, url)) return;
    const site = siteOf(url);
    if (site === null) throw "only http and https pages can be used";
    const refusal =
      reason === "led"
        ? `the page wanted to go on to ${named(site)}, and the user did not allow that site. The page stayed where it was`
        : `the user did not allow ${named(site)} for this thread. Do not try again or go around it; ask them in your reply if you need it`;
    if (session.refused.has(site)) throw refusal;

    if (session.question?.site !== site) {
      const cookies = await this.around.hasCookies(place, site).catch(() => false);
      signal.throwIfAborted();
      session.question = { id: this.nextQuestion++, site, reason, from, cookies, profile: place.profile };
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
    const calls = new Set(["cdp", "ask", "key", "insertText", "open", "go"]);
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
    const reads = READS.has(command.do);
    const about = (await this.around.ask({ ask: "page", thread })) as ThreadPage;
    signal.throwIfAborted();
    const place = { thread, project: about.project, profile: this.around.profileOf(thread, about.project) };
    const run: Run = { ...begun, place };
    // A thread moved to another project: a question or a refusal was for the cookies of the old one.
    if (session.place && !samePlace(session.place, place)) {
      session.refused.clear();
      this.drop(session);
    }
    session.place = place;
    const closed = this.around.closed(place.profile);
    if (closed !== null) throw closed;
    if (command.do === "status") {
      // It learns that it has not the page, and may end its turn over that.
      this.hinder(session);
      return done(await this.status(run, about));
    }
    if (about.loaded || command.do === "open") session.closed = false;
    if (session.closed) throw CLOSED_BY_USER;
    if (session.control === "user" && !reads) {
      this.hinder(session);
      throw TAKEN;
    }
    if (session.control === null) {
      session.control = "agent";
      this.tell(session);
    }

    // A thread moved to another project has a page of the old one's, with its cookies.
    let page = about.loaded ? this.around.page(place) : null;
    if (command.do === "open") {
      const address = toAddress(command.address);
      if (address === null) throw "that is no web address. Examples: localhost:5173, https://example.com/docs";
      await this.permit(run, address, "open");
      const opened = await this.enter(run, await this.make(place, address));
      session.stopped = null;
      return done(await this.opened(run, opened, address, "Opened the page."));
    }
    if (!page) {
      if (about.url === "") throw "this thread has no page open. Open one: `qcc browser open <address>`";
      await this.permit(run, about.url, "read");
      page = await this.enter(run, await this.make(place, about.url));
      await this.load(run, page, about.url);
    }
    if (page.isCrashed() && command.do !== "reload") throw "the page crashed. `qcc browser reload` opens it again";
    // Going back tells nothing of the page it leaves, which may be one the user refused.
    if (command.do !== "back" && command.do !== "forward") await this.permit(run, page.url(), "read");
    page = await this.enter(run, page);
    if (page.failure() && !STILL_WORKS.has(command.do)) await this.arrived(page, "");
    return this.act(run, page);
  }

  /** The element is made blank: the agent's address is loaded where redirects are watched. */
  private async make(place: Place, url: string): Promise<AgentPage> {
    await this.around.ask({ ask: "make", thread: place.thread, url });
    const page = this.around.page(place);
    if (!page) throw "the page could not be made";
    return page;
  }

  /** The page is drawn and, unless the user has it, watched for where it goes. */
  private async enter(run: Run, page: AgentPage): Promise<AgentPage> {
    const { session, place } = run;
    run.signal.throwIfAborted();
    if (session.sleeping) clearTimeout(session.sleeping);
    session.sleeping = null;
    if (session.control === "agent" && session.held?.id !== page.id) {
      session.held = page;
      await page.hold({
        mayGo: (url) => this.around.permissions.allows(place, url),
        stopped: (url) => {
          session.stopped = { url, from: page.url() };
        },
        dialog: (kind) => {
          const accept = session.accept && session.running !== null;
          session.dialogs.push(`${kind}: ${accept ? "accepted" : "dismissed"}`);
          return accept;
        },
      });
    }
    await this.around.ask({ ask: "wake", thread: session.thread });
    const document = `${page.id}:${page.documents()}`;
    if (session.document !== document) session.refs.clear();
    session.document = document;
    return this.guarded(page, run.signal);
  }

  private async load(run: Run, page: AgentPage, url: string): Promise<void> {
    const limit = Math.min(LOAD_MS, Math.max(0, run.deadline - performance.now()));
    await Promise.race([page.open(url), drive.sleep(limit)]);
    await this.settle(run, page);
  }

  private async opened(run: Run, page: AgentPage, url: string, message: string): Promise<Report> {
    await this.load(run, page, url);
    return this.arrived(page, message);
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
  private async settle(run: Run, page: AgentPage): Promise<void> {
    const { session } = run;
    const loaded = Math.min(run.deadline, performance.now() + LOAD_MS);
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      await drive.sleep(SETTLE_MS);
      while (page.isLoading() && !session.stopped && performance.now() < loaded) await drive.sleep(50);
      const { stopped } = session;
      if (!stopped) break;
      session.stopped = null;
      if (hop === MAX_HOPS) throw "the page leads from one site to the next without end";
      await this.permit(run, stopped.url, "led", hostOf(stopped.from) || null);
      await Promise.race([page.open(stopped.url), drive.sleep(Math.max(0, loaded - performance.now()))]);
    }
    const document = `${page.id}:${page.documents()}`;
    if (session.document !== document) session.refs.clear();
    session.document = document;
  }

  private async report(page: AgentPage, message: string, more: Partial<Report> = {}): Promise<Report> {
    const size = await drive.viewport(page).catch(() => ({ width: 0, height: 0 }));
    return { message, page: { address: page.url(), title: page.title(), loading: page.isLoading(), ...size }, ...more };
  }

  private async act(run: Run, page: AgentPage): Promise<Outcome> {
    const { session, place, command } = run;
    const before = page.documents();
    let report: Report;
    let picture: Picture | null = null;
    switch (command.do) {
      case "snapshot": {
        const { text, cut } = await drive.snapshot(page, session.refs, command.element ?? null, (url) =>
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
          const found = await drive.locate(page, session.refs, command.element);
          const { width, height } = await drive.viewport(page);
          box = { x: found.box.x / width, y: found.box.y / height, width: found.box.width / width, height: found.box.height / height };
          element = session.refs.find(command.element).label;
        }
        picture = (await this.around.ask({ ask: "picture", thread: session.thread, box })) as Picture;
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
        report = await this.change(run, page, command);
        // The page may have gone on to a site of its own accord.
        await this.permit(run, page.url(), "read");
        return done(report);
    }
    if (page.documents() !== before && command.do !== "wait") throw "the page went elsewhere meanwhile. Try again";
    await this.permit(run, page.url(), "read");
    return done(report, picture);
  }

  /** What moves the pointer or presses it, seen by the user and without taking the focus they type in. */
  private async point<T>({ session }: Run, page: AgentPage, at: drive.Point, presses: boolean, act: () => Promise<T>): Promise<T> {
    const { width, height } = await drive.viewport(page);
    session.cursor = { x: at.x / width, y: at.y / height };
    this.tell(session);
    await drive.sleep(POINTER_MS);
    if (!presses) return act();
    session.presses++;
    this.tell(session);
    return this.keepingFocus(session, page, act);
  }

  private async keepingFocus<T>({ thread }: Session, page: AgentPage, act: () => Promise<T>): Promise<T> {
    await this.around.ask({ ask: "hold-focus", thread });
    const giveBack = page.borrowFocus();
    try {
      return await act();
    } finally {
      await this.around.ask({ ask: "give-focus-back", thread }).catch(() => {});
      giveBack();
    }
  }

  private async change(run: Run, page: AgentPage, command: Command): Promise<Report> {
    const { session } = run;
    const { refs } = session;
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
        await this.point(run, page, found.at, true, async () => {
          await drive.movePointer(page, found.at);
          await drive.click(page, found.at, button, times);
        });
        message = `${command.double ? "Double-clicked" : button === "right" ? "Right-clicked" : "Clicked"} ${found.ref}.`;
        break;
      }
      case "hover": {
        label(command.element);
        const { at, ref } = await drive.locate(page, refs, command.element);
        await this.point(run, page, at, false, () => drive.movePointer(page, at));
        message = `Moved the pointer over ${ref}.`;
        break;
      }
      case "type": {
        label(command.element);
        const { at, ref } = await drive.locate(page, refs, command.element);
        const holds = await this.point(run, page, at, true, () => drive.type(page, refs, command));
        message = holds
          ? `Typed into ${ref}: it holds the text now.`
          : `Typed into ${ref}, but it does not hold exactly that text: the page may have changed or refused it. Take a screenshot to see.`;
        if (command.submit) {
          await this.keepingFocus(session, page, () => drive.pressKey(page, "Enter"));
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
        await this.keepingFocus(session, page, async () => {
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
        const { text, failed } = await drive.evaluate(page, command.code, Math.max(1, run.deadline - performance.now()));
        const { text: content, cut } = drive.cutAnswer(text);
        await this.settle(run, page);
        const said = failed ? "The code failed with an error." : "Ran the code.";
        return this.report(page, `${said}${cut ? " Its result is cut." : ""}${this.dialogsOf(session)}`, { content });
      }
      case "reload":
        page.go(command.hard ? "reload-all" : "reload");
        await this.settle(run, page);
        return this.arrived(page, "Reloaded the page.");
      case "back":
      case "forward": {
        const url = page.historyUrl(command.do === "back" ? -1 : 1);
        if (url === null) throw `there is nothing to go ${command.do} to`;
        await this.permit(run, url, "open");
        page.go(command.do);
        await this.settle(run, page);
        return this.arrived(page, `Went ${command.do}.`);
      }
      case "size": {
        await this.around.ask({ ask: "size", thread: session.thread, size: command.size });
        await drive.sleep(SETTLE_MS);
        const { width, height } = await drive.viewport(page);
        return this.report(page, `The page is ${width}x${height} now.`);
      }
      default:
        throw "this app does not know that command. Restart it after an update";
    }
    const left = page.documents();
    await this.settle(run, page);
    const moved = page.documents() === left ? "" : " It led to another page.";
    const report = await this.arrived(page, `${message}${moved}${this.dialogsOf(session)}`);
    return { ...report, element };
  }

  private dialogsOf(session: Session): string {
    const dialogs = session.dialogs.splice(0);
    return dialogs.length === 0 ? "" : ` The page opened a dialog, answered at once (${dialogs.join(", ")}; --accept says yes).`;
  }

  private async status({ session, place }: Run, { url }: ThreadPage): Promise<Report> {
    const page = this.around.page(place);
    const current = page?.url() || url;
    if (current === "" || current === "about:blank") return { message: "This thread has no page open." };
    const site = siteOf(current);
    const who = session.control === "user" ? " The user took it over: only reading works." : "";
    if (!this.around.permissions.allows(place, current)) {
      const where = site ? named(site) : "another site";
      const asked = site && session.refused.has(site) ? "did not allow" : "has not allowed yet: a command that reads or uses it asks them";
      return { message: `The page is on ${where}, which the user ${asked}.${who}` };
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
