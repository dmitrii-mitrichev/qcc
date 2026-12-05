import { describe, expect, it } from "vitest";

import type { Thread } from "../api/protocol.gen";
import { editorTarget } from "./editor";

const thread = (patch: Partial<Thread>) => ({ id: "t", cwd: "/work/repo", ...patch }) as Thread;
const environment = (state: NonNullable<Thread["environment"]>["state"]) =>
  ({ id: "git-worktree", source_dir: "/work/repo", state }) as Thread["environment"];

describe("editorTarget", () => {
  it("opens the directory the thread works in", () => {
    expect(editorTarget(thread({}), undefined)).toEqual({ dir: "/work/repo" });
    expect(editorTarget(thread({ cwd: "/wt/task", environment: environment("ready") }), true)).toEqual({ dir: "/wt/task" });
  });

  it("offers nothing while the environment has no directory", () => {
    for (const state of ["pending", "failed", "removed"] as const) {
      expect(editorTarget(thread({ environment: environment(state) }), true)).toHaveProperty("reason");
    }
  });

  it("says when the directory is gone", () => {
    expect(editorTarget(thread({}), false)).toEqual({ reason: "/work/repo does not exist any more" });
  });
});
