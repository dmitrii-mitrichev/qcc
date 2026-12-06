// The plugins' skills are switched for all threads, on the Skills screen and on a tab of the
// settings; a thread's own choice is left to the CLI (`qcc thread skills`).

import { SparklesIcon } from "lucide-react";

import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { commandCompletion, skillCompletion } from "./completion";
import { PLUGIN_SKILLS_HINT, SKILLS_VIEW, SkillsSettings, SkillsView } from "./SkillsView";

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
    registry.settingsSection({ id: "skills", order: 40, title: "Skills", hint: PLUGIN_SKILLS_HINT, render: SkillsSettings });
    registry.composerCompletion(skillCompletion);
    registry.composerCompletion(commandCompletion);
    registry.command({ id: "skills.open", title: "Skills", run: () => store().openView(SKILLS_VIEW) });
  },
};
