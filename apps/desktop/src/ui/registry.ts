// The extension points of the window. Everything on screen beyond the bare shell is
// a contribution: the timeline and the changes tab register here exactly as a
// plugin's panel does, so nothing built in has a private way in. Blocks say what
// they are and where they go by default; which slot shows them is the layout's call.

import { type ComponentType, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import type { Item, ProviderInfo, Thread } from "../api/protocol.gen";
import type { Placement } from "../state/blocks";
import type { Found, Word, WordChars } from "../state/sourceText";
import type { OpenTab, TabParams } from "../state/openTabs";
import { store } from "../state/store";
import type { Timing } from "../state/durations";
import type { ThreadGroup } from "../state/selectors";
import type { Timeline } from "../state/timeline";

/** What a contribution about one thread is given. */
export type ThreadContext = {
  thread: Thread;
  /** Absent until the thread's events are read. */
  timeline: Timeline | undefined;
  provider: ProviderInfo | undefined;
  /** The thread that started this one, if it is known. */
  parent: Thread | undefined;
  /** The threads this one started, oldest first. */
  children: readonly Thread[];
};

/**
 * A unit of the window's UI that can stand in any slot whose context it fits: a
 * screen, a section of the sidebar, a tab of a thread or of its side panel. Where it
 * stands by default is `placement`; the user's layout (`state/blocks.ts`) may move,
 * reorder or hide it.
 */
type BlockBase = {
  /** Unique among all blocks; the layout remembers places by it. */
  id: string;
  title: string;
  /** Where it goes until the user moves it. A null slot: offered, but not shown. */
  placement: Placement;
  /** A line that tells it apart in the layout settings: what it shows, whose it is. */
  hint?: string;
  /**
   * Drawn where a block is a button rather than a tab: a screen in the sidebar shows
   * only this, with the title as its tooltip. Absent: a generic icon.
   */
  icon?: ComponentType<{ className?: string }>;
  /**
   * A number to show on the block's button, such as how many agents a screen has to
   * show. Called as a React hook while the button is drawn, so it may read the store.
   */
  useBadge?: () => ViewBadge | null;
};

/** A block that needs nothing: it can stand anywhere. */
export type AppBlock = BlockBase & {
  scope: "app";
  render: ComponentType;
  /** Its face where it stands as a chip (beside the composer); see `ThreadBlock.summary`. */
  summary?: ComponentType;
};

/** A block about one thread: it stands only in a thread's slots. */
export type ThreadBlock = BlockBase & {
  scope: "thread";
  /** Absent: shown for every thread. */
  when?: (context: ThreadContext) => boolean;
  render: ComponentType<ThreadContext>;
  /**
   * Its face where it stands as a chip, beside the composer: a few words or counts
   * that say enough at a glance, drawn inside the chip's button; a click shows
   * `render` in a popover. An element marked `data-attention` tints the chip, for
   * something that waits for the user. Absent: the icon and the title.
   */
  summary?: ComponentType<ThreadContext>;
};

export type Block = AppBlock | ThreadBlock;

/** Whether a block has something to show for a thread; one that needs nothing always does. */
export function blockApplies(block: Block, context: ThreadContext): boolean {
  return block.scope === "app" || (block.when?.(context) ?? true);
}

/** What a tab of a kind is drawn with: its thread, its parameters and the tab itself. */
export type TabProps<P extends TabParams = TabParams> = ThreadContext & {
  params: P;
  /** `opened` counts the times it was asked for: a view may scroll again to `params.line`. */
  tab: OpenTab;
};

/**
 * A kind of tab the user opens in a thread's view, by an action, as many as they
 * like: one file, the diff of one file. Unlike a block it is not placed by the
 * layout; it stands after the thread's own tabs and can be closed. Any module may
 * open one with `ui.openTab` without knowing the module that draws it.
 */
export type TabKind<P extends TabParams = TabParams> = {
  /** Unique among kinds; saved with each open tab. */
  kind: string;
  /** Tells tabs of the kind apart: opening one whose key is open shows that one. */
  key: (params: P) => string;
  /** Short: the tab's label. */
  title: (params: P) => string;
  /** The tooltip: the whole path, say. Absent: the title. */
  hint?: (params: P) => string;
  icon?: ComponentType<{ className?: string }>;
  render: ComponentType<TabProps<P>>;
};

/** A count on a view's button. */
export type ViewBadge = {
  count: number;
  /** `attention`: something there waits for the user. */
  tone?: "default" | "attention";
  /** What the count means, added to the tooltip. */
  label: string;
};

/**
 * A few words or a mark about a thread wherever it is listed (an overview card, a
 * sidebar row), such as how far its agent got through its task list. Small: rows
 * are narrow.
 */
export type ThreadBadge = {
  id: string;
  order: number;
  /** Absent: shown for every thread. */
  when?: (thread: Thread) => boolean;
  render: ComponentType<{ thread: Thread }>;
};

/** A control in the thread's header. */
export type ThreadAction = {
  id: string;
  order: number;
  when?: (context: ThreadContext) => boolean;
  render: ComponentType<ThreadContext>;
};

/** What a control beside a file of a thread is given: the file, relative to the thread's directory. */
export type FileContext = {
  thread: Thread;
  path: string;
  line?: number;
  /** The file's text as the viewer draws it, once read and when shown as source. */
  document?: SourceDocument;
};

/** A control in the header of a file the window shows (the file viewer): open it elsewhere. */
export type FileAction = {
  id: string;
  order: number;
  when?: (context: FileContext) => boolean;
  render: ComponentType<FileContext>;
};

/**
 * Where a line drawn stands in the versions of its file. In a file viewer a line is
 * the file as it is now (`newLine` only); in a diff an added line has only `newLine`,
 * a deleted one only `oldLine`, a line of context both.
 */
export type SourceLine = {
  change?: "add" | "del" | "context";
  /** Its number in the version before the change: the left side of a diff. */
  oldLine?: number;
  /** Its number in the file as it is now. */
  newLine?: number;
};

/**
 * Code the window draws, with line numbers, that a source decorator works on: a file
 * in the file viewer, or one file's diff (in Changes, a diff tab, an edit in the
 * timeline). A diff's lines are those drawn, in order: added, deleted and context
 * lines of every hunk, the hunk headers among them as empty lines that are not code.
 */
export type SourceDocument = {
  /** Unique among the documents of one view. */
  id: string;
  view: "file" | "diff";
  thread: Thread;
  /** Relative to the thread's directory, as the daemon gave it. */
  path: string;
  /** The highlighter's name for its language (`state/languages.ts`), null when not known. */
  language: string | null;
  /** Its lines without their ends; line `n` of the document is `lines[n - 1]`. */
  lines: readonly string[];
  /** Where line `n` stands in the file; null for a line that is not code (a hunk header). */
  origin(line: number): SourceLine | null;
  /** What counts as a word in its language, as the view judges the word under a click. */
  wordChars: WordChars;
};

/** A place in a source document: `line` from 1, `column` a UTF-16 offset into it. */
export type SourcePosition = { line: number; column: number };

/** A click on the text of a line (not on its number, not while text is being selected). */
export type SourceClick = {
  /** The document clicked: whether a file or a diff, and whose path. */
  document: SourceDocument;
  position: SourcePosition;
  /** Where the line clicked stands in the file; null on a hunk header. */
  origin: SourceLine | null;
  /** The word the click is on or just after; null on space, punctuation or past the line's end. */
  word: Word | null;
  /** For modifiers: Ctrl+click may come to mean something else than a click. */
  event: MouseEvent;
};

/**
 * Where the mouse is over the text of a line while Ctrl (Cmd on macOS) is held:
 * what a click there would be.
 */
export type SourceHover = {
  document: SourceDocument;
  position: SourcePosition;
  /** The word under the mouse; null over space, punctuation or past the line's end. */
  word: Word | null;
};

/**
 * How a decoration looks. The views own the look (colors from the theme), so
 * decorations of different modules agree in every view; a new look is a new kind
 * here. `occurrence`: a place the chosen word stands; `occurrence-current`: the one
 * gone to, stressed; `link`: a word a Ctrl+click would follow, under the mouse.
 */
export type SourceDecorationKind = "occurrence" | "occurrence-current" | "link";

/** A span of one line to mark; it cuts through the highlighter's tokens. */
export type SourceDecoration = Found & {
  kind: SourceDecorationKind;
  /** Also a tick on the scrollbar's track, at its line. */
  ruler?: boolean;
};

/**
 * What a session says in the header of its document: a few words (`3/17`), or a
 * button — words that do something when pressed, such as opening a list of usages.
 */
export type SourceStatus = string | { text: string; title?: string; run: () => void };

/** What a decorator's session can do with the view of its document. */
export type SourceView = {
  /** The document as it is now: it changes when the file or the diff is read again. */
  readonly document: SourceDocument;
  /** Bring a line into view, if it is not; centered when it has to scroll. */
  reveal(line: number): void;
  /** Say that `decorations` or `status` changed: the viewer asks for them again. */
  changed(): void;
};

/**
 * One decorator's state for one document. The view asks it for decorations and a
 * status as it draws, and hands it the user's clicks on the document's text and the
 * keys pressed while the view has focus and this document was the last clicked.
 */
export type SourceSession = {
  /** Every decoration over the document; the view draws those of the lines in sight. */
  decorations?(): readonly SourceDecoration[];
  /**
   * A few words for the header of the file or the diff, such as `3/17`, or a button
   * there; null shows nothing.
   */
  status?(): SourceStatus | null;
  click?(click: SourceClick): void;
  /**
   * The mouse moved over the document's text with Ctrl (Cmd) held; null once it
   * left the text or the key was let go of (as far as a move shows).
   */
  hover?(hover: SourceHover | null): void;
  /** True: the key was handled, and neither the other sessions nor the window see it. */
  key?(event: KeyboardEvent): boolean;
  /** The file or the diff was read again and `view.document` has its new lines. */
  documentChanged?(): void;
  /** The document is no longer drawn: closed, folded, or no longer changed. */
  dispose?(): void;
};

/**
 * Something that watches code the window draws and marks spans of it: the places a
 * word stands, later the usages of a symbol or its definition. Each document drawn
 * (a file in the viewer, a file's diff) gets its own session; sessions are asked in
 * `order`.
 */
export type SourceDecorator = {
  id: string;
  order: number;
  /** Absent: attached to every document. */
  when?: (document: SourceDocument) => boolean;
  attach(view: SourceView): SourceSession;
};

export type ItemRendererProps = {
  item: Item;
  thread: Thread;
  /** When the item started and, once settled, ended. Absent where the timeline does not know. */
  timing?: Timing;
  /** For the last reply of an ended turn: when the whole turn started and ended. */
  turn?: Timing;
};

/** What an entry of an item's menu is given: the item, and the thread it is of. */
export type ItemContext = { item: Item; thread: Thread; timeline: Timeline | undefined };

/**
 * An entry of the "…" menu under an item of the timeline, beside its copy button.
 * The menu shows only under items some entry is offered for.
 */
export type ItemMenuItem = {
  id: string;
  title: string;
  order: number;
  /** Absent: offered under every item. */
  when?: (context: ItemContext) => boolean;
  /** Why it cannot be run now, which the entry says; null: it can. Absent: always can. */
  blocker?: (context: ItemContext) => string | null;
  run: (context: ItemContext) => void;
};

/** Draws one kind of timeline item. */
export type ItemRenderer = ComponentType<ItemRendererProps>;

/** Something the user can run from the palette or by a shortcut. */
export type Command = {
  id: string;
  title: string;
  /**
   * `Ctrl+N`, `Ctrl+Shift+P`: modifiers then one key. Ctrl also matches Cmd. `Plus`
   * and `Minus` name those keys, with or without Shift.
   */
  shortcut?: string;
  /** Absent: always available. */
  enabled?: () => boolean;
  run: () => void;
};

/**
 * An entry of a thread's context menu (right click on the thread in the sidebar
 * or the overview). Entries with the same `group` stand together, groups apart.
 */
export type ThreadMenuItem = {
  id: string;
  title: string | ((thread: Thread) => string);
  order: number;
  group?: string;
  destructive?: boolean;
  /** Absent: offered for every thread. */
  when?: (thread: Thread) => boolean;
  run: (thread: Thread) => void;
};

/** A button on the header of a sidebar group: a project, or a folder of threads in no project. */
export type GroupAction = {
  id: string;
  order: number;
  /** Absent: offered for every group. */
  when?: (group: ThreadGroup) => boolean;
  /** What the button does, for screen readers. */
  label: (group: ThreadGroup) => string;
  /** The tooltip. */
  title: string;
  icon: ComponentType;
  /** Shown only while the pointer is over the group, for actions rarely wanted. */
  onHover?: boolean;
  run: (group: ThreadGroup) => void;
};

/** One entry of a composer completion list. */
export type CompletionItem = {
  /** Unique within its list. */
  key: string;
  /** What the entry shows, such as `/plan` or `src/lib.rs`. */
  label: string;
  /** Where in `label` the query matched, to stress those characters. */
  positions?: readonly number[];
  /** A line under or beside the label, such as a skill's description. */
  detail?: string;
  /** A short tag at the end, such as where a skill is from. */
  badge?: string;
  icon?: ComponentType<{ className?: string }>;
  /** What replaces the typed token, trigger included: `/plan `, `@src/lib.rs `. */
  insert: string;
  /**
   * What Tab puts in instead, leaving the list open to go on: a folder's path
   * without the space after it. Absent: Tab does what Enter does.
   */
  descend?: string;
};

/** What a completion source is given. */
export type CompletionContext = { thread: Thread; provider: ProviderInfo | undefined };

/**
 * A list the composer offers while a word starting with `trigger` is typed at the
 * start of the message or after whitespace: `/` for skills, `@` for paths. Several
 * sources of one trigger are shown one after another, in `order`.
 */
export type ComposerCompletion = {
  id: string;
  trigger: string;
  order: number;
  /** The heading of its part of the list. */
  title: string;
  /** Absent: offered in every thread. */
  when?: (context: CompletionContext) => boolean;
  /**
   * The entries for what is typed after the trigger, best first. Called as the
   * user types; an answer that comes after a newer question is dropped.
   */
  complete: (query: string, context: CompletionContext) => readonly CompletionItem[] | Promise<readonly CompletionItem[]>;
  /**
   * Called once each time the list opens for a new word (not on every key): the
   * moment to look again for what may have changed since, in the background.
   */
  opened?: (context: CompletionContext) => void;
  /**
   * Listen for the source's entries changing while the list is open (a look in
   * the background found more); the list then asks `complete` again.
   */
  subscribe?: (listener: () => void) => () => void;
};

/** A modal the shell shows on a contribution's behalf. */
export type DialogRenderer = ComponentType<{ close: () => void }>;

/** A unit of UI: built in or made from a plugin's contributions. */
export type UiModule = {
  id: string;
  /** Register contributions. Whatever it returns undoes them. */
  activate(ui: UiRegistry): void | (() => void);
};

/** The key an item's renderer is registered under. */
export function itemKey(item: Item): string {
  return item.type === "extension" ? `extension:${item.kind}` : item.type;
}

/**
 * Opens a place in a thread's changes: a file, and a line of it as it is now (null:
 * the file itself). Plugins' views link there (`NodeView`); a module draws it.
 */
export type ChangesOpener = (threadId: string, path: string, line: number | null) => void;

type Snapshot = {
  blocks: readonly Block[];
  actions: readonly ThreadAction[];
  badges: readonly ThreadBadge[];
  commands: readonly Command[];
  menu: readonly ThreadMenuItem[];
  itemMenu: readonly ItemMenuItem[];
  groupActions: readonly GroupAction[];
  completions: readonly ComposerCompletion[];
  items: ReadonlyMap<string, ItemRenderer>;
  tabKinds: ReadonlyMap<string, TabKind>;
  fileActions: readonly FileAction[];
  sourceDecorators: readonly SourceDecorator[];
  dialog: DialogRenderer | null;
  changesOpener: ChangesOpener | null;
};

const byOrder = <T extends { order: number; id: string }>(a: T, b: T) =>
  a.order - b.order || a.id.localeCompare(b.id);

export class UiRegistry {
  private snapshot: Snapshot = {
    blocks: [],
    actions: [],
    badges: [],
    commands: [],
    menu: [],
    itemMenu: [],
    groupActions: [],
    completions: [],
    items: new Map(),
    tabKinds: new Map(),
    fileActions: [],
    sourceDecorators: [],
    dialog: null,
    changesOpener: null,
  };
  private listeners = new Set<() => void>();
  private active = new Map<string, () => void>();
  private collecting: (() => void)[] | null = null;

  getSnapshot = (): Snapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Turn a module on. Activating an id again replaces what it registered before. */
  activate(module: UiModule): void {
    this.deactivate(module.id);
    // Everything registered while the module activates is remembered, so the
    // module can be taken out whole.
    const undo: (() => void)[] = [];
    this.collecting = undo;
    try {
      const cleanup = module.activate(this);
      if (cleanup) undo.push(cleanup);
    } finally {
      this.collecting = null;
    }
    this.active.set(module.id, () => undo.forEach((remove) => remove()));
  }

  private track(remove: () => void): () => void {
    this.collecting?.push(remove);
    return remove;
  }

  deactivate(id: string): void {
    this.active.get(id)?.();
    this.active.delete(id);
  }

  activeModules(): string[] {
    return [...this.active.keys()];
  }

  /** Offer a block. One with the same id is replaced. */
  block(block: Block): () => void {
    this.update({ blocks: [...this.snapshot.blocks.filter((other) => other.id !== block.id), block] });
    return this.track(() => this.update({ blocks: this.snapshot.blocks.filter((other) => other !== block) }));
  }

  threadMenuItem(item: ThreadMenuItem): () => void {
    this.update({ menu: [...this.snapshot.menu.filter((other) => other.id !== item.id), item].sort(byOrder) });
    return this.track(() => this.update({ menu: this.snapshot.menu.filter((other) => other !== item) }));
  }

  itemMenuItem(item: ItemMenuItem): () => void {
    this.update({
      itemMenu: [...this.snapshot.itemMenu.filter((other) => other.id !== item.id), item].sort(byOrder),
    });
    return this.track(() => this.update({ itemMenu: this.snapshot.itemMenu.filter((other) => other !== item) }));
  }

  groupAction(action: GroupAction): () => void {
    this.update({
      groupActions: [...this.snapshot.groupActions.filter((other) => other.id !== action.id), action].sort(byOrder),
    });
    return this.track(() =>
      this.update({ groupActions: this.snapshot.groupActions.filter((other) => other !== action) }),
    );
  }

  threadAction(action: ThreadAction): () => void {
    this.update({
      actions: [...this.snapshot.actions.filter((other) => other.id !== action.id), action].sort(byOrder),
    });
    return this.track(() => this.update({ actions: this.snapshot.actions.filter((other) => other !== action) }));
  }

  threadBadge(badge: ThreadBadge): () => void {
    this.update({
      badges: [...this.snapshot.badges.filter((other) => other.id !== badge.id), badge].sort(byOrder),
    });
    return this.track(() => this.update({ badges: this.snapshot.badges.filter((other) => other !== badge) }));
  }

  fileAction(action: FileAction): () => void {
    this.update({
      fileActions: [...this.snapshot.fileActions.filter((other) => other.id !== action.id), action].sort(byOrder),
    });
    return this.track(() =>
      this.update({ fileActions: this.snapshot.fileActions.filter((other) => other !== action) }),
    );
  }

  /** Decorate code the window draws: files and diffs. One with the same id is replaced. */
  sourceDecorator(decorator: SourceDecorator): () => void {
    this.update({
      sourceDecorators: [
        ...this.snapshot.sourceDecorators.filter((other) => other.id !== decorator.id),
        decorator,
      ].sort(byOrder),
    });
    return this.track(() =>
      this.update({ sourceDecorators: this.snapshot.sourceDecorators.filter((other) => other !== decorator) }),
    );
  }

  composerCompletion(source: ComposerCompletion): () => void {
    this.update({
      completions: [...this.snapshot.completions.filter((other) => other.id !== source.id), source].sort(byOrder),
    });
    return this.track(() =>
      this.update({ completions: this.snapshot.completions.filter((other) => other !== source) }),
    );
  }

  command(command: Command): () => void {
    this.update({ commands: [...this.snapshot.commands.filter((other) => other.id !== command.id), command] });
    return this.track(() => this.update({ commands: this.snapshot.commands.filter((other) => other !== command) }));
  }

  /**
   * Draw items of one kind: a built-in item type (`command`, `fileChange`) or a
   * plugin's own (`extension:<plugin-id>/<name>`). The last registration wins.
   */
  itemRenderer(key: string, renderer: ItemRenderer): () => void {
    const previous = this.snapshot.items.get(key);
    this.update({ items: new Map(this.snapshot.items).set(key, renderer) });
    return this.track(() => {
      if (this.snapshot.items.get(key) !== renderer) return;
      const items = new Map(this.snapshot.items);
      if (previous) items.set(key, previous);
      else items.delete(key);
      this.update({ items });
    });
  }

  /** Open places in threads' changes. The last registration wins. */
  changesOpener(open: ChangesOpener): () => void {
    const previous = this.snapshot.changesOpener;
    this.update({ changesOpener: open });
    return this.track(() => {
      if (this.snapshot.changesOpener === open) this.update({ changesOpener: previous });
    });
  }

  /** Draw tabs of a kind. One with the same `kind` is replaced. */
  tabKind<P extends TabParams>(kind: TabKind<P>): () => void {
    const entry = kind as unknown as TabKind;
    this.update({ tabKinds: new Map(this.snapshot.tabKinds).set(kind.kind, entry) });
    return this.track(() => {
      if (this.snapshot.tabKinds.get(kind.kind) !== entry) return;
      const tabKinds = new Map(this.snapshot.tabKinds);
      tabKinds.delete(kind.kind);
      this.update({ tabKinds });
    });
  }

  /** Whether some module draws tabs of `kind` now. */
  hasTabKind = (kind: string): boolean => this.snapshot.tabKinds.has(kind);

  /**
   * Open a tab of `kind` in a thread's view and show it, going to the thread if
   * another is shown (`select: false` leaves it in the background). A tab with the
   * same key is shown instead of a second. It is a place gone to, for back and
   * forward, with where the tab left was within itself (see `useTabPosition`);
   * `record: false` changes the tab where it is instead (a switch of its own view).
   * Says whether anyone draws the kind.
   */
  openTab(
    threadId: string,
    tab: { kind: string; params: TabParams },
    options: { select?: boolean; record?: boolean } = {},
  ): boolean {
    const kind = this.snapshot.tabKinds.get(tab.kind);
    if (!kind) return false;
    store().openTab(
      threadId,
      { kind: tab.kind, key: kind.key(tab.params), params: tab.params },
      { select: options.select ?? true, record: options.record ?? true },
    );
    return true;
  }

  showDialog(dialog: DialogRenderer): void {
    this.update({ dialog });
  }

  closeDialog = (): void => {
    this.update({ dialog: null });
  };
}

/**
 * Tell back and forward where an open tab is within itself: `read` gives the tab's
 * parameters as they would open it at that spot again (a file at the line clicked
 * or in view). Asked the moment before the user goes elsewhere from the tab.
 */
export function useTabPosition(props: Pick<TabProps, "thread" | "tab">, read: () => TabParams | null): void {
  const reader = useRef(read);
  useLayoutEffect(() => {
    reader.current = read;
  });
  const threadId = props.thread.id;
  const tabId = props.tab.id;
  useEffect(() => store().trackTabPosition(threadId, tabId, () => reader.current()), [threadId, tabId]);
}

/** The one registry of the window. */
export const ui = new UiRegistry();

export function useUi<T>(select: (snapshot: Snapshot) => T): T {
  return useSyncExternalStore(ui.subscribe, () => select(ui.getSnapshot()));
}

/**
 * Keys named in a shortcut rather than typed: `+` would split it, and both share a
 * physical key with another character, so Shift is not part of them.
 */
const NAMED_KEYS: Record<string, readonly string[]> = {
  plus: ["+", "="],
  minus: ["-", "_"],
  left: ["arrowleft"],
  right: ["arrowright"],
};

/** Whether a keyboard event is the shortcut a command asks for. */
export function matchesShortcut(event: KeyboardEvent, shortcut: string): boolean {
  const parts = shortcut.toLowerCase().split("+");
  const key = parts.pop() ?? "";
  const named = NAMED_KEYS[key];
  const pressed = event.key.toLowerCase();
  return (
    (named ? named.includes(pressed) : pressed === key) &&
    (event.ctrlKey || event.metaKey) === parts.includes("ctrl") &&
    (named !== undefined || event.shiftKey === parts.includes("shift")) &&
    event.altKey === parts.includes("alt")
  );
}
