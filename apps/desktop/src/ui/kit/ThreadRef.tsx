import type { MouseEvent, ReactNode } from "react";

import { mapThreadIds } from "../../state/threadRefs";
import { attentionLabel, attentionOf, threadTitle } from "../../state/selectors";
import { store, useApp } from "../../state/store";

/**
 * A thread id an agent wrote, as a link to that thread. Only a thread this window knows
 * becomes one: an id of another daemon's thread, a deleted one or one from an example would
 * lead nowhere, so it stays the text it was.
 *
 * In flowing text it is a chip with the thread's status and title, which say more than 32 hex
 * digits; the id is in its tooltip. In code and a command's output the id stays as written,
 * character for character, so the columns around it do not move.
 */
export function ThreadRef({ id, variant }: { id: string; variant: "chip" | "code" }) {
  const thread = useApp((state) => state.threads[id]);
  if (!thread) return id;
  const attention = attentionOf(thread);
  const title = threadTitle(thread);
  const label = `${title} · ${attentionLabel[attention]}`;
  const open = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    store().select(id);
  };
  if (variant === "code") {
    return (
      <a
        href={`#${id}`}
        title={`Open ${label}\n${id}`}
        aria-label={`Open thread ${label}`}
        className="cursor-pointer rounded-sm text-inherit underline decoration-dotted underline-offset-2 hover:bg-muted hover:decoration-solid"
        onClick={open}
      >
        {id}
      </a>
    );
  }
  return (
    <a
      href={`#${id}`}
      title={`Open ${label}\n${id}`}
      aria-label={`Open thread ${label}`}
      className="inline-flex max-w-[min(100%,22rem)] min-w-0 cursor-pointer items-baseline gap-1.5 rounded-4xl border border-border bg-muted px-2 align-baseline text-[0.92em] leading-[1.3] font-medium text-foreground no-underline transition-colors hover:border-muted-foreground/50 hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      onClick={open}
    >
      <span className={`dot ${attention} self-center`} />
      <span className="min-w-0 truncate">{title}</span>
    </a>
  );
}

/** The strings anywhere in `node` (highlighted lines are spans of text) with their ids linked. */
export function linkThreadIds(node: ReactNode): ReactNode {
  return mapThreadIds(node, (id, key) => <ThreadRef key={key} id={id} variant="code" />);
}
