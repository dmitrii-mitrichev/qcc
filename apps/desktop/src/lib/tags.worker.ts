// Parses files with tree-sitter away from the window: a grammar takes a moment to
// compile the first time, and a long file a few dozen milliseconds to parse.

import { Tagger } from "./tags";
import type { TagsAnswer, TagsAsk } from "./tagsProtocol";

async function bytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

const tagger = new Tagger(() => import("web-tree-sitter/web-tree-sitter.wasm?url").then((module) => module.default), bytes);

const post = (answer: TagsAnswer) => (self as unknown as Worker).postMessage(answer);

self.onmessage = ({ data }: MessageEvent<TagsAsk>) => {
  tagger.tags(data.grammar, data.text).then(
    (tags) => post({ id: data.id, tags }),
    (error: unknown) => {
      console.warn(`tree-sitter could not parse ${data.grammar}:`, error);
      post({ id: data.id, tags: null });
    },
  );
};
