import { expect, it } from "vitest";

import type { ChangedFile } from "../api/protocol.gen";
import { changedFolders } from "./changedFolders";

it("changed files stand under their folders, in the order of the diff", () => {
  const files = ["README.md", "src/api/totals.ts", "src/api/list.ts", "src/main.ts"].map((path) => ({ path, kind: "modified" }) as ChangedFile);
  const folders = changedFolders(files).map(({ folder, files: inside }) => [folder, inside.map(({ name }) => name)]);
  expect(folders).toEqual([
    ["", ["README.md"]],
    ["src/api", ["totals.ts", "list.ts"]],
    ["src", ["main.ts"]],
  ]);
});
