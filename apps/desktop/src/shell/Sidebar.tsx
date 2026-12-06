import {
  AppWindowIcon,
  ArchiveIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CornerUpLeftIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef } from "react";

import type { Thread } from "../api/protocol.gen";

import { threadGroups, threadTitle, threadTree, type ThreadGroup } from "../state/selectors";
import { groupSummary, visibleRows } from "../state/groups";
import { useMediaQuery } from "../hooks/use-media-query";
import { NARROW, SIDEBAR, THREAD_MIN } from "../state/layout";
import { threadTone, threadToneLabel } from "../state/status";
import { store, useApp } from "../state/store";
import {
  THREAD_FILTERS,
  type ThreadFilter,
  filterCounts,
  filterGroups,
  groupPlace,
  lastThread,
  listPrefs,
  pinnedFirst,
  searchThreads,
  threadFilterLabel,
  useListPrefs,
} from "../state/threadList";
import { BlockMenu, useSlot } from "../ui/blocks";
import { type AppBlock, type ViewBadge, useUi } from "../ui/registry";
import { isAppBlock, openViewCommand } from "../ui/views";
import { ResizeHandle } from "../ui/kit";
import { StatusDot } from "../ui/kit/StatusMark";
import { plural } from "../util/format";
import { useNow } from "../util/useNow";
import { SidebarBlocks } from "./SidebarBlocks";
import { GroupSection } from "./SidebarGroup";
import { ThreadRow } from "./ThreadRow";
import { type DragState, useThreadDrag } from "./useThreadDrag";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function Sidebar() {
  const newThread = useUi((snapshot) => snapshot.commands.find((command) => command.id === "thread.new"));
  const newProject = useUi((snapshot) => snapshot.commands.find((command) => command.id === "project.new"));
  const findShortcut = useUi((snapshot) => snapshot.commands.find((command) => command.id === "thread.find")?.shortcut);
  const groupActions = useUi((snapshot) => snapshot.groupActions);
  const footItems = useUi((snapshot) => snapshot.sidebarFoot);
  const threads = useApp((state) => state.threads);
  const projects = useApp((state) => state.projects);
  const history = useApp((state) => state.history);
  const seen = useApp((state) => state.seen);
  const selected = useApp((state) => state.selected);
  const collapsed = useApp((state) => state.collapsed);
  const connected = useApp((state) => state.daemon.status === "connected");
  const width = useApp((state) => state.sidebarWidth);
  const narrow = useMediaQuery(NARROW);
  const topSlot = useSlot("views");
  const footSlot = useSlot("views.foot");
  const top = useMemo(() => topSlot.filter(isAppBlock), [topSlot]);
  const bottom = useMemo(() => footSlot.filter(isAppBlock), [footSlot]);
  const viewId = useApp((state) => state.view) ?? (top[0] ?? bottom[0])?.id;
  // A view is current only while no thread covers it.
  const current = selected === null ? viewId : undefined;
  const archivedShown = useApp((state) => state.archivedShown);
  const pins = useListPrefs((prefs) => prefs.pins);
  const filter = useListPrefs((prefs) => prefs.filter);
  const query = useListPrefs((prefs) => prefs.query);
  const now = useNow(30_000);
  const { drag, start, wasDragged } = useThreadDrag();

  // A plugin's own threads are reached through the plugin, not listed.
  const all = useMemo(() => Object.values(threads).filter((thread) => !thread.hidden), [threads]);
  const archivedCount = all.filter((thread) => thread.archived).length;
  const counts = useMemo(() => filterCounts(all), [all]);
  const groups = useMemo(
    () => pinnedFirst(filterGroups(threadGroups(all, threads, projects, archivedShown), filter), pins.groups),
    [all, threads, projects, archivedShown, filter, pins.groups],
  );
  const searching = query !== null && query.trim() !== "";
  const found = useMemo(() => (searching ? searchThreads(all, query, filter) : []), [searching, all, query, filter]);
  // While a filter narrows the list, every group shows what passed.
  const narrowed = filter !== "all";

  const foldedGroups = useApp((state) => state.foldedGroups);
  const allFolded = groups.length > 0 && groups.every((group) => foldedGroups.has(group.key));
  // On a phone the list covers the thread it was opened from; one tap goes back to it.
  const resume = narrow ? threads[lastThread(history, selected) ?? ""] : undefined;

  const renderRow = (row: Parameters<typeof ThreadRow>[0]["row"], group: ThreadGroup) => (
    <ThreadRow
      key={row.thread.id}
      row={row}
      place={groupPlace(group)}
      groupKey={group.key}
      pinned={pins.threads.has(row.thread.id)}
      now={now}
      drag={drag}
      onPointerDown={(event) => start(event, row.thread, group.threads, group.key)}
      wasDragged={wasDragged}
    />
  );

  return (
    <TooltipProvider delay={300}>
      <aside className="sidebar relative">
        <div className="sidebar-head narrow:px-gutter">
          <span className="brand">qcc</span>
          <span className="ml-2 flex gap-0.5">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Back"
              title="Back (Alt+Left)"
              disabled={history.index === 0}
              onClick={() => store().navigate(-1)}
            >
              <ArrowLeftIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Forward"
              title="Forward (Alt+Right)"
              disabled={history.index >= history.places.length - 1}
              onClick={() => store().navigate(1)}
            >
              <ArrowRightIcon />
            </Button>
          </span>
          <span className="flex-1" />
          {narrow && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="mr-1"
              aria-label={query === null ? "Find a thread" : "Close the search"}
              aria-pressed={query !== null}
              onClick={() => (query === null ? listPrefs.openSearch() : listPrefs.setQuery(null))}
            >
              <SearchIcon />
            </Button>
          )}
          {newThread && (
            <Button size="sm" disabled={!connected} onClick={newThread.run} title={newThread.shortcut}>
              <PlusIcon /> {newThread.title}
            </Button>
          )}
        </div>
        {top.length > 0 && (
          <nav className="flex flex-wrap items-center gap-1 border-b border-border px-3 pb-2 narrow:px-gutter" aria-label="Screens">
            {top.map((view) => (
              <ViewButton key={view.id} view={view} current={view.id === current} side="bottom" />
            ))}
          </nav>
        )}
        {(!narrow || query !== null) && <SearchField query={query ?? ""} shortcut={findShortcut} />}
        <FilterChips filter={filter} counts={counts} />
        <nav className="thread-list" aria-label="Threads">
          {resume && !searching && <ResumeRow thread={resume} />}
          {searching ? (
            <SearchResults found={found} query={query} filter={filter} pins={pins.threads} now={now} />
          ) : (
            <>
              <div className="flex items-center gap-0.5 pr-1 pl-3">
                <span className="flex-1 text-meta text-muted-foreground">
                  {projects.length === 0 ? "Threads by folder" : "Projects"}
                </span>
                {groups.length > 1 && !narrowed && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground"
                    aria-label={allFolded ? "Expand all groups" : "Collapse all groups"}
                    title={`${allFolded ? "Expand" : "Collapse"} all (Alt+click a group's heading)`}
                    onClick={() => store().foldGroups(groups.map((group) => group.key), !allFolded)}
                  >
                    {allFolded ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
                  </Button>
                )}
                {newProject && (
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={!connected}
                    onClick={newProject.run}
                    title="Group repositories and folders under one name"
                  >
                    <PlusIcon /> Project
                  </Button>
                )}
              </div>
              {groups.length === 0 && (
                <p className="hint">{narrowed ? emptyFilter[filter] : "No threads yet."}</p>
              )}
              {groups.map((group) => {
                const folded = !narrowed && foldedGroups.has(group.key);
                const rows = threadTree(group.threads, collapsed, selected, pins.threads);
                // Folded, the selected thread stays in sight under the heading.
                const peek = visibleRows(rows, folded, selected);
                return (
                  <GroupSection
                    key={group.key}
                    group={group}
                    folded={folded}
                    summary={folded ? groupSummary(group.threads, seen) : null}
                    actions={groupActions}
                    connected={connected}
                    dropOnTop={
                      drag?.over?.target === null &&
                      !!drag.drop &&
                      "parent" in drag.drop &&
                      group.threads.some((thread) => thread.id === drag.id)
                    }
                    onFold={(fold, all) => store().foldGroups(all ? groups.map((each) => each.key) : [group.key], fold)}
                    peek={folded && peek.map((row) => renderRow(row, group))}
                  >
                    {group.kind === "project" && group.threads.length === 0 && <p className="hint">No threads yet.</p>}
                    {rows.filter((row) => !folded || row.thread.id !== selected).map((row) => renderRow(row, group))}
                  </GroupSection>
                );
              })}
            </>
          )}
        </nav>
        <SidebarBlocks />
        {footItems.map((item) => (
          <item.render key={item.id} />
        ))}
        {(bottom.length > 0 || archivedCount > 0) && (
          <div className="flex items-center gap-1 border-t border-border px-3 py-1.5 narrow:px-gutter">
            <nav className="flex flex-1 flex-wrap items-center gap-1 narrow:justify-around" aria-label="Setup">
              {bottom.map((view) => (
                <ViewButton key={view.id} view={view} current={view.id === current} side="top" labelled={narrow} />
              ))}
            </nav>
            {archivedCount > 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toggle
                      size="sm"
                      className="gap-1 px-2 text-muted-foreground tabular-nums aria-pressed:bg-card aria-pressed:text-foreground"
                      aria-label={`Show archived threads (${archivedCount})`}
                      pressed={archivedShown.all}
                      onPressedChange={store().showAllArchived}
                    />
                  }
                >
                  <ArchiveIcon />
                  {archivedCount}
                </TooltipTrigger>
                <TooltipContent side="top">{archivedShown.all ? "Hide" : "Show"} archived threads</TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
        {drag && <DragGhost drag={drag} />}
        {!narrow && (
          <ResizeHandle
            edge="right"
            width={width}
            bounds={SIDEBAR}
            room={() => window.innerWidth - THREAD_MIN}
            resize={store().setSidebarWidth}
            label="Thread list width"
          />
        )}
      </aside>
    </TooltipProvider>
  );
}

const emptyFilter: Record<ThreadFilter, string> = {
  all: "No threads yet.",
  running: "No agent is running.",
  attention: "Nothing needs your attention.",
};

/** Searches every thread, the archived ones too, by title, folder and worktree. */
function SearchField({ query, shortcut }: { query: string; shortcut: string | undefined }) {
  const input = useRef<HTMLInputElement>(null);
  const focus = useListPrefs((prefs) => prefs.focusSearch);
  useEffect(() => {
    if (focus > 0) input.current?.focus();
  }, [focus]);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    listPrefs.setQuery(query ? "" : null);
    if (!query) input.current?.blur();
  };
  return (
    <div className="px-3 pb-1.5 narrow:px-gutter" role="search">
      <InputGroup className="h-7 narrow:h-9">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          placeholder="Find a thread"
          aria-label="Find a thread by title, folder or branch, archived ones too"
          title={shortcut ? `Find a thread (${shortcut})` : undefined}
          value={query}
          onChange={(event) => listPrefs.setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {query && (
          <InputGroupAddon align="inline-end">
            <InputGroupButton size="icon-xs" aria-label="Clear the search" onClick={() => listPrefs.setQuery("")}>
              <XIcon />
            </InputGroupButton>
          </InputGroupAddon>
        )}
      </InputGroup>
    </div>
  );
}

function FilterChips({ filter, counts }: { filter: ThreadFilter; counts: Record<ThreadFilter, number> }) {
  return (
    <ToggleGroup
      size="sm"
      spacing={1}
      className="flex-none gap-0.5 overflow-x-auto px-3 pb-1.5 [scrollbar-width:none] narrow:px-gutter"
      aria-label="Show threads"
      value={[filter]}
      // A chip pressed again stays on: one of them is always chosen.
      onValueChange={(values: unknown[]) => {
        const [chosen] = values as ThreadFilter[];
        if (chosen) listPrefs.setFilter(chosen);
      }}
    >
      {THREAD_FILTERS.map((each) => (
        <ToggleGroupItem
          key={each}
          value={each}
          className={cn(
            "h-6 min-w-0 gap-1 rounded-full border border-transparent px-2 text-meta font-normal text-muted-foreground tabular-nums narrow:h-8",
            "data-pressed:border-border data-pressed:bg-card data-pressed:text-foreground",
          )}
        >
          {threadFilterLabel[each]}
          {each !== "all" && counts[each] > 0 && <span className="text-faint">{counts[each]}</span>}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Flat, most relevant first; each row names its project, since no heading does. */
function SearchResults({
  found,
  query,
  filter,
  pins,
  now,
}: {
  found: readonly Thread[];
  query: string;
  filter: ThreadFilter;
  pins: ReadonlySet<string>;
  now: number;
}) {
  return (
    <section aria-label="Found threads">
      <p className="px-3 pb-1 text-meta text-muted-foreground" role="status">
        {found.length === 0
          ? `No thread matches “${query.trim()}”${filter === "all" ? "" : ` among ${threadFilterLabel[filter].toLowerCase()}`}.`
          : plural(found.length, "thread")}
      </p>
      {found.map((thread) => (
        <ThreadRow
          key={thread.id}
          row={{ thread, depth: 0, children: 0, collapsed: false, hidden: 0, hiddenAttention: null }}
          place={null}
          groupKey={null}
          pinned={pins.has(thread.id)}
          now={now}
          drag={null}
          wasDragged={() => false}
        />
      ))}
    </section>
  );
}

function ResumeRow({ thread }: { thread: Thread }) {
  return (
    <button
      type="button"
      className="mb-2 flex min-h-touch w-full items-center gap-item rounded-card border border-border bg-card px-3 text-left"
      onClick={() => store().select(thread.id)}
    >
      <CornerUpLeftIcon aria-hidden className="size-4 flex-none text-primary" />
      <span className="flex min-w-0 flex-1 flex-col py-1.5">
        <span className="text-meta text-muted-foreground">Back to</span>
        <span className="truncate text-sm">{threadTitle(thread)}</span>
      </span>
      <StatusDot tone={threadTone(thread)} title={threadToneLabel(thread)} />
    </button>
  );
}

/** A view that counts something reads its count here, so only its own button redraws when it changes. */
function ViewButton({ view, current, side, labelled = false }: { view: AppBlock; current: boolean; side: "top" | "bottom"; labelled?: boolean }) {
  return view.useBadge ? (
    <CountedViewButton view={view} useBadge={view.useBadge} current={current} side={side} labelled={labelled} />
  ) : (
    <ViewButtonBody view={view} badge={null} current={current} side={side} labelled={labelled} />
  );
}

function CountedViewButton({
  useBadge,
  ...props
}: { view: AppBlock; useBadge: () => ViewBadge | null; current: boolean; side: "top" | "bottom"; labelled: boolean }) {
  return <ViewButtonBody {...props} badge={useBadge()} />;
}

function ViewButtonBody({
  view,
  badge,
  current,
  side,
  labelled,
}: {
  view: AppBlock;
  badge: ViewBadge | null;
  current: boolean;
  side: "top" | "bottom";
  /** On a phone's bar the name stands under the icon: there is no hover to tell it. */
  labelled: boolean;
}) {
  const shortcut = useUi((snapshot) => snapshot.commands.find((command) => command.id === openViewCommand(view.id))?.shortcut);
  const Icon = view.icon ?? AppWindowIcon;
  return (
    <BlockMenu block={view} render={<span className="contents" />}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label={badge ? `${view.title}: ${badge.label}` : view.title}
              aria-current={current ? "page" : undefined}
              className={cn(
                "relative text-muted-foreground hover:bg-card hover:text-foreground",
                current && "border-border bg-card text-foreground shadow-xs",
                labelled && "h-auto w-auto min-w-14 flex-col gap-0.5 px-1.5 py-1 text-[11px] leading-tight font-normal",
              )}
              onClick={() => store().openView(view.id)}
            />
          }
        >
          <Icon />
          {labelled && <span className="max-w-20 truncate">{view.title}</span>}
          {badge && badge.count > 0 && (
            <Badge
              aria-hidden
              className={cn(
                "pointer-events-none absolute -top-1 -right-1 h-4 min-w-4 px-1 text-[10px] tabular-nums ring-2 ring-secondary",
                badge.tone === "attention" && "bg-(--blue) text-background",
              )}
            >
              {badge.count > 99 ? "99+" : badge.count}
            </Badge>
          )}
        </TooltipTrigger>
        <TooltipContent side={side} className="flex-col items-start gap-0.5">
          <span className="flex items-center gap-2">
            {view.title}
            {shortcut && <Kbd>{shortcut}</Kbd>}
          </span>
          {badge && <span className="opacity-70">{badge.label}</span>}
        </TooltipContent>
      </Tooltip>
    </BlockMenu>
  );
}

function DragGhost({ drag }: { drag: DragState }) {
  const { drop } = drag;
  const what = !drop
    ? "Drop on a thread to put it under that one, between threads to move it next to them"
    : "refused" in drop
      ? drop.refused
      : drop.parent === null
        ? "Make it a thread of its own"
        : "Put it under this thread";
  return (
    <div
      className="pointer-events-none fixed z-50 max-w-72 rounded-md border border-border bg-popover px-2 py-1 text-xs shadow-md"
      style={{ left: drag.x + 14, top: drag.y + 10 }}
    >
      <div className="truncate font-medium text-foreground">{drag.title}</div>
      <div className={drop && "refused" in drop ? "text-destructive" : "text-muted-foreground"}>{what}</div>
    </div>
  );
}
