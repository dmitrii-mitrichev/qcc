// The tags of a file, parsed in the tags worker (`tags.worker.ts`) and kept by path
// and text, so going back and forth between files does not parse them again.

import type { Tag, TagsAnswer, TagsAsk } from "./tagsProtocol";
import { grammarOf } from "./treeSitterGrammars";

export type { Tag } from "./tagsProtocol";

/** How many files' tags are kept, the last used first. */
const KEPT = 64;

let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<number, (tags: Tag[] | null) => void>();
const kept = new Map<string, { text: string; tags: Promise<Tag[] | null> }>();

function ensureWorker(): Worker | null {
  if (worker === undefined) {
    try {
      worker =
        typeof Worker === "undefined"
          ? null
          : new Worker(new URL("./tags.worker.ts", import.meta.url), { type: "module" });
      worker?.addEventListener("message", ({ data }: MessageEvent<TagsAnswer>) => {
        waiting.get(data.id)?.(data.tags);
        waiting.delete(data.id);
      });
    } catch {
      worker = null;
    }
  }
  return worker;
}

/** Whether files in `language` (the highlighter's name for it) can be parsed. */
export function parses(language: string | null): boolean {
  return grammarOf(language) !== null;
}

/**
 * The definitions in a file of `language`, or null when its language has no
 * grammar (or the file could not be parsed). `path` only names it for the cache.
 */
export function fileTags(language: string | null, path: string, text: string): Promise<Tag[] | null> {
  const grammar = grammarOf(language);
  if (!grammar) return Promise.resolve(null);
  const key = `${grammar}:${path}`;
  const before = kept.get(key);
  if (before && before.text === text) {
    kept.delete(key);
    kept.set(key, before);
    return before.tags;
  }
  const tags = ask(grammar, text);
  kept.set(key, { text, tags });
  while (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  return tags;
}

function ask(grammar: string, text: string): Promise<Tag[] | null> {
  const parser = ensureWorker();
  if (!parser) return Promise.resolve(null);
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    parser.postMessage({ id, grammar, text } satisfies TagsAsk);
  });
}
