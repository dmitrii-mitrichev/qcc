import { MicIcon } from "lucide-react";

import type { UiModule } from "../../ui/registry";
import { VoiceChip, VoicePanel } from "./VoiceButton";

/**
 * Dictation into a thread's composer: the recording is made here and turned into text by the
 * daemon's first ready transcriber plugin; the text goes in at the cursor, never sent by itself.
 */
export const voiceInputModule: UiModule = {
  id: "core.voice-input",
  activate(ui) {
    ui.listensFor("Ctrl+Shift+Space");
    ui.block({
      id: "voice-input",
      title: "Voice input",
      hint: "Dictate into the message box",
      scope: "thread",
      placement: { slot: "thread.composer", order: -20 },
      icon: MicIcon,
      when: ({ thread }) => !thread.archived,
      chip: VoiceChip,
      render: VoicePanel,
    });
  },
};
