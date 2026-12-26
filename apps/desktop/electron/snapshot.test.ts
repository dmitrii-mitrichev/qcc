import { describe, expect, it } from "vitest";

import { type AxNode, type Tree, Refs, snapshotText } from "./snapshot.cjs";

type Given = {
  role: string;
  name?: string;
  value?: string;
  ignored?: boolean;
  shut?: boolean;
  props?: Record<string, unknown>;
  node?: number;
  inside?: Given[];
};

let last = 0;
function tree(root: Given, clickable: number[] = [], frames: [number, Tree][] = []): Tree {
  const nodes: AxNode[] = [];
  const add = ({ role, name, value, ignored, shut, props = {}, node, inside = [] }: Given): string => {
    const nodeId = String(++last);
    const at = nodes.length;
    nodes.push({ nodeId });
    nodes[at] = {
      nodeId,
      ignored,
      ignoredReasons: shut ? [{ name: "activeModalDialog" }] : [],
      role: { value: role },
      name: { value: name ?? "" },
      ...(value === undefined ? {} : { value: { value } }),
      properties: Object.entries(props).map(([name, value]) => ({ name, value: { value } })),
      backendDOMNodeId: node ?? 1000 + last,
      childIds: inside.map(add),
    };
    return nodeId;
  };
  add(root);
  return { nodes, clickable: new Set(clickable), frames: new Map(frames) };
}

const page = (...inside: Given[]): Given => ({ role: "RootWebArea", name: "Shop", inside });
const words = (name: string): Given => ({ role: "StaticText", name, inside: [{ role: "InlineTextBox", name }] });

describe("snapshotText", () => {
  it("names what can be acted on, and says a text once", () => {
    const given = tree(
      page(
        { role: "generic", ignored: true, inside: [{ role: "heading", name: "Invoices", props: { level: 1 }, inside: [words("Invoices")] }] },
        { role: "button", name: "New invoice", props: { focusable: true }, inside: [words("New invoice")] },
        { role: "paragraph", inside: [words("Three are  overdue")] },
      ),
    );
    expect(snapshotText(given, new Refs(), null).text).toBe(
      ['- heading "Invoices" (level 1) [ref=e1]', '- button "New invoice" [ref=e2]', "- text: Three are overdue"].join("\n"),
    );
  });

  it("never tells what a field holds", () => {
    const field = (role: string, props: Record<string, unknown>, value = "hunter2"): Given => ({
      role, name: "Field", value, props, inside: [{ role: "generic", inside: [words(value)] }],
    });
    const given = tree(
      page(
        field("textbox", { editable: "plaintext" }),
        field("textbox", { editable: "plaintext" }, ""),
        field("spinbutton", {}),
        field("Date", {}),
        field("generic", { editable: "richtext" }),
        field("combobox", { editable: "plaintext" }),
      ),
    );
    const { text } = snapshotText(given, new Refs(), null);
    expect(text).not.toContain("hunter2");
    expect(text.split("\n").map((line) => /\((.*?)\)/.exec(line)?.[1])).toEqual(["filled", "empty", "filled", "filled", "filled", "filled"]);
  });

  it("shows the chosen option of a drop-down and the state of a checkbox", () => {
    const given = tree(
      page(
        { role: "combobox", name: "Currency", value: "Euro", inside: [{ role: "MenuListPopup", inside: [{ role: "option", name: "Euro", props: { selected: true } }] }] },
        { role: "checkbox", name: "Paid", props: { checked: "mixed" } },
      ),
    );
    expect(snapshotText(given, new Refs(), null).text).toBe(
      ['- combobox "Currency" (chosen "Euro") [ref=e1]', '  - option "Euro" (selected) [ref=e2]', '- checkbox "Paid" (partly checked) [ref=e3]'].join("\n"),
    );
  });

  it("finds elements with nothing but a listener, unless a dialog shuts them off", () => {
    const card = (node: number, shut: boolean): Given => ({ role: "none", ignored: true, shut, node, inside: [words("A card")] });
    const given = tree(page(card(7, false), card(8, true)), [7, 8]);
    expect(snapshotText(given, new Refs(), null).text).toBe('- clickable "A card" [ref=e1]\n- text: A card');
  });

  it("does not look into frames of other sites", () => {
    const inside = tree(page({ role: "button", name: "Pay" }));
    const given = tree(page({ role: "Iframe", name: "Own", node: 5 }, { role: "Iframe", name: "Ad", node: 6 }), [], [[5, inside]]);
    expect(snapshotText(given, new Refs(), null).text).toBe(
      ['- iframe "Own" [ref=e1]', '  - button "Pay" [ref=e2]', '- iframe "Ad" [ref=e3] (of another site, not shown)'].join("\n"),
    );
  });

  it("is cut at whole lines, and can be taken of one element", () => {
    const list = tree(page({ role: "main", node: 40, inside: Array.from({ length: 50 }, (_, index) => ({ role: "button", name: `Row ${index}` })) }, words("After")));
    const cut = snapshotText(list, new Refs(), null, 300);
    expect(cut.cut).toBe(true);
    expect(cut.text.length).toBeLessThanOrEqual(300);
    expect(cut.text.endsWith("]")).toBe(true);
    expect(snapshotText(list, new Refs(), 40).text).not.toContain("After");
  });
});

describe("Refs", () => {
  it("keeps a ref for an element and never gives it to another", () => {
    const refs = new Refs();
    expect(refs.give(10, "a")).toBe("e1");
    expect(refs.give(10, "b")).toBe("e1");
    expect(refs.find("[ref=e1]")).toEqual({ node: 10, label: "b" });
    refs.clear();
    expect(() => refs.find("e1")).toThrow(/new snapshot/);
    expect(refs.give(11, "c")).toBe("e2");
    expect(() => refs.find("button.new")).toThrow(/no ref/);
  });
});
