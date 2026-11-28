// Where a name is defined, found as GitHub's search-based code navigation finds it:
// first among the definitions tree-sitter sees in the file looked at, then in the
// thread's other files that have the name as a whole word (`thread.search`), each
// parsed for its definitions. No index and no language server: what it finds is
// what the tags queries call definitions (`lib/tags.ts`).

import type { SearchMatch, ThreadSearchResult } from "../../api/protocol.gen";
import { languageOfPath } from "../../state/languages";
import { CONTAINER_ONLY, type Tag } from "@/lib/tagsProtocol";

/** A definition found: where it is, what kind of thing, and its line, to choose by. */
export type Definition = {
  path: string;
  name: string;
  kind: string;
  /** Where its name stands, line from 1; columns are UTF-16 offsets. */
  line: number;
  start: number;
  end: number;
  /** Its line, as the file has it. */
  text: string;
};

/** At most this many files are read and parsed for one lookup, the likeliest first. */
export const MAX_FILES = 40;
/** At most this many matches of the name are asked of the search. */
export const MAX_MATCHES = 2000;

/** The definitions of `name` among a file's tags: not the blocks that only hold others (an `impl`). */
export function definitionsNamed(tags: readonly Tag[], name: string): Tag[] {
  return tags.filter((tag) => tag.name === name && !CONTAINER_ONLY.has(tag.kind));
}

/** Languages that use each other's names, so a definition in one serves the other. */
const FAMILIES: Record<string, string> = {
  typescript: "ecmascript",
  tsx: "ecmascript",
  javascript: "ecmascript",
  jsx: "ecmascript",
  java: "jvm",
  kotlin: "jvm",
};

export function familyOf(language: string | null): string | null {
  return language === null ? null : (FAMILIES[language] ?? language);
}

/** How many leading segments of the directories of two paths agree. */
function closeness(a: string, b: string): number {
  const left = a.split("/").slice(0, -1);
  const right = b.split("/").slice(0, -1);
  let same = 0;
  while (same < left.length && same < right.length && left[same] === right[same]) same++;
  return same;
}

/**
 * The files worth parsing for a definition of the name, from the search's matches:
 * those in a language that parses (`parses`), the language of the file looked from
 * (or its family) first, then the nearer in the tree, at most `limit`, `skip` left out.
 */
export function candidateFiles(
  matches: readonly SearchMatch[],
  from: { path: string; language: string | null },
  parses: (language: string | null) => boolean,
  skip: string | null,
  limit = MAX_FILES,
): string[] {
  const family = familyOf(from.language);
  const seen = new Map<string, { order: number; language: string | null }>();
  for (const match of matches) {
    if (match.path === skip || seen.has(match.path)) continue;
    const language = languageOfPath(match.path);
    if (!parses(language)) continue;
    seen.set(match.path, { order: seen.size, language });
  }
  const rank = (path: string, language: string | null) => [
    language === from.language ? 0 : family !== null && familyOf(language) === family ? 1 : 2,
    -closeness(path, from.path),
  ];
  return [...seen]
    .map(([path, { order, language }]) => ({ path, order, rank: rank(path, language) }))
    .sort((a, b) => a.rank[0]! - b.rank[0]! || a.rank[1]! - b.rank[1]! || a.order - b.order)
    .slice(0, limit)
    .map((one) => one.path);
}

/**
 * Of the definitions found in other files, those in the family of the language
 * looked from when there are some there: a Rust name is not defined in a script
 * that happens to use the same word.
 */
export function sameFamilyFirst(found: readonly Definition[], language: string | null): Definition[] {
  const family = familyOf(language);
  if (family === null) return [...found];
  const near = found.filter((definition) => familyOf(languageOfPath(definition.path)) === family);
  return near.length > 0 ? near : [...found];
}

export function definitionOf(path: string, tag: Tag, lines: readonly string[]): Definition {
  return { path, name: tag.name, kind: tag.kind, line: tag.line, start: tag.start, end: tag.end, text: lines[tag.line - 1] ?? "" };
}

/** What a lookup needs of the world: a file's tags, a search, a file's text. */
export type Lookup = {
  tags(language: string | null, path: string, text: string): Promise<Tag[] | null>;
  parses(language: string | null): boolean;
  search(name: string): Promise<ThreadSearchResult>;
  /** A file's text, or null when it is not text (or too large, or gone). */
  read(path: string): Promise<string | null>;
};

/** Where the name was asked from: a file's lines (`lines`), or a diff of one (no lines). */
export type LookFrom = {
  path: string;
  language: string | null;
  /** The file as drawn, when it is a whole file; a diff's lines are not one to parse. */
  lines: readonly string[] | null;
  /** The place clicked, so the definition clicked on is not where it goes. */
  line: number;
  start: number;
};

/** What a lookup found; `incomplete` when there were more files with the name than were looked in. */
export type Found = { definitions: Definition[]; incomplete: boolean };

/** How many files are read at once. */
const AT_ONCE = 6;

/**
 * The definitions of `name`: those in the file looked from when it has some
 * other than the one clicked on, else those the thread's other files have.
 * `stale` says the lookup is no longer wanted, so it stops reading files.
 */
export async function findDefinitions(
  name: string,
  from: LookFrom,
  lookup: Lookup,
  stale: () => boolean = () => false,
): Promise<Found> {
  const here = (definition: { line: number; start: number }) =>
    from.lines !== null && definition.line === from.line && definition.start === from.start;
  if (from.lines !== null) {
    const tags = await lookup.tags(from.language, from.path, from.lines.join("\n"));
    const local = definitionsNamed(tags ?? [], name).map((tag) => definitionOf(from.path, tag, from.lines!));
    const elsewhere = local.filter((definition) => !here(definition));
    if (elsewhere.length > 0) return { definitions: elsewhere, incomplete: false };
  }
  if (stale()) return { definitions: [], incomplete: false };
  const { matches, incomplete } = await lookup.search(name);
  // A whole file was parsed already; a diff's file is read as it is now.
  const skip = from.lines !== null ? from.path : null;
  const files = candidateFiles(matches, from, lookup.parses, skip, MAX_FILES + 1);
  const cut = files.length > MAX_FILES;
  if (cut) files.pop();
  const found: Definition[] = [];
  for (let at = 0; at < files.length && !stale(); at += AT_ONCE) {
    const batch = await Promise.all(
      files.slice(at, at + AT_ONCE).map(async (path) => {
        const text = await lookup.read(path).catch(() => null);
        if (text === null) return [];
        const language = languageOfPath(path);
        const tags = await lookup.tags(language, path, text);
        if (!tags) return [];
        const lines = text.split(/\r?\n/);
        return definitionsNamed(tags, name)
          .map((tag) => definitionOf(path, tag, lines))
          .filter((definition) => !(definition.path === from.path && here(definition)));
      }),
    );
    for (const definitions of batch) found.push(...definitions);
  }
  return { definitions: sameFamilyFirst(found, from.language), incomplete: cut || (incomplete ?? false) };
}
