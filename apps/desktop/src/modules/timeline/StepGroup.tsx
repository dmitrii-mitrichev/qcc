import { ListCollapseIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { ItemEntry } from "../../state/timeline";
import { type StepGroup, shownSteps, stepsSummary } from "../../state/traceGroups";
import { ItemTrace } from "../../ui/kit";

/**
 * A run of finished steps on one line, counted by kind, unfolding into the steps as the
 * timeline draws them. Open while the agent may still add to it; folded once it answers.
 */
export function StepGroupTrace(props: { group: StepGroup; step: (entry: ItemEntry) => ReactNode }) {
  const { group } = props;
  const { title, detail } = stepsSummary(group.counts);
  return (
    <ItemTrace
      icon={<ListCollapseIcon />}
      // The breakdown is what gives way on a narrow screen, not the count or the time.
      title={
        <>
          {title}
          {detail && <span className="text-muted-foreground/70"> · {detail}</span>}
        </>
      }
      hint={detail ? `${title} · ${detail}` : title}
      status="completed"
      timing={group.timing}
      open={group.live}
    >
      <div className="flex min-w-0 flex-col gap-2">{shownSteps(group).map(props.step)}</div>
    </ItemTrace>
  );
}
