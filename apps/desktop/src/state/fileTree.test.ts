import { describe, expect, it } from "vitest";

import type { DirEntry } from "../api/protocol.gen";
import {
  type Dir,
  EMPTY_TREE,
  type FileTree,
  finishRead,
  shownDirs,
  startRead,
  toggle,
  treeRows,
  withoutIgnored,
} from "./fileTree";

// The home repository: `.claude/skills` is a link to `.agents/skills`.
const disk: Record<string, string[]> = {
  "": [".agents/", ".claude/", "AGENTS.md"],
  ".agents": ["skills/"],
  ".agents/skills": ["rust-best-practices/", "rust-port/", "rust-review/"],
  ".agents/skills/rust-review": ["evals/", "references/", "SKILL.md"],
  ".agents/skills/rust-review/evals": ["a.json"],
  ".agents/skills/rust-port": ["SKILL.md"],
  ".claude": ["skills/"],
};

/** What the daemon answered before it listed a linked folder under the link: the target's paths. */
function answer(path: string): Dir {
  const real = path.replace(/^\.claude\/skills/, ".agents/skills");
  const entries: DirEntry[] = (disk[real] ?? []).map((name) => {
    const dir = name.endsWith("/");
    const bare = dir ? name.slice(0, -1) : name;
    return { name: bare, path: real === "" ? bare : `${real}/${bare}`, dir };
  });
  return { state: "read", entries, incomplete: false };
}

/** A tree driven as the view drives it, with reads answered when the test says. */
class Driver {
  tree: FileTree = EMPTY_TREE;
  private next = 1;
  pending: { path: string; read: number }[] = [];

  read(path: string) {
    const read = this.next++;
    this.tree = startRead(this.tree, path, read);
    this.pending.push({ path, read });
  }

  /** Answer the reads under way, in the order given (default: as asked). */
  answer(order: "asked" | "reversed" = "asked") {
    const reads = order === "asked" ? this.pending : [...this.pending].reverse();
    this.pending = [];
    for (const { path, read } of reads) this.tree = finishRead(this.tree, path, read, answer(path));
  }

  click(path: string) {
    const { tree, read } = toggle(this.tree, path);
    this.tree = tree;
    if (read) this.read(path);
  }

  refresh() {
    for (const path of shownDirs(this.tree)) this.read(path);
  }

  paths() {
    return treeRows(this.tree)
      .filter((row) => row.kind === "entry")
      .map((row) => row.path);
  }
}

function expectEachOnce(paths: string[]) {
  expect(new Set(paths).size).toBe(paths.length);
}

function opened() {
  const tree = new Driver();
  tree.read("");
  tree.answer();
  for (const path of [".agents", ".agents/skills", ".agents/skills/rust-review"]) {
    tree.click(path);
    tree.answer();
  }
  return tree;
}

const nested = [
  ".agents",
  ".agents/skills",
  ".agents/skills/rust-best-practices",
  ".agents/skills/rust-port",
  ".agents/skills/rust-review",
  ".agents/skills/rust-review/evals",
  ".agents/skills/rust-review/references",
  ".agents/skills/rust-review/SKILL.md",
  ".claude",
  "AGENTS.md",
];

describe("the file tree", () => {
  it("hides all that is under a folded folder and shows it again as it was", () => {
    const tree = opened();
    expect(tree.paths()).toEqual(nested);

    for (const parent of [".agents/skills", ".agents"]) {
      tree.click(parent);
      expect(tree.paths().filter((path) => path.startsWith(`${parent}/`))).toEqual([]);
      tree.click(parent);
      // Already read: unfolding again asks for nothing and shows the nested folders still open.
      expect(tree.pending).toEqual([]);
      expect(tree.paths()).toEqual(nested);
    }
  });

  it("shows each path once however fast the clicks come, before the answers", () => {
    const tree = opened();
    tree.click(".agents/skills/rust-port");
    for (let i = 0; i < 5; i++) {
      tree.click(".agents/skills");
      tree.click(".agents/skills/rust-port");
      tree.click(".agents");
    }
    tree.answer();
    expectEachOnce(tree.paths());
    tree.click(".agents");
    tree.click(".agents/skills");
    expectEachOnce(tree.paths());
    expect(tree.paths()).toContain(".agents/skills/rust-review/SKILL.md");
  });

  it("keeps the latest read of a folder when a refresh overtakes one under way", () => {
    const tree = opened();
    tree.refresh();
    expect(tree.pending.map((read) => read.path)).toEqual(["", ".agents", ".agents/skills", ".agents/skills/rust-review"]);
    // While read, a folder still shows what it held.
    expect(tree.paths()).toEqual(nested);
    tree.refresh();
    tree.click(".agents/skills");
    tree.click(".agents/skills");
    // Answers in any order; only the latest read of each folder counts.
    tree.answer("reversed");
    expect(tree.paths()).toEqual(nested);
    expect(tree.tree.reads.size).toBe(0);
  });

  it("lists a linked folder under the link, never as the paths it leads to", () => {
    const tree = opened();
    tree.click(".claude");
    tree.answer();
    tree.click(".claude/skills");
    tree.answer();
    tree.click(".claude/skills/rust-review");
    tree.answer();
    const paths = tree.paths();
    expectEachOnce(paths);
    expect(paths).toContain(".claude/skills/rust-review/SKILL.md");
    // Folding the linked one leaves the real one as it was, and the other way round.
    tree.click(".claude/skills");
    expect(tree.paths()).toEqual([...nested.slice(0, -1), ".claude/skills", "AGENTS.md"]);
    tree.click(".agents");
    expect(tree.paths()).toEqual([".agents", ".claude", ".claude/skills", "AGENTS.md"]);
  });

  it("asks again for a folder whose read failed", () => {
    let tree = startRead(EMPTY_TREE, "", 1);
    tree = finishRead(tree, "", 1, answer(""));
    tree = toggle(tree, ".agents").tree;
    tree = startRead(tree, ".agents", 2);
    tree = finishRead(tree, ".agents", 2, { state: "failed", error: "gone" });
    expect(treeRows(tree).find((row) => row.kind === "failed")).toMatchObject({ path: ".agents", depth: 1 });
    tree = toggle(tree, ".agents").tree;
    expect(toggle(tree, ".agents").read).toBe(true);
  });

  it("drops what git ignores, and the folders under it, once ignored files are hidden", () => {
    const entry = (path: string, dir: boolean, ignored = false): DirEntry => ({
      name: path.split("/").at(-1) ?? path,
      path,
      dir,
      ignored,
    });
    const read = (...entries: DirEntry[]): Dir => ({ state: "read", entries, incomplete: false });
    let tree: FileTree = EMPTY_TREE;
    const open = (path: string, dir: Dir) => {
      if (path !== "") tree = toggle(tree, path).tree;
      tree = startRead(tree, path, 1);
      tree = finishRead(tree, path, 1, dir);
    };
    open("", read(entry("node_modules", true, true), entry("src", true), entry("debug.log", false, true)));
    open("node_modules", read(entry("node_modules/pkg", true, true)));
    open("node_modules/pkg", read(entry("node_modules/pkg/index.js", false, true)));
    open("src", read(entry("src/lib.rs", false), entry("src/trace.log", false, true)));

    const hidden = withoutIgnored(tree);
    expect(treeRows(hidden).map((row) => row.path)).toEqual(["src", "src/lib.rs"]);
    expect([...hidden.dirs.keys()]).toEqual(["", "src"]);
    expect([...hidden.expanded]).toEqual(["src"]);
    expect(shownDirs(hidden)).toEqual(["", "src"]);
  });
});
