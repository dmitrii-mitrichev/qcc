import type { Thread } from "../api/protocol.gen";
import { useUi } from "./registry";
import { cn } from "@/lib/utils";

export function ThreadBadges({ thread, className }: { thread: Thread; className?: string }) {
  const badges = useUi((snapshot) => snapshot.badges).filter((badge) => badge.when?.(thread) ?? true);
  if (badges.length === 0) return null;
  return (
    // Some know only as they draw whether they have anything to say.
    <span className={cn(className ?? "inline-flex shrink-0 items-center gap-1.5", "empty:hidden")}>
      {badges.map((badge) => (
        <badge.render key={badge.id} thread={thread} />
      ))}
    </span>
  );
}
