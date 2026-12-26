import { GlobeIcon, ShieldQuestionIcon } from "lucide-react";

import type { Thread } from "../../api/protocol.gen";
import { siteName } from "../../state/browser";
import { useApp } from "../../state/store";
import type { ViewBadge } from "../../ui/registry";
import { useAgentName } from "./AgentOverlay";
import { agentOf, usePages } from "./pages";

/** In the sidebar: the agent of a thread is at its page, or asks for a site. */
export function PageBadge({ thread }: { thread: Thread }) {
  const agent = usePages((state) => agentOf(state, thread.id));
  const name = useAgentName(thread.id);
  if (agent?.question) {
    const title = `${name} asks to use ${siteName(agent.question.site)}`;
    return <ShieldQuestionIcon role="img" aria-label={title} className="size-3.5 text-(--blue)" />;
  }
  if (agent?.control !== "agent") return null;
  return <GlobeIcon role="img" aria-label={`${name} is using its page`} className="size-3 text-muted-foreground" />;
}

/** On the browser's tab, for the thread shown. */
export function usePageMark(): ViewBadge | null {
  const selected = useApp((state) => state.selected) ?? "";
  const agent = usePages((state) => agentOf(state, selected));
  const name = useAgentName(selected);
  if (agent?.question) return { count: 1, tone: "attention", label: `${name} asks to use ${siteName(agent.question.site)}` };
  if (!agent?.control) return null;
  return { count: 0, dot: true, label: agent.control === "agent" ? `${name} is using the page` : "You have the page" };
}
