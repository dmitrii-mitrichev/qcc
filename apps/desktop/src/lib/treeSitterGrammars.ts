// Tree-sitter grammars for code navigation, keyed by the highlighter's language name
// (`state/languages.ts`). Each is the prebuilt `.wasm` its npm package ships plus the
// package's `queries/tags.scm` (pinned together by the lockfile), with our patterns on
// top where upstream leaves out definitions people jump to. Loaded lazily, so none of
// it is in the main chunk.
//
// To add a language: add its grammar package to `package.json` (it must ship a `.wasm`
// built for an ABI `web-tree-sitter` reads, with its install script kept off in
// `pnpm-workspace.yaml`), then an entry here.

export type Grammar = {
  wasm: () => Promise<string>;
  /** Joined in order, upstream first so its patterns win. */
  tags: () => Promise<string[]>;
};

const url = (module: Promise<{ default: string }>) => module.then((loaded) => loaded.default);
const raw = (...modules: Promise<{ default: string }>[]) =>
  Promise.all(modules).then((loaded) => loaded.map((one) => one.default));

// TypeScript's tags only add to JavaScript's: its grammar is a superset.
const typescriptTags = () =>
  raw(
    import("tree-sitter-javascript/queries/tags.scm?raw"),
    import("tree-sitter-typescript/queries/tags.scm?raw"),
    import("./tags/ecmascript.scm?raw"),
    import("./tags/typescript.scm?raw"),
  );
const javascriptTags = () =>
  raw(
    import("tree-sitter-javascript/queries/tags.scm?raw"),
    import("./tags/ecmascript.scm?raw"),
    import("./tags/javascript.scm?raw"),
  );

export const grammars: Record<string, Grammar> = {
  rust: {
    wasm: () => url(import("tree-sitter-rust/tree-sitter-rust.wasm?url")),
    tags: () => raw(import("tree-sitter-rust/queries/tags.scm?raw"), import("./tags/rust.scm?raw")),
  },
  typescript: {
    wasm: () => url(import("tree-sitter-typescript/tree-sitter-typescript.wasm?url")),
    tags: typescriptTags,
  },
  tsx: {
    wasm: () => url(import("tree-sitter-typescript/tree-sitter-tsx.wasm?url")),
    tags: typescriptTags,
  },
  javascript: {
    wasm: () => url(import("tree-sitter-javascript/tree-sitter-javascript.wasm?url")),
    tags: javascriptTags,
  },
  go: {
    wasm: () => url(import("tree-sitter-go/tree-sitter-go.wasm?url")),
    tags: () => raw(import("tree-sitter-go/queries/tags.scm?raw"), import("./tags/go.scm?raw")),
  },
  python: {
    wasm: () => url(import("tree-sitter-python/tree-sitter-python.wasm?url")),
    tags: () => raw(import("tree-sitter-python/queries/tags.scm?raw")),
  },
  java: {
    wasm: () => url(import("tree-sitter-java/tree-sitter-java.wasm?url")),
    tags: () => raw(import("tree-sitter-java/queries/tags.scm?raw"), import("./tags/java.scm?raw")),
  },
  // The Kotlin grammar ships no tags query: the whole of it is ours.
  kotlin: {
    wasm: () => url(import("@tree-sitter-grammars/tree-sitter-kotlin/tree-sitter-kotlin.wasm?url")),
    tags: () => raw(import("./tags/kotlin.scm?raw")),
  },
};
// JSX is JavaScript to its grammar.
grammars.jsx = grammars.javascript!;

export function grammarOf(language: string | null): string | null {
  if (!language) return null;
  return language in grammars ? (language === "jsx" ? "javascript" : language) : null;
}
