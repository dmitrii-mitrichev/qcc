import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AgentPage, type Holder, Agents } from "./agent.cjs";
import type { PageAgent, PageFailure, ThreadAgent } from "./bridge.cjs";
import type { Command, Outcome } from "./commands.cjs";
import { Permissions } from "./permissions.cjs";
import { EACH_PROJECT, holdsNothing } from "./shared.mjs";

const HOME = "http://localhost:5173/";
const OUTSIDE = "https://gitlab.com/";
const at = (thread: string, project: string, profile = EACH_PROJECT) => ({ thread, project, profile });

/** Stands for a guest: a held page goes only where its holder lets it. */
class FakePage implements AgentPage {
  constructor(
    readonly id = 7,
    readonly apart = false,
  ) {}
  history = ["about:blank"];
  at = 0;
  holder: Holder | null = null;
  holds = 0;
  /** The agent acts there; else it is watched at most. */
  held = false;
  keys: string[] = [];
  /** Where the server sends whoever asks for an address. */
  redirects = new Map<string, string>();
  /** Never resolves, as a script that hangs. */
  stuck = false;
  failed: PageFailure | null = null;

  url = () => this.history[this.at]!;
  title = () => "Title";
  failure = () => this.failed;
  isCrashed = () => false;
  isLoading = () => false;
  problemsNow = () => [{ id: 1, kind: "console" as const, text: "boom", where: "app.js:1", count: 2 }];
  documents = () => this.history.length * 100 + this.at;
  historyUrl = (step: -1 | 1) => this.history[this.at + step] ?? null;
  borrowFocus = () => () => {};
  insertText = () => Promise.resolve();
  key = ({ type, keyCode }: { type: string; keyCode: string }) => {
    if (type === "keyDown") this.keys.push(keyCode);
  };

  leadTo(url: string): void {
    const end = this.redirects.get(url) ?? url;
    for (const each of [url, end]) {
      if (this.holder && !this.holder.mayGo(each)) return this.holder.stopped(each);
    }
    this.history = [...this.history.slice(0, this.at + 1), end];
    this.at++;
  }
  open = (url: string) => Promise.resolve(this.leadTo(url));
  go = (action: string) => {
    this.at += action === "back" ? -1 : action === "forward" ? 1 : 0;
  };
  watch = (by: Holder | null) => {
    this.holder = by;
  };
  closed = false;
  isGone = () => this.closed;
  close = () => {
    this.closed = true;
  };
  allowOpening = () => {};
  capture = () => Promise.resolve({ mime: "image/png", data: "BBBB", width: 4, height: 3 });
  hold = (by: Holder | null) => {
    this.holder = by;
    this.held = by !== null;
    this.holds++;
    return Promise.resolve();
  };
  cdp = (method: string) => (this.stuck && method === "Runtime.enable" ? new Promise<never>(() => {}) : Promise.resolve({ result: { type: "string", value: "said" } }));
  ask = (code: string) => Promise.resolve(code.startsWith("[innerWidth") ? [800, 600] : true);
}

let dir: string;
let page: FakePage | null;
let known: string;
let agents: Agents;
let permissions: Permissions;
/** What the window hears of the first tab, and what is asked. */
let state: (Partial<PageAgent> & Pick<ThreadAgent, "question"> & { control: PageAgent["control"] | null }) | null;
let heard: ThreadAgent | null;
/** The tabs after the first, which is `page` and was opened by the agent unless `first` says otherwise. */
type FakeTab = { url: string; page: FakePage | null; own: boolean };
let more: Map<string, FakeTab>;
let first: { own: boolean };
let shown: string | null;
let card: string | null;
let cookies: boolean;
let profile: string;
/** By profile, or for all of them under "". */
let closed: Record<string, string>;
/** The profile the page was made with. */
let made: string;
/** The messages sent for the user, to thread t1. */
let sent: string[];
let sendFails: boolean;
/** The page of a window that a click opens. */
let popup: FakePage | null = null;
/** What is written in the window under the page of t1. */
let note: string;
const answers = new Map<number, Outcome>();
let last = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qcc-agent-"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  [page, known, state, cookies, profile, closed, made] = [null, "", null, false, EACH_PROJECT, {}, ""];
  [sent, sendFails, note] = [[], false, ""];
  [heard, more, first, shown, card] = [null, new Map(), { own: true }, null, null];
  answers.clear();
  permissions = new Permissions(join(dir, "sites.json"));
  agents = new Agents({
    profileOf: () => profile,
    closed: (of) => closed[""] ?? closed[of] ?? null,
    page: (place, name) => (name === "1" ? (made === place.profile ? page : null) : (more.get(name)?.page ?? null)),
    permissions,
    hasCookies: () => Promise.resolve(cookies),
    ask: (request) => {
      switch (request.ask) {
        case "pages":
          return Promise.resolve({
            project: "p1",
            pages: [
              ...(page || known ? [{ page: "1", url: page?.url() ?? known, loaded: page !== null && made === profile, own: first.own }] : []),
              ...[...more].map(([name, tab]) => ({ page: name, url: tab.page?.url() ?? tab.url, loaded: tab.page !== null, own: tab.own })),
            ],
            shown: shown ?? (page || known ? "1" : null),
            card,
          });
        case "make": {
          const name = request.page ?? (page || known ? String(Math.max(1, ...[...more.keys()].map(Number)) + 1) : "1");
          if (name !== "1") more.set(name, { url: request.url, own: more.get(name)?.own ?? true, page: more.get(name)?.page ?? new FakePage(Number(name) + 100) });
          else if (page === null || made !== profile) [page, made] = [new FakePage(), profile];
          return Promise.resolve(name);
        }
        case "adopt":
          more.set("9", { url: "", own: request.own, page: popup });
          return Promise.resolve("9");
        case "close":
          return Promise.resolve(request.page !== shown && more.delete(request.page));
        case "picture":
          return Promise.resolve({ mime: "image/png", data: "AAAA", width: 8, height: 6 });
        default:
          return Promise.resolve(null);
      }
    },
    tell: (agent) => {
      heard = agent;
      state = { control: null, ...agent.pages.find((each) => each.page === "1"), question: agent.question };
      // As the window does (`setAgent`), at once.
      for (const each of agent.pages) if (holdsNothing(each, note)) agents.dismiss(agent.thread, each.page);
    },
    send: (thread, text) => {
      if (sendFails) return Promise.reject(new Error("the daemon said no"));
      expect(thread).toBe("t1");
      sent.push(text);
      return Promise.resolve(null);
    },
    answer: (request, outcome) => answers.set(request, outcome),
  });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function send(command: Command, { inTurn = true, timeout = 60_000 } = {}): number {
  agents.request({ request: ++last, thread_id: "t1", command, timeout_ms: timeout, in_turn: inTurn });
  return last;
}
const pass = (ms = 2000) => vi.advanceTimersByTimeAsync(ms);
function said(request: number): string | undefined {
  const outcome = answers.get(request);
  return outcome && (outcome.outcome === "done" ? outcome.report.message : outcome.message);
}
async function run(command: Command, options = {}): Promise<string | undefined> {
  const request = send(command, options);
  await pass();
  return said(request);
}
const open = (address: string): Command => ({ do: "open", address });
const press: Command = { do: "press", key: "a" };
const reply = (answer: "thread" | "always" | "deny") => agents.answerSite("t1", state!.question!.id, answer);

describe("sites", () => {
  it("opens this machine's pages without a question", async () => {
    expect(await run(open("localhost:5173"))).toBe("Opened the page.");
    expect(page!.url()).toBe(HOME);
    expect(state).toMatchObject({ control: "agent", question: null });
  });

  it("loads nothing of another site until the user has said yes", async () => {
    cookies = true;
    const request = send(open(OUTSIDE));
    await pass();
    expect(page).toBeNull();
    expect(state!.question).toMatchObject({ site: "https://gitlab.com", reason: "open", cookies: true });
    reply("thread");
    await pass();
    expect(said(request)).toBe("Opened the page.");
    expect(page!.url()).toBe(OUTSIDE);
    expect(state!.question).toBeNull();
    expect(new Permissions(join(dir, "sites.json")).allows(at("t1", "p1"), OUTSIDE)).toBe(false);
  });

  it("does not ask twice in a turn what was refused", async () => {
    const request = send(open(OUTSIDE));
    await pass();
    reply("deny");
    await pass();
    expect(said(request)).toMatch(/did not allow gitlab\.com/);
    expect(await run(open(`${OUTSIDE}other`))).toMatch(/did not allow/);
    expect(state!.question).toBeNull();
    agents.done("t1");
    send(open(OUTSIDE));
    await pass();
    expect(state!.question).not.toBeNull();
  });

  it("asks about the site a redirect leads to, and stays where it was if refused", async () => {
    await run(open(HOME));
    page!.redirects.set(`${HOME}out`, OUTSIDE);
    const request = send(open(`${HOME}out`));
    await pass();
    expect(state!.question).toMatchObject({ site: "https://gitlab.com", reason: "led", from: "localhost:5173" });
    expect(page!.url()).toBe(HOME);
    reply("deny");
    await pass();
    expect(said(request)).toMatch(/wanted to go on to gitlab\.com.*stayed where it was/);
    expect(page!.url()).toBe(HOME);
  });

  it("says that nobody answered before the daemon gives up, and keeps the question", async () => {
    const request = send(open(OUTSIDE), { timeout: 10_000 });
    await pass(8000);
    expect(said(request)).toBeUndefined();
    await pass(1000);
    expect(said(request)).toMatch(/has not answered yet/);
    expect(state!.question).not.toBeNull();
    reply("always");
    expect(await run(open(OUTSIDE))).toBe("Opened the page.");
    expect(permissions.list(at("t9", "p1"))).toEqual([{ site: "https://gitlab.com", scope: "always" }]);
  });

  it("reads nothing of a site the user went to on their own", async () => {
    await run(open(HOME));
    agents.takeOver("t1", "1");
    page!.leadTo(OUTSIDE);
    const request = send({ do: "console" });
    await pass();
    expect(state!.question).toMatchObject({ reason: "read" });
    reply("deny");
    await pass();
    expect(answers.get(request)).toMatchObject({ outcome: "failed" });
    expect(JSON.stringify(answers.get(request))).not.toContain("boom");
    const status = await run({ do: "status" });
    expect(status).toMatch(/did not allow/);
  });

  it("asks again once a permission is taken back", async () => {
    permissions.allow(at("t1", "p1"), "https://gitlab.com", "always");
    expect(await run(open(OUTSIDE))).toBe("Opened the page.");
    permissions.revoke(at("t1", "p1"), { site: "https://gitlab.com", scope: "always" });
    send({ do: "console" });
    await pass();
    expect(state!.question).toMatchObject({ site: "https://gitlab.com", reason: "read" });
  });

  it("takes an answer only to the question that is open", async () => {
    send(open(OUTSIDE));
    await pass();
    const { id } = state!.question!;
    expect(() => agents.answerSite("t1", id + 1, "always")).toThrow();
    expect(() => agents.answerSite("t2", id, "always")).toThrow();
    reply("deny");
    expect(() => agents.answerSite("t1", id, "always")).toThrow();
    expect(permissions.list(at("t1", "p1"))).toEqual([]);
  });

  it("refuses addresses that are no web pages", async () => {
    for (const address of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings"]) {
      expect(answers.get(send(open(address)))).toBeUndefined();
      await pass();
      expect(answers.get(last), address).toMatchObject({ outcome: "failed" });
    }
    expect(page).toBeNull();
  });
});

describe("control", () => {
  beforeEach(async () => {
    await run(open(HOME));
  });

  it("goes to the user, who leaves the agent to read, and back", async () => {
    agents.takeOver("t1", "1");
    expect(state!.control).toBe("user");
    expect(page!.holder).toBeNull();
    expect(await run(press)).toMatch(/^the user took over the page/);
    expect(page!.keys).toEqual([]);
    expect(await run({ do: "console" })).toMatch(/Errors and failed requests/);
    expect(await run({ do: "screenshot" })).toMatch(/Took a picture/);
    expect(await run({ do: "status" })).toMatch(/took it over/);
    await agents.handBack("t1", "1", "");
    expect(await run(press)).toBe("Pressed the key.");
    expect(page!.holder).not.toBeNull();
  });

  it("stops the command that is changing the page", async () => {
    page!.stuck = true;
    const request = send({ do: "eval", code: "1" });
    await pass();
    expect(said(request)).toBeUndefined();
    agents.takeOver("t1", "1");
    await pass(0);
    expect(said(request)).toMatch(/^the user took over/);
  });

  it("ends with the turn, and the next one starts with the agent", async () => {
    agents.takeOver("t1", "1");
    agents.done("t1");
    expect(state).toMatchObject({ control: null, question: null });
    expect(await run(press)).toBe("Pressed the key.");
    expect(state!.control).toBe("agent");
    await pass(60_000);
    expect(state!.control).toBe("agent");
    agents.done("t1");
    expect(page!.holder).toBeNull();
  });

  it("ends by itself for a command from outside a turn", async () => {
    await run(press, { inTurn: false });
    expect(state!.control).toBe("agent");
    await pass(10_000);
    expect(state!.control).toBeNull();
    expect(page!.holder).toBeNull();
  });

  it("answers nothing that is no longer waited for, and runs what comes next", async () => {
    page!.stuck = true;
    const request = send({ do: "eval", code: "1" });
    const waiting = send(press);
    const next = send({ do: "console" });
    await pass();
    agents.cancelled(waiting);
    agents.cancelled(request);
    await pass();
    expect(answers.has(request)).toBe(false);
    expect(answers.has(waiting)).toBe(false);
    expect(page!.keys).toEqual([]);
    expect(answers.get(next)).toMatchObject({ outcome: "done" });
  });

  it("lets go of every page when the daemon is gone", () => {
    send(open(OUTSIDE));
    agents.reset();
    expect(state).toMatchObject({ control: null, question: null });
    expect(agents.states()).toEqual([]);
  });
});

describe("profiles", () => {
  const switchTo = (to: string) => {
    profile = to;
    agents.profilesChanged();
  };

  it("takes the page from the agent when the user switches it", async () => {
    await run(open(HOME));
    page!.stuck = true;
    const request = send({ do: "eval", code: "1" });
    await pass();
    const before = page!;
    switchTo("aa");
    await pass(0);
    expect(said(request)).toMatch(/switched this page to another browser profile/);
    expect(before.holder).toBeNull();
    expect(state!.control).toBe("user");
    expect(await run(press)).toMatch(/^the user took over/);
    await agents.handBack("t1", "1", "");
    expect(await run(press)).toBe("Pressed the key.");
    expect(page).not.toBe(before);
    expect(before.keys).toEqual([]);
  });

  it("stops even a command that only reads: it would be of the other page", async () => {
    await run(open(HOME));
    agents.takeOver("t1", "1");
    page!.ask = () => Promise.resolve(false);
    const request = send({ do: "wait", until: { for: "text", text: "never" } });
    await pass(100);
    expect(answers.has(request)).toBe(false);
    switchTo("aa");
    await pass(0);
    expect(said(request)).toMatch(/switched this page/);
  });

  it("does not take a permission of one profile for another", async () => {
    permissions.allow(at("t1", "p1"), "https://gitlab.com", "always");
    expect(await run(open(OUTSIDE))).toBe("Opened the page.");
    agents.done("t1");
    switchTo("aa");
    send({ do: "console" });
    await pass();
    expect(state!.question).toMatchObject({ site: "https://gitlab.com", profile: "aa" });
    reply("always");
    await pass();
    expect(permissions.list(at("t9", "p1", "aa"))).toEqual([{ site: "https://gitlab.com", scope: "always" }]);
  });

  it("drops a question that hangs, whose answer would be for other cookies", async () => {
    const request = send(open(OUTSIDE));
    await pass();
    const { id } = state!.question!;
    switchTo("aa");
    await pass(0);
    expect(said(request)).toMatch(/switched this page/);
    expect(state!.question).toBeNull();
    expect(() => agents.answerSite("t1", id, "always")).toThrow();
    for (const each of [EACH_PROJECT, "aa"]) expect(permissions.list(at("t1", "p1", each))).toEqual([]);
    expect(page).toBeNull();
  });

  it("asks anew in the new profile what was refused in the old one", async () => {
    send(open(OUTSIDE));
    await pass();
    reply("deny");
    await pass();
    switchTo("aa");
    await agents.handBack("t1", "1", "");
    send(open(OUTSIDE));
    await pass();
    expect(state!.question).toMatchObject({ profile: "aa" });
  });

  it("refuses everything in a closed one: this computer's pages and what is always allowed too", async () => {
    permissions.allow(at("t1", "p1", "aa"), "https://gitlab.com", "always");
    [profile, known] = ["aa", HOME];
    closed = { aa: "closed to agents" };
    for (const command of [open(HOME), open(OUTSIDE), press, { do: "console" }, { do: "screenshot" }, { do: "status" }] as Command[]) {
      expect(await run(command), command.do).toBe("closed to agents");
    }
    expect(page).toBeNull();
    expect(state).toBeNull();
  });

  it("stops at once when the user closes the profile or the browser", async () => {
    await run(open(HOME));
    page!.stuck = true;
    const request = send({ do: "eval", code: "1" });
    await pass();
    closed = { "": "turned off" };
    agents.profilesChanged();
    await pass(0);
    expect(said(request)).toBe("turned off");
    expect(page!.holder).toBeNull();
    expect(state).toMatchObject({ control: null, question: null });
    closed = {};
    page!.stuck = false;
    expect(await run(press)).toBe("Pressed the key.");
  });

  it("closes while a question hangs", async () => {
    const request = send(open(OUTSIDE));
    await pass();
    closed = { [EACH_PROJECT]: "closed to agents" };
    agents.profilesChanged();
    await pass(0);
    expect(said(request)).toBe("closed to agents");
    expect(state!.question).toBeNull();
  });
});

describe("a page the user closes", () => {
  const close = () => {
    agents.closed("t1", "1");
    [page, known] = [null, ""];
  };

  beforeEach(async () => {
    await run(open(HOME));
  });

  it("stops the command that is at work there, with the reason", async () => {
    page!.stuck = true;
    const request = send({ do: "eval", code: "1" });
    await pass();
    close();
    await pass(0);
    expect(said(request)).toMatch(/^the user closed this page/);
    expect(state).toMatchObject({ control: null });
  });

  it("is refused for the rest of the turn, unless the agent opens one again", async () => {
    close();
    expect(await run(press)).toMatch(/^the user closed this page/);
    expect(await run({ do: "snapshot" })).toMatch(/^the user closed this page/);
    expect(await run(open(HOME))).toMatch(/^Opened/);
    expect(await run(press)).toBe("Pressed the key.");
  });

  it("is forgotten with the turn", async () => {
    close();
    agents.done("t1");
    expect(await run(press)).not.toMatch(/closed this page/);
  });

  it("answers the question about a site that was open", async () => {
    const request = send(open(OUTSIDE));
    await pass();
    close();
    await pass(0);
    expect(said(request)).toMatch(/^the user closed this page/);
    expect(state!.question).toBeNull();
  });
});

it("gives a picture with its size", async () => {
  await run(open(HOME));
  const request = send({ do: "screenshot" });
  await pass();
  expect(answers.get(request)).toMatchObject({ outcome: "done", picture: { data: "AAAA", width: 8, height: 6 } });
});

it("knows no page before one is opened, and loads again the one the thread had", async () => {
  expect(await run({ do: "snapshot" })).toMatch(/no page open.*qcc browser open/);
  known = HOME;
  expect(await run({ do: "console" })).toMatch(/Errors/);
  expect(page!.url()).toBe(HOME);
});

describe("handing the page back", () => {
  const RULE = "\n\n---\n\n";
  const refused = async () => expect(await run(press)).toMatch(/^the user took over the page.*hand it back/);
  const handBack = (note = "") => agents.handBack("t1", "1", note);
  const switchTo = (to: string) => {
    profile = to;
    agents.profilesChanged();
  };

  beforeEach(async () => {
    await run(open(HOME));
  });

  it("tells the agent once, in the running turn, with the user's words under a rule", async () => {
    agents.takeOver("t1", "1");
    await refused();
    await handBack("  I logged in > open the invoices  ");
    expect(sent).toHaveLength(1);
    const [said, note] = sent[0]!.split(RULE);
    expect(note).toBe("I logged in > open the invoices");
    expect(said!.split("\n").every((line) => line.startsWith("> "))).toBe(true);
    expect(said).toMatch(/^> Page handed back\n.*Tab 1 beside this thread is yours again.*new `qcc browser snapshot`/);
    expect(said).not.toMatch(/Address|changed/);
    expect(state!.control).toBe("agent");

    await handBack("again");
    expect(await run(press)).toBe("Pressed the key.");
    agents.done("t1");
    await handBack("and again");
    expect(sent).toHaveLength(1);
    expect(state!.control).toBeNull();
  });

  it("says only what qcc has to say when the user writes nothing", async () => {
    agents.takeOver("t1", "1");
    await handBack("   ");
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain("---");
    expect(sent[0]).not.toContain("the user says");
  });

  it("keeps the page for the user past the turn that the takeover got in the way of", async () => {
    agents.takeOver("t1", "1");
    await refused();
    agents.done("t1");
    expect(state).toMatchObject({ control: "user", question: null });
    expect(agents.states()).toHaveLength(1);
    await pass(600_000);
    expect(state!.control).toBe("user");

    await handBack("signed in");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.endsWith(`${RULE}signed in`)).toBe(true);
    expect(state!.control).toBeNull();
    expect(page!.holder).toBeNull();
    expect(await run(press)).toBe("Pressed the key.");
    expect(state!.control).toBe("agent");
  });

  it("keeps it too when a command was cut short, or the agent was told it has not the page", async () => {
    page!.stuck = true;
    const request = send({ do: "eval", code: "1" });
    await pass();
    agents.takeOver("t1", "1");
    agents.done("t1");
    await pass(600_000);
    expect(said(request)).toMatch(/^the user took over/);
    expect(state!.control).toBe("user");

    await handBack();
    page!.stuck = false;
    await run(press);
    agents.takeOver("t1", "1");
    expect(await run({ do: "status" })).toMatch(/took it over/);
    agents.done("t1");
    expect(state!.control).toBe("user");
  });

  it("is over with the turn if the takeover was in nobody's way", async () => {
    agents.takeOver("t1", "1");
    await run({ do: "console" });
    await run({ do: "screenshot" });
    agents.done("t1");
    expect(state!.control).toBeNull();
    await handBack("too late");
    expect(sent).toEqual([]);
  });

  it("gives the agent nothing back by a command or a turn the user did not start", async () => {
    agents.takeOver("t1", "1");
    await refused();
    agents.done("t1");
    for (const command of [press, open(HOME), { do: "reload" }, { do: "eval", code: "1" }] as Command[]) {
      expect(await run(command), command.do).toMatch(/^the user took over/);
    }
    expect(await run(press, { inTurn: false })).toMatch(/^the user took over/);
    await pass(600_000);
    expect(await run({ do: "console" })).toMatch(/Errors/);
    agents.done("t1");
    expect(state!.control).toBe("user");
    expect(sent).toEqual([]);
  });

  it("lets go of a waiting page when the user writes to the thread, and says nothing of its own", async () => {
    agents.takeOver("t1", "1");
    await refused();
    // In the running turn they still have it.
    agents.userWrote("t1");
    expect(state!.control).toBe("user");
    agents.done("t1");
    agents.userWrote("t1");
    expect(state!.control).toBeNull();
    await handBack();
    expect(sent).toEqual([]);
    expect(await run(press)).toBe("Pressed the key.");
  });

  it("tells the address it moved to without the query and the fragment", async () => {
    agents.takeOver("t1", "1");
    page!.leadTo("http://me:secret@localhost:5173/invoices?token=abc#part");
    await handBack();
    expect(sent[0]).toContain("> Address: was `http://localhost:5173/`, now `http://localhost:5173/invoices`");
    expect(sent[0]).not.toMatch(/token|abc|part|secret/);

    agents.takeOver("t1", "1");
    page!.leadTo("http://localhost:5173/invoices?token=other");
    await handBack();
    expect(sent[1]).toContain("> Its address changed meanwhile.");
    expect(sent[1]).not.toMatch(/token|other/);
  });

  it("names no site the agent may not use", async () => {
    agents.takeOver("t1", "1");
    page!.leadTo("https://bank.example/accounts/42");
    await handBack("look");
    expect(sent[0]).toContain("> Address: was `http://localhost:5173/`, now another site");
    expect(sent[0]).not.toMatch(/bank|accounts/);
    // And the hand back allowed nothing.
    send({ do: "console" });
    await pass();
    expect(state!.question).toMatchObject({ site: "https://bank.example", reason: "read" });
  });

  it("names a site the user has allowed", async () => {
    permissions.allow(at("t1", "p1"), "https://gitlab.com", "always");
    agents.takeOver("t1", "1");
    page!.leadTo(`${OUTSIDE}group/project?private_token=x`);
    await handBack();
    expect(sent[0]).toContain("now `https://gitlab.com/group/project`");
    expect(sent[0]).not.toContain("private_token");
  });

  it("goes by the profile the page has when it is handed back", async () => {
    permissions.allow(at("t1", "p1"), "https://gitlab.com", "always");
    await run(open(OUTSIDE));
    agents.takeOver("t1", "1");
    switchTo("aa");
    // The window loads the page anew, with the other cookies.
    made = "aa";
    page!.history = [HOME];
    page!.at = 0;
    await handBack();
    expect(sent[0]).toContain("was another site, now `http://localhost:5173/`");
    expect(sent[0]).not.toContain("gitlab");
  });

  it("drops a waiting page whose profile is switched or closed", async () => {
    for (const change of [() => switchTo("aa"), () => ((closed = { aa: "closed to agents" }), agents.profilesChanged())]) {
      agents.takeOver("t1", "1");
      await refused();
      agents.done("t1");
      change();
      expect(state!.control).toBeNull();
      await handBack();
      expect(sent).toEqual([]);
      await run(press);
    }
  });

  it("drops a waiting page that is closed, but not one made anew", async () => {
    agents.takeOver("t1", "1");
    await refused();
    agents.done("t1");
    agents.gone("t1", "1", 3, false);
    expect(state!.control).toBe("user");
    page = null;
    agents.gone("t1", "1", 7, false);
    expect(state!.control).toBeNull();
  });

  it("drops it when the thread is archived", async () => {
    agents.takeOver("t1", "1");
    await refused();
    agents.done("t1");
    agents.archived("t1");
    expect(state!.control).toBeNull();
    await handBack();
    expect(sent).toEqual([]);
  });

  it("keeps the page for another try if the message could not be sent", async () => {
    agents.takeOver("t1", "1");
    await refused();
    sendFails = true;
    await expect(handBack("hello")).rejects.toThrow("said no");
    expect(state!.control).toBe("user");
    await refused();
    agents.done("t1");
    await expect(handBack("hello")).rejects.toThrow("said no");
    expect(state!.control).toBe("user");
    sendFails = false;
    await handBack("hello");
    expect(sent).toHaveLength(1);
  });
});

describe("a note being written under the page", () => {
  const taken = async () => {
    await run(open(HOME));
    agents.takeOver("t1", "1");
  };
  const handBack = async () => {
    await agents.handBack("t1", "1", note);
    note = "";
  };
  /** The user erases the field and leaves it. */
  const erase = () => {
    note = "";
    agents.dismiss("t1", "1");
  };
  const waits = () => expect(state).toMatchObject({ control: "user", dismissible: true });
  const released = () => expect(state!.control).toBeNull();

  beforeEach(taken);

  it("holds the page past the turn though the takeover was in nobody's way", async () => {
    note = "signed in";
    agents.done("t1");
    waits();
    await pass(600_000);
    waits();
    await handBack();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.endsWith("\n\n---\n\nsigned in")).toBe(true);
    released();
    expect(await run(press)).toBe("Pressed the key.");
  });

  it("holds nothing once erased, before the turn ends or after", async () => {
    note = "x";
    note = "";
    agents.done("t1");
    released();
    await run(press);
    agents.takeOver("t1", "1");
    note = "x";
    agents.done("t1");
    erase();
    released();
    await handBack();
    expect(sent).toEqual([]);
  });

  it("is not held by blanks", () => {
    note = "  ";
    agents.done("t1");
    released();
  });

  it("is kept when a command from outside a turn would let go after a while", async () => {
    await agents.handBack("t1", "1", "");
    agents.done("t1");
    await run(press, { inTurn: false });
    agents.takeOver("t1", "1");
    await run({ do: "console" }, { inTurn: false });
    note = "typing";
    await pass(60_000);
    waits();
    erase();
    released();
  });

  it("is kept when the wait for an answer about a site runs out", async () => {
    await run({ do: "console" });
    page!.leadTo(OUTSIDE);
    send({ do: "console" }, { inTurn: false, timeout: 3000 });
    await pass(3000);
    expect(state).toMatchObject({ control: "user", dismissible: false });
    note = "typing";
    await pass(300_000);
    waits();
    expect(state!.question).toBeNull();
  });

  it("is kept when the user writes to the thread, though the page waits for them no longer", async () => {
    await run(press);
    note = "typing";
    agents.done("t1");
    expect(state).toMatchObject({ control: "user", dismissible: false });
    agents.userWrote("t1");
    waits();
    erase();
    released();
  });

  it("stays when a later turn is refused, and dismissing is no longer taken", async () => {
    note = "typing";
    agents.done("t1");
    waits();
    expect(await run(press)).toMatch(/^the user took over/);
    expect(state).toMatchObject({ control: "user", dismissible: false });
    note = "";
    agents.dismiss("t1", "1");
    expect(state).toMatchObject({ control: "user", dismissible: false });
  });

  it("is not dismissed while the agent asks about a site", async () => {
    note = "typing";
    agents.done("t1");
    page!.leadTo(OUTSIDE);
    send({ do: "console" });
    await pass();
    expect(state).toMatchObject({ control: "user", dismissible: false });
    agents.dismiss("t1", "1");
    expect(state!.question).not.toBeNull();
  });

  it("is kept through a switch of profile, a page let go and a daemon that is gone", async () => {
    await run(press);
    note = "typing";
    agents.done("t1");
    profile = "aa";
    agents.profilesChanged();
    waits();
    page = null;
    agents.gone("t1", "1", 7, false);
    waits();
    agents.reset();
    waits();
    await handBack();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("typing");
  });

  it("is kept when the daemon goes in the middle of a turn", () => {
    note = "typing";
    agents.reset();
    waits();
  });

  it("goes with a profile closed to agents, and with an archived thread", async () => {
    note = "typing";
    agents.done("t1");
    closed = { "": "turned off" };
    agents.profilesChanged();
    released();
    closed = {};
    note = "";
    await run(press);
    agents.takeOver("t1", "1");
    note = "typing";
    agents.done("t1");
    agents.archived("t1");
    released();
  });
});

describe("tabs", () => {
  const report = (request: number) => {
    const outcome = answers.get(request);
    if (outcome?.outcome !== "done") throw new Error(`failed: ${outcome?.message ?? "no answer"}`);
    return outcome.report;
  };
  const answer = async (command: Command, options = {}) => {
    const request = send(command, options);
    await pass();
    return report(request);
  };
  /** A tab of the user's, or of the agent's. */
  const tab = (name: string, url: string, own = false): FakePage => {
    const made = new FakePage(Number(name) + 100);
    made.leadTo(url);
    more.set(name, { url, page: made, own });
    return made;
  };
  /** The page thread t1 has in its first tab, opened by the user. */
  const users = (url = HOME) => {
    [page, made, first] = [new FakePage(), profile, { own: false }];
    page.leadTo(url);
    return page;
  };
  const acting = () => heard?.pages.filter(({ control }) => control === "agent").map((each) => each.page);
  const ADMIN = "http://localhost:5174/";
  const eval_: Command = { do: "eval", code: "1" };

  it("has the agent on one at a time, and leaves the others to the user", async () => {
    users();
    const other = tab("2", ADMIN);
    expect((await answer(press)).tab).toEqual({ id: "1", of: 2 });
    expect(page!.holder).not.toBeNull();
    expect(other.holder).toBeNull();
    expect(acting()).toEqual(["1"]);
    expect((await answer({ do: "use", tab: "2" })).message).toBe("You are on tab 2 now.");
    expect(page!.held).toBe(false);
    expect(other.held).toBe(true);
    expect(acting()).toEqual(["2"]);
    await answer(press);
    expect([page!.keys, other.keys]).toEqual([["a"], ["a"]]);
  });

  it("opens an address in the tab that has it, without loading the user's anew", async () => {
    const mine = users(`${HOME}invoices/`);
    const loads = mine.history.length;
    const { message, tab: at } = await answer(open("localhost:5173/invoices#totals"));
    expect(message).toMatch(/open already, in a tab of the user's.*not loaded anew/);
    expect(at).toEqual({ id: "1", of: 1 });
    expect(mine.history).toHaveLength(loads);
    expect(more.size).toBe(0);
  });

  it("never leads a tab of the user's elsewhere, and goes on in its own", async () => {
    const mine = users();
    await run(press);
    expect((await answer(open(ADMIN))).tab).toEqual({ id: "2", of: 2 });
    expect(mine.url()).toBe(HOME);
    expect((await answer(open(`${ADMIN}users`))).tab).toEqual({ id: "2", of: 2 });
    expect(more.get("2")!.page!.url()).toBe(`${ADMIN}users`);
    // Also from the user's tab, and in a later turn.
    await run({ do: "use", tab: "1" });
    agents.done("t1");
    expect((await answer(open(`${ADMIN}roles`))).tab!.id).toBe("2");
    expect((await answer({ ...open(ADMIN), new: true } as Command)).tab).toEqual({ id: "3", of: 3 });
    expect(mine.url()).toBe(HOME);
  });

  it("loads its own page again when it opens the same address", async () => {
    await run(open(HOME));
    const { length } = page!.history;
    expect(await run(open(HOME))).toBe("Opened the page.");
    expect(page!.history.length).toBe(length + 1);
  });

  it("begins with the tab of the card in the user's message, else with what they look at", async () => {
    users();
    for (const name of ["2", "3"]) tab(name, `http://localhost:${name}000/`);
    [shown, card] = ["2", "3"];
    expect((await answer({ do: "console" })).tab!.id).toBe("3");
    // It stays there, whatever the user turns to, until the turn ends.
    card = "1";
    expect((await answer({ do: "console" })).tab!.id).toBe("3");
    agents.done("t1");
    card = null;
    expect((await answer({ do: "console" })).tab!.id).toBe("2");
    agents.done("t1");
    // The card's tab was closed since.
    [shown, card] = ["1", "8"];
    expect((await answer({ do: "console" })).tab!.id).toBe("1");
  });

  it("begins with what a new message is about, though a page was handed back before it", async () => {
    users();
    tab("2", ADMIN);
    await run(press);
    agents.takeOver("t1", "1");
    await run(press);
    agents.done("t1");
    await agents.handBack("t1", "1", "");
    // The turn that began went by without the browser.
    card = "2";
    agents.userWrote("t1");
    expect((await answer({ do: "console" })).tab!.id).toBe("2");
    // In a turn at work the agent is not taken elsewhere.
    card = "1";
    agents.userWrote("t1");
    expect((await answer({ do: "console" })).tab!.id).toBe("2");
  });

  it("lists them, and nothing of a site the agent may not use but that it is another", async () => {
    users();
    tab("2", "https://bank.example/accounts/42?token=x");
    tab("3", ADMIN, true);
    await run({ do: "use", tab: "3" });
    const { message, tabs } = await answer({ do: "tabs" });
    expect(message).toMatch(/^3 tabs\./);
    expect(tabs!.map(({ id, address, title }) => [id, address, title])).toEqual([["1", HOME, "Title"], ["2", undefined, undefined], ["3", ADMIN, "Title"]]);
    expect(tabs![1]!.notes.join()).toMatch(/the user's.*another site/);
    expect(tabs![2]!.notes.slice(0, 2)).toEqual(["you are on it", "opened by you"]);
    expect(JSON.stringify([message, tabs])).not.toMatch(/bank|accounts|token/);
    expect(state!.question).toBeNull();
    expect(await run({ do: "use", tab: "7" })).toMatch(/no such tab/);
  });

  it("asks about the site of a tab it goes to, and leaves it free if refused", async () => {
    users();
    const other = tab("2", OUTSIDE);
    const request = send({ do: "use", tab: "2" });
    await pass();
    expect(state!.question).toMatchObject({ site: "https://gitlab.com", reason: "read", page: "2" });
    reply("deny");
    await pass();
    expect(said(request)).toMatch(/^tab 2: the user did not allow gitlab\.com/);
    expect(other.holder).toBeNull();
    expect(heard!.pages).toEqual([]);
  });

  it("shares what is allowed among the tabs", async () => {
    users();
    for (const name of ["2", "3"]) tab(name, OUTSIDE);
    const request = send({ do: "use", tab: "2" });
    await pass();
    reply("thread");
    await pass();
    expect(said(request)).toBe("You are on tab 2 now.");
    expect(await run({ do: "use", tab: "3" })).toBe("You are on tab 3 now.");
  });

  it("closes what the agent has opened, and nothing else", async () => {
    users();
    await run(open(ADMIN));
    expect(await run({ do: "close", tab: "1" })).toMatch(/tab 1 is the user's/);
    shown = "2";
    expect(await run({ do: "close" })).toMatch(/the user is looking at tab 2/);
    shown = "1";
    expect((await answer({ do: "close" })).message).toMatch(/^Closed tab 2\./);
    expect(more.size).toBe(0);
    expect(await run({ do: "close" })).toMatch(/you are on no tab/);
    // What the user looks at is next.
    expect((await answer({ do: "console" })).tab).toEqual({ id: "1", of: 1 });
  });

  it("has a takeover hold for its tab, and not be gone around by opening the same address", async () => {
    users();
    await run(press);
    agents.takeOver("t1", "1");
    expect(await run(press)).toMatch(/^the user took over the page/);
    for (const again of [open(`${HOME}#x`), { ...open(HOME), new: true } as Command]) {
      expect(await run(again)).toMatch(/took over this page, which is in tab 1/);
    }
    expect(more.size).toBe(0);
    // The user went on meanwhile: where they are now counts as well.
    page!.leadTo(`${HOME}login`);
    expect(await run(open(`${HOME}login`))).toMatch(/took over this page/);

    expect((await answer(open(ADMIN))).tab!.id).toBe("2");
    expect(await run(press)).toBe("Pressed the key.");
    expect(heard!.pages.map(({ page: name, control }) => [name, control])).toEqual([["1", "user"], ["2", "agent"]]);
    // It may be looked at all the same.
    expect(await run({ do: "use", tab: "1" })).toMatch(/The user took it over: only reading works/);
    expect(await run(press)).toMatch(/^tab 1: the user took over/);
  });

  it("does not stop a command in one tab when the user takes or closes another", async () => {
    users();
    await run(press);
    agents.takeOver("t1", "1");
    await run(open(ADMIN));
    more.get("2")!.page!.stuck = true;
    const request = send(eval_);
    await pass();
    agents.closed("t1", "1");
    await pass(0);
    expect(answers.has(request)).toBe(false);
    agents.takeOver("t1", "2");
    await pass(0);
    expect(said(request)).toMatch(/^tab 2: the user took over/);
  });

  it("refuses what is meant for a tab the user has closed, and lets the agent go to another", async () => {
    users();
    await run(open(ADMIN));
    more.delete("2");
    agents.closed("t1", "2");
    expect(await run(press)).toMatch(/^the user closed this page/);
    expect(await run({ do: "status" })).toMatch(/closed the page you were on/);
    expect(page!.keys).toEqual([]);
    expect(await run({ do: "use", tab: "1" })).toBe("You are on tab 1 now.");
    expect(await run(press)).toBe("Pressed the key.");
    // One it was not on is nothing to it.
    tab("4", ADMIN);
    agents.closed("t1", "4");
    expect(await run(press)).toBe("Pressed the key.");
  });

  it("hands back one of them by its number, without taking the agent from another", async () => {
    users();
    await run(press);
    agents.takeOver("t1", "1");
    await run(open(ADMIN));
    await agents.handBack("t1", "1", "done there");
    expect(sent[0]).toMatch(/Tab 1 beside this thread is yours again\. You are on another now: `qcc browser use 1` goes there/);
    expect((await answer(press)).tab!.id).toBe("2");
    expect(heard!.pages.map((each) => each.page)).toEqual(["2"]);

    // After the turn it is the one the next begins with.
    agents.takeOver("t1", "2");
    await run(press);
    agents.done("t1");
    await agents.handBack("t1", "2", "");
    expect(sent[1]).toMatch(/Tab 2 beside this thread is yours again\. Refs/);
    expect((await answer(press)).tab!.id).toBe("2");
  });

  it("gives every tab back at the end of the turn", async () => {
    users();
    await run(press);
    agents.takeOver("t1", "1");
    await run(press);
    await run(open(ADMIN));
    agents.done("t1");
    expect(more.get("2")!.page!.holder).toBeNull();
    // The one the agent was refused waits for the user.
    expect(heard!.pages.map(({ page: name, control }) => [name, control])).toEqual([["1", "user"]]);
  });

  it("switches all of them with the profile", async () => {
    users();
    await run(press);
    agents.takeOver("t1", "1");
    await run(open(ADMIN));
    profile = "aa";
    agents.profilesChanged();
    expect(heard!.pages.map(({ control }) => control)).toEqual(["user", "user"]);
    expect(more.get("2")!.page!.holder).toBeNull();
  });

  describe("and refs", () => {
    /** One button, as Chromium tells of it. */
    const readable = (each: FakePage, node: number) => {
      each.cdp = (method: string) =>
        Promise.resolve(
          method === "Page.getFrameTree"
            ? { frameTree: { frame: { id: "f", url: each.url() } } }
            : method === "DOMSnapshot.captureSnapshot"
              ? { documents: [], strings: [] }
              : method === "Accessibility.getFullAXTree"
                ? { nodes: [{ nodeId: "1", role: { value: "button" }, name: { value: "Buy" }, backendDOMNodeId: node }] }
                : { result: { type: "string", value: "said" } },
        ) as never;
    };

    it("refuses one of another tab, with where it is from", async () => {
      readable(users(), 5);
      readable(tab("2", ADMIN), 5);
      expect((await answer({ do: "snapshot" })).content).toContain("[ref=e1]");
      await run({ do: "use", tab: "2" });
      expect((await answer({ do: "snapshot" })).content).toContain("[ref=e2]");
      expect(await run({ do: "click", element: "e1" })).toMatch(/^tab 2: e1 is of tab 1, and you are on tab 2.*use 1/);
      expect(await run({ do: "click", element: "e9" })).toMatch(/e9 is not on the page/);
    });

    it("goes to the tab of a ref while on none", async () => {
      readable(users(), 5);
      const other = tab("2", ADMIN);
      readable(other, 6);
      await run({ do: "use", tab: "2" });
      await run({ do: "snapshot" });
      agents.done("t1");
      const request = send({ do: "hover", element: "e1" });
      await pass();
      expect(said(request)).toMatch(/^tab 2: /);
    });
  });

  describe("that a page opens", () => {
    /** What the agent's key sets off in the page. */
    const opens = (from: FakePage, url: string, window: FakePage | null) => {
      popup = window;
      from.key = ({ type }) => {
        if (type !== "keyDown") return;
        const holder = from.holder!.opens(url, window);
        window?.watch(holder);
        // The first page of a window is watched as any other.
        if (window) window.leadTo(url);
      };
    };

    it("are the agent's, told of in the answer, and not gone to", async () => {
      opens(users(), `${ADMIN}report`, null);
      const { message, tab: at } = await answer(press);
      expect(message).toBe("Pressed the key. It opened localhost:5174 in tab 2: `qcc browser use 2` goes there.");
      expect(at).toEqual({ id: "1", of: 2 });
      expect(more.get("2")).toMatchObject({ own: true });
      expect(more.get("2")!.page!.url()).toBe(`${ADMIN}report`);
    });

    it("are asked about when they are of another site, before anything is loaded", async () => {
      opens(users(), OUTSIDE, null);
      const request = send(press);
      await pass();
      expect(state!.question).toMatchObject({ site: "https://gitlab.com", reason: "opened", from: "localhost:5173" });
      expect(more.size).toBe(0);
      reply("deny");
      await pass();
      expect(said(request)).toMatch(/wanted to open gitlab\.com in a new tab.*Nothing was opened/);
      expect(more.size).toBe(0);
    });

    it("are asked about when a redirect leads there", async () => {
      const from = users();
      opens(from, `${HOME}out`, null);
      const make = more.set.bind(more);
      more.set = (name, made) => {
        made.page?.redirects.set(`${HOME}out`, OUTSIDE);
        return make(name, made);
      };
      const request = send(press);
      await pass();
      expect(state!.question).toMatchObject({ reason: "opened", site: "https://gitlab.com" });
      expect(more.get("2")!.page!.url()).toBe("about:blank");
      reply("thread");
      await pass();
      expect(said(request)).toMatch(/It opened gitlab\.com in tab 2/);
    });

    it("keep a window to the same rules, and close it when refused", async () => {
      const window = new FakePage(900, true);
      opens(users(), OUTSIDE, window);
      const request = send(press);
      await pass();
      expect(window.url()).toBe("about:blank");
      expect(state!.question).toMatchObject({ reason: "opened", site: "https://gitlab.com" });
      reply("deny");
      await pass();
      expect(answers.get(request)!.outcome).toBe("failed");
      expect(window.closed).toBe(true);
    });

    it("bring the agent back to the page that opened a window once that closes itself", async () => {
      const window = new FakePage(900, true);
      opens(users(), `${ADMIN}login`, window);
      expect((await answer(press)).message).toMatch(/It opened localhost:5174 in tab 9, a window of its own/);
      await run({ do: "use", tab: "9" });
      const shot = send({ do: "screenshot" });
      await pass();
      // Not by way of the app's window, where there is nothing of it to see.
      expect(answers.get(shot)).toMatchObject({ picture: { data: "BBBB" } });
      window.key = ({ type }) => {
        if (type !== "keyDown") return;
        window.closed = true;
        more.delete("9");
        agents.gone("t1", "9", 900, true);
      };
      const { message, tab: at } = await answer(press);
      expect(message).toMatch(/^The window of tab 9 was closed.*You are on tab 1 again/);
      expect(at).toEqual({ id: "1", of: 1 });
      page!.key = () => {};
      expect((await answer(press)).tab!.id).toBe("1");
    });

    it("are watched where they go by themselves later in the turn", async () => {
      const window = new FakePage(900, true);
      opens(users(), "about:blank", window);
      await run(press);
      window.leadTo(OUTSIDE);
      expect(window.url()).toBe("about:blank");
      agents.done("t1");
      expect(window.holder).toBeNull();
    });
  });

  it("keeps a page the agent holds from a site that is not allowed, whoever leads it there, and the user's tabs free", async () => {
    const mine = users();
    const other = tab("2", ADMIN);
    await run({ do: "use", tab: "2" });
    // As `opener.location = …` in a window would, also once the agent has gone on to that window.
    other.leadTo(OUTSIDE);
    expect(other.url()).toBe(ADMIN);
    tab("3", HOME, true);
    await run({ do: "use", tab: "3" });
    other.leadTo(OUTSIDE);
    expect(other.url()).toBe(ADMIN);
    mine.leadTo(OUTSIDE);
    expect(mine.url()).toBe(OUTSIDE);
    const request = send({ do: "use", tab: "1" });
    await pass();
    expect(said(request)).toBeUndefined();
    expect(state!.question).toMatchObject({ reason: "read", page: "1" });
  });

  it("watches no page past the end of the turn", async () => {
    users();
    const other = tab("2", ADMIN);
    await run(press);
    await run({ do: "use", tab: "2" });
    expect(page!.holder).not.toBeNull();
    agents.done("t1");
    expect([page!.holder, other.holder]).toEqual([null, null]);
  });
});
