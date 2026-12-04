import { BotIcon, ShieldIcon } from "lucide-react";

import type { UiModule } from "../../ui/registry";
import { ArchivedAgent, ModelChip, ModelPanel } from "./ModelSelect";
import { ModeChip, ModePanel, hasModes } from "./PermissionMode";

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
  },
};
