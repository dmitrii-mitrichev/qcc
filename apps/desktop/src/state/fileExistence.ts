// Which paths named in a thread's timeline are files of its working directory. A
// path in inline code becomes a link only if it is one, so the timeline asks about
// every such path; the asking is gathered into one request per thread and moment,
// and the answers are kept, rather than asked again on every draw.

/** What is known of a path: a file, a folder, nothing there, or not asked yet. */
export type Existence = "file" | "dir" | "missing" | undefined;

/** Asks the daemon which of `paths` exist; resolves to those that do, with whether each is a folder. */
export type StatFn = (threadId: string, paths: readonly string[]) => Promise<readonly { path: string; dir?: boolean }[]>;

/** Paths asked about in one request at most. */
const BATCH = 500;

export class FileExistence {
  private known = new Map<string, Map<string, Existence>>();
  private pending = new Map<string, Set<string>>();
  private asking = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  /** Counts the changes, for `useSyncExternalStore`. */
  private version = 0;

  constructor(
    private readonly stat: StatFn,
    /** How long to wait for more paths before asking. */
    private readonly delay = 30,
  ) {}

  getVersion = (): number => this.version;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private changed() {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  /** What is known of `path` in a thread; undefined until asked and answered. */
  get(threadId: string, path: string): Existence {
    return this.known.get(threadId)?.get(path);
  }

  /** Ask about `path` with whatever else is asked for in the moment, unless it is known or asked. */
  want(threadId: string, path: string): void {
    if (this.get(threadId, path) !== undefined) return;
    if (this.asking.has(`${threadId}\0${path}`)) return;
    let paths = this.pending.get(threadId);
    if (!paths) this.pending.set(threadId, (paths = new Set()));
    if (paths.has(path)) return;
    paths.add(path);
    this.timer ??= setTimeout(() => this.flush(), this.delay);
  }

  /**
   * Forget what was found missing in a thread (the agent may have made those files
   * since), or everything about it with `all`; views asking again find out anew.
   */
  forget(threadId: string, all = false): void {
    const known = this.known.get(threadId);
    if (!known) return;
    if (all) this.known.delete(threadId);
    else for (const [path, state] of known) if (state === "missing") known.delete(path);
    this.changed();
  }

  private flush() {
    this.timer = null;
    const pending = this.pending;
    this.pending = new Map();
    for (const [threadId, set] of pending) {
      const all = [...set];
      for (let start = 0; start < all.length; start += BATCH) void this.ask(threadId, all.slice(start, start + BATCH));
    }
  }

  private async ask(threadId: string, paths: string[]) {
    const keys = paths.map((path) => `${threadId}\0${path}`);
    for (const key of keys) this.asking.add(key);
    let found: readonly { path: string; dir?: boolean }[] | null = null;
    try {
      found = await this.stat(threadId, paths);
    } catch {
      // Not known: asked again by the next view that wants it.
    } finally {
      for (const key of keys) this.asking.delete(key);
    }
    if (!found) return;
    let known = this.known.get(threadId);
    if (!known) this.known.set(threadId, (known = new Map()));
    const there = new Map(found.map((entry) => [entry.path, entry.dir ? "dir" : "file"] as const));
    for (const path of paths) known.set(path, there.get(path) ?? "missing");
    this.changed();
  }
}
