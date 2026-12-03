import type { Thread, Todo } from "../api/protocol.gen";

export type TodoProgress = {
  done: number;
  total: number;
  /** The entry the agent works on now; the first one, if it says it works on several. */
  current: Todo | null;
  finished: boolean;
};

export function todosOf(thread: Thread): readonly Todo[] {
  return thread.todos ?? [];
}

export function todoProgress(todos: readonly Todo[]): TodoProgress {
  const done = todos.filter((todo) => todo.status === "completed").length;
  return {
    done,
    total: todos.length,
    current: todos.find((todo) => todo.status === "inProgress") ?? null,
    finished: todos.length > 0 && done === todos.length,
  };
}

/** A list the agent finished in a turn that is over says nothing an idle thread does not. */
export function showsTodos(thread: Thread): boolean {
  const progress = todoProgress(todosOf(thread));
  return progress.total > 0 && !(progress.finished && thread.status !== "active");
}

export function progressText(progress: TodoProgress): string {
  return `${progress.done}/${progress.total}`;
}

export function doing(todo: Todo): string {
  return todo.active_form?.trim() ? todo.active_form : todo.text;
}

export function progressLine(progress: TodoProgress): string {
  if (progress.current) return doing(progress.current);
  if (progress.finished) return "All done";
  if (progress.total === 0) return "No tasks";
  return progress.done === 0 ? "Not started" : `${progress.total - progress.done} to go`;
}
