// Skills: a screen with the skills plugins offer agents and a switch for all
// threads, and the composer's `/` list. They are switched for one thread in the
// side panel's Thread tab (`ThreadSkills`).

import { SparklesIcon } from "lucide-react";

import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { commandCompletion, skillCompletion } from "./completion";
import { SKILLS_VIEW, SkillsView } from "./SkillsView";

export const skillsModule: UiModule = {
  id: "core.skills",
  activate(registry) {
    registry.block({
      id: SKILLS_VIEW,
      title: "Skills",
      scope: "app",
      placement: { slot: "views.foot", order: 95 },
      icon: SparklesIcon,
      render: SkillsView,
    });
    registry.composerCompletion(skillCompletion);
    registry.composerCompletion(commandCompletion);
    registry.command({ id: "skills.open", title: "Skills", run: () => store().openView(SKILLS_VIEW) });
  },
};
