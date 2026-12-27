// What the side panel of a thread has: blocks pinned at its left end, blocks its "+" menu offers,
// and the tabs the user opened. The model is in `state/openTabs.ts`.

import { type ComponentType, useMemo } from "react";

import { type Layout, isPinned, placementOf, standsByItself } from "../state/blocks";
import { menuLetters } from "../state/panelMenu";
import { BLOCK_TAB, type OpenTab, type ThreadTabs } from "../state/openTabs";
import { useApp } from "../state/store";
import { type Block, type TabKind, type ThreadBlock, type ThreadContext, type ViewBadge, blockApplies, useUi } from "./registry";

export type PanelTab = {
  tab: OpenTab;
  title: string;
  hint: string;
  icon?: ComponentType<{ className?: string }>;
  useTitle?: () => string;
  useHint?: () => string;
  useBadge?: () => ViewBadge | null;
} & ({ block: Block } | { kind: TabKind });

export type Offered = { block: Block; title: string; letter: string | undefined };

const menuOf = (block: Block) => (block.scope === "thread" ? block.menu : undefined);

export const menuTitle = (block: Block): string => menuOf(block)?.title ?? block.title;

/** The tabs that can be shown: of a kind somebody draws, whose content does not stand elsewhere. */
export function shownTabs(
  open: readonly OpenTab[],
  kinds: ReadonlyMap<string, TabKind>,
  blocks: readonly Block[],
  layout: Layout,
  threadId: string,
): PanelTab[] {
  return open.flatMap((tab): PanelTab[] => {
    if (tab.kind === BLOCK_TAB) {
      const block = blocks.find((candidate) => candidate.id === tab.key);
      if (!block) return [];
      if (standsByItself(placementOf(block, layout))) return [];
      const { title, hint = title, icon, useBadge } = block;
      return [{ tab, block, title, hint, icon, useBadge }];
    }
    const kind = kinds.get(tab.kind);
    if (!kind || kind.hidden?.()) return [];
    const { icon, useBadge, useTitle, useHint } = kind;
    const { params } = tab;
    const title = kind.title(params);
    return [{
      tab, kind, title, hint: kind.hint?.(params) ?? title, icon,
      ...(useBadge && { useBadge: () => useBadge(params, threadId) }),
      ...(useTitle && { useTitle: () => useTitle(params, threadId) }),
      ...(useHint && { useHint: () => useHint(params, threadId) }),
    }];
  });
}

/** A section that something else links to is offered only to who has placed it here themselves. */
export function offeredBlocks(blocks: readonly Block[], layout: Layout): Offered[] {
  const offered = blocks.filter((block) => !menuOf(block)?.linked || block.id in layout);
  const letters = menuLetters(offered.map((block) => ({ id: block.id, title: menuTitle(block), letter: menuOf(block)?.letter })));
  return offered.map((block) => ({ block, title: menuTitle(block), letter: letters.get(block.id) }));
}

/** `active`: the tab or the pinned block shown; null is the panel's first page. */
export function usePanel(context: ThreadContext, { open, active }: ThreadTabs) {
  const blocks = useUi((snapshot) => snapshot.blocks);
  const kinds = useUi((snapshot) => snapshot.tabKinds);
  const layout = useApp((state) => state.blockLayout);
  const placed = useMemo(
    () =>
      blocks
        .map((block) => ({ block, place: placementOf(block, layout) }))
        .filter(({ place }) => place.slot === "thread.panel")
        .sort((a, b) => a.place.order - b.place.order || a.block.id.localeCompare(b.block.id)),
    [blocks, layout],
  );
  const here = placed.filter(({ block }) => blockApplies(block, context));
  const pinned = here.filter(({ place }) => isPinned(place)).map(({ block }) => block);
  const tabs = shownTabs(open, kinds, blocks, layout, context.thread.id).filter((shown) => !("block" in shown) || blockApplies(shown.block, context));
  const offered = offeredBlocks(here.filter(({ place }) => !isPinned(place)).map(({ block }) => block), layout);
  const tab = tabs.find((shown) => shown.tab.id === active) ?? null;
  const asBlock = open.find((each) => each.id === active && each.kind === BLOCK_TAB)?.key;
  const pin = tab ? null : (pinned.find((block) => block.id === active || block.id === asBlock) ?? null);
  const threadBlocks = here.map(({ block }) => block).filter((block): block is ThreadBlock => block.scope === "thread");
  return { pinned, offered, tabs, tab, pin, blocks: threadBlocks };
}

export type Panel = ReturnType<typeof usePanel>;
