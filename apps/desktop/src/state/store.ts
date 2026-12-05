// The daemon owns the truth; this store mirrors the part the window shows and turns
// user actions into requests.

import { useSyncExternalStore } from "react";

import { type Api, ApiError, type DaemonState, type Notification, codes } from "../api/api";
import type {
  AgentSkill,
  ArchiveProgress,
  AutomationEntry,
  AutomationId,
  AutomationRun,
  AutomationSpec,
  CommandRunParams,
  CommandRunResult,
  CommentAddParams,
  CommentId,
  DeliverMode,
  InteractionId,
  InteractionResolution,
  LineComment,
  MessageContext,
  ModelInfo,
  NewAttachment,
  PermissionMode,
  PluginInfo,
  Project,
  ProjectIcon,
  ProjectId,
  ProviderId,
  ProviderLimits,
  ProviderLimitsError,
  SendMode,
  Settings,
  SecretInfo,
  SecretListResult,
  SecretScope,
  SettingsResult,
  SkillStatus,
  Thread,
  ThreadEvent,
  ThreadForkParams,
  ThreadId,
  ThreadSpawnParams,
  ThreadUnqueueResult,
} from "../api/protocol.gen";
import { type Stayed, stayedAfter } from "./archive";
import { withAutomation } from "./automations";
import { type Layout, currentBlockId, parseLayout } from "./blocks";
import { type History, type Place, type TabPlace, amend, settle, startHistory, step, visit } from "./history";
import { limitProviders, mergeLimits, wantsRefresh } from "./limits";
import { SIDEBAR, SIDE_PANEL_WIDTH, clampWidth } from "./layout";
import { type Seen, markSeen, markUnseen, seenEverything } from "./reads";
import { groupKeys, pruneFolded, withFolded } from "./groups";
import { AgentCatalogs } from "./agentCatalog";
import { type ArchivedShown, findProvider, toggleGroupArchived, projectGroupKey, visiblePlugins, withPlugin } from "./selectors";
import { errorMessage } from "../util/format";
import { readJson, readText, saveJson, saveText } from "../util/storage";
import { type Timeline, applyEvents, emptyTimeline } from "./timeline";
import { noteUiChange, type UiChanges } from "./uiChanges";
import * as tabs from "./openTabs";

const SHOW_EXAMPLES = "qcc.show-example-plugins";
const SEEN = "qcc.seen";
const COLLAPSED = "qcc.collapsed-families";
const FOLDED_GROUPS = "qcc.collapsed-groups";
const ARCHIVED_GROUPS = "qcc.archived-groups";
const SIDE_PANEL = "qcc.side-panel";
const SIDEBAR_WIDTH = "qcc.sidebar-width";
const BLOCK_LAYOUT = "qcc.block-layout";
const THREAD_TABS = "qcc.thread-tabs";

export type SidePanel = { open: boolean; tab: string | null; width: number };

/** Narrower than this, the side panel covers the thread on demand instead of squeezing it. */
export const SIDE_PANEL_BESIDE = "(min-width: 1100px)";

function panelFitsBeside(): boolean {
  return globalThis.matchMedia?.(SIDE_PANEL_BESIDE).matches ?? true;
}

function readSidePanel(): SidePanel {
  const saved = readJson(SIDE_PANEL);
  if (saved && typeof saved === "object") {
    const { open, tab, width } = saved as Record<string, unknown>;
    // A tab that was retired opens the one that took its place.
    return { open: open !== false, tab: typeof tab === "string" ? currentBlockId(tab) : null, width: clampWidth(width, SIDE_PANEL_WIDTH) };
  }
  return { open: true, tab: null, width: SIDE_PANEL_WIDTH.initial };
}

/** Null on the app's first run. */
function readSeen(): Seen | null {
  return readJson(SEEN) as Seen | null;
}

function windowInView(): boolean {
  return typeof document === "undefined" || (document.visibilityState === "visible" && document.hasFocus());
}

function readStringSet(key: string): ReadonlySet<string> {
  const ids = readJson(key);
  return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
}

/** Asked once per provider and connection. */
export type ProviderList<T> = { loading: boolean; items: readonly T[]; error: string | null };
export type ModelList = ProviderList<ModelInfo>;
export type AgentSkillList = ProviderList<AgentSkill>;

export type AppState = {
  daemon: DaemonState;
  threads: Readonly<Record<ThreadId, Thread>>;
  /** Example plugins only when `showExamples` is on. */
  plugins: readonly PluginInfo[];
  allPlugins: readonly PluginInfo[];
  showExamples: boolean;
  selected: ThreadId | null;
  /** The app view shown while no thread is selected; null means the first one. */
  view: string | null;
  timelines: Readonly<Record<ThreadId, Timeline>>;
  loading: boolean;
  error: string | null;
  notice: string | null;
  models: Readonly<Record<ProviderId, ModelList>>;
  /** Oldest first. */
  projects: readonly Project[];
  /** Oldest first. */
  automations: readonly AutomationEntry[];
  /** Names and scopes, never values, and where the daemon keeps the values. */
  secrets: SecretListResult | null;
  settings: SettingsResult | null;
  seen: Seen;
  history: History;
  /** Threads whose children the sidebar folds under them. */
  collapsed: ReadonlySet<ThreadId>;
  /** `ThreadGroup.key`s of folded sidebar groups. */
  foldedGroups: ReadonlySet<string>;
  /** Whether the sidebar lists archived threads: in every group (for this window only), or in
   *  the groups picked by `ThreadGroup.key` (remembered). */
  archivedShown: ArchivedShown;
  sidePanel: SidePanel;
  threadTabs: tabs.TabsByThread;
  sidebarWidth: number;
  blockLayout: Layout;
  /** The side panel covers the thread in a narrow window. Not remembered. */
  sideOverlay: boolean;
  /** Skills plugins offer; whether one is off lives in the settings. */
  skills: readonly SkillStatus[];
  agentSkills: Readonly<Record<ProviderId, AgentSkillList>>;
  /** Resolved ones too, oldest first. Loaded on demand (`loadComments`), then kept
   * current by the daemon. */
  comments: Readonly<Record<ThreadId, readonly LineComment[]>>;
  uiChanges: UiChanges;
  limits: Readonly<Record<ProviderId, ProviderLimits>>;
  limitsRefreshing: boolean;
  limitErrors: readonly ProviderLimitsError[];
  /** Archives started from this window, by the thread asked for, with the daemon's
   * latest progress; empty until it first reports. */
  archives: Readonly<Record<ThreadId, readonly ArchiveProgress[]>>;
};

type Live = { id: number; threadId: ThreadId; ready: boolean; buffer: ThreadEvent[] };

type Followed = { holders: number; live: Live | null };

const defaultSchedule = (run: () => void) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else queueMicrotask(run);
};

export class AppStore {
  private state: AppState = {
    daemon: { status: "connecting" },
    threads: {},
    plugins: [],
    allPlugins: [],
    showExamples: readText(SHOW_EXAMPLES) === "1",
    selected: null,
    view: null,
    timelines: {},
    loading: false,
    error: null,
    notice: null,
    models: {},
    projects: [],
    automations: [],
    secrets: null,
    settings: null,
    seen: readSeen() ?? {},
    history: startHistory,
    collapsed: readStringSet(COLLAPSED),
    foldedGroups: readStringSet(FOLDED_GROUPS),
    archivedShown: { all: false, groups: readStringSet(ARCHIVED_GROUPS) },
    sidePanel: readSidePanel(),
    threadTabs: tabs.parseTabs(readJson(THREAD_TABS)),
    sidebarWidth: clampWidth(readJson(SIDEBAR_WIDTH), SIDEBAR),
    blockLayout: parseLayout(readJson(BLOCK_LAYOUT)),
    sideOverlay: false,
    skills: [],
    agentSkills: {},
    comments: {},
    uiChanges: {},
    limits: {},
    limitsRefreshing: false,
    limitErrors: [],
    archives: {},
  };
  /** No record existed at start: the first listing counts as seen. */
  private firstRun = readSeen() === null;
  private listeners = new Set<() => void>();
  private notifying = false;
  private nextSubscription = 1;
  private watch: number | null = null;
  private followed = new Map<ThreadId, Followed>();
  private archiveRuns = new Map<number, ThreadId>();
  /** By path: attachments never change. */
  private attachmentUrls = new Map<string, Promise<string | null>>();

  constructor(
    readonly api: Api,
    /** Coalesces redraws: streamed text arrives far faster than frames. */
    private readonly schedule: (run: () => void) => void = defaultSchedule,
  ) {}

  getState = (): AppState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    if (this.notifying) return;
    this.notifying = true;
    this.schedule(() => {
      this.notifying = false;
      for (const listener of this.listeners) listener();
    });
  }

  start(): () => void {
    // Coming back to the window shows the thread that was left open.
    const onFocus = () => this.seeSelected();
    globalThis.addEventListener?.("focus", onFocus);
    const stops = [
      () => globalThis.removeEventListener?.("focus", onFocus),
      this.api.onDaemonState((state) => this.daemonChanged(state)),
      this.api.onNotification((notification) => this.notified(notification)),
    ];
    void this.api.daemonState().then((state) => this.daemonChanged(state));
    return () => stops.forEach((stop) => stop());
  }

  private daemonChanged(daemon: DaemonState) {
    const was = this.state.daemon.status;
    this.set({ daemon });
    if (daemon.status === "connected" && was !== "connected") void this.connected();
    if (daemon.status !== "connected") {
      // Subscriptions die with the connection, and a daemon that comes back may have
      // other plugins.
      this.watch = null;
      for (const entry of this.followed.values()) entry.live = null;
      this.set({ models: {}, agentSkills: {} });
      this.agentCatalogs.clear();
    }
  }

  private async connected() {
    const watch = this.nextSubscription++;
    this.watch = watch;
    try {
      const [list, plugins, projects, settings, skills, automations, limits, secrets] = await Promise.all([
        this.api.call("thread.watch", { subscription: watch }),
        this.api.call("plugin.list", {}),
        this.api.call("project.list", {}),
        this.api.call("settings.get", {}),
        this.api.call("skill.list", {}),
        this.api.call("automation.list", {}),
        this.api.call("provider.limits", {}),
        this.api.call("secret.list", {}),
      ]);
      if (this.watch !== watch) return;
      this.mergeThreads(list.threads);
      // The listing is complete: tabs of threads missing from it or archived go.
      const listed = new Map(list.threads.map((thread) => [thread.id, thread]));
      this.setThreadTabs(tabs.prune(this.state.threadTabs, (id) => {
        const thread = listed.get(id);
        return thread !== undefined && !thread.archived;
      }));
      this.set({
        projects: projects.projects,
        settings,
        skills: skills.skills,
        automations: automations.automations,
        secrets,
        limits: mergeLimits(this.state.limits, limits.limits),
      });
      this.setPlugins(plugins.plugins);
      // The daemon's remembered limits may be stale: refresh without holding up the rest.
      if (wantsRefresh(limitProviders(this.state.allPlugins), this.state.limits, Date.now())) {
        void this.refreshLimits();
      }
      await Promise.all([...this.followed.keys()].map((threadId) => this.followLive(threadId)));
    } catch (error) {
      this.fail(error);
    }
  }

  private notified(notification: Notification) {
    if (notification.method === "thread.updated") {
      if (notification.params.subscription === this.watch) this.mergeThreads([notification.params.thread]);
    } else if (notification.method === "plugins.updated") {
      if (notification.params.subscription === this.watch) this.pluginsChanged(notification.params.plugins);
    } else if (notification.method === "projects.updated") {
      if (notification.params.subscription === this.watch) this.set({ projects: notification.params.projects });
    } else if (notification.method === "secrets.updated") {
      const { subscription, backend, secrets } = notification.params;
      if (subscription === this.watch) this.set({ secrets: { backend, secrets } });
    } else if (notification.method === "automations.updated") {
      if (notification.params.subscription === this.watch) this.set({ automations: notification.params.automations });
    } else if (notification.method === "limits.updated") {
      const { subscription, limits } = notification.params;
      if (subscription === this.watch) this.set({ limits: mergeLimits(this.state.limits, [limits]) });
    } else if (notification.method === "ui.changed") {
      if (notification.params.subscription === this.watch) {
        this.set({ uiChanges: noteUiChange(this.state.uiChanges, notification.params) });
      }
    } else if (notification.method === "comments.updated") {
      const { subscription, thread_id, comments } = notification.params;
      if (subscription === this.watch) this.setComments(thread_id, comments);
    } else if (notification.method === "thread.archive_progress") {
      const root = this.archiveRuns.get(notification.params.progress);
      if (root) this.set({ archives: { ...this.state.archives, [root]: notification.params.threads } });
    } else if (notification.method === "thread.event") {
      const { subscription } = notification.params;
      const live = [...this.followed.values()].find((entry) => entry.live?.id === subscription)?.live;
      if (!live) return;
      // Until the backlog is in, live events wait: the fold needs them in order.
      if (live.ready) this.fold(live.threadId, [notification.params.event]);
      else live.buffer.push(notification.params.event);
    }
  }

  /** A projection never goes back in time: updates may overtake the listing. */
  private mergeThreads(threads: readonly Thread[]) {
    const next = { ...this.state.threads };
    for (const thread of threads) {
      const known = next[thread.id];
      if (!known || known.last_seq <= thread.last_seq) next[thread.id] = thread;
    }
    this.set({ threads: next });
    const archived = threads.filter((thread) => thread.archived && thread.id in this.state.threadTabs);
    if (archived.length > 0) {
      const gone = new Set(archived.map((thread) => thread.id));
      this.setThreadTabs(tabs.prune(this.state.threadTabs, (id) => !gone.has(id)));
    }
    if (this.firstRun) {
      this.firstRun = false;
      this.setSeen(seenEverything(Object.values(next)));
    }
    this.seeSelected();
  }

  seeSelected = () => {
    const thread = this.state.selected ? this.state.threads[this.state.selected] : undefined;
    if (thread && windowInView()) this.setSeen(markSeen(this.state.seen, thread));
  };

  private setSeen(seen: Seen) {
    if (seen === this.state.seen) return;
    this.set({ seen });
    saveJson(SEEN, seen);
  }

  markUnread = (threadId: ThreadId) => {
    const thread = this.state.threads[threadId];
    if (thread) this.setSeen(markUnseen(this.state.seen, thread));
  };

  markRead = (threadId: ThreadId) => {
    const thread = this.state.threads[threadId];
    if (thread) this.setSeen(markSeen(this.state.seen, thread));
  };

  private fold(threadId: ThreadId, events: readonly ThreadEvent[]) {
    if (events.length === 0) return;
    const timeline = applyEvents(this.state.timelines[threadId] ?? emptyTimeline, events);
    this.set({ timelines: { ...this.state.timelines, [threadId]: timeline } });
  }

  /** Holds are counted; a held thread is followed again after the daemon comes back. */
  hold = (threadId: ThreadId): (() => void) => {
    const entry = this.followed.get(threadId);
    if (entry) entry.holders += 1;
    else {
      this.followed.set(threadId, { holders: 1, live: null });
      if (this.state.daemon.status === "connected") void this.followLive(threadId);
    }
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.release(threadId);
    };
  };

  private release(threadId: ThreadId) {
    const entry = this.followed.get(threadId);
    if (!entry) return;
    entry.holders -= 1;
    if (entry.holders > 0) return;
    this.followed.delete(threadId);
    const live = entry.live;
    if (live) void this.api.call("thread.unsubscribe", { subscription: live.id }).catch(() => {});
  }

  private selectedHold: (() => void) | null = null;
  private positions = new Map<string, () => tabs.TabParams | null>();

  private async followLive(threadId: ThreadId) {
    const entry = this.followed.get(threadId);
    if (!entry) return;
    const live: Live = { id: this.nextSubscription++, threadId, ready: false, buffer: [] };
    entry.live = live;
    const current = () => this.followed.get(threadId)?.live === live;
    const shown = () => this.state.selected === threadId;
    if (shown()) this.set({ loading: !this.state.timelines[threadId] });
    try {
      const after = this.state.timelines[threadId]?.lastSeq ?? 0;
      const { events } = await this.api.call("thread.events", {
        thread_id: threadId,
        after,
        subscription: live.id,
      });
      this.fold(threadId, events);
      if (!current()) {
        // Let go while the backlog was on its way: the daemon is still sending.
        void this.api.call("thread.unsubscribe", { subscription: live.id }).catch(() => {});
        return;
      }
      this.fold(threadId, live.buffer);
      live.buffer = [];
      live.ready = true;
      if (!this.state.timelines[threadId]) {
        this.set({ timelines: { ...this.state.timelines, [threadId]: emptyTimeline } });
      }
    } catch (error) {
      if (current()) entry.live = null;
      this.fail(error);
    } finally {
      if (shown()) this.set({ loading: false });
    }
  }

  private fail(error: unknown) {
    // A lost connection is already on screen as the daemon's state.
    if (error instanceof ApiError && error.code === codes.notConnected) return;
    this.set({ error: errorMessage(error) });
  }

  private async attempt<T>(action: () => Promise<T>): Promise<T | null> {
    try {
      return await action();
    } catch (error) {
      this.fail(error);
      return null;
    }
  }

  showError = (message: string) => this.set({ error: message });

  dismissError = () => this.set({ error: null });

  notify = (notice: string) => this.set({ notice });

  dismissNotice = () => this.set({ notice: null });

  /** A refusal comes back to the asking dialog instead of the global error. */
  async runCommand(params: CommandRunParams): Promise<CommandRunResult | { error: string }> {
    try {
      return await this.api.call("command.run", params);
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }

  loadModels = (provider: ProviderId, refresh = false) =>
    this.loadList(
      () => this.state.models[provider],
      (list) => this.set({ models: { ...this.state.models, [provider]: list } }),
      refresh,
      async () => (await this.api.call("provider.models", { provider, refresh })).models,
    );

  loadAgentSkills = (provider: ProviderId, refresh = false) =>
    this.loadList(
      () => this.state.agentSkills[provider],
      (list) => this.set({ agentSkills: { ...this.state.agentSkills, [provider]: list } }),
      refresh,
      async () => (await this.api.call("provider.skills", { provider, refresh })).skills,
    );

  /** Per-thread skills and slash commands, revalidated in the background; see `agentCatalog.ts`. */
  readonly agentCatalogs = new AgentCatalogs(async (provider, thread, refresh) => {
    const capabilities = findProvider(this.state.allPlugins, provider)?.capabilities;
    const [skills, commands] = await Promise.all([
      capabilities?.list_skills
        ? this.api.call("provider.skills", { provider, refresh, thread }).then((r) => r.skills, () => [])
        : [],
      capabilities?.list_commands
        ? this.api.call("provider.commands", { provider, refresh, thread }).then((r) => r.commands, () => [])
        : [],
    ]);
    return { skills, commands };
  });

  findPaths = (thread: ThreadId, query: string, limit = 50) =>
    this.api.call("thread.paths", { thread_id: thread, query, limit });

  /** Each agent runs briefly without a prompt; answers also arrive as `limits.updated`. */
  refreshLimits = async () => {
    if (this.state.limitsRefreshing) return;
    this.set({ limitsRefreshing: true });
    try {
      const result = await this.api.call("provider.limits", { refresh: true });
      this.set({ limits: mergeLimits(this.state.limits, result.limits), limitErrors: result.errors ?? [] });
    } catch (error) {
      this.fail(error);
    } finally {
      this.set({ limitsRefreshing: false });
    }
  };

  private async loadList<T>(
    known: () => ProviderList<T> | undefined,
    put: (list: ProviderList<T>) => void,
    refresh: boolean,
    fetch: () => Promise<readonly T[]>,
  ) {
    const list = known();
    if (list?.loading || (list && !refresh && !list.error)) return;
    put({ loading: true, items: list?.items ?? [], error: null });
    try {
      put({ loading: false, items: await fetch(), error: null });
    } catch (error) {
      put({ loading: false, items: [], error: errorMessage(error) });
    }
  }

  private setPlugins(allPlugins: readonly PluginInfo[]) {
    this.set({ allPlugins, plugins: visiblePlugins(allPlugins, this.state.showExamples) });
  }

  /** The settings list plugins' programs and skills, so both are read again. */
  private pluginsChanged(allPlugins: readonly PluginInfo[]) {
    this.setPlugins(allPlugins);
    void this.reloadSettings();
    void this.attempt(() => this.api.call("skill.list", {})).then((skills) => {
      if (skills) this.set({ skills: skills.skills });
    });
  }

  /**
   * Turning off a plugin whose agents are working is refused unless `force`; that
   * refusal comes back as `busy` for the user to confirm, not as the error.
   */
  setPluginEnabled = async (id: string, enabled: boolean, force = false): Promise<{ ok: boolean; busy?: string }> => {
    try {
      const result = enabled
        ? await this.api.call("plugin.enable", { id })
        : await this.api.call("plugin.disable", { id, force });
      this.pluginsChanged(withPlugin(this.state.allPlugins, result.plugin));
      return { ok: true };
    } catch (error) {
      if (!enabled && !force && error instanceof ApiError && error.code === codes.threadBusy) {
        return { ok: false, busy: error.message };
      }
      this.fail(error);
      return { ok: false };
    }
  };

  setShowExamples = (show: boolean) => {
    saveText(SHOW_EXAMPLES, show ? "1" : "0");
    this.set({ showExamples: show, plugins: visiblePlugins(this.state.allPlugins, show) });
  };

  setSidePanel = (patch: Partial<SidePanel>) => {
    const sidePanel = { ...this.state.sidePanel, ...patch };
    saveJson(SIDE_PANEL, sidePanel);
    this.set({ sidePanel });
  };

  /** A drag passes `save = false` and saves once, when it ends. */
  setSidebarWidth = (width: number, save = true) => {
    const sidebarWidth = clampWidth(width, SIDEBAR);
    if (save) saveJson(SIDEBAR_WIDTH, sidebarWidth);
    if (sidebarWidth !== this.state.sidebarWidth) this.set({ sidebarWidth });
  };

  setBlockLayout = (blockLayout: Layout) => {
    saveJson(BLOCK_LAYOUT, blockLayout);
    this.set({ blockLayout });
  };

  setSidePanelWidth = (width: number, save = true) => {
    const sidePanel = { ...this.state.sidePanel, width: clampWidth(width, SIDE_PANEL_WIDTH) };
    if (save) saveJson(SIDE_PANEL, sidePanel);
    if (sidePanel.width !== this.state.sidePanel.width) this.set({ sidePanel });
  };

  private setThreadTabs(threadTabs: tabs.TabsByThread) {
    if (threadTabs === this.state.threadTabs) return;
    saveJson(THREAD_TABS, tabs.serializeTabs(threadTabs));
    this.set({ threadTabs });
  }

  openThreadTab = (tab: string | null) => {
    if (this.state.selected) this.showTab(this.state.selected, tab);
  };

  /** On the shown thread this is a history entry for back and forward. */
  showTab = (threadId: ThreadId, id: string | null) => {
    const change = (state: tabs.TabsByThread) => tabs.activate(state, threadId, id);
    if (threadId === this.state.selected) this.goToThread(threadId, change);
    else this.setThreadTabs(change(this.state.threadTabs));
  };

  /**
   * A tab with the same key is shown instead of opening a second. With `record` (the
   * default) it becomes a history entry; unrecorded, the current entry is amended so
   * a tab's own switches stay one place.
   */
  openTab = (
    threadId: ThreadId,
    tab: { kind: string; key: string; params: tabs.TabParams },
    options: { select?: boolean; record?: boolean } = {},
  ) => {
    const change = (state: tabs.TabsByThread) => tabs.open(state, threadId, tab);
    const shown = threadId === this.state.selected;
    if ((options.record ?? true) && (shown || options.select)) {
      this.goToThread(threadId, change);
      return;
    }
    this.setThreadTabs(change(this.state.threadTabs));
    if (shown) this.set({ history: amend(this.state.history, this.here()) });
    else if (options.select) this.select(threadId);
  };

  /**
   * `read` returns the tab's params as they would reopen it at its current position;
   * it is asked before navigating away so back returns there.
   */
  trackTabPosition = (threadId: ThreadId, tabId: string, read: () => tabs.TabParams | null): (() => void) => {
    const key = positionKey(threadId, tabId);
    this.positions.set(key, read);
    return () => {
      if (this.positions.get(key) === read) this.positions.delete(key);
    };
  };

  /** Without `within`, a tab's params as opened: a tab just opened is not drawn yet. */
  private tabPlace(threadId: ThreadId, within = true): TabPlace | null {
    const { open, active } = tabs.tabsOf(this.state.threadTabs, threadId);
    if (active === null) return null;
    const tab = open.find((candidate) => candidate.id === active);
    if (!tab) return { id: active };
    const params = (within ? this.positions.get(positionKey(threadId, active))?.() : null) ?? tab.params;
    return { id: active, open: { kind: tab.kind, key: tab.key, params } };
  }

  private here(): Place {
    const { selected, view } = this.state;
    return selected === null ? { thread: null, view } : { thread: selected, view, tab: this.tabPlace(selected) };
  }

  private goToThread(threadId: ThreadId, change: (state: tabs.TabsByThread) => tabs.TabsByThread = (state) => state) {
    this.set({ history: settle(this.state.history, this.here()) });
    // Only a tab opened or shown here is new: one shown already is where it is.
    const before = this.state.threadTabs;
    this.setThreadTabs(change(before));
    const changed = this.state.threadTabs !== before;
    this.go({ thread: threadId, view: this.state.view, tab: this.tabPlace(threadId, !changed) }, true);
  }

  closeTabs = (threadId: ThreadId, ids: readonly string[]) => {
    this.setThreadTabs(tabs.close(this.state.threadTabs, threadId, ids));
  };

  closeOtherTabs = (threadId: ThreadId, keep: string) => {
    this.setThreadTabs(tabs.closeOthers(this.state.threadTabs, threadId, keep));
  };

  closeAllTabs = (threadId: ThreadId) => {
    this.setThreadTabs(tabs.closeAll(this.state.threadTabs, threadId));
  };

  /** Call only once every module has registered its tab kinds. */
  dropUnknownTabKinds = (known: (kind: string) => boolean) => {
    this.setThreadTabs(tabs.withKnownKinds(this.state.threadTabs, known));
  };

  openSidePanel = (tab: string) => {
    this.setSidePanel({ tab, ...(panelFitsBeside() ? { open: true } : {}) });
    if (!panelFitsBeside()) this.set({ sideOverlay: true });
  };

  toggleSidePanel = () => {
    if (panelFitsBeside()) this.setSidePanel({ open: !this.state.sidePanel.open });
    else this.set({ sideOverlay: !this.state.sideOverlay });
  };

  toggleCollapsed = (threadId: ThreadId) => {
    const collapsed = new Set(this.state.collapsed);
    if (!collapsed.delete(threadId)) collapsed.add(threadId);
    for (const id of collapsed) if (!this.state.threads[id]) collapsed.delete(id);
    saveJson(COLLAPSED, [...collapsed]);
    this.set({ collapsed });
  };

  foldGroups = (keys: readonly string[], fold: boolean) => {
    let folded = withFolded(this.state.foldedGroups, keys, fold);
    // Until the daemon has said which groups exist, every one is kept.
    if (this.state.daemon.status === "connected") folded = pruneFolded(folded, groupKeys(this.state.threads, this.state.projects));
    saveJson(FOLDED_GROUPS, [...folded]);
    this.set({ foldedGroups: folded });
  };

  showAllArchived = (all: boolean) => {
    this.set({ archivedShown: { ...this.state.archivedShown, all } });
  };

  toggleArchivedInGroup = (key: string) => {
    // Until the daemon has said which groups exist, every one is kept.
    const existing = this.state.daemon.status === "connected" ? groupKeys(this.state.threads, this.state.projects) : null;
    const groups = toggleGroupArchived(this.state.archivedShown.groups, key, existing);
    saveJson(ARCHIVED_GROUPS, [...groups]);
    this.set({ archivedShown: { ...this.state.archivedShown, groups } });
  };

  select = (threadId: ThreadId | null) => {
    if (threadId === null) {
      this.set({ history: settle(this.state.history, this.here()) });
      this.go({ thread: null, view: this.state.view }, true);
    } else this.goToThread(threadId);
  };

  openView = (view: string) => {
    this.set({ history: settle(this.state.history, this.here()) });
    this.go({ thread: null, view }, true);
  };

  /** The tab a place showed is opened again if it was closed since. */
  navigate = (by: -1 | 1) => {
    const next = step(amend(this.state.history, this.here()), by);
    if (!next) return;
    this.set({ history: next.history });
    const { place } = next;
    if (place.thread !== null && place.tab !== undefined) {
      const threadId = place.thread;
      const { tab } = place;
      this.setThreadTabs(
        tab?.open
          ? tabs.open(this.state.threadTabs, threadId, tab.open)
          : tabs.activate(this.state.threadTabs, threadId, tab?.id ?? null),
      );
    }
    this.go(place, false);
  };

  private go(place: Place, record: boolean) {
    if (record) this.set({ history: visit(this.state.history, place) });
    if (place.view !== this.state.view) this.set({ view: place.view });
    const threadId = place.thread;
    if (threadId === this.state.selected) return;
    this.set({ selected: threadId, loading: false });
    // A thread lists leave out (a plugin's service thread) is read on its own.
    if (threadId !== null && !this.state.threads[threadId]) void this.readThread(threadId);
    this.selectedHold?.();
    this.selectedHold = threadId === null ? null : this.hold(threadId);
    this.seeSelected();
  }

  private async readThread(threadId: ThreadId) {
    const result = await this.attempt(() => this.api.call("thread.get", { thread_id: threadId }));
    if (result) this.mergeThreads([result.thread]);
  }

  async spawn(params: ThreadSpawnParams): Promise<Thread | null> {
    const result = await this.attempt(() => this.api.call("thread.spawn", params));
    if (!result) return null;
    this.mergeThreads([result.thread]);
    this.select(result.thread.id);
    return result.thread;
  }

  async fork(params: ThreadForkParams): Promise<Thread | null> {
    const result = await this.attempt(() => this.api.call("thread.fork", params));
    if (!result) return null;
    this.mergeThreads([result.thread]);
    this.select(result.thread.id);
    return result.thread;
  }

  /** The source thread and its timeline up to the fork point. */
  async forkOrigin(fork: Thread): Promise<{ source: Thread; timeline: Timeline } | null> {
    const origin = fork.forked_from;
    if (!origin) return null;
    return this.attempt(async () => {
      const [{ thread }, { events }] = await Promise.all([
        this.api.call("thread.get", { thread_id: origin.thread }),
        this.api.call("thread.events", { thread_id: origin.thread, after: 0 }),
      ]);
      const until = events.filter((event) => event.seq <= origin.seq);
      return { source: thread, timeline: applyEvents(emptyTimeline, until) };
    });
  }

  /** `context` reaches the agent as a note. */
  async send(
    threadId: ThreadId,
    text: string,
    delivery: SendMode,
    context: MessageContext[] = [],
    attachments: NewAttachment[] = [],
  ): Promise<boolean> {
    const result = await this.attempt(() =>
      this.api.call("thread.send", { thread_id: threadId, text, delivery, context, attachments }),
    );
    return result !== null;
  }

  private setComments(threadId: ThreadId, comments: readonly LineComment[]) {
    this.set({ comments: { ...this.state.comments, [threadId]: comments } });
  }

  /** The daemon keeps them current afterwards. */
  async loadComments(threadId: ThreadId): Promise<void> {
    const result = await this.attempt(() =>
      this.api.call("comment.list", { thread_id: threadId, include_resolved: true }),
    );
    if (result) this.setComments(threadId, result.comments);
  }

  async addComment(params: CommentAddParams): Promise<boolean> {
    const result = await this.attempt(() => this.api.call("comment.add", params));
    if (!result) return false;
    const known = this.state.comments[params.thread_id] ?? [];
    if (!known.some((comment) => comment.id === result.comment.id)) {
      this.setComments(params.thread_id, [...known, result.comment]);
    }
    return true;
  }

  async resolveComments(threadId: ThreadId, ids: CommentId[], reopen = false): Promise<void> {
    const result = await this.attempt(() => this.api.call("comment.resolve", { comment_ids: ids, reopen }));
    if (!result) return;
    const changed = new Map(result.comments.map((comment) => [comment.id, comment]));
    const known = this.state.comments[threadId] ?? [];
    this.setComments(threadId, known.map((comment) => changed.get(comment.id) ?? comment));
  }

  async deleteComment(threadId: ThreadId, id: CommentId): Promise<void> {
    const result = await this.attempt(() => this.api.call("comment.delete", { comment_id: id }));
    if (!result) return;
    const known = this.state.comments[threadId] ?? [];
    this.setComments(threadId, known.filter((comment) => comment.id !== id));
  }

  async unqueue(threadId: ThreadId, queueId: string): Promise<ThreadUnqueueResult | null> {
    return this.attempt(() => this.api.call("thread.unqueue", { thread_id: threadId, queue_id: queueId }));
  }

  attachmentUrl(threadId: ThreadId, path: string): Promise<string | null> {
    const known = this.attachmentUrls.get(path);
    if (known) return known;
    const read = this.api
      .call("thread.attachment", { thread_id: threadId, path })
      .then(({ mime, data }) => `data:${mime};base64,${data}`)
      .catch(() => {
        // Failures are not cached: the next look asks again.
        this.attachmentUrls.delete(path);
        return null;
      });
    this.attachmentUrls.set(path, read);
    return read;
  }

  async resetConversation(threadId: ThreadId): Promise<boolean> {
    const result = await this.attempt(() => this.api.call("thread.reset", { thread_id: threadId }));
    if (result) this.mergeThreads([result.thread]);
    return result !== null;
  }

  async compact(threadId: ThreadId): Promise<boolean> {
    const result = await this.attempt(() => this.api.call("thread.compact", { thread_id: threadId }));
    if (result) this.mergeThreads([result.thread]);
    return result !== null;
  }

  stop(threadId: ThreadId) {
    return this.attempt(() => this.api.call("thread.stop", { thread_id: threadId, mode: "interrupt" }));
  }

  resolve(threadId: ThreadId, interactionId: InteractionId, resolution: InteractionResolution) {
    return this.attempt(() =>
      this.api.call("interaction.resolve", {
        thread_id: threadId,
        interaction_id: interactionId,
        resolution,
      }),
    );
  }

  /** The value goes to the daemon's store and is not kept here. */
  async answerSecret(threadId: ThreadId, interactionId: InteractionId, value: string | null) {
    const done = await this.attempt(() =>
      this.api.call("secret.answer", { thread_id: threadId, interaction_id: interactionId, value }),
    );
    return done !== null;
  }

  async setSecret(name: string, scope: SecretScope, value: string): Promise<SecretInfo | { error: string }> {
    try {
      return (await this.api.call("secret.set", { name, scope, value })).secret;
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }

  async deleteSecret(name: string, scope: SecretScope) {
    return (await this.attempt(() => this.api.call("secret.delete", { name, scope }))) !== null;
  }

  async setMode(threadId: ThreadId, mode: PermissionMode | null) {
    const result = await this.attempt(() =>
      this.api.call("thread.set_mode", { thread_id: threadId, permission_mode: mode }),
    );
    if (result) this.mergeThreads([result.thread]);
  }

  async deliver(threadId: ThreadId, mode: DeliverMode): Promise<string | null> {
    const result = await this.attempt(() => this.api.call("thread.deliver", { thread_id: threadId, mode }));
    if (result) this.notify(result.message);
    return result?.message ?? null;
  }

  async isolate(threadId: ThreadId, environment: string, carryChanges: boolean): Promise<boolean> {
    const result = await this.attempt(() =>
      this.api.call("thread.isolate", { thread_id: threadId, environment, carry_changes: carryChanges }),
    );
    if (result) this.mergeThreads([result.thread]);
    return result !== null;
  }

  async rename(threadId: ThreadId, title: string): Promise<boolean> {
    const result = await this.attempt(() => this.api.call("thread.rename", { thread_id: threadId, title }));
    if (result) this.mergeThreads([result.thread]);
    return result !== null;
  }

  async setAgent(
    threadId: ThreadId,
    provider: ProviderId,
    model: string | null,
    effort: string | null,
  ): Promise<boolean> {
    const result = await this.attempt(() =>
      this.api.call("thread.set_agent", { thread_id: threadId, provider, model, effort }),
    );
    if (result) this.mergeThreads([result.thread]);
    return result !== null;
  }

  /** A program may have been installed meanwhile. */
  async reloadSettings() {
    const settings = await this.attempt(() => this.api.call("settings.get", {}));
    if (settings) this.set({ settings });
  }

  async saveSettings(settings: Settings): Promise<boolean> {
    const result = await this.attempt(() => this.api.call("settings.set", { settings }));
    if (result) this.set({ settings: result, models: {} });
    return result !== null;
  }

  /**
   * The settings are read again first, so neither a change from the CLI nor an
   * unsaved draft of the settings screen is lost.
   */
  async changeSettings(change: (settings: Settings) => Settings): Promise<boolean> {
    const current = await this.attempt(() => this.api.call("settings.get", {}));
    if (!current) return false;
    const result = await this.attempt(() => this.api.call("settings.set", { settings: change(current.settings) }));
    if (result) this.set({ settings: result });
    return result !== null;
  }

  /** A `null` icon means the default and clears one the project had. */
  async saveProject(id: ProjectId | null, name: string, folders: string[], icon: ProjectIcon | null): Promise<Project | null> {
    const result = await this.attempt(() =>
      id
        ? this.api.call("project.update", { id, name, folders, icon })
        : this.api.call("project.create", { name, folders, icon }),
    );
    if (!result) return null;
    const others = this.state.projects.filter((project) => project.id !== result.project.id);
    const projects = id ? this.state.projects.map((p) => (p.id === id ? result.project : p)) : [...others, result.project];
    this.set({ projects });
    return result.project;
  }

  async deleteProject(id: ProjectId) {
    const done = await this.attempt(() => this.api.call("project.delete", { id }));
    if (done) this.set({ projects: this.state.projects.filter((project) => project.id !== id) });
  }

  /** The daemon's refusal comes back to the dialog instead of the global error. */
  async saveAutomation(id: AutomationId | null, spec: AutomationSpec): Promise<AutomationEntry | { error: string }> {
    try {
      const { automation } = id
        ? await this.api.call("automation.update", { id, spec })
        : await this.api.call("automation.create", spec);
      this.putAutomation(automation);
      return automation;
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }

  async setAutomationEnabled(id: AutomationId, enabled: boolean) {
    const result = await this.attempt(() => this.api.call("automation.set_enabled", { id, enabled }));
    if (result) this.putAutomation(result.automation);
  }

  async deleteAutomation(id: AutomationId) {
    const done = await this.attempt(() => this.api.call("automation.delete", { id }));
    if (done) this.set({ automations: this.state.automations.filter((entry) => entry.automation.id !== id) });
  }

  /** The run may have been skipped. */
  async runAutomation(id: AutomationId): Promise<AutomationRun | null> {
    const result = await this.attempt(() => this.api.call("automation.run", { id }));
    if (!result) return null;
    const known = this.state.automations.find((entry) => entry.automation.id === id);
    if (known) this.putAutomation({ ...known, last_run: result.run });
    return result.run;
  }

  automationRuns(id: AutomationId, limit?: number): Promise<AutomationRun[] | null> {
    return this.attempt(async () => (await this.api.call("automation.runs", { id, limit: limit ?? null })).runs);
  }

  private putAutomation(entry: AutomationEntry) {
    this.set({ automations: withAutomation(this.state.automations, entry) });
  }

  async setThreadSkill(threadId: ThreadId, skill: string, enabled: boolean): Promise<boolean> {
    const result = await this.attempt(() =>
      this.api.call("thread.set_skill", { thread_id: threadId, skill, enabled }),
    );
    if (result) this.mergeThreads([result.thread]);
    return result !== null;
  }

  async setThreadMcp(threadId: ThreadId, server: string, enabled: boolean): Promise<boolean> {
    const result = await this.attempt(() =>
      this.api.call("thread.set_mcp", { thread_id: threadId, server, enabled }),
    );
    if (result) this.mergeThreads([result.thread]);
    return result !== null;
  }

  async setParent(threadId: ThreadId, parent: ThreadId | null) {
    const result = await this.attempt(() =>
      this.api.call("thread.set_parent", { thread_id: threadId, parent }),
    );
    if (result) this.mergeThreads([result.thread]);
  }

  async setProject(threadId: ThreadId, project: ProjectId | null) {
    const result = await this.attempt(() =>
      this.api.call("thread.set_project", { thread_id: threadId, project }),
    );
    if (result) {
      this.mergeThreads([result.thread]);
      // Moved into a folded project it would vanish; unfold it so it is seen landing.
      if (project && this.state.foldedGroups.has(projectGroupKey(project))) this.foldGroups([projectGroupKey(project)], false);
    }
  }

  /**
   * Archives the whole subtree. Threads that stayed (refused, or kept for a refusal
   * under them) come back with the reason for the user to confirm with `force`.
   */
  async archive(threadId: ThreadId, force: boolean): Promise<Stayed[] | null> {
    const progress = this.nextSubscription++;
    this.archiveRuns.set(progress, threadId);
    this.set({ archives: { ...this.state.archives, [threadId]: [] } });
    try {
      const result = await this.api.call("thread.archive", { thread_id: threadId, force, descendants: true, progress });
      this.mergeThreads([result.thread, ...(result.archived ?? [])]);
      return stayedAfter(result, this.state.threads);
    } catch (error) {
      this.fail(error);
      return null;
    } finally {
      this.archiveRuns.delete(progress);
      const archives = { ...this.state.archives };
      delete archives[threadId];
      this.set({ archives });
    }
  }

  /** A thread that could not be checked is left out: archiving then refuses it and says why. */
  async uncommitted(threads: readonly Thread[]): Promise<Set<ThreadId>> {
    const found = await Promise.all(
      threads.map((thread) =>
        this.api
          .call("thread.changes", { thread_id: thread.id, scope: { kind: "unsaved" } })
          .then(({ changes }) => (changes.files.length > 0 ? thread.id : null))
          .catch(() => null),
      ),
    );
    return new Set(found.filter((id): id is ThreadId => id !== null));
  }
}

function positionKey(threadId: ThreadId, tabId: string): string {
  return `${threadId}\n${tabId}`;
}

let appStore: AppStore | null = null;

export function provideStore(store: AppStore) {
  appStore = store;
}

export function store(): AppStore {
  if (!appStore) throw new Error("the store is not set up");
  return appStore;
}

/** `select` must return a stable value, as `useSyncExternalStore` requires. */
export function useApp<T>(select: (state: AppState) => T): T {
  const current = store();
  return useSyncExternalStore(current.subscribe, () => select(current.getState()));
}
