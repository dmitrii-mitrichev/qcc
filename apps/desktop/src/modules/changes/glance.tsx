import type { Glance, ThreadContext } from "../../ui/registry";
import { DiffStat } from "../../ui/kit";
import { useChanges, useKnownChanges } from "../../ui/kit/useChanges";
import { plural } from "../../util/format";

/** Shares the reading of the Changes view, so the two are read once. */
export function useChangesGlance({ thread }: ThreadContext): Glance | null {
  const { changes, totals, state } = useChanges(thread);
  if (!changes) return null;
  const { length } = changes.files;
  const work = { label: "Changes", value: length === 0 ? "None" : plural(length, "file"), order: 0 };
  if (length === 0) return { work };
  const which =
    state.scope.kind !== "all" ? "in the commits chosen in Changes" : thread.environment ? "since the thread began" : "not committed yet";
  const text = (
    <>
      <DiffStat {...totals} /> {which}
    </>
  );
  return {
    work: { ...work, note: <DiffStat {...totals} /> },
    cards: [{ key: "changes", title: plural(length, "changed file"), text }],
  };
}

export function useChangesBrief({ thread }: ThreadContext): string | null {
  const changes = useKnownChanges(thread.id);
  return changes && changes.files.length > 0 ? plural(changes.files.length, "file") : null;
}
