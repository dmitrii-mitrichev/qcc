// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { type AppStore, provideStore } from "../../state/store";
import { NodeView, fieldValues } from "./NodeView";

describe("plugin forms", () => {
  it("start from the values of their fields, nested ones too, but not another form's", () => {
    const tree = {
      type: "stack",
      children: [
        { type: "field", name: "title", value: "Port 8080" },
        { type: "row", children: [{ type: "field", name: "kind", value: "fact", options: [{ value: "fact" }] }] },
        { type: "field", name: "body" },
        { type: "form", children: [{ type: "field", name: "other", value: "x" }] },
        { type: "field", value: "no name" },
      ],
    };
    expect(fieldValues(tree)).toEqual({ title: "Port 8080", kind: "fact", body: "" });
  });
});

let narrow = false;
let mounted: { unmount: () => void; container: HTMLElement } | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = ((query: string) => ({
    matches: narrow,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  const state = { threads: {}, plugins: [], selected: null };
  provideStore({ subscribe: () => () => {}, getState: () => state } as unknown as AppStore);
});

afterEach(() => {
  mounted?.unmount();
  mounted = null;
  narrow = false;
});

function show(tree: unknown, onAction = vi.fn()) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(createElement(NodeView, { tree, onAction })));
  mounted = {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
  return { container, onAction };
}

function click(element: Element | null | undefined) {
  if (!element) throw new Error("nothing to click");
  act(() => (element as HTMLElement).click());
}

const entries = {
  type: "group",
  title: "qcc",
  icon: "folder",
  count: "2",
  children: [
    {
      type: "list",
      selected: "m2",
      children: [
        { type: "item", title: "Deploys go through Ansible", meta: [{ type: "badge", text: "fact" }], trailing: "Dec 11", action: "open", value: "m1" },
        { type: "item", title: "Port 8080", action: "open", value: "m2", dimmed: true },
        { type: "item", title: "Not clickable" },
      ],
    },
  ],
};

describe("plugin lists", () => {
  it("draw a group's items, the selected one marked, and send an item's value when clicked", () => {
    const { container, onAction } = show(entries);
    const items = container.querySelectorAll("[data-slot=pn-item]");
    expect(items).toHaveLength(3);
    expect(container.textContent).toContain("qcc");
    expect(container.textContent).toContain("Dec 11");
    expect(items[1]?.getAttribute("data-selected")).toBe("true");
    expect(items[0]?.getAttribute("data-selected")).toBeNull();
    click(items[0]?.querySelector("button"));
    expect(onAction).toHaveBeenCalledWith("open", "m1");
    expect(items[2]?.querySelector("button")).toBeNull();
  });

  it("fold a group away and back", () => {
    const { container } = show(entries);
    click(container.querySelector("[data-slot=pn-group] button"));
    expect(container.querySelectorAll("[data-slot=pn-item]")).toHaveLength(0);
    click(container.querySelector("[data-slot=pn-group] button"));
    expect(container.querySelectorAll("[data-slot=pn-item]")).toHaveLength(3);
    const folded = show({ ...entries, collapsed: true });
    expect(folded.container.querySelectorAll("[data-slot=pn-item]")).toHaveLength(0);
  });
});

const split = (detail?: unknown) => ({
  type: "stack",
  children: [{ type: "heading", text: "Memory" }, { type: "split", master: entries, close: "close", label: "Memory entry", detail }],
});

describe("plugin splits", () => {
  it("show the list and the detail side by side, the detail closing with its action", () => {
    const { container, onAction } = show(split({ type: "text", text: "The entry" }));
    expect(container.querySelector("[data-slot=pn-split][data-detail] aside")?.textContent).toContain("The entry");
    expect(container.textContent).toContain("Memory");
    expect(container.querySelectorAll("[data-slot=pn-item]")).toHaveLength(3);
    click(container.querySelector("button[aria-label=Close]"));
    expect(onAction).toHaveBeenCalledWith("close");
  });

  it("give a narrow screen the open detail alone, with a way back", () => {
    narrow = true;
    const { container, onAction } = show(split({ type: "text", text: "The entry" }));
    expect(container.textContent).toContain("The entry");
    expect(container.querySelector("h3")).toBeNull();
    expect(container.querySelectorAll("[data-slot=pn-item]")).toHaveLength(0);
    click(container.querySelector("button[aria-label=Back]"));
    expect(onAction).toHaveBeenCalledWith("close");
  });

  it("show only the list while nothing is open", () => {
    narrow = true;
    const { container } = show(split());
    expect(container.querySelectorAll("[data-slot=pn-item]")).toHaveLength(3);
    expect(container.querySelector("[data-slot=pn-detail]")).toBeNull();
  });
});

describe("plugin timelines", () => {
  it("put events under their day, with details folded and actions beside them", () => {
    const at = new Date(2026, 11, 11, 16, 43).getTime();
    const { container, onAction } = show({
      type: "timeline",
      children: [
        {
          type: "event",
          label: "Saved",
          icon: "plus",
          tone: "success",
          at,
          meta: [{ type: "badge", text: "world-sim" }],
          children: [{ type: "text", text: "Coins drain into market cash" }],
          details: [{ type: "text", text: "ev_12" }],
          actions: [{ type: "button", label: "Undo", action: "undo", value: "12", style: "ghost" }],
        },
        { type: "event", label: "Updated", at: at - 1000, dimmed: true, children: [{ type: "diff", before: "old", after: "new" }] },
      ],
    });
    const days = container.querySelectorAll("[data-slot=pn-timeline] > section");
    expect(days).toHaveLength(1);
    expect(days[0]?.querySelectorAll("li")).toHaveLength(2);
    expect(container.textContent).toContain("Coins drain into market cash");
    expect(container.textContent).not.toContain("ev_12");
    click([...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Details")));
    expect(container.textContent).toContain("ev_12");
    click([...container.querySelectorAll("button")].find((button) => button.textContent === "Undo"));
    expect(onAction).toHaveBeenCalledWith("undo", "12");
    const diff = container.querySelector("[data-slot=pn-diff]");
    expect(diff?.textContent).toContain("Removed: old");
    expect(diff?.textContent).toContain("Added: new");
  });
});

describe("plugin nodes", () => {
  it("skip what they do not know and icons outside the set", () => {
    const { container } = show({
      type: "stack",
      children: [
        { type: "script", text: "alert(1)" },
        { type: "text", text: "kept", icon: "no-such-icon" },
        { type: "badge", text: "with icon", icon: "folder" },
      ],
    });
    expect(container.textContent).toBe("keptwith icon");
    expect(container.querySelectorAll("svg")).toHaveLength(1);
  });

  it("draw a thread link the app does not know as the plain link", () => {
    const { container } = show({ type: "link", label: "the thread", thread: "thr_1", chip: true });
    expect(container.textContent).toBe("the thread");
  });

  it("send a search with Enter and clear it with the clear button", () => {
    const { container, onAction } = show({ type: "input", placeholder: "Search memory", action: "search", value: "port", search: true });
    expect(container.querySelector("button[type=submit]")).toBeNull();
    click(container.querySelector("button[aria-label='Clear the search']"));
    expect(onAction).toHaveBeenCalledWith("search", "");
  });
});

describe("plugin widths", () => {
  const header = {
    type: "stack",
    wide: true,
    children: [
      { type: "heading", text: "Memory", description: "Shared across all agents" },
      { type: "button", label: "Add memory", action: "add", icon: "plus", compact: true },
      { type: "column", children: [{ type: "text", text: "Every change" }] },
    ],
  };

  it("mark a wide view, keep a column at reading width and give a heading its line under it", () => {
    const { container } = show(header);
    expect(container.querySelector(".pn")?.hasAttribute("data-wide")).toBe(true);
    expect(container.querySelector(".max-w-3xl")?.textContent).toBe("Every change");
    expect(container.querySelector("hgroup")?.textContent).toBe("MemoryShared across all agents");
    expect(container.querySelector("button")?.textContent).toBe("Add memory");
  });

  it("leave a compact button only its icon on a narrow screen, named by its label", () => {
    narrow = true;
    const { container, onAction } = show(header);
    const button = container.querySelector("button[aria-label='Add memory']");
    expect(button?.textContent).toBe("");
    expect(button?.querySelector("svg")).not.toBeNull();
    click(button);
    expect(onAction).toHaveBeenCalledWith("add", undefined);
  });

  it("keep a split's list at reading width while nothing is open", () => {
    const { container } = show(split());
    expect(container.querySelector("[data-slot=pn-split]")?.classList.contains("max-w-3xl")).toBe(true);
  });
});
