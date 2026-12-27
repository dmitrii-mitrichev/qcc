// The threads' views of plugins as they were last drawn: a side panel without tabs and the summary
// tell of them without asking the plugin, which may go to the network.

import { useSyncExternalStore } from "react";

import { type ViewGlance, shortName, viewGlance } from "../../state/viewGlance";
import type { Glance, ThreadContext } from "../../ui/registry";
import { relativeTime } from "../../util/format";
import { useNow } from "../../util/useNow";

type Seen = ViewGlance & { at: number };

const FRESH = 5 * 60_000;

const seen = new Map<string, Seen>();
const listeners = new Set<() => void>();

const keyOf = (plugin: string, view: string, thread: string) => `${plugin}/${view}@${thread}`;

export function noteDrawn(plugin: string, view: string, thread: string, tree: unknown): void {
  const glance = viewGlance(tree);
  const key = keyOf(plugin, view, thread);
  if (glance) seen.set(key, { ...glance, at: Date.now() });
  else if (!seen.delete(key)) return;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function useSeen(plugin: string, view: string, thread: string): Seen | undefined {
  return useSyncExternalStore(subscribe, () => seen.get(keyOf(plugin, view, thread)));
}

export function viewGlanceHook(plugin: string, view: string, label: string) {
  return function useViewGlance({ thread }: ThreadContext): Glance | null {
    const drawn = useSeen(plugin, view, thread.id);
    const now = useNow(60_000);
    if (!drawn) return null;
    const { title, state, at } = drawn;
    const note = [state?.text, now - at > FRESH && `seen ${relativeTime(at, now)} ago`].filter(Boolean).join(" · ");
    return {
      work: { label, value: shortName(title), note, tone: state?.tone, order: 10 },
      cards: [{ key: `${plugin}/${view}`, title, text: note, tone: state?.tone }],
    };
  };
}

export function viewBriefHook(plugin: string, view: string) {
  return function useViewBrief({ thread }: ThreadContext): string | null {
    const drawn = useSeen(plugin, view, thread.id);
    const short = drawn && shortName(drawn.title);
    return short && short !== drawn.title ? short : null;
  };
}
