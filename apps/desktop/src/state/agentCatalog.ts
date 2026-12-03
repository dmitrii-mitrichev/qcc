// Asking an agent for its skills and commands means running it (Claude Code, Codex) or reading its
// folders (opencode), so answers are kept and revalidated in the background (stale-while-revalidate),
// at most once per few seconds per thread.

import type { AgentCommand, AgentSkill, ProviderId, ThreadId } from "../api/protocol.gen";

export type AgentCatalog = { skills: readonly AgentSkill[]; commands: readonly AgentCommand[] };

/** `refresh` makes the daemon ask the agent instead of using what it kept. */
export type CatalogFetch = (provider: ProviderId, thread: ThreadId, refresh: boolean) => Promise<AgentCatalog>;

const EMPTY: AgentCatalog = { skills: [], commands: [] };

type Entry = {
  current: Promise<AgentCatalog>;
  /** When the agent was last asked, in ms. */
  asked: number;
  refreshing: boolean;
};

export class AgentCatalogs {
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();

  constructor(
    private readonly fetch: CatalogFetch,
    /** The least time between two looks for one thread, in ms. */
    private readonly interval = 3000,
    private readonly now: () => number = Date.now,
  ) {}

  get(provider: ProviderId, thread: ThreadId): Promise<AgentCatalog> {
    const key = `${provider}\n${thread}`;
    const known = this.entries.get(key);
    if (known) return known.current;
    const current = this.fetch(provider, thread, false).catch(() => {
      // Asked again next time instead of keeping the failure.
      this.entries.delete(key);
      return EMPTY;
    });
    this.entries.set(key, { current, asked: this.now(), refreshing: false });
    return current;
  }

  /** Listeners hear only of an answer that differs from what was known. */
  revalidate(provider: ProviderId, thread: ThreadId): void {
    const key = `${provider}\n${thread}`;
    const entry = this.entries.get(key);
    if (!entry) {
      // What the daemon kept may be old: once it is shown, the agent is asked.
      void this.get(provider, thread).then(() => {
        const fresh = this.entries.get(key);
        if (fresh) fresh.asked = -Infinity;
        this.revalidate(provider, thread);
      });
      return;
    }
    if (entry.refreshing || this.now() - entry.asked < this.interval) return;
    entry.refreshing = true;
    entry.asked = this.now();
    void Promise.all([entry.current, this.fetch(provider, thread, true)])
      .then(([before, after]) => {
        if (this.entries.get(key) !== entry) return;
        entry.current = Promise.resolve(after);
        if (!sameCatalog(before, after)) this.listeners.forEach((listener) => listener());
      })
      .catch(() => {})
      .finally(() => {
        entry.refreshing = false;
      });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The daemon went away and may come back with other agents. */
  clear(): void {
    this.entries.clear();
  }
}

function sameCatalog(a: AgentCatalog, b: AgentCatalog): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
