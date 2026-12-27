// A page as text, from Chromium's accessibility tree: what a screen reader would find, with a ref
// on what can be acted on.

type Value = { value?: unknown };

export type AxNode = {
  nodeId: string;
  ignored?: boolean;
  ignoredReasons?: readonly { name: string }[];
  role?: Value;
  name?: Value;
  value?: Value;
  properties?: readonly { name: string; value: Value }[];
  childIds?: readonly string[];
  backendDOMNodeId?: number;
};

export type Tree = {
  nodes: readonly AxNode[];
  /** Elements with a click listener of their own, which have no role to tell them by. */
  clickable: ReadonlySet<number>;
  /** The frames inside, by the element that holds each; one missing here belongs to another site. */
  frames: ReadonlyMap<number, Tree>;
};

const MAX_NAME = 200;
const MAX_LINK = 120;
/** Agents' shells cut long output themselves, and then nobody tells them how to get the rest. */
export const MAX_SNAPSHOT = 20_000;

/** They say nothing beyond what is in them. */
const TRANSPARENT = new Set([
  "", "none", "generic", "paragraph", "LabelText", "emphasis", "strong", "rowgroup", "presentation", "MenuListPopup",
  "LayoutTable", "LayoutTableRow", "LayoutTableCell", "Abbr", "subscript", "superscript", "insertion", "deletion", "time", "mark",
]);
const SILENT = new Set(["InlineTextBox", "LineBreak", "ListMarker"]);
/** What the user puts in them is not told: `filled` or `empty` only. */
const FIELDS = new Set(["textbox", "searchbox", "spinbutton", "Date", "DateTime", "InputTime", "ColorWell"]);
const MEASURES = new Set(["slider", "progressbar", "meter", "scrollbar"]);
const WITHOUT_REF = new Set(["list", "listitem", "row", "cell", "columnheader", "rowheader", "separator"]);

const text = (value: Value | undefined): string =>
  value?.value === undefined || value.value === null ? "" : String(value.value);

const clean = (said: string, limit = MAX_NAME): string => {
  const line = said.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

const quoted = (said: string): string => `"${said.replaceAll('"', "'")}"`;

/** The numbers given out in a thread, with the page each is of. */
export class RefNumbers {
  private readonly pages = new Map<string, string>();

  next(page: string): string {
    const ref = `e${this.pages.size + 1}`;
    this.pages.set(ref, page);
    return ref;
  }

  pageOf(named: string): string | null {
    return this.pages.get(refIn(named) ?? "") ?? null;
  }
}

/** `e12`, also as it stands in the snapshot: `[ref=e12]`. */
const refIn = (named: string): string | undefined => /^\W*(?:ref=)?(e\d+)\W*$/.exec(named)?.[1];

/** The refs of a page. A number is never given twice in a thread, so an old ref cannot mean another element. */
export class Refs {
  private readonly elements = new Map<string, { node: number; label: string }>();
  private readonly refs = new Map<number, string>();

  constructor(
    private readonly page = "1",
    private readonly numbers = new RefNumbers(),
  ) {}

  give(node: number, label: string): string {
    const ref = this.refs.get(node) ?? this.numbers.next(this.page);
    this.refs.set(node, ref);
    this.elements.set(ref, { node, label });
    return ref;
  }

  find(named: string): { node: number; label: string } {
    const ref = refIn(named);
    if (!ref) throw `that is no ref. Refs look like e12 and come from \`qcc browser snapshot\``;
    const page = this.numbers.pageOf(ref);
    if (page !== null && page !== this.page) {
      throw `${ref} is of tab ${page}, and you are on tab ${this.page}. Go there first (\`qcc browser use ${page}\`), or take a snapshot here`;
    }
    const element = this.elements.get(ref);
    if (!element) throw stale(ref);
    return element;
  }

  clear(): void {
    this.elements.clear();
    this.refs.clear();
  }
}

export const stale = (ref: string): string => `${ref} is not on the page any more. Take a new snapshot: \`qcc browser snapshot\``;

class Writer {
  readonly lines: string[] = [];
  length = 0;
  cut = false;

  constructor(private readonly limit: number) {}

  /** False once there is no more room. */
  write(depth: number, said: string): boolean {
    const line = `${"  ".repeat(Math.min(depth, 20))}- ${said}`;
    if (this.length + line.length > this.limit) this.cut = true;
    if (this.cut) return false;
    this.lines.push(line);
    this.length += line.length + 1;
    return true;
  }
}

export function snapshotText(tree: Tree, refs: Refs, only: number | null, limit = MAX_SNAPSHOT): { text: string; cut: boolean } {
  const out = new Writer(limit);
  write(tree, refs, only, out, 0);
  return { text: out.lines.join("\n"), cut: out.cut };
}

function write(tree: Tree, refs: Refs, only: number | null, out: Writer, from: number): void {
  const nodes = new Map(tree.nodes.map((node) => [node.nodeId, node]));
  const childrenOf = (node: AxNode) => (node.childIds ?? []).flatMap((id) => nodes.get(id) ?? []);

  const wordsIn = (node: AxNode, limit: number): string => {
    if (text(node.role) === "StaticText") return text(node.name);
    if (isField(node)) return "";
    let words = "";
    for (const child of childrenOf(node)) {
      if (words.length > limit) break;
      words += ` ${wordsIn(child, limit)}`;
    }
    return words;
  };

  /** `said`: the name of the line above, which often repeats the text in it. */
  const walk = (node: AxNode, depth: number, said: string): void => {
    if (out.cut) return;
    const role = text(node.role);
    const id = node.backendDOMNodeId;
    const inside = (deeper: number, name: string) => {
      for (const child of childrenOf(node)) walk(child, deeper, name);
    };
    if (SILENT.has(role)) return;
    if (role === "StaticText") {
      const words = clean(text(node.name), 1000);
      if (words !== "" && !said.includes(clean(words))) out.write(depth, `text: ${words}`);
      return;
    }
    if (role === "RootWebArea") return inside(depth, "");
    const field = isField(node);
    if ((node.ignored || TRANSPARENT.has(role)) && !field) {
      // Behind an open dialog it cannot be clicked.
      const shut = node.ignoredReasons?.some(({ name }) => /inert|modal/i.test(name));
      if (id === undefined || !tree.clickable.has(id) || shut) return inside(depth, said);
      const words = clean(wordsIn(node, MAX_NAME));
      const label = words === "" ? "clickable" : `clickable ${quoted(words)}`;
      out.write(depth, `${label} [ref=${refs.give(id, label)}]`);
      return inside(depth + 1, words);
    }

    const name = clean(text(node.name));
    const label = role.toLowerCase() + (name === "" ? "" : ` ${quoted(name)}`);
    const acts = id !== undefined && (tree.clickable.has(id) || property(node, "focusable") === true);
    const ref = id === undefined || (WITHOUT_REF.has(role) && !acts) ? "" : ` [ref=${refs.give(id, label)}]`;
    if (role === "Iframe" && id !== undefined) {
      const frame = tree.frames.get(id);
      out.write(depth, `${label}${ref}${frame ? "" : " (of another site, not shown)"}`);
      if (frame) write(frame, refs, null, out, depth + 1);
      return;
    }
    out.write(depth, label + states(node, field) + ref);
    if (!field && !MEASURES.has(role)) inside(depth + 1, name);
  };

  const start = only === null ? tree.nodes[0] : tree.nodes.find((node) => node.backendDOMNodeId === only);
  if (start) walk(start, from, "");
  else for (const frame of tree.frames.values()) write(frame, refs, only, out, from);
}

function property(node: AxNode, name: string): unknown {
  return node.properties?.find((each) => each.name === name)?.value.value;
}

function isField(node: AxNode): boolean {
  return FIELDS.has(text(node.role)) || property(node, "editable") !== undefined;
}

function states(node: AxNode, field: boolean): string {
  const role = text(node.role);
  const said: string[] = [];
  if (field) said.push(text(node.value) === "" ? "empty" : "filled");
  else if (role === "combobox" && text(node.value) !== "") said.push(`chosen ${quoted(clean(text(node.value)))}`);
  else if (MEASURES.has(role)) said.push(`at ${clean(text(node.value), 40)}`);
  const level = property(node, "level");
  if (role === "heading" && level !== undefined) said.push(`level ${String(level)}`);
  for (const [name, yes, no] of [
    ["checked", "checked", "not checked"],
    ["pressed", "pressed", "not pressed"],
    ["expanded", "expanded", "collapsed"],
    ["selected", "selected", ""],
    ["disabled", "disabled", ""],
    ["required", "required", ""],
    ["focused", "focused", ""],
    ["modal", "modal", ""],
  ] as const) {
    const value = property(node, name);
    if (value === undefined) continue;
    const word = value === "mixed" ? "partly checked" : value === true || value === "true" ? yes : no;
    if (word !== "") said.push(word);
  }
  const invalid = property(node, "invalid");
  if (invalid !== undefined && invalid !== "false" && invalid !== false) said.push("invalid");
  const url = property(node, "url");
  if (role === "link" && typeof url === "string") said.push(`to ${clean(url, MAX_LINK)}`);
  return said.length > 0 ? ` (${said.join(", ")})` : "";
}
