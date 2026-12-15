// A thread cut off by a usage limit waits for the reset and goes on by itself, when the
// settings or the thread say so. The wait is drawn here; the daemon does the waiting.

import { resumesAfterLimit, waitsForReset } from "../../state/resume";
import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { ResumeBadge, ResumeBar } from "./ResumeViews";

export const resumeModule: UiModule = {
  id: "resume",
  activate(ui) {
    ui.threadBadge({ id: "resume.at", order: 2, when: waitsForReset, render: ResumeBadge });
    ui.threadAction({
      id: "resume.bar",
      order: -20,
      when: ({ thread }) => waitsForReset(thread),
      render: ({ thread }) => <ResumeBar thread={thread} />,
    });
    ui.threadMenuItem({
      id: "resume.auto",
      title: (thread) =>
        resumesAfterLimit(thread, store().getState().settings?.settings.resume_after_limit)
          ? "Don't resume after a usage limit"
          : "Resume after a usage limit",
      order: 26,
      group: "edit",
      when: (thread) => !thread.archived,
      run: (thread) => {
        const on = resumesAfterLimit(thread, store().getState().settings?.settings.resume_after_limit);
        void store().setAutoResume(thread.id, !on);
      },
    });
  },
};
