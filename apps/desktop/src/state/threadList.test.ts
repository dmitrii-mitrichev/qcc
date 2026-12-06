import { describe, expect, it } from "vitest";

import type { Project, Thread } from "../api/protocol.gen";
import { startHistory } from "./history";
import { threadGroups, threadTree } from "./selectors";
import { threadTone } from "./status";
import {
  activityOf,
  activityText,
  filterCounts,
  filterGroups,
  lastThread,
  matchesFilter,
  parseFilter,
  pinnedFirst,
  searchThreads,
  showsProjectLabel,
  togglePin,
} from "./threadList";

function thread(id: string, extra: Partial<Thread> = {}): Thread {
  return {
    id,
    provider: "echo",
    cwd: "/work/repo",
    parent: null,
    status: "idle",
    created_at: 1,
    updated_at: 1,
    last_seq: 1,
    ...extra,
  } as Thread;
}

const waiting = thread("waiting", { pending_interactions: [{}] } as Partial<Thread>);
const running = thread("running", { status: "active" });
const failed = thread("failed", { last_turn_status: "failed" });
const done = thread("done", { last_turn_status: "completed" });
const archived = thread("archived", { archived: true, status: "failed" });

describe("filters", () => {
  it("counts a question and a failure as needing attention, a running turn as running", () => {
    expect([waiting, running, failed, done].filter((each) => matchesFilter(each, "attention")).map((each) => each.id)).toEqual([
      "waiting",
      "failed",
    ]);
    expect([waiting, running, failed, done].filter((each) => matchesFilter(each, "running")).map((each) => each.id)).toEqual([
      "running",
    ]);
  });

  it("leaves archived threads out of the counts", () => {
    expect(filterCounts([waiting, running, failed, done, archived])).toEqual({ all: 4, running: 1, attention: 2 });
  });

  it("drops groups, projects too, left without a thread that passes", () => {
    const project = { id: "p", name: "P", folders: ["/work/repo"], created_at: 0 } as unknown as Project;
    const groups = threadGroups([done, running], {}, [project]);
    expect(filterGroups(groups, "running").map((group) => group.threads.map((each) => each.id))).toEqual([["running"]]);
    expect(filterGroups(groups, "all")).toHaveLength(groups.length);
  });

  it("reads a remembered filter, and anything else as all", () => {
    expect(parseFilter("running")).toBe("running");
    expect(parseFilter("bogus")).toBe("all");
    expect(parseFilter(null)).toBe("all");
  });
});

describe("search", () => {
  const threads = [
    thread("a", { title: "Fix the login form", updated_at: 1 }),
    thread("b", { title: "Docs", cwd: "/work/login-service", updated_at: 5 }),
    thread("c", { title: "Old login", archived: true, updated_at: 3 }),
    thread("d", { title: "Unrelated", updated_at: 9 }),
  ];

  it("finds archived threads and paths, titles first", () => {
    expect(searchThreads(threads, "login", "all").map((each) => each.id)).toEqual(["c", "a", "b"]);
  });

  it("takes the words in any order, ignoring case", () => {
    expect(searchThreads(threads, "FORM fix", "all").map((each) => each.id)).toEqual(["a"]);
  });

  it("applies the filter too", () => {
    expect(searchThreads([...threads, thread("e", { title: "login", status: "active" })], "login", "running").map((each) => each.id)).toEqual([
      "e",
    ]);
  });
});

describe("pins", () => {
  it("toggles and forgets what is gone", () => {
    expect([...togglePin(new Set(["gone"]), "a", new Set(["a"]))]).toEqual(["a"]);
    expect([...togglePin(new Set(["a", "b"]), "a", null)]).toEqual(["b"]);
  });

  it("puts pinned groups first, keeping the order of the rest", () => {
    const groups = threadGroups(
      [thread("1", { cwd: "/x", updated_at: 3 }), thread("2", { cwd: "/y", updated_at: 2 }), thread("3", { cwd: "/z", updated_at: 1 })],
      {},
      [],
    );
    expect(pinnedFirst(groups, new Set(["folder:/z"])).map((group) => group.key)).toEqual(["folder:/z", "folder:/x", "folder:/y"]);
  });

  it("puts pinned threads first among their siblings", () => {
    const threads = [
      thread("old", { created_at: 1 }),
      thread("new", { created_at: 2 }),
      thread("kid1", { parent: "new", created_at: 3 }),
      thread("kid2", { parent: "new", created_at: 4 }),
    ];
    expect(threadTree(threads, new Set(), null, new Set(["old", "kid2"])).map((row) => row.thread.id)).toEqual([
      "old",
      "new",
      "kid2",
      "kid1",
    ]);
  });
});

describe("rows", () => {
  it("leaves out a project label that repeats the group's name", () => {
    expect(showsProjectLabel(thread("a"), { name: "repo", folders: ["/work/repo"] })).toBe(false);
    expect(showsProjectLabel(thread("a"), { name: "Home", folders: ["/work/repo"] })).toBe(false);
    expect(showsProjectLabel(thread("a"), { name: "Home", folders: ["/work/repo", "/work/other"] })).toBe(true);
    expect(showsProjectLabel(thread("a", { cwd: "/elsewhere/x" }), { name: "repo", folders: ["/work/repo"] })).toBe(true);
    expect(showsProjectLabel(thread("a"), null)).toBe(true);
  });

  it("draws a finished turn green, as the Agents tab does, and archived muted", () => {
    expect(threadTone(done)).toBe("ready");
    expect(threadTone(thread("new"))).toBe("muted");
    expect(threadTone(archived)).toBe("muted");
    expect(threadTone(running)).toBe("running");
  });
});

describe("activity", () => {
  it("lists running and waiting threads, without hidden or archived ones", () => {
    const hidden = thread("hidden", { status: "active", hidden: true });
    const activity = activityOf([waiting, running, failed, hidden, archived]);
    expect(activity.running.map((each) => each.id)).toEqual(["running"]);
    expect(activity.waiting.map((each) => each.id)).toEqual(["waiting"]);
  });

  it("says it in a few words", () => {
    expect(activityText({ running: 2, waiting: 1 })).toBe("2 agents running · 1 waiting");
    expect(activityText({ running: 1, waiting: 0 })).toBe("1 agent running");
    expect(activityText({ running: 0, waiting: 0 })).toBe("");
  });
});

describe("last thread", () => {
  it("is the selected one, or the latest one in the history", () => {
    expect(lastThread(startHistory, "x")).toBe("x");
    expect(lastThread(startHistory, null)).toBeNull();
    const history = {
      places: [
        { thread: null, view: null },
        { thread: "a", view: null },
        { thread: null, view: "settings" },
      ],
      index: 2,
    };
    expect(lastThread(history, null)).toBe("a");
  });
});
