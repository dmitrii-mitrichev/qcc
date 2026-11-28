// Go to a name's definition from code the window draws: Ctrl+click (Cmd+click on
// macOS) on it, or F12 for the word clicked last. With Ctrl (Cmd) held the word
// under the mouse is underlined, as a link. One definition opens its file at its
// line; several are offered in a short list; none is said in the header for a moment.

import { store } from "../../state/store";
import { openFile } from "../../ui/kit";
import { type SourceClick, type SourceDecoration, type SourceHover, type SourceSession, type SourceView, ui } from "../../ui/registry";
import type { Word } from "../../state/sourceText";
import { DefinitionPicker } from "./DefinitionPicker";
import { type Definition, type Lookup, MAX_MATCHES, findDefinitions } from "./definitions";
import { fileTags, parses } from "@/lib/tagsClient";

/** How long a word on the outcome stays in the header. */
const SAID_FOR = 4000;

/** The world as the window has it: the daemon's search and files, the tags worker. */
function lookupIn(threadId: string): Lookup {
  return {
    tags: fileTags,
    parses,
    search: (name) =>
      store().api.call("thread.search", {
        thread_id: threadId,
        query: name,
        whole_word: true,
        case_sensitive: true,
        limit: MAX_MATCHES,
      }),
    read: (path) =>
      store()
        .api.call("thread.read_file", { thread_id: threadId, path })
        .then((result) => (result.content.kind === "text" ? result.content.text : null)),
  };
}

/** Only documents of a language there is a grammar for: elsewhere Ctrl+click stays free. */
export const hasDefinitions = (document: { language: string | null }) => parses(document.language);

export function definitionSession(view: SourceView): SourceSession {
  // The word last clicked, for F12.
  let chosen: { word: Word; line: number } | null = null;
  let link: SourceDecoration | null = null;
  let said: string | null = null;
  let unsay: ReturnType<typeof setTimeout> | undefined;
  // Each lookup has its number; an answer to an older one is dropped.
  let asked = 0;
  let disposed = false;

  const say = (text: string | null, lasting = false) => {
    clearTimeout(unsay);
    said = text;
    if (text !== null && !lasting) unsay = setTimeout(() => say(null), SAID_FOR);
    view.changed();
  };

  const setLink = (next: SourceDecoration | null) => {
    const same =
      next === link || (next && link && next.line === link.line && next.start === link.start && next.end === link.end);
    if (same) return;
    if (next && !link) window.addEventListener("keyup", letGo);
    if (!next && link) window.removeEventListener("keyup", letGo);
    link = next;
    view.changed();
  };
  // Ctrl (Cmd) let go of with the mouse still: the word is no longer a link.
  const letGo = (event: KeyboardEvent) => {
    if (!event.ctrlKey && !event.metaKey) setLink(null);
  };

  const open = (definition: Definition) => {
    openFile(view.document.thread.id, { path: definition.path, line: definition.line });
  };

  const go = async (word: Word, line: number) => {
    const id = ++asked;
    const { document } = view;
    const name = word.text;
    say(`Looking for ${name}…`, true);
    try {
      const { definitions, incomplete } = await findDefinitions(
        name,
        {
          path: document.path,
          language: document.language,
          lines: document.view === "file" ? document.lines : null,
          line,
          start: word.start,
        },
        lookupIn(document.thread.id),
        () => disposed || id !== asked,
      );
      if (disposed || id !== asked) return;
      if (definitions.length === 0) {
        say(`No definition of ${name} found`);
        return;
      }
      say(null);
      if (definitions.length === 1) {
        open(definitions[0]!);
        return;
      }
      ui.showDialog(({ close }) => (
        <DefinitionPicker name={name} definitions={definitions} incomplete={incomplete} pick={open} close={close} />
      ));
    } catch {
      if (!disposed && id === asked) say(`Could not look for ${name}`);
    }
  };

  return {
    decorations: () => (link ? [link] : []),
    status: () => said,
    click({ position, word, event }: SourceClick) {
      chosen = word ? { word, line: position.line } : null;
      if (word && (event.ctrlKey || event.metaKey)) {
        setLink(null);
        void go(word, position.line);
      }
    },
    hover(hover: SourceHover | null) {
      const word = hover?.word;
      setLink(word && hover ? { line: hover.position.line, start: word.start, end: word.end, kind: "link" } : null);
    },
    key(event: KeyboardEvent) {
      if (event.key !== "F12" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
      if (!chosen) return false;
      void go(chosen.word, chosen.line);
      return true;
    },
    documentChanged() {
      chosen = null;
      setLink(null);
    },
    dispose() {
      disposed = true;
      clearTimeout(unsay);
      window.removeEventListener("keyup", letGo);
    },
  };
}
