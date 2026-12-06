import type { ReactNode } from "react";

import { mapThreadIds } from "../../state/threadRefs";
import { attentionLabel, attentionOf, threadTitle } from "../../state/selectors";
import { store, useApp } from "../../state/store";

/**
 * A thread id an agent wrote, as a link to that thread. Only a thread this window knows
 * becomes one: an id of another daemon's thread, a deleted one or one from an example would
 * lead nowhere, so it stays the text it was. `dot`: its status in front, where the text flows
 * (in a command's output it would shift the columns).
 */
export function ThreadRef({ id, dot = false }: { id: string; dot?: boolean }) {
  const thread = useApp((state) => state.threads[id]);
  if (!thread) return id;
  const attention = attentionOf(thread);
  const label = `${threadTitle(thread)} · ${attentionLabel[attention]}`;
  return (
    <a
      href={`#${id}`}
      title={`Open ${label}`}
      aria-label={`Open thread ${label}`}
      className="underline decoration-dotted underline-offset-2 hover:decoration-solid"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        store().select(id);
      }}
    >
      {dot && <span className={`dot ${attention} mr-1 align-middle`} />}
      {id}
    </a>
  );
}

/** The strings anywhere in `node` (highlighted lines are spans of text) with their ids linked. */
export function linkThreadIds(node: ReactNode): ReactNode {
  return mapThreadIds(node, (id, key) => <ThreadRef key={key} id={id} />);
}
