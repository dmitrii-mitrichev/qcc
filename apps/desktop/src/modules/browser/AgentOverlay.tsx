// What is seen over a page while an agent uses it: a frame, its pointer, and who has the page. A
// sheet keeps the user's pointer off the page meanwhile, as two hands on one mouse only fight.

import { HandIcon, MousePointer2Icon } from "lucide-react";
import { useState } from "react";

import { type PageAgent, browser } from "../../api/browser";
import type { Fitted } from "../../state/browser";
import { agentMark } from "../../state/selectors";
import { store, useApp } from "../../state/store";
import { errorMessage } from "../../util/format";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** As the user knows the agent of a thread: by its provider. */
export function useAgentName(threadId: string): string {
  return useApp((state) => {
    const thread = state.threads[threadId];
    return thread ? agentMark(state.allPlugins, thread.provider).name : "The agent";
  });
}

const act = (what: Promise<void>) => void what.catch((error: unknown) => store().showError(errorMessage(error)));

export function AgentSheet({ agent, fitted, onTouch }: { agent: PageAgent; fitted: Fitted; onTouch: () => void }) {
  if (agent.control !== "agent") return null;
  return (
    <div data-slot="agent-sheet" className="absolute inset-0 overflow-hidden" onPointerDown={onTouch}>
      {agent.cursor && <Cursor at={agent.cursor} presses={agent.presses} fitted={fitted} />}
      <div className="absolute inset-0 border-3 border-primary" />
    </div>
  );
}

function Cursor({ at, presses, fitted }: { at: { x: number; y: number }; presses: number; fitted: Fitted }) {
  const left = fitted.left + at.x * fitted.width * fitted.scale;
  const top = fitted.top + at.y * fitted.height * fitted.scale;
  return (
    <div
      aria-hidden
      data-slot="agent-cursor"
      className="absolute top-0 left-0 transition-transform duration-150 ease-out motion-reduce:transition-none"
      style={{ transform: `translate(${left}px, ${top}px)` }}
    >
      {presses > 0 && (
        <span
          key={presses}
          className="absolute -top-3 -left-3 size-6 animate-ping rounded-full bg-primary/50 [animation-iteration-count:1] fill-mode-forwards motion-reduce:hidden"
        />
      )}
      {/* The icon's tip is a little inside its box. */}
      <MousePointer2Icon className="absolute -top-[3px] -left-[3px] size-6 fill-primary stroke-background stroke-[1.5] drop-shadow" />
    </div>
  );
}

/** `touched` goes up when the user tries the page while the agent has it. */
export function AgentPlate({ agent, touched }: { agent: PageAgent; touched: number }) {
  const name = useAgentName(agent.thread);
  const [busy, setBusy] = useState(false);
  const { control, question, thread } = agent;
  if (!control) return null;
  const taken = control === "user";
  const said = taken ? "You have the page" : question ? `${name} waits for your answer` : `${name} is using this page`;
  const press = (what: Promise<void>) => {
    setBusy(true);
    act(what.finally(() => setBusy(false)));
  };
  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 @container flex justify-center">
      <div
        role="status"
        data-slot="agent-plate"
        className="pointer-events-auto flex min-w-0 items-center gap-2.5 rounded-full border bg-popover py-1.5 pr-1.5 pl-3.5 text-sm text-popover-foreground shadow-lg"
      >
        <span aria-hidden className={cn("size-2 flex-none rounded-full", taken ? "border border-muted-foreground" : "bg-primary")} />
        <span className="min-w-0 truncate" title={said}>
          {taken ? said : <>{name}<span className="@max-sm:hidden">{said.slice(name.length)}</span></>}
        </span>
        <Button
          // Anew for each touch, to draw the eye again.
          key={touched}
          variant="outline"
          size="sm"
          className={cn("rounded-full", touched > 0 && !taken && "animate-pulse border-primary [animation-iteration-count:2]")}
          disabled={busy}
          title={taken ? `Let ${name} use the page again` : `${name} can still read the page, but no longer change it`}
          onClick={() => press(taken ? browser.handBack(thread) : browser.takeOver(thread))}
        >
          {!taken && <HandIcon />}
          {taken ? `Hand back to ${name}` : "Take over"}
        </Button>
      </div>
    </div>
  );
}
