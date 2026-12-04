import { EyeIcon, HandIcon, PencilIcon, ShieldCheckIcon, ShieldIcon, ShieldOffIcon } from "lucide-react";

import type { PermissionMode } from "../../api/protocol.gen";
import { BARS, type Strength, type Tone } from "../../state/levels";
import { cn } from "@/lib/utils";

/**
 * Literal classes, so Tailwind finds them. Important, as a focused select item recolours all it
 * holds and the marks would lose their tone under the pointer.
 */
const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-muted-foreground!",
  teal: "text-(color:--teal)!",
  blue: "text-(color:--blue)!",
  violet: "text-(color:--violet)!",
  pink: "text-(color:--pink)!",
  green: "text-(color:--green)!",
  yellow: "text-(color:--yellow)!",
  orange: "text-(color:--orange)!",
  red: "text-(color:--red)!",
};

/** The chip takes the tone of what it holds; the risky end is tinted as well. */
const TONE_CHIP: Record<Tone, string> = {
  neutral: "text-muted-foreground",
  teal: "text-(color:--teal) border-(color:--teal)/40",
  blue: "text-(color:--blue) border-(color:--blue)/40",
  violet: "text-(color:--violet) border-(color:--violet)/40",
  pink: "text-(color:--pink) border-(color:--pink)/45",
  green: "text-(color:--green) border-(color:--green)/40",
  yellow: "text-(color:--yellow) border-(color:--yellow)/45",
  orange: "text-(color:--orange) border-(color:--orange)/50 bg-(color:--orange)/8",
  red: "text-(color:--red) border-(color:--red)/60 bg-(color:--red)/12",
};

export function toneText(tone: Tone | undefined): string {
  return TONE_TEXT[tone ?? "neutral"];
}

export function toneChip(tone: Tone | undefined): string {
  return TONE_CHIP[tone ?? "neutral"];
}

/** Rising bars, as many filled as the strength; decoration beside a label that says the same. */
export function LevelBars({ strength, className }: { strength: Strength | null; className?: string }) {
  const filled = strength?.bars ?? 0;
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className={cn("size-3.5 flex-none", toneText(strength?.tone), className)}
    >
      {Array.from({ length: BARS }, (_, index) => {
        const height = 4 + index * 3.5;
        return (
          <rect
            key={index}
            x={1 + index * 3.75}
            y={15 - height}
            width={2.5}
            height={height}
            rx={0.75}
            fill="currentColor"
            opacity={index < filled ? 1 : 0.22}
          />
        );
      })}
    </svg>
  );
}

const MODE_ICONS: Record<PermissionMode, typeof EyeIcon> = {
  "read-only": EyeIcon,
  ask: HandIcon,
  "accept-edits": PencilIcon,
  auto: ShieldCheckIcon,
  full: ShieldOffIcon,
};

/** Each mode its own shape, so the colour is never the only cue. */
export function ModeIcon({ mode, tone, className }: { mode: PermissionMode | null; tone?: Tone; className?: string }) {
  const Icon = mode ? MODE_ICONS[mode] : ShieldIcon;
  return <Icon aria-hidden className={cn("size-3.5 flex-none", toneText(tone), className)} />;
}
