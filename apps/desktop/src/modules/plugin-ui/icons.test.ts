import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { DEFAULT_VIEW_ICON, VIEW_ICONS, viewIcon } from "./icons";

describe("view icons", () => {
  it("are looked up by name, with the puzzle for anything else", () => {
    expect(viewIcon("git-pull-request")).toBe(VIEW_ICONS["git-pull-request"]);
    for (const name of [undefined, null, "", "no-such-icon", "constructor", "toString"]) {
      expect(viewIcon(name)).toBe(DEFAULT_VIEW_ICON);
    }
    for (const name of Object.keys(VIEW_ICONS)) expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("are the ones the plugin guide lists", async () => {
    const guide = await readFile(fileURLToPath(new URL("../../../../../docs/plugins.md", import.meta.url)), "utf8");
    const section = guide.split("### View icons")[1]?.split("\n#")[0] ?? "";
    const listed = section.split("has to be one of:")[1]?.split(". A")[0] ?? "";
    const names = [...listed.matchAll(/`([a-z0-9-]+)`/g)].map((match) => match[1]);
    expect(names).toEqual(Object.keys(VIEW_ICONS));
  });
});
