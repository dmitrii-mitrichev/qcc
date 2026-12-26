import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AgentPage, type Holder, Agents } from "./agent.cjs";
import type { PageAgent, PageFailure } from "./bridge.cjs";
import type { Command, Outcome } from "./commands.cjs";
import { Permissions } from "./permissions.cjs";
import { EACH_PROJECT, holdsNothing } from "./shared.mjs";

const HOME = "http://localhost:5173/";
const OUTSIDE = "https://gitlab.com/";
const at = (thread: string, project: string, profile = EACH_PROJECT) => ({ thread, project, profile });

/** Stands for a guest: a held page goes only where its holder lets it. */
class FakePage implements AgentPage {
  readonly id = 7;
  history = ["about:blank"];
  at = 0;
  holder: Holder | null = null;
  holds = 0;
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
  hold = (by: Holder | null) => {
    this.holder = by;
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
let state: PageAgent | null;
let cookies: boolean;
let profile: string;
/** By profile, or for all of them under "". */
let closed: Record<string, string>;
/** The profile the page was made with. */
let made: string;
/** The messages sent for the user, to thread t1. */
let sent: string[];
let sendFails: boolean;
/** What is written in the window under the page of t1. */
let note: string;
const answers = new Map<number, Outcome>();
let last = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qcc-agent-"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  [page, known, state, cookies, profile, closed, made] = [null, "", null, false, EACH_PROJECT, {}, ""];
  [sent, sendFails, note] = [[], false, ""];
  answers.clear();
  permissions = new Permissions(join(dir, "sites.json"));
  agents = new Agents({
    profileOf: () => profile,
    closed: (of) => closed[""] ?? closed[of] ?? null,
    page: (place) => (made === place.profile ? page : null),
    permissions,
    hasCookies: () => Promise.resolve(cookies),
    ask: (request) => {
      if (request.ask === "page") return Promise.resolve({ project: "p1", url: page?.url() ?? known, loaded: page !== null && made === profile });
      if (request.ask === "make" && (page === null || made !== profile)) [page, made] = [new FakePage(), profile];
      if (request.ask === "picture") return Promise.resolve({ mime: "image/png", data: "AAAA", width: 8, height: 6 });
      return Promise.resolve(null);
    },
    tell: (agent) => {
      state = agent;
      // As the window does (`setAgent`), at once.
      if (holdsNothing(agent, note)) agents.dismiss(agent.thread);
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
    agents.takeOver("t1");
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
    agents.takeOver("t1");
    expect(state!.control).toBe("user");
    expect(page!.holder).toBeNull();
    expect(await run(press)).toMatch(/^the user took over the page/);
    expect(page!.keys).toEqual([]);
    expect(await run({ do: "console" })).toMatch(/Errors and failed requests/);
    expect(await run({ do: "screenshot" })).toMatch(/Took a picture/);
    expect(await run({ do: "status" })).toMatch(/took it over/);
    await agents.handBack("t1", "");
    expect(await run(press)).toBe("Pressed the key.");
    expect(page!.holder).not.toBeNull();
  });

  it("stops the command that is changing the page", async () => {
    page!.stuck = true;
    const request = send({ do: "eval", code: "1" });
    await pass();
    expect(said(request)).toBeUndefined();
    agents.takeOver("t1");
    await pass(0);
    expect(said(request)).toMatch(/^the user took over/);
  });

  it("ends with the turn, and the next one starts with the agent", async () => {
    agents.takeOver("t1");
    agents.done("t1");
    expect(state).toMatchObject({ control: null, cursor: null, question: null });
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
    await agents.handBack("t1", "");
    expect(await run(press)).toBe("Pressed the key.");
    expect(page).not.toBe(before);
    expect(before.keys).toEqual([]);
  });

  it("stops even a command that only reads: it would be of the other page", async () => {
    await run(open(HOME));
    agents.takeOver("t1");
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
    await agents.handBack("t1", "");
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
    agents.closed("t1");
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
  const handBack = (note = "") => agents.handBack("t1", note);
  const switchTo = (to: string) => {
    profile = to;
    agents.profilesChanged();
  };

  beforeEach(async () => {
    await run(open(HOME));
  });

  it("tells the agent once, in the running turn, with the user's words under a rule", async () => {
    agents.takeOver("t1");
    await refused();
    await handBack("  I logged in > open the invoices  ");
    expect(sent).toHaveLength(1);
    const [said, note] = sent[0]!.split(RULE);
    expect(note).toBe("I logged in > open the invoices");
    expect(said!.split("\n").every((line) => line.startsWith("> "))).toBe(true);
    expect(said).toMatch(/^> Page handed back\n.*yours again.*new `qcc browser snapshot`/);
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
    agents.takeOver("t1");
    await handBack("   ");
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain("---");
    expect(sent[0]).not.toContain("the user says");
  });

  it("keeps the page for the user past the turn that the takeover got in the way of", async () => {
    agents.takeOver("t1");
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
    agents.takeOver("t1");
    agents.done("t1");
    await pass(600_000);
    expect(said(request)).toMatch(/^the user took over/);
    expect(state!.control).toBe("user");

    await handBack();
    page!.stuck = false;
    await run(press);
    agents.takeOver("t1");
    expect(await run({ do: "status" })).toMatch(/took it over/);
    agents.done("t1");
    expect(state!.control).toBe("user");
  });

  it("is over with the turn if the takeover was in nobody's way", async () => {
    agents.takeOver("t1");
    await run({ do: "console" });
    await run({ do: "screenshot" });
    agents.done("t1");
    expect(state!.control).toBeNull();
    await handBack("too late");
    expect(sent).toEqual([]);
  });

  it("gives the agent nothing back by a command or a turn the user did not start", async () => {
    agents.takeOver("t1");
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
    agents.takeOver("t1");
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
    agents.takeOver("t1");
    page!.leadTo("http://me:secret@localhost:5173/invoices?token=abc#part");
    await handBack();
    expect(sent[0]).toContain("> Address: was `http://localhost:5173/`, now `http://localhost:5173/invoices`");
    expect(sent[0]).not.toMatch(/token|abc|part|secret/);

    agents.takeOver("t1");
    page!.leadTo("http://localhost:5173/invoices?token=other");
    await handBack();
    expect(sent[1]).toContain("> Its address changed meanwhile.");
    expect(sent[1]).not.toMatch(/token|other/);
  });

  it("names no site the agent may not use", async () => {
    agents.takeOver("t1");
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
    agents.takeOver("t1");
    page!.leadTo(`${OUTSIDE}group/project?private_token=x`);
    await handBack();
    expect(sent[0]).toContain("now `https://gitlab.com/group/project`");
    expect(sent[0]).not.toContain("private_token");
  });

  it("goes by the profile the page has when it is handed back", async () => {
    permissions.allow(at("t1", "p1"), "https://gitlab.com", "always");
    await run(open(OUTSIDE));
    agents.takeOver("t1");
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
      agents.takeOver("t1");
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
    agents.takeOver("t1");
    await refused();
    agents.done("t1");
    agents.gone("t1", 3);
    expect(state!.control).toBe("user");
    page = null;
    agents.gone("t1", 7);
    expect(state!.control).toBeNull();
  });

  it("drops it when the thread is archived", async () => {
    agents.takeOver("t1");
    await refused();
    agents.done("t1");
    agents.archived("t1");
    expect(state!.control).toBeNull();
    await handBack();
    expect(sent).toEqual([]);
  });

  it("keeps the page for another try if the message could not be sent", async () => {
    agents.takeOver("t1");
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
    agents.takeOver("t1");
  };
  const handBack = async () => {
    await agents.handBack("t1", note);
    note = "";
  };
  /** The user erases the field and leaves it. */
  const erase = () => {
    note = "";
    agents.dismiss("t1");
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
    agents.takeOver("t1");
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
    await agents.handBack("t1", "");
    agents.done("t1");
    await run(press, { inTurn: false });
    agents.takeOver("t1");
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
    agents.dismiss("t1");
    expect(state).toMatchObject({ control: "user", dismissible: false });
  });

  it("is not dismissed while the agent asks about a site", async () => {
    note = "typing";
    agents.done("t1");
    page!.leadTo(OUTSIDE);
    send({ do: "console" });
    await pass();
    expect(state).toMatchObject({ control: "user", dismissible: false });
    agents.dismiss("t1");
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
    agents.gone("t1", 7);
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
    agents.takeOver("t1");
    note = "typing";
    agents.done("t1");
    agents.archived("t1");
    released();
  });
});
