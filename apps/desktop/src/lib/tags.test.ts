import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { type Tag, Tagger } from "./tags";
import { grammarOf, grammars } from "./treeSitterGrammars";

const root = fileURLToPath(new URL("../..", import.meta.url));

// Under vitest a `?url` import is the path the dev server would serve it at.
async function fromDisk(url: string): Promise<Uint8Array> {
  const path = url.startsWith("/@fs/") ? url.slice("/@fs".length) : `${root}${url.replace(/^\//, "")}`;
  return new Uint8Array(await readFile(path.replace(/\?.*$/, "")));
}

const tagger = new Tagger(() => import("web-tree-sitter/web-tree-sitter.wasm?url").then((m) => m.default), fromDisk);

/** The tags as `kind name @line` lines, indented by depth: easy to read in a failure. */
async function outline(language: string, text: string): Promise<string[]> {
  const tags = await tagger.tags(grammarOf(language)!, text);
  return (tags ?? []).map((tag: Tag) => `${"  ".repeat(tag.depth)}${tag.kind} ${tag.label ?? tag.name} @${tag.line}`);
}

describe("tags", () => {
  it("knows each grammar and compiles its query", async () => {
    for (const language of Object.keys(grammars)) {
      expect(await tagger.tags(grammarOf(language)!, ""), language).toEqual([]);
    }
    expect(grammarOf("markdown")).toBeNull();
    expect(grammarOf("jsx")).toBe("javascript");
  });

  it("reads Rust: items, impl blocks holding methods, modules", async () => {
    const text = [
      "pub struct Wrapper<T> { inner: T }",
      "enum Mode { Fast, Slow }",
      "const LIMIT: usize = 3;",
      "impl<T> Display for Wrapper<T> {",
      "    fn fmt(&self) {}",
      "}",
      "trait Named { fn name(&self) -> String; }",
      "mod inner {",
      "    fn helper() {}",
      "}",
      "macro_rules! twice { () => {} }",
    ].join("\n");
    expect(await outline("rust", text)).toEqual([
      "struct Wrapper @1",
      "  field inner @1",
      "enum Mode @2",
      "  variant Fast @2",
      "  variant Slow @2",
      "constant LIMIT @3",
      "impl impl<T> Display for Wrapper<T> @4",
      "  method fmt @5",
      "trait Named @7",
      "  method name @7",
      "module inner @8",
      "  function helper @9",
      "macro twice @11",
    ]);
  });

  it("reads TypeScript and TSX", async () => {
    const text = [
      "export interface Point { x: number }",
      "type Id = string;",
      "export const LIMIT = 3;",
      "const go = () => 1;",
      "export class Shape {",
      "  size = 1;",
      "  area(): number { return 0; }",
      "}",
      "export function make(): Shape { return new Shape(); }",
      "enum Color { Red }",
    ].join("\n");
    const expected = [
      "interface Point @1",
      "  property x @1",
      "type Id @2",
      "constant LIMIT @3",
      "function go @4",
      "class Shape @5",
      "  field size @6",
      "  method area @7",
      "function make @9",
      "enum Color @10",
    ];
    expect(await outline("typescript", text)).toEqual(expected);
    expect(await outline("tsx", `${text}\nconst View = () => <div />;`)).toEqual([...expected, "function View @11"]);
  });

  it("reads JavaScript, Go, Python, Java and Kotlin", async () => {
    expect(await outline("javascript", "export function f() {}\nclass A { m() {} }\nconst N = 1;")).toEqual([
      "function f @1",
      "class A @2",
      "  method m @2",
      "constant N @3",
    ]);
    expect(
      await outline("go", "package m\nconst Max = 3\ntype T struct { Name string }\nfunc (t T) M() {}\nfunc F() {}"),
    ).toEqual(["constant Max @2", "type T @3", "  field Name @3", "method M @4", "function F @5"]);
    expect(await outline("python", "LIMIT = 3\nclass A:\n    def m(self):\n        pass\ndef f():\n    pass")).toEqual([
      "constant LIMIT @1",
      "class A @2",
      "  method m @3",
      "function f @5",
    ]);
    expect(
      await outline("java", "class A {\n  int size;\n  A() {}\n  void m() {}\n}\nenum E { ONE }\ninterface I {}"),
    ).toEqual([
      "class A @1",
      "  field size @2",
      "  constructor A @3",
      "  method m @4",
      "enum E @6",
      "  constant ONE @6",
      "interface I @7",
    ]);
    expect(
      await outline(
        "kotlin",
        "class Box(val size: Int) {\n  val area = 1\n  fun grow() { val local = 2 }\n}\ninterface Shape\nobject Registry\nfun top() = 1",
      ),
    ).toEqual([
      "class Box @1",
      "  property size @1",
      "  property area @2",
      "  method grow @3",
      "interface Shape @5",
      "object Registry @6",
      "function top @7",
    ]);
  });

  it("gives columns in UTF-16 units, as the views count them", async () => {
    const [tag] = (await tagger.tags("rust", "/*ж😀*/ fn név() {}"))!;
    expect(tag).toMatchObject({ name: "név", line: 1, start: 11, end: 14 });
  });
});
