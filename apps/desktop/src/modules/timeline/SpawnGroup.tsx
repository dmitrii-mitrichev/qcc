import { useMemo } from "react";

import type { Thread } from "../../api/protocol.gen";
import type { CommandItem, SpawnGroup } from "../../state/subthreads";
import { RememberedScope } from "../../ui/kit";
import { SubthreadsTrace } from "../subthreads/SubthreadsTrace";
import { ItemView } from "./ItemView";

/** Spawn steps in a row as one Subthreads block; the steps themselves if it finds no threads. */
export function SpawnGroupView({ group, thread }: { group: SpawnGroup; thread: Thread }) {
  const steps = useMemo(
    () => group.entries.map((entry) => ({ item: entry.item as CommandItem, ts: entry.ts, endTs: entry.endTs })),
    [group.entries],
  );
  return (
    <SubthreadsTrace
      steps={steps}
      thread={thread}
      fallback={
        <div className="flex min-w-0 flex-col gap-2">
          {group.entries.map((entry) => (
            <RememberedScope key={entry.key} name={entry.key}>
              <ItemView entry={entry} thread={thread} />
            </RememberedScope>
          ))}
        </div>
      }
    />
  );
}
