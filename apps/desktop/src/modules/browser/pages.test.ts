import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PageAgent, PageGone, PageOpened, PageState, ThreadAgent } from "../../../electron/bridge.cjs";
import type { Thread } from "../../api/protocol.gen";

const fake = vi.hoisted(() => {
  const heard: Record<string, (payload: never) => void> = {};
  const listen = (event: string) => (handler: (payload: never) => void) => {
    heard[event] = handler;
    return () => {};
  };
  const done = () => Promise.resolve();
  const control = { load: vi.fn(done), setScheme: vi.fn(done) };
  const browser = {
    dismiss: vi.fn(done), close: vi.fn(done), letGo: vi.fn(done), bind: vi.fn(done), prepare: (jar: string) => Promise.resolve(`persist:${jar}`),
    onPage: listen("page"), onOpen: listen("open"), onGone: listen("gone"),
  };
  const profiles = { get: () => Promise.resolve(fake.chosen), onChange: listen("profiles"), forgetThreads: done };
  const chosen = { named: [], default: "project", projects: {}, threads: {}, agents: true, links: "local", size: "desktop" };
  return { heard, control, browser, profiles, chosen };
});
vi.mock("../../api/browser", () => ({ browser: fake.browser, pageOf: () => fake.control, profiles: fake.profiles }));
// Reads the state as a component would.
vi.mock("react", async (actual) => ({ ...(await actual<object>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get() }));

type Pages = typeof import("./pages");
type Store = InstanceType<typeof import("../../state/store").AppStore>;
let pages: Pages;
let store: Store;
let nextContents = 0;

const settled = () => new Promise((done) => setTimeout(done, 0));
const A = "http://localhost:5173/";
const B = "http://localhost:5174/";

async function start(storage: Record<string, unknown> = {}, layout: Record<string, unknown> = {}): Promise<void> {
  vi.resetModules();
  const kept = new Map(Object.entries(storage).map(([key, value]) => [key, JSON.stringify(value)]));
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
  vi.stubGlobal("window", new EventTarget());
  const { AppStore, provideStore } = await import("../../state/store");
  const api = { call: () => new Promise(() => {}), onNotification: () => () => {}, onDaemonState: () => () => {}, daemonState: () => new Promise(() => {}) };
  store = new AppStore(api as never, (run) => run());
  provideStore(store);
  const thread = (id: string) => ({ id, parent: null, project: "p1", cwd: "/w", environment: null, archived: false }) as unknown as Thread;
  (store as unknown as { set: (patch: object) => void }).set({ threads: { t1: thread("t1"), t2: thread("t2") }, selected: "t1", blockLayout: layout });
  const { ui } = await import("../../ui/registry");
  ui.block({ id: "browser.page", title: "Browser", scope: "thread", placement: { slot: "thread.panel", order: 0 }, render: () => null });
  pages = await import("./pages");
  pages.startPages();
  await settled();
}

const tabs = (thread = "t1") => store.getState().threadTabs[thread]?.open.map(({ key }) => key) ?? [];
const active = (thread = "t1") => store.getState().threadTabs[thread]?.active;
const urlOf = (id: string) => pages.savedPage(pages.getPages(), id).url;
const loaded = () => pages.getPages().loaded.map(({ id }) => id);
const room = { width: 700, height: 700 };
/** The page is drawn: its element gets its web contents. */
async function draw(id: string): Promise<void> {
  pages.showPlace(store.getState().threads[id.split("/")[0]!]!, id, room);
  await settled();
  await bindAll();
}
async function bindAll(): Promise<void> {
  for (const page of pages.getPages().loaded) if (!page.apart) await pages.bindPage(page, ++nextContents);
  await settled();
}
const open = (thread: string, url: string) => {
  pages.openLink(thread, url);
  return `${thread}/${tabs(thread).at(-1)}`;
};

beforeEach(async () => {
  vi.clearAllMocks();
  await start();
});

describe("the tabs of a thread", () => {
  it("show what is open at an address, and open another for one that is not", async () => {
    open("t1", A);
    open("t1", B);
    expect(tabs()).toEqual(["1", "2"]);
    pages.openLink("t1", "http://localhost:5173/#part");
    expect(tabs()).toEqual(["1", "2"]);
    expect(active()).toBe("tab:page:1");
    pages.openLink("t2", A);
    expect(tabs("t2")).toEqual(["1"]);
  });

  it("have one empty page at most, which the next address takes", () => {
    store.openTab("t1", pages.emptyTab("t1"));
    store.openTab("t1", pages.emptyTab("t1"));
    expect(tabs()).toEqual(["1"]);
    open("t1", A);
    expect(tabs()).toEqual(["1"]);
    expect(pages.emptyTab("t1").key).toBe("2");
  });

  it("never have a number twice, after one is closed and after a restart", async () => {
    open("t1", A);
    open("t1", B);
    store.closeTabs("t1", ["tab:page:2"]);
    open("t1", `${B}x`);
    expect(tabs()).toEqual(["1", "3"]);
    await start({
      "qcc.browser-pages": pages.getPages().saved,
      "qcc.panel-tabs": { t1: { open: [], active: null, block: null, closed: [] } },
    });
    expect(open("t1", A)).toBe("t1/4");
  });

  it("come back after a restart in their order, without the windows", async () => {
    const page = (url: string, more = {}) => ({ url, chosenSize: null, expandedSize: "fit", scheme: "system", own: false, apart: false, ...more });
    const tab = (key: string) => ({ kind: "page", key, params: { page: key } });
    await start({
      "qcc.browser-pages": { t1: { pages: { "1": page(A), "2": page("", { apart: true }), "3": page(B), "4": page(`${B}gone`) }, next: 5, last: "3" } },
      "qcc.panel-tabs": { t1: { open: [tab("3"), tab("2"), tab("1")], active: "tab:page:2", block: null, closed: [] } },
    });
    expect(tabs()).toEqual(["3", "1"]);
    expect(active()).toBe("tab:page:1");
    expect(Object.keys(pages.getPages().saved.t1!.pages)).toEqual(["1", "3"]);
  });

  it("keep the one page a thread had, as its first", async () => {
    await start({
      "qcc.browser-pages": { t1: { url: A, chosenSize: "phone", expandedSize: "fit", scheme: "dark" } },
      "qcc.panel-tabs": { t1: { open: [{ kind: "page", key: "1", params: {} }], active: "tab:page:1", block: null, closed: [] } },
    });
    expect(tabs()).toEqual(["1"]);
    expect(pages.savedPage(pages.getPages(), "t1/1")).toMatchObject({ url: A, chosenSize: "phone", scheme: "dark" });
    await draw("t1/1");
    expect(loaded()).toEqual(["t1/1"]);
  });

  it("are kept for a browser that stands by itself, where closing the others is not about them", async () => {
    await start({ "qcc.browser-pages": { t1: { url: A } }, "qcc.panel-tabs": {} }, { "browser.page": { slot: "thread.tabs", order: 5 } });
    expect(tabs()).toEqual(["1"]);
    store.closeAllTabs("t1");
    expect(tabs()).toEqual(["1"]);
    expect(fake.browser.close).not.toHaveBeenCalled();
    expect(pages.currentPage(pages.getPages(), "t1")).toBe("t1/1");
  });
});

describe("loaded pages", () => {
  it("are not loaded again for being shown, hidden or moved, only let go beyond the limit", async () => {
    const first = open("t1", A);
    await draw(first);
    const [before] = pages.getPages().loaded;
    await draw(open("t1", B));
    store.moveTab("t1", "tab:page:2", "tab:page:1");
    pages.leavePlace("t1/2");
    await draw(first);
    expect(pages.getPages().loaded[0]).toBe(before);

    for (let port = 6000; port < 6010; port++) await draw(open(port % 2 ? "t1" : "t2", `http://localhost:${port}/`));
    expect(loaded()).toHaveLength(7);
    expect(loaded()).not.toContain(first);
    // It comes back by its address.
    expect(urlOf(first)).toBe(A);
    await draw(first);
    expect(loaded()).toContain(first);
  });

  it("stay while an agent is at work there", async () => {
    const id = open("t1", A);
    await draw(id);
    pages.setAgent(agent({ page: "1", control: "agent" }));
    for (let port = 6000; port < 6010; port++) await draw(open("t2", `http://localhost:${port}/`));
    expect(loaded()).toContain(id);
  });

  it("all get the cookies of another profile", async () => {
    for (const url of [A, B]) await draw(open("t1", url));
    await draw(open("t2", A));
    await draw("t1/2");
    fake.heard.profiles!({ ...fake.chosen, threads: { t1: "aa" } } as never);
    await settled();
    // The one in view at once, the other when it is shown.
    const jars = () => Object.fromEntries(pages.getPages().loaded.map(({ id, jar }) => [id, jar]));
    expect(jars()).toEqual({ "t2/1": "p1", "t1/2": "own:aa" });
    await draw("t1/1");
    expect(jars()).toMatchObject({ "t1/1": "own:aa" });
  });

  it("keep a size and a color scheme of their own", async () => {
    for (const url of [A, B]) await draw(open("t1", url));
    pages.setSize("t1/2", "phone", false);
    pages.setScheme("t1/1", "dark");
    const saved = (id: string) => pages.savedPage(pages.getPages(), id);
    expect([saved("t1/1").chosenSize, saved("t1/2").chosenSize]).toEqual([null, "phone"]);
    expect([saved("t1/1").scheme, saved("t1/2").scheme]).toEqual(["dark", "system"]);
  });
});

describe("what a page opens", () => {
  const opens = (url: string, background = false) => fake.heard.open!({ thread: "t1", url, background } satisfies PageOpened as never);

  it("is shown, or loaded behind", async () => {
    await draw(open("t1", A));
    opens(B, true);
    await settled();
    expect(active()).toBe("tab:page:1");
    expect(loaded()).toEqual(["t1/1", "t1/2"]);
    opens(`${B}x`);
    expect(active()).toBe("tab:page:3");
    expect(pages.savedPage(pages.getPages(), "t1/3").own).toBe(false);
  });

  it("is no more than a thread may have", async () => {
    for (let count = 0; count < 30; count++) opens(`${B}${count}`, true);
    expect(tabs()).toHaveLength(20);
    await expect(pages.makePage("t1", null, A)).rejects.toThrow(/20 pages open/);
    await expect(pages.adoptPage("t1", 77, false)).rejects.toThrow(/20 pages open/);
    // The user may.
    open("t1", A);
    expect(tabs()).toHaveLength(21);
  });

  it("has a tab for its window, which goes with it and is not offered again", async () => {
    await draw(open("t1", A));
    expect(await pages.adoptPage("t1", 77, false)).toBe("2");
    expect(fake.browser.bind).toHaveBeenLastCalledWith({ thread: "t1", page: "2" }, 77);
    expect(active()).toBe("tab:page:1");
    fake.heard.page!({ thread: "t1", page: "2", contents: 77, url: "https://id.example/login?state=secret", title: "" } as PageState as never);
    expect(pages.addressOf(pages.getPages(), "t1/2")).toContain("id.example");
    expect(JSON.stringify(pages.getPages().saved)).not.toContain("secret");
    // Its opener is not let go of: the window would close.
    for (let port = 6000; port < 6010; port++) await draw(open("t2", `http://localhost:${port}/`));
    expect(loaded()).toEqual(expect.arrayContaining(["t1/1", "t1/2"]));

    fake.heard.gone!({ thread: "t1", page: "2" } satisfies PageGone as never);
    expect(tabs()).toEqual(["1"]);
    expect(store.getState().threadTabs.t1!.closed).toEqual([]);
  });
});

describe("for an agent's command", () => {
  it("tells the pages in the order of the tabs, with the one looked at and the one of the card", async () => {
    const { sendsCards } = await import("../../state/threadNotes");
    for (const url of [A, B]) await draw(open("t1", url));
    store.moveTab("t1", "tab:page:2", "tab:page:1");
    store.openTab("t1", { kind: "file", key: "a.ts", params: {} });
    const { pages: listed, shown, card } = pages.pagesFor("t1");
    expect(listed).toEqual([{ page: "2", url: B, loaded: true, own: false }, { page: "1", url: A, loaded: true, own: false }]);
    // A file is in view now: what was shown last.
    expect([shown, card]).toEqual(["2", null]);

    const note = (tab: string) => ({ page: { kind: "errors", url: A, errors: [], tab } }) as never;
    sendsCards("t1", [note("2"), note("1")]);
    expect(pages.pagesFor("t1").card).toBe("1");
    sendsCards("t1", []);
    expect(pages.pagesFor("t1").card).toBeNull();
  });

  it("makes a tab the user is not taken to, and which is the agent's until they lead it elsewhere", async () => {
    await draw(open("t1", A));
    const making = pages.makePage("t1", null, B);
    await settled();
    await bindAll();
    expect(await making).toBe("2");
    expect(active()).toBe("tab:page:1");
    const own = () => pages.pagesFor("t1").pages.map((page) => page.own);
    expect(own()).toEqual([false, true]);
    fake.heard.page!({ thread: "t1", page: "2", contents: nextContents, url: `${B}x`, title: "" } as PageState as never);
    expect(own()).toEqual([false, true]);
    pages.openPage("t1/2", A);
    expect(own()).toEqual([false, false]);
  });

  it("closes a tab for it, but not the one the user looks at or comes back to", async () => {
    await draw(open("t1", A));
    await draw(open("t2", B));
    store.addTab("t1", { kind: "page", key: "2", params: { page: "2" } });
    expect(pages.closeForAgent({ thread: "t1", page: "1" })).toBe(false);
    expect(pages.closeForAgent({ thread: "t1", page: "2" })).toBe(true);
    expect(tabs()).toEqual(["1"]);
    expect(fake.browser.close).not.toHaveBeenCalled();
  });

  it("tells when the user closes a tab, before its page goes", async () => {
    await draw(open("t1", A));
    let loadedThen: string[] = [];
    fake.browser.close.mockImplementationOnce(() => Promise.resolve(void (loadedThen = loaded())));
    store.closeTabs("t1", ["tab:page:1"]);
    await settled();
    expect(fake.browser.close).toHaveBeenCalledWith({ thread: "t1", page: "1" });
    expect(loadedThen).toEqual(["t1/1"]);
    expect(loaded()).toEqual([]);
    // It is offered again, by its address.
    expect(urlOf("t1/1")).toBe(A);
    expect(store.getState().threadTabs.t1!.closed).toHaveLength(1);
  });
});

function agent(...list: Partial<PageAgent>[]): ThreadAgent {
  const full = list.map((each) => ({ page: "1", control: "user" as const, cursor: null, presses: 0, dismissible: false, ...each }));
  return { thread: "t1", pages: full, question: null };
}

describe("the line under a page the user has", () => {
  const user = (dismissible: boolean, page = "1") => ({ page, dismissible });
  const shown = (page = "1") => pages.usePages((state) => pages.agentOf(state, `t1/${page}`));
  const written = (page = "1") => pages.usePages((state) => pages.handBackNote(state, `t1/${page}`));

  it("goes at once when nothing is written and nothing of the agent's holds it", () => {
    pages.setAgent(agent(user(false)));
    pages.setAgent(agent(user(true)));
    expect(shown()).toBeNull();
    expect(fake.browser.dismiss).toHaveBeenCalledWith({ thread: "t1", page: "1" });
  });

  it("keeps what is written, and goes when it is erased and the field left", () => {
    pages.setAgent(agent(user(false)));
    pages.setHandBackNote("t1/1", "signed in");
    pages.setAgent(agent(user(true)));
    pages.leaveHandBackNote("t1/1");
    expect(shown()).not.toBeNull();
    expect(written()).toBe("signed in");
    expect(fake.browser.dismiss).not.toHaveBeenCalled();

    pages.setHandBackNote("t1/1", "");
    expect(shown()).not.toBeNull();
    pages.leaveHandBackNote("t1/1");
    expect(shown()).toBeNull();
    expect(fake.browser.dismiss).toHaveBeenCalledOnce();
  });

  it("stays for a page the agent waits for, empty as it is", () => {
    pages.setAgent(agent(user(false)));
    pages.leaveHandBackNote("t1/1");
    expect(shown()).not.toBeNull();
    expect(fake.browser.dismiss).not.toHaveBeenCalled();
  });

  it("takes its note with it, and is judged the same way at the start", () => {
    pages.setAgent(agent(user(false)));
    pages.setHandBackNote("t1/1", "old");
    pages.setAgent(agent());
    expect(written()).toBe("");

    pages.setAgents([agent(user(true))]);
    expect(shown()).toBeNull();
    expect(fake.browser.dismiss).toHaveBeenCalledOnce();
  });

  it("is each tab's own", () => {
    pages.setAgent(agent(user(false), user(false, "2"), { page: "3", control: "agent" }));
    pages.setHandBackNote("t1/1", "first");
    pages.setHandBackNote("t1/2", "second");
    pages.setAgent(agent(user(false, "2")));
    expect([shown(), written(), written("2")]).toEqual([null, "", "second"]);
  });
});
