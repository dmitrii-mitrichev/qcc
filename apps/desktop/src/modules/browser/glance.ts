import { useMemo } from "react";

import { hostOf, mentionedPages, servedPages, shortAddress } from "../../state/browser";
import { useApp } from "../../state/store";
import type { Glance, GlanceCard, ThreadContext } from "../../ui/registry";
import { openLink, savedPage, usePages } from "./pages";

const CARDS = 3;

const hostOfPage = (url: string): string | null => (/^https?:/.test(url) ? hostOf(url) : null);

/** The pages a thread has to show: what its running commands serve, what it had open, what it spoke of. */
export function usePagesGlance({ thread, timeline }: ThreadContext): Glance | null {
  const outputs = useApp((state) => state.outputs[thread.id]);
  const last = usePages((state) => savedPage(state, thread.id).url);
  const served = useMemo(() => servedPages(outputs), [outputs]);
  const mentioned = useMemo(() => mentionedPages(timeline), [timeline]);
  const cards = new Map<string, GlanceCard>();
  const add = (url: string, about: Pick<GlanceCard, "text" | "tone">) => {
    if (cards.has(url) || cards.size >= CARDS) return;
    cards.set(url, { key: url, title: shortAddress(url), ...about, open: () => openLink(thread.id, url) });
  };
  const running = new Set(served.map(hostOf));
  const about = (url: string, text: string): Pick<GlanceCard, "text" | "tone"> =>
    running.has(hostOf(url)) ? { text: "The dev server is running", tone: "success" } : { text };
  for (const url of served) add(url, about(url, ""));
  if (/^https?:/.test(last)) add(last, about(last, "The page last open here"));
  for (const url of mentioned) add(url, about(url, "Mentioned in this thread"));
  return cards.size > 0 ? { cards: [...cards.values()] } : null;
}

export function usePageBrief({ thread }: ThreadContext): string | null {
  return usePages((state) => hostOfPage(savedPage(state, thread.id).url));
}

/** Of the tab with the page: where it is. */
export function usePageTitle(_: unknown, thread: string): string {
  return usePages((state) => hostOfPage(savedPage(state, thread).url)) ?? "New page";
}
