// A rewind takes the thread itself back to one of its replies: the agent goes on from there in the
// same thread, and with the files, its directory is put back as it was then.

import { HistoryIcon } from "lucide-react";

import { rewindBlocker, turnOfReply } from "../../state/fork";
import { providersOf } from "../../state/selectors";
import { store } from "../../state/store";
import { type ItemContext, type UiModule, ui } from "../../ui/registry";
import { RewindDialog } from "./RewindDialog";

function turnOf({ item, timeline }: ItemContext) {
  return item.type === "agentMessage" && timeline ? turnOfReply(timeline.turns, item.id) : undefined;
}

/** Null when it can be rewound to. */
function blocker(context: ItemContext): string | null {
  const turn = turnOf(context);
  if (!turn || !context.timeline) return "Only a reply that ended a turn can be rewound to";
  if (context.thread.archived) return "The thread is archived";
  const provider = providersOf(store().getState().allPlugins).find((info) => info.id === turn.provider);
  return rewindBlocker(
    context.timeline.turns,
    turn,
    context.thread.provider,
    provider && { name: provider.name, capabilities: provider.capabilities },
  );
}

export const rewindModule: UiModule = {
  id: "core.rewind",
  activate(registry) {
    registry.itemMenuItem({
      id: "rewind",
      title: "Rewind the thread to here…",
      order: 11,
      // Nothing to go back to from the latest reply, unless it was rewound away.
      when: (context) => {
        const turn = turnOf(context);
        const ended = context.timeline?.turns.ended;
        return turn !== undefined && (turn !== ended?.at(-1) || turn.rewound !== undefined);
      },
      blocker,
      button: { icon: <HistoryIcon />, label: "Rewind here" },
      run: (context) => {
        const turn = turnOf(context);
        if (!turn) return;
        ui.showDialog(({ close }) => <RewindDialog thread={context.thread} turnId={turn.turnId} close={close} />);
      },
    });
  },
};
