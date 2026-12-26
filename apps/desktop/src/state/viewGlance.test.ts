import { describe, expect, it } from "vitest";

import { shortName, viewGlance } from "./viewGlance";

const badge = (text: string, tone?: string) => ({ type: "badge", text, tone });
const request = (title: string, ...badges: object[]) => ({
  type: "stack",
  children: [{ type: "markdown", text: `[${title}](<https://gitlab.example.com/a/-/merge_requests/42>) → main` }, { type: "row", children: badges }],
});
const panel = (...items: object[]) => ({
  type: "stack",
  children: [
    { type: "text", text: "feature · a on gitlab.example.com", tone: "muted" },
    { type: "row", children: [badge("watching !42", "success")] },
    ...items.flatMap((item, index) => (index > 0 ? [{ type: "divider" }, item] : [item])),
  ],
});

describe("a plugin's view in short", () => {
  it("is the first thing it links to, with the state that matters most", () => {
    const tree = panel(request("\\!42 Invoice list page", badge("open", "success"), badge("no approvals", "muted"), badge("pipeline failed", "danger")));
    expect(viewGlance(tree)).toEqual({
      title: "!42 Invoice list page",
      url: "https://gitlab.example.com/a/-/merge_requests/42",
      state: { text: "pipeline failed", tone: "danger" },
    });
  });

  it("tells the first badge when nothing is wrong, and not those of the next item", () => {
    const tree = panel(request("one", badge("merged")), request("two", badge("conflicts", "danger")));
    expect(viewGlance(tree)?.state).toEqual({ text: "merged" });
  });

  it("is nothing for a view that links to nothing", () => {
    expect(viewGlance(panel())).toBeNull();
    expect(viewGlance({ type: "markdown", text: "See [this](file:///etc/passwd)" })).toBeNull();
    expect(viewGlance(null)).toBeNull();
    expect(viewGlance({ type: "stack", children: ["text", null] })).toBeNull();
  });

  it("is named by its number", () => {
    expect(shortName("!42 Invoice list page")).toBe("!42");
    expect(shortName("#7 Fix")).toBe("#7");
    expect(shortName("Board")).toBe("Board");
  });
});
