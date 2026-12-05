import { PanelRightIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import type { ThreadId } from "../api/protocol.gen";
import { SIDE_PANEL_WIDTH, THREAD_MIN } from "../state/layout";
import { tabsOf } from "../state/openTabs";
import { attentionLabel, attentionOf, childrenOf, findProvider, threadTitle } from "../state/selectors";
import { SIDE_PANEL_BESIDE, store, useApp } from "../state/store";
import { ResizeHandle, ThreadFiles } from "../ui/kit";
import { BlockContent, BlockMenu, useSlot } from "../ui/blocks";
import { type Block, type ThreadContext, type ViewBadge, blockApplies, useUi } from "../ui/registry";
import { tailPath } from "../util/format";
import { type ShownTab, ThreadTabBar } from "./ThreadTabBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** What fills it (tabs and header controls) is contributed. */
export function ThreadView({ threadId }: { threadId: ThreadId }) {
  const threads = useApp((state) => state.threads);
  const thread = threads[threadId];
  const timeline = useApp((state) => state.timelines[threadId]);
  const loading = useApp((state) => state.loading);
  const plugins = useApp((state) => state.allPlugins);
  const allTabs = useSlot("thread.tabs");
  const allActions = useUi((snapshot) => snapshot.actions);
  const allPanels = useSlot("thread.panel");
  const sidePanel = useApp((state) => state.sidePanel);
  const overlay = useApp((state) => state.sideOverlay);
  const beside = useMediaQuery(SIDE_PANEL_BESIDE);
  const panelOpen = beside ? sidePanel.open : overlay;
  const frame = useRef<HTMLDivElement>(null);

  // Over the thread, the panel hides what is under it: Escape puts it away.
  useEffect(() => {
    if (beside || !overlay) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") store().toggleSidePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [beside, overlay]);
  const threadTabs = useApp((state) => tabsOf(state.threadTabs, threadId));
  const kinds = useUi((snapshot) => snapshot.tabKinds);

  const provider = useMemo(() => (thread ? findProvider(plugins, thread.provider) : undefined), [plugins, thread]);
  const children = useMemo(() => childrenOf(Object.values(threads), threadId), [threads, threadId]);
  if (!thread) return <div className="empty">{loading ? "Loading…" : "This thread is not known to the daemon."}</div>;

  const parent = thread.parent ? threads[thread.parent] : undefined;
  const context: ThreadContext = { thread, timeline, provider, parent, children };
  const tabs = allTabs.filter((tab) => blockApplies(tab, context));
  const actions = allActions.filter((action) => action.when?.(context) ?? true);
  // A tab of a kind nobody draws now is not shown; the store forgets it at start.
  const opened: ShownTab[] = threadTabs.open.flatMap((tab) => {
    const kind = kinds.get(tab.kind);
    return kind ? [{ tab, kind }] : [];
  });
  const shownOpen = opened.find(({ tab }) => tab.id === threadTabs.active);
  const tab = shownOpen
    ? null
    : (tabs.find((candidate) => candidate.id === threadTabs.active) ??
      tabs.find((candidate) => candidate.id === threadTabs.block) ??
      tabs[0]);
  const activeId = shownOpen?.tab.id ?? tab?.id;
  const panels = allPanels.filter((panel) => blockApplies(panel, context));
  const panel = panels.find((candidate) => candidate.id === sidePanel.tab) ?? panels[0];
  const attention = attentionOf(thread);

  return (
    <ThreadFiles thread={thread}>
    <div ref={frame} className="relative flex min-h-0 flex-1">
      <div className="thread min-w-0">
        <header className="thread-head">
          <div className="thread-head-main">
            <h1>
              <span className={`dot ${attention}`} title={attentionLabel[attention]} />
              {threadTitle(thread)}
            </h1>
            <div className="thread-facts">
              <span className="path" title={thread.cwd}>
                {tailPath(thread.cwd, 70)}
              </span>
              {thread.environment && (
                <span title={`Made from ${thread.environment.source_dir}`}>
                  {thread.environment.id} · {thread.environment.state}
                </span>
              )}
            </div>
          </div>
          <div className="thread-head-actions">
            {actions.map((action) => (
              <action.render key={action.id} {...context} />
            ))}
            {panel && (
              <Button
                variant={panelOpen ? "secondary" : "ghost"}
                size="icon-sm"
                aria-pressed={panelOpen}
                title={panelOpen ? "Hide the side panel (Ctrl+B)" : "Show the side panel (Ctrl+B)"}
                onClick={store().toggleSidePanel}
              >
                <PanelRightIcon />
              </Button>
            )}
          </div>
        </header>
        {(tabs.length > 1 || opened.length > 0) && activeId && (
          <ThreadTabBar threadId={threadId} blocks={tabs} open={opened} active={activeId} />
        )}
        {shownOpen ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <shownOpen.kind.render key={shownOpen.tab.id} {...context} params={shownOpen.tab.params} tab={shownOpen.tab} />
          </div>
        ) : tab ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <BlockContent block={tab} context={context} />
          </div>
        ) : (
          <div className="empty">Nothing to show for this thread.</div>
        )}
      </div>
      {panel && panelOpen && (
        <aside
          className={`flex min-h-0 flex-none flex-col border-l bg-muted ${beside ? "relative" : "absolute inset-y-0 right-0 z-20 shadow-xl"}`}
          // Beside the thread, the panel leaves it room; over it, it leaves a strip to see what is under.
          style={{
            width: sidePanel.width,
            maxWidth: beside ? `calc(100% - ${THREAD_MIN}px)` : "calc(100% - 48px)",
          }}
          aria-label="Side panel"
        >
          <ResizeHandle
            edge="left"
            width={sidePanel.width}
            bounds={SIDE_PANEL_WIDTH}
            room={() => (frame.current?.clientWidth ?? window.innerWidth) - (beside ? THREAD_MIN : 48)}
            resize={store().setSidePanelWidth}
            label="Side panel width"
          />
          <div className="flex items-center gap-1 border-b pr-2 pl-3">
            <Tabs value={panel.id} onValueChange={(value) => store().setSidePanel({ tab: String(value) })} className="min-w-0 flex-1">
              {/* A narrow panel wraps its tabs onto more lines rather than hiding some. */}
              <TabsList variant="line" className="h-auto! min-h-10 max-w-full flex-wrap justify-start! gap-y-0 py-1">
                {panels.map((candidate) => (
                  <PanelTab key={candidate.id} block={candidate} />
                ))}
              </TabsList>
            </Tabs>
            <Button variant="ghost" size="icon-xs" title="Hide the side panel (Ctrl+B)" onClick={store().toggleSidePanel}>
              <XIcon />
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <BlockContent block={panel} context={context} />
          </div>
        </aside>
      )}
    </div>
    </ThreadFiles>
  );
}

/** A block with an icon shows only it, its title in the tooltip, so the tabs fit on one line. */
function PanelTab({ block }: { block: Block }) {
  return block.useBadge ? (
    <CountedPanelTab block={block} useBadge={block.useBadge} />
  ) : (
    <PanelTabBody block={block} badge={null} />
  );
}

/** Calls `useBadge` in a component of its own, as a hook may not be called conditionally. */
function CountedPanelTab({ block, useBadge }: { block: Block; useBadge: () => ViewBadge | null }) {
  return <PanelTabBody block={block} badge={useBadge()} />;
}

function PanelTabBody({ block, badge }: { block: Block; badge: ViewBadge | null }) {
  const Icon = block.icon;
  const counted = badge !== null && badge.count > 0;
  const count = counted && (
    <Badge
      aria-hidden
      className={cn(
        "pointer-events-none h-4 min-w-4 px-1 text-[10px] tabular-nums",
        Icon && "absolute -top-0.5 -right-1 ring-2 ring-muted",
        badge.tone === "attention" && "bg-(--blue) text-background",
      )}
    >
      {badge.count > 99 ? "99+" : badge.count}
    </Badge>
  );
  if (!Icon) {
    // Without an icon the title is the face; it may wrap the row, but stays readable.
    return (
      <BlockMenu block={block} render={<TabsTrigger value={block.id} className="h-8 flex-none gap-1 px-2 after:bg-primary" />}>
        {block.title}
        {count}
      </BlockMenu>
    );
  }
  return (
    <BlockMenu block={block} render={<span className="contents" />}>
      <Tooltip>
        <TooltipTrigger
          render={
            <TabsTrigger
              value={block.id}
              aria-label={badge ? `${block.title}: ${badge.label}` : block.title}
              className="relative h-8 flex-none px-2 after:bg-primary"
            />
          }
        >
          <Icon />
          {count}
        </TooltipTrigger>
        <TooltipContent side="bottom" className="flex-col items-start gap-0.5">
          <span>{block.title}</span>
          {badge && <span className="opacity-70">{badge.label}</span>}
        </TooltipContent>
      </Tooltip>
    </BlockMenu>
  );
}

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", changed);
      return () => list.removeEventListener("change", changed);
    },
    () => window.matchMedia(query).matches,
  );
}
