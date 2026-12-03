import { MessageSquareTextIcon, StickyNoteIcon } from "lucide-react";
import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { findQuote } from "../../state/noteAnchor";
import { DRAFT_MARK, type NoteMark, marksOn } from "../../state/notes";
import { type NoteDraft, closeDraft, editSavedNote, setAnchored, useThreadNotes } from "./notes";
import { NoteEditor, useNoteTarget } from "./Notes";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * The passages notes are on, painted with the CSS Custom Highlight API: it marks
 * ranges of text without touching the nodes, which are React's (and react-markdown's)
 * to change. One highlight per kind of mark for the whole window, styled in
 * `styles.css` (`::highlight(qcc-note)`, …). Where the API is missing, only the markers
 * in the margin show the notes.
 */
const HIGHLIGHTS: Record<NoteMark["state"], string> = {
  pending: "qcc-note",
  draft: "qcc-note-draft",
  sent: "qcc-note-sent",
};

function highlight(state: NoteMark["state"]): Highlight | null {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") return null;
  const name = HIGHLIGHTS[state];
  let found = CSS.highlights.get(name);
  if (!found) {
    found = new Highlight();
    CSS.highlights.set(name, found);
  }
  return found;
}

/** A mark found in the text: its range (none for a note on the whole reply) and where its line is. */
type Placed = { mark: NoteMark; range: Range | null; top: number };

/** The text nodes under `root`, in order: what a quote is looked for in. */
function textNodes(root: Node): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** The text node and offset under a point of the screen. */
function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  if ("caretPositionFromPoint" in document && typeof document.caretPositionFromPoint === "function") {
    const position = document.caretPositionFromPoint(x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : null;
  }
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/**
 * A reply's text with the notes left on it shown where they were left: the passage of
 * each note on a fragment highlighted, with a marker in the margin by its first line;
 * a note on the whole reply as a marker by the reply's first line. A note waiting for
 * the next message opens for editing from its marker or a click on its passage; a sent
 * one shows what it said. A note whose passage is not found here stays a card under
 * the entry (`EntryNotes`). Outside a row of the timeline it is just the text.
 */
export function NotedText({ text, children }: { text: string; children: ReactNode }) {
  const target = useNoteTarget();
  if (!target) return children;
  return (
    <Noted threadId={target.threadId} entryKey={target.entryKey} text={text}>
      {children}
    </Noted>
  );
}

function Noted(props: { threadId: string; entryKey: string; text: string; children: ReactNode }) {
  const { threadId, entryKey, text } = props;
  const { notes, draft, sent } = useThreadNotes(threadId);
  const marks = useMemo(() => marksOn(entryKey, notes, sent, draft), [entryKey, notes, sent, draft]);
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const found = useRef<{ mark: NoteMark; range: Range | null }[]>([]);
  const [placed, setPlaced] = useState<Placed[]>([]);
  /** The sent note whose text is shown. */
  const [shown, setShown] = useState<string | null>(null);

  // Where each line is: measured again whenever the text moves under the marks.
  const measure = useCallback(() => {
    const box = frame.current?.getBoundingClientRect();
    if (!box) return;
    if (found.current.length === 0) return setPlaced((current) => (current.length === 0 ? current : []));
    setPlaced(
      found.current.map(({ mark, range }) => {
        const line = range ? [...range.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0) : null;
        return { mark, range, top: line ? line.top - box.top : 0 };
      }),
    );
  }, []);

  // Look for the passages once the text is drawn, before it is painted, so a note does
  // not flash as a card under the entry first.
  useLayoutEffect(() => {
    const root = body.current;
    if (!root || marks.length === 0) {
      found.current = [];
      setPlaced((current) => (current.length === 0 ? current : []));
      setAnchored(threadId, entryKey, []);
      return;
    }
    const nodes = textNodes(root);
    const pieces = nodes.map((node) => node.data);
    const here: { mark: NoteMark; range: Range | null }[] = [];
    for (const mark of marks) {
      if (!mark.fragment) {
        here.push({ mark, range: null });
        continue;
      }
      const anchor = findQuote(pieces, mark.quote, mark.at);
      if (!anchor) continue;
      const range = document.createRange();
      range.setStart(nodes[anchor.start.piece]!, anchor.start.offset);
      range.setEnd(nodes[anchor.end.piece]!, anchor.end.offset);
      here.push({ mark, range });
    }
    found.current = here;
    for (const { mark, range } of here) if (range) highlight(mark.state)?.add(range);
    setAnchored(
      threadId,
      entryKey,
      here.filter(({ mark }) => mark.state !== "sent").map(({ mark }) => mark.id),
    );
    measure();
    return () => {
      for (const { mark, range } of here) if (range) highlight(mark.state)?.delete(range);
    };
  }, [marks, text, threadId, entryKey, measure]);

  // Gone from the timeline (scrolled out, another thread): the cards are not its to hide.
  useEffect(() => () => setAnchored(threadId, entryKey, []), [threadId, entryKey]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  // A click on a highlighted passage opens its note, unless it ends a selection or
  // lands on a link or a button inside the text.
  const pick = (event: MouseEvent) => {
    if (found.current.length === 0) return;
    if (!window.getSelection()?.isCollapsed) return;
    if ((event.target as Element).closest("a, button")) return;
    const at = caretAt(event.clientX, event.clientY);
    if (!at) return;
    const hit = found.current.find(({ range }) => range?.isPointInRange(at.node, at.offset));
    if (!hit) return;
    if (hit.mark.state === "pending" && hit.mark.note) editSavedNote(threadId, hit.mark.note);
    else if (hit.mark.state === "sent") setShown(hit.mark.id);
  };

  return (
    <div ref={frame} className="relative">
      <div ref={body} data-note-text onClick={pick}>
        {props.children}
      </div>
      {placed.map((place, index) => {
        // Marks on one line stand side by side in the margin, the later ones further out.
        const before = placed.slice(0, index).filter((other) => Math.abs(other.top - place.top) < 8).length;
        return (
          <Marker
            key={place.mark.id}
            threadId={threadId}
            place={place}
            draft={draft}
            shown={shown === place.mark.id}
            show={(open) => setShown(open ? place.mark.id : null)}
            style={{ top: place.top, left: -22 - before * 16 }}
          />
        );
      })}
    </div>
  );
}

/** A mark's marker in the margin, and the popover with its note. */
function Marker(props: {
  threadId: string;
  place: Placed;
  draft: NoteDraft | null;
  shown: boolean;
  show: (open: boolean) => void;
  style: CSSProperties;
}) {
  const { threadId, place, draft, shown, show } = props;
  const { mark, range } = place;
  const trigger = useRef<HTMLButtonElement>(null);
  // Whether the editor holds something a press elsewhere would throw away.
  const dirty = useRef(false);
  const editing = mark.state === "draft" || (mark.state === "pending" && draft?.noteId === mark.id);
  const open = mark.state === "sent" ? shown : editing;

  // Opened from elsewhere (the pencil above the composer): bring the passage into view
  // once the timeline has brought its entry near.
  useEffect(() => {
    if (!editing) return;
    dirty.current = false;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => trigger.current?.scrollIntoView({ block: "nearest" }));
    });
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  const change = (next: boolean, details: { reason: string }) => {
    if (mark.state === "sent") return show(next);
    if (next) {
      if (mark.note) editSavedNote(threadId, mark.note);
      return;
    }
    // A press elsewhere does not throw away what was typed; Escape and Cancel do.
    if (details.reason === "outside-press" && dirty.current) return;
    if (editing) closeDraft(threadId);
  };

  // The popover stands under the passage, not under the marker, so it does not cover it.
  const anchor = range ? { getBoundingClientRect: () => range.getBoundingClientRect() } : trigger;
  const sent = mark.state === "sent";
  const label = sent ? "A note sent with a message" : mark.state === "draft" ? "A new note" : "A note: it goes with your next message";
  const Icon = sent ? MessageSquareTextIcon : StickyNoteIcon;

  const button = (
    <PopoverTrigger
      openOnHover={sent}
      delay={300}
      render={
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={sent ? "Show the sent note" : "Edit the note"}
          className={cn(
            "absolute size-5",
            sent ? "text-muted-foreground/70 hover:text-muted-foreground" : "text-primary hover:text-primary",
          )}
          style={props.style}
        />
      }
    >
      <Icon className="size-3.5" />
    </PopoverTrigger>
  );

  return (
    <Popover open={open} onOpenChange={change}>
      {mark.state === "pending" && mark.note ? (
        // A waiting note says what it is at a glance; a press opens it for editing.
        <Tooltip disabled={editing}>
          <TooltipTrigger delay={300} render={button} />
          <TooltipContent className="max-w-80 whitespace-pre-wrap">{mark.note.text}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
      <PopoverContent
        anchor={anchor}
        side="bottom"
        align="start"
        className={cn(sent ? "w-80" : "w-96")}
        aria-label={label}
        initialFocus={!sent}
      >
        {sent ? (
          <div className="flex flex-col gap-1">
            <div className="text-xs text-muted-foreground">Sent with a message</div>
            <div className="whitespace-pre-wrap break-words">{mark.note?.text}</div>
          </div>
        ) : (
          draft &&
          editing && (
            <NoteEditor
              key={draft.noteId ?? DRAFT_MARK}
              threadId={threadId}
              draft={draft}
              initial={mark.note?.text ?? ""}
              popup
              onTextChange={(text) => {
                dirty.current = text !== (mark.note?.text ?? "");
              }}
            />
          )
        )}
      </PopoverContent>
    </Popover>
  );
}
