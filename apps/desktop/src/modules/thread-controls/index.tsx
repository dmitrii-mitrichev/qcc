import { BotIcon, ShieldIcon } from "lucide-react";
import { useState } from "react";

import type { Thread } from "../../api/protocol.gen";
import type { UiModule, UiRegistry } from "../../ui/registry";
import { archiveThread } from "../thread-menu/ArchiveDialog";
import { Button } from "@/components/ui/button";
import { ArchivedAgent, ModelChip, ModelPanel } from "./ModelSelect";
import { ModeChip, ModePanel, hasModes } from "./PermissionMode";

function ArchiveButton({ thread, ui }: { thread: Thread; ui: UiRegistry }) {
  const [working, setWorking] = useState(false);
  const archive = async () => {
    setWorking(true);
    await archiveThread(ui, thread);
    setWorking(false);
  };
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={working || thread.status === "active"}
      title={
        thread.status === "active"
          ? "Stop the running turn first"
          : "Release the session and put the thread away, with the threads it started"
      }
      onClick={() => void archive()}
    >
      {working ? "Archiving…" : "Archive"}
    </Button>
  );
}

export const threadControlsModule: UiModule = {
  id: "core.thread-controls",
  activate(ui) {
    ui.block({
      id: "agent.model",
      title: "Agent and model",
      hint: "The agent, model and effort the thread goes on with",
      scope: "thread",
      placement: { slot: "thread.composer", order: -10 },
      icon: BotIcon,
      when: ({ thread }) => !thread.archived,
      chip: ModelChip,
      render: ModelPanel,
    });
    ui.block({
      id: "agent.permission-mode",
      title: "Permission mode",
      hint: "How much the agent may do unasked",
      scope: "thread",
      placement: { slot: "thread.composer", order: -5 },
      icon: ShieldIcon,
      when: hasModes,
      chip: ModeChip,
      render: ModePanel,
    });
    ui.threadAction({
      id: "archived-agent",
      order: -10,
      when: ({ thread }) => thread.archived === true,
      render: ArchivedAgent,
    });
    ui.threadAction({
      id: "archive",
      order: 100,
      when: ({ thread }) => !thread.archived,
      render: ({ thread }) => <ArchiveButton thread={thread} ui={ui} />,
    });
  },
};
