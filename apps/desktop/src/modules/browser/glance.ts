import { useMemo } from "react";

import { type PageId, hostOf, mentionedPages, pageId, pageNames, pageRef, servedPages, shortAddress } from "../../state/browser";
import { ONLY_PAGE, type TabParams } from "../../state/openTabs";
import { useApp } from "../../state/store";
import type { Glance, GlanceCard, ThreadContext } from "../../ui/registry";
import { addressOf, currentPage, openLink, pagesOf, usePages } from "./pages";

const CARDS = 3;

const hostOfPage = (url: string): string | null => (/^https?:/.test(url) ? hostOf(url) : null);

/** The pages a thread has to show: what its running commands serve, what it had open, what it spoke of. */
export function usePagesGlance({ thread, timeline }: ThreadContext): Glance | null {
  const outputs = useApp((state) => state.outputs[thread.id]);
  const last = usePages((state) => addressOf(state, currentPage(state, thread.id)));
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

const nameOf = (state: Parameters<Parameters<typeof usePages>[0]>[0], id: PageId, pages: readonly PageId[]): string =>
  pageNames(pages.map((each) => ({ page: each, url: addressOf(state, each), title: state.pages[each]?.title ?? "" }))).get(id) ??
  hostOfPage(addressOf(state, id)) ??
  "New page";

/** What a page is called among those the thread has open. */
export function usePageName(id: PageId): string {
  const { thread } = pageRef(id);
  // Only to be told when tabs come and go.
  useApp((state) => state.threadTabs[thread]);
  return usePages((state) => nameOf(state, id, pagesOf(thread)));
}

const idOf = ({ page = ONLY_PAGE }: TabParams, thread: string): PageId => pageId({ thread, page: String(page) });

export function usePageTitle(params: TabParams, thread: string): string {
  return usePageName(idOf(params, thread));
}

/** The whole address, under the title of the page. */
export function usePageHint(params: TabParams, thread: string): string {
  const id = idOf(params, thread);
  return usePages((state) => [state.pages[id]?.title, addressOf(state, id)].filter(Boolean).join("\n") || "New page");
}
