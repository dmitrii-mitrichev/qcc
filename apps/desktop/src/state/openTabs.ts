// The tabs of each thread's view. Two kinds stand there: the thread's blocks (the
// `thread.tabs` slot: Timeline, Changes, …), always there, and tabs the user opened
// (a file, the diff of one file), which come and go. What is kept per thread is
// which tabs were opened and which tab of either kind is shown, so a thread comes
// back the way it was left, after a restart too.

/** What can be stored in a tab's parameters: they are saved as JSON. */
export type TabValue = string | number | boolean | null | readonly TabValue[] | { readonly [key: string]: TabValue };
/** A member left undefined is not saved, as JSON leaves it out. */
export type TabParams = { readonly [key: string]: TabValue | undefined };

/** A tab the user opened: an instance of a kind of tab, such as one file. */
export type OpenTab = {
  /** Unique among the thread's tabs: the kind and the key together. */
  id: string;
  kind: string;
  /** Tells instances of a kind apart: opening one with the same key shows that one. */
  key: string;
  params: TabParams;
  /** Counts the times it was asked for, so a view can react to being opened again. */
  opened: number;
};

export type ThreadTabs = {
  /** In the order they stand, left to right. */
  open: readonly OpenTab[];
  /** The tab shown: a block's id or an open tab's. Null: the first block. */
  active: string | null;
  /** The block shown last, to go back to when the last open tab is closed. */
  block: string | null;
};

export type TabsByThread = Readonly<Record<string, ThreadTabs>>;

export const NO_TABS: ThreadTabs = { open: [], active: null, block: null };

/** Open tabs' ids start with this, which no block id does. */
const PREFIX = "tab:";

export function openTabId(kind: string, key: string): string {
  return `${PREFIX}${kind}:${key}`;
}

export function isOpenTabId(id: string | null): boolean {
  return id?.startsWith(PREFIX) ?? false;
}

export function tabsOf(state: TabsByThread, threadId: string): ThreadTabs {
  return state[threadId] ?? NO_TABS;
}

function put(state: TabsByThread, threadId: string, tabs: ThreadTabs): TabsByThread {
  if (tabs.open.length === 0 && tabs.active === null && tabs.block === null) {
    if (!(threadId in state)) return state;
    const next = { ...state };
    delete next[threadId];
    return next;
  }
  return { ...state, [threadId]: tabs };
}

/** Show a tab: a block's or an open one's. */
export function activate(state: TabsByThread, threadId: string, id: string | null): TabsByThread {
  const tabs = tabsOf(state, threadId);
  if (tabs.active === id) return state;
  const block = id !== null && !isOpenTabId(id) ? id : tabs.block;
  return put(state, threadId, { ...tabs, active: id, block });
}

/**
 * Open a tab and show it. One of the same kind and key is shown instead of a second,
 * with the new parameters (a file asked for at another line). A new one goes right
 * after the open tab shown, or at the end.
 */
export function open(
  state: TabsByThread,
  threadId: string,
  tab: { kind: string; key: string; params: TabParams },
): TabsByThread {
  const tabs = tabsOf(state, threadId);
  const id = openTabId(tab.kind, tab.key);
  const known = tabs.open.findIndex((candidate) => candidate.id === id);
  let list: OpenTab[];
  if (known >= 0) {
    list = [...tabs.open];
    const previous = list[known] as OpenTab;
    list[known] = { ...previous, params: tab.params, opened: previous.opened + 1 };
  } else {
    const fresh: OpenTab = { id, kind: tab.kind, key: tab.key, params: tab.params, opened: 1 };
    const current = tabs.open.findIndex((candidate) => candidate.id === tabs.active);
    const at = current >= 0 ? current + 1 : tabs.open.length;
    list = [...tabs.open.slice(0, at), fresh, ...tabs.open.slice(at)];
  }
  return put(state, threadId, { ...tabs, open: list, active: id });
}

/**
 * Close open tabs. If the one shown goes, its neighbour on the right is shown, else
 * the one on the left, else the block shown last.
 */
export function close(state: TabsByThread, threadId: string, ids: readonly string[]): TabsByThread {
  const tabs = tabsOf(state, threadId);
  const closing = new Set(ids);
  if (!tabs.open.some((tab) => closing.has(tab.id))) return state;
  const open = tabs.open.filter((tab) => !closing.has(tab.id));
  let active = tabs.active;
  if (active !== null && closing.has(active)) {
    const at = tabs.open.findIndex((tab) => tab.id === active);
    const right = tabs.open.slice(at + 1).find((tab) => !closing.has(tab.id));
    const left = tabs.open
      .slice(0, at)
      .reverse()
      .find((tab) => !closing.has(tab.id));
    active = (right ?? left)?.id ?? tabs.block;
  }
  return put(state, threadId, { ...tabs, open, active });
}

/** Close every open tab but `keep`, and show it. */
export function closeOthers(state: TabsByThread, threadId: string, keep: string): TabsByThread {
  const tabs = tabsOf(state, threadId);
  const others = tabs.open.filter((tab) => tab.id !== keep).map((tab) => tab.id);
  return activate(close(state, threadId, others), threadId, keep);
}

export function closeAll(state: TabsByThread, threadId: string): TabsByThread {
  return close(
    state,
    threadId,
    tabsOf(state, threadId).open.map((tab) => tab.id),
  );
}

/** Keep only the threads `keep` says yes to: the archived and the gone are let go. */
export function prune(state: TabsByThread, keep: (threadId: string) => boolean): TabsByThread {
  const ids = Object.keys(state).filter((threadId) => !keep(threadId));
  if (ids.length === 0) return state;
  const next = { ...state };
  for (const threadId of ids) delete next[threadId];
  return next;
}

/**
 * Leave out tabs of kinds nobody draws (a module that is gone); a thread shown on
 * one goes back to its block.
 */
export function withKnownKinds(state: TabsByThread, known: (kind: string) => boolean): TabsByThread {
  let next = state;
  for (const [threadId, tabs] of Object.entries(state)) {
    const unknown = tabs.open.filter((tab) => !known(tab.kind)).map((tab) => tab.id);
    if (unknown.length === 0) continue;
    const kept = tabs.open.filter((tab) => known(tab.kind));
    const active = tabs.active !== null && unknown.includes(tabs.active) ? tabs.block : tabs.active;
    next = put(next, threadId, { ...tabs, open: kept, active });
  }
  return next;
}

function isTabValue(value: unknown, depth = 0): value is TabValue {
  if (depth > 8) return false;
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
    return typeof value !== "number" || Number.isFinite(value);
  }
  if (Array.isArray(value)) return value.every((member) => isTabValue(member, depth + 1));
  if (typeof value === "object") {
    return Object.values(value).every((member) => member === undefined || isTabValue(member, depth + 1));
  }
  return false;
}

function parseTab(value: unknown): OpenTab | null {
  if (!value || typeof value !== "object") return null;
  const { kind, key, params } = value as Record<string, unknown>;
  if (typeof kind !== "string" || typeof key !== "string") return null;
  if (!params || typeof params !== "object" || Array.isArray(params) || !isTabValue(params)) return null;
  return { id: openTabId(kind, key), kind, key, params: params as TabParams, opened: 1 };
}

/** The tabs read back from storage: anything malformed is left out rather than trusted. */
export function parseTabs(value: unknown): TabsByThread {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const state: Record<string, ThreadTabs> = {};
  for (const [threadId, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { open, active, block } = entry as Record<string, unknown>;
    const seen = new Set<string>();
    const tabs: OpenTab[] = [];
    for (const raw of Array.isArray(open) ? open : []) {
      const tab = parseTab(raw);
      if (tab && !seen.has(tab.id)) {
        seen.add(tab.id);
        tabs.push(tab);
      }
    }
    const blockId = typeof block === "string" && !isOpenTabId(block) ? block : null;
    let activeId = typeof active === "string" ? active : null;
    if (isOpenTabId(activeId) && !seen.has(activeId as string)) activeId = blockId;
    const parsed = { open: tabs, active: activeId, block: blockId };
    if (tabs.length > 0 || activeId !== null || blockId !== null) state[threadId] = parsed;
  }
  return state;
}

/** What is saved: the tabs without what only matters while the window is open. */
export function serializeTabs(state: TabsByThread): unknown {
  return Object.fromEntries(
    Object.entries(state).map(([threadId, tabs]) => [
      threadId,
      {
        open: tabs.open.map(({ kind, key, params }) => ({ kind, key, params })),
        active: tabs.active,
        block: tabs.block,
      },
    ]),
  );
}
