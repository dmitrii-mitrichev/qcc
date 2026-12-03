// The daemon has the last word on an icon; these rules only keep the dialog from sending what it
// would refuse.

import type { IconColor, ProjectIcon } from "../api/protocol.gen";

/** Kept in sync with `DEFAULT_PROJECT_ICON` of the kit. */
const DEFAULT_NAME = "folder-kanban";

/** In Unicode scalar values (the daemon's `ICON_EMOJI_MAX`). */
export const EMOJI_MAX = 16;

export function emojiProblem(text: string): string | null {
  const emoji = text.trim();
  if (!emoji) return "Type or paste an emoji";
  if ([...emoji].length > EMOJI_MAX) return "Too long for an icon";
  if (/[\s\p{Cc}]/u.test(emoji)) return "One emoji, without spaces";
  return null;
}

/** The default icon in no color is no icon at all: the project keeps none. */
function tidy(icon: ProjectIcon): ProjectIcon | null {
  return icon.kind === "lucide" && icon.name === DEFAULT_NAME && !icon.color ? null : icon;
}

export function pickName(current: ProjectIcon | null, name: string): ProjectIcon | null {
  const color = current?.kind === "lucide" ? current.color : null;
  return tidy(color ? { kind: "lucide", name, color } : { kind: "lucide", name });
}

/** No icon becomes the default one in that color; an emoji has its own colors and stays. */
export function pickColor(current: ProjectIcon | null, color: IconColor | null): ProjectIcon | null {
  if (current?.kind === "emoji") return current;
  const name = current?.name ?? DEFAULT_NAME;
  return tidy(color ? { kind: "lucide", name, color } : { kind: "lucide", name });
}

export function pickEmoji(text: string): ProjectIcon | undefined {
  return emojiProblem(text) ? undefined : { kind: "emoji", emoji: text.trim() };
}
