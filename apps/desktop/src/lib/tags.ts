// The definitions in a file, as tree-sitter's tags queries see them: the way
// GitHub's search-based code navigation finds them, with no language server and no
// index. A file is parsed with its language's grammar and the query's
// `@definition.<kind>` captures, each with the `@name` it defines, become tags.
// It runs wherever `web-tree-sitter` does: in the tags worker, and under node in
// the tests.

import { Language, type Node, Parser, Query } from "web-tree-sitter";

import { type Tag, CONTAINER_ONLY } from "./tagsProtocol";
import { type Grammar, grammars as known } from "./treeSitterGrammars";

export { type Tag, CONTAINER_ONLY };

/** Kinds that methods are defined in: a function in one of them is its method. */
const TYPES = new Set(["class", "struct", "enum", "union", "interface", "trait", "impl", "object", "record"]);

/** Past this many characters a file is not parsed: no one jumps around a minified bundle. */
export const MAX_TEXT = 2_000_000;

/** Finer kinds for the queries' coarse ones, by the node that is defined. */
const NODE_KINDS: Record<string, string> = {
  struct_item: "struct",
  enum_item: "enum",
  union_item: "union",
  type_item: "type",
  trait_item: "trait",
  macro_definition: "macro",
};

type Loaded = { language: Language; query: Query };

/**
 * Parses files of the known languages into their tags. `fetch` reads the bytes of
 * a grammar's `.wasm` (and of web-tree-sitter's own, at `runtime`): in a worker by
 * the URL Vite gives the asset, in the tests from disk.
 */
export class Tagger {
  private ready: Promise<Parser> | null = null;
  private loaded = new Map<string, Promise<Loaded | null>>();

  constructor(
    private runtime: () => Promise<string>,
    private fetch: (url: string) => Promise<Uint8Array>,
    private grammars: Record<string, Grammar> = known,
  ) {}

  private parser(): Promise<Parser> {
    this.ready ??= this.runtime()
      .then((url) => this.fetch(url))
      .then((wasmBinary) => Parser.init({ wasmBinary } as Parameters<typeof Parser.init>[0]))
      .then(() => new Parser());
    return this.ready;
  }

  private language(name: string): Promise<Loaded | null> {
    let loading = this.loaded.get(name);
    if (!loading) {
      const grammar = this.grammars[name];
      loading = grammar
        ? this.parser().then(async () => {
            const [bytes, sources] = await Promise.all([grammar.wasm().then((url) => this.fetch(url)), grammar.tags()]);
            const language = await Language.load(bytes);
            return { language, query: new Query(language, sources.join("\n")) };
          })
        : Promise.resolve(null);
      this.loaded.set(name, loading);
    }
    return loading;
  }

  /** The tags of `text` in grammar `name` (`grammarOf`), or null when it has none or the text is too long. */
  async tags(name: string, text: string): Promise<Tag[] | null> {
    if (text.length > MAX_TEXT) return null;
    const loaded = await this.language(name);
    if (!loaded) return null;
    const parser = await this.parser();
    parser.setLanguage(loaded.language);
    const tree = parser.parse(text);
    if (!tree) return null;
    try {
      return tagsOf(loaded.query, tree.rootNode);
    } finally {
      tree.delete();
    }
  }
}

/** The tags the query finds under `root`, in the order of the text, nested. */
export function tagsOf(query: Query, root: Node): Tag[] {
  // One name may be caught by several patterns (Rust's methods are functions too):
  // the first pattern of the query says what it is, upstream's before ours.
  const byName = new Map<number, { pattern: number; found: Found }>();
  for (const match of query.matches(root)) {
    const definition = match.captures.find((capture) => capture.name.startsWith("definition."));
    const name = match.captures.find((capture) => capture.name === "name");
    if (!definition || !name) continue;
    const at = name.node.startIndex;
    const before = byName.get(at);
    if (before && before.pattern <= match.patternIndex) continue;
    const kind = definition.name.slice("definition.".length);
    byName.set(at, { pattern: match.patternIndex, found: foundOf(kind, name.node, definition.node) });
  }
  return nest([...byName.values()].map((one) => one.found));
}

/** A tag and the span of the text its definition takes, by offset. */
export type Found = { tag: Tag; from: number; to: number; node: string };

function foundOf(kind: string, name: Node, node: Node): Found {
  const tag: Tag = {
    name: name.text,
    kind: NODE_KINDS[node.type] ?? refineKind(kind, node),
    line: name.startPosition.row + 1,
    start: name.startPosition.column,
    end: name.startPosition.row === name.endPosition.row ? name.endPosition.column : name.startPosition.column + name.text.length,
    first: node.startPosition.row + 1,
    last: node.endPosition.row + 1,
    depth: 0,
  };
  if (tag.kind === "impl") tag.label = headOf(node.text);
  return { tag, from: node.startIndex, to: node.endIndex, node: node.type };
}

/** A Kotlin class may be an interface or an enum; the keyword says which. */
function refineKind(kind: string, node: Node): string {
  if (node.type !== "class_declaration" || kind !== "class") return kind;
  if (node.children.some((child) => child?.type === "interface")) return "interface";
  if (node.children.some((child) => child?.type === "modifiers" && /\benum\b/.test(child.text))) return "enum";
  return kind;
}

/** The head of a block, up to its body: `impl<T> Display for Wrapper<T>`. */
function headOf(text: string): string {
  const brace = text.indexOf("{");
  const head = (brace < 0 ? text.split("\n")[0]! : text.slice(0, brace)).replace(/\s+/g, " ").trim();
  return head.length > 80 ? `${head.slice(0, 79)}…` : head;
}

/**
 * Put tags in the order of the text and say how deep each is: inside the text of
 * how many others. A function directly in a type is its method; a Rust "method"
 * outside of one (a function in a module's block, which upstream takes for an impl's)
 * is a function.
 */
export function nest(found: Found[]): Tag[] {
  found.sort((a, b) => a.from - b.from || b.to - a.to);
  const open: Found[] = [];
  for (const one of found) {
    while (open.length > 0 && one.to > open[open.length - 1]!.to) open.pop();
    const parent = open[open.length - 1]?.tag;
    const { tag } = one;
    tag.depth = open.length;
    const inType = parent !== undefined && TYPES.has(parent.kind);
    if (tag.kind === "function" && inType) tag.kind = "method";
    else if (tag.kind === "method" && !inType && one.node === "function_item") tag.kind = "function";
    open.push(one);
  }
  return found.map((one) => one.tag);
}
