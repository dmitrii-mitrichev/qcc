import type { Project, Thread } from "../api/protocol.gen";
import { type Seen, isUnread } from "./reads";
import { type TreeRow, attentionOf, threadGroups } from "./selectors";

export type GroupSummary = {
  threads: number;
  waiting: number;
  active: number;
  failed: number;
  /** Idle threads with a reply the user has not read. */
  unread: number;
};

export function groupSummary(threads: readonly Thread[], seen: Seen): GroupSummary {
  const summary: GroupSummary = { threads: threads.length, waiting: 0, active: 0, failed: 0, unread: 0 };
  for (const thread of threads) {
    const attention = attentionOf(thread);
    if (attention === "waiting") summary.waiting++;
    else if (attention === "active") summary.active++;
    else if (attention === "failed") summary.failed++;
    else if (attention === "idle" && isUnread(thread, seen)) summary.unread++;
  }
  return summary;
}

export function summaryText(summary: GroupSummary): string {
  const parts = [`${summary.threads} ${summary.threads === 1 ? "thread" : "threads"}`];
  if (summary.waiting > 0) parts.push(`${summary.waiting} waiting for your answer`);
  if (summary.failed > 0) parts.push(`${summary.failed} failed`);
  if (summary.active > 0) parts.push(`${summary.active} working`);
  if (summary.unread > 0) parts.push(`${summary.unread} with a new reply`);
  return parts.join(", ");
}

/**
 * A folded group still shows the selected thread, so the user stays in sight of it; it shows on
 * its own, without the family lines of a tree it is no longer drawn in.
 */
export function visibleRows(rows: readonly TreeRow[], folded: boolean, selected: string | null): TreeRow[] {
  if (!folded) return [...rows];
  const row = rows.find((candidate) => candidate.thread.id === selected);
  return row ? [{ ...row, depth: 0, children: 0, collapsed: false, hidden: 0, hiddenAttention: null }] : [];
}

export function withFolded(folded: ReadonlySet<string>, keys: readonly string[], fold: boolean): Set<string> {
  const next = new Set(folded);
  for (const key of keys) {
    if (fold) next.add(key);
    else next.delete(key);
  }
  return next;
}

/** Archived and plugin threads count too, so a fold is not forgotten while its threads are out of view. */
export function groupKeys(threads: Readonly<Record<string, Thread>>, projects: readonly Project[]): Set<string> {
  return new Set(threadGroups(Object.values(threads), threads, projects).map((group) => group.key));
}

export function pruneFolded(folded: ReadonlySet<string>, existing: ReadonlySet<string>): Set<string> {
  return new Set([...folded].filter((key) => existing.has(key)));
}
