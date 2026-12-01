import { ChevronDownIcon, CircleCheckIcon, CircleDotIcon, CircleIcon, ListChecksIcon } from "lucide-react";
import { useState } from "react";

import type { Thread, Todo } from "../../api/protocol.gen";
import { progressLine, progressText, todoProgress, todosOf } from "../../state/todos";
import { ItemTrace } from "../../ui/kit";
import type { ItemRendererProps, ThreadContext } from "../../ui/registry";
import { readText, saveText } from "../../util/storage";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

/** The entries one under another: the one in progress stands out, those done are struck through. */
export function TodoChecklist({ todos }: { todos: readonly Todo[] }) {
  return (
    <ul className="flex flex-col gap-0.5 text-sm">
      {todos.map((todo, index) => (
        <li
          // Entries have no ids, and the agent rewrites the list whole: their place is theirs.
          key={index}
          className={cn(
            "flex items-start gap-2 rounded-md px-1.5 py-0.5",
            todo.status === "inProgress" && "bg-accent font-medium text-foreground",
            todo.status === "completed" && "text-muted-foreground line-through",
          )}
        >
          <TodoMark status={todo.status} />
          <span className="min-w-0 break-words">{todo.text}</span>
        </li>
      ))}
    </ul>
  );
}

function TodoMark({ status }: { status: Todo["status"] }) {
  const className = "mt-0.5 size-4 shrink-0";
  switch (status) {
    case "completed":
      return <CircleCheckIcon className={cn(className, "text-muted-foreground")} aria-label="Done" />;
    case "inProgress":
      return <CircleDotIcon className={cn(className, "text-primary")} aria-label="In progress" />;
    case "pending":
      return <CircleIcon className={cn(className, "text-muted-foreground/60")} aria-label="To do" />;
  }
}

// Whether the pinned list is unfolded; one choice for every thread.
const OPEN = "qcc.todos.open";

/**
 * The thread's task list pinned over the composer: a line with how far the agent got
 * and what it works on, unfolding into the whole list.
 */
export function TodoPanel({ thread }: ThreadContext) {
  const [chosen, setChosen] = useState(() => readText(OPEN) !== "false");
  // A list worked through is folded until asked for; that is not the user's choice for the next one.
  const [finishedOpen, setFinishedOpen] = useState(false);
  const todos = todosOf(thread);
  const progress = todoProgress(todos);
  const open = progress.finished ? finishedOpen : chosen;
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        if (progress.finished) {
          setFinishedOpen(next);
          return;
        }
        setChosen(next);
        saveText(OPEN, String(next));
      }}
      className="rounded-lg border bg-card"
    >
      <CollapsibleTrigger className="group/todos flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-sm">
        <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="font-medium">Tasks</span>
        <span className="text-muted-foreground tabular-nums">{progressText(progress)}</span>
        <Progress
          value={progress.total ? (progress.done / progress.total) * 100 : 0}
          aria-label="Tasks done"
          className="w-16 shrink-0"
        />
        {/* Folded, the line says what the agent works on; unfolded, the list does. */}
        {!open && <span className="min-w-0 truncate text-muted-foreground">{progressLine(progress)}</span>}
        <ChevronDownIcon className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]/todos:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="max-h-56 overflow-y-auto px-1.5 pb-1.5">
        <TodoChecklist todos={todos} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The list's face as a chip beside the composer, if the user moves it there. */
export function TodoSummary({ thread }: ThreadContext) {
  return (
    <>
      <ListChecksIcon /> {progressText(todoProgress(todosOf(thread)))}
    </>
  );
}

/** How far the agent got, where the thread is listed. */
export function TodoBadge({ thread }: { thread: Thread }) {
  const progress = todoProgress(todosOf(thread));
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 text-xs tabular-nums text-muted-foreground",
        progress.finished && "text-muted-foreground/60",
      )}
      title={`Tasks: ${progressText(progress)} done · ${progressLine(progress)}`}
    >
      <ListChecksIcon className="size-3" />
      {progressText(progress)}
    </span>
  );
}

/** The list as the agent set it at one point of the timeline, folded to its count. */
export function TodosItem({ item, timing }: ItemRendererProps) {
  if (item.type !== "todos") return null;
  const progress = todoProgress(item.todos);
  return (
    <ItemTrace
      icon={<ListChecksIcon />}
      title="Updated the task list"
      hint={progressLine(progress)}
      description={progressText(progress)}
      status={item.status}
      timing={timing}
    >
      {item.todos.length > 0 ? <TodoChecklist todos={item.todos} /> : null}
    </ItemTrace>
  );
}
