// The agent's task list: what the thread keeps of it (the latest list the agent
// settled) and how far along it is. Drawn by the `todos` module.

import type { Thread, Todo } from "../api/protocol.gen";

export type TodoProgress = {
  done: number;
  total: number;
  /** The entry the agent works on now; the first one, if it says it works on several. */
  current: Todo | null;
  /** Every entry is done. */
  finished: boolean;
};

/** The thread's latest task list; empty when its agent keeps none. */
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

/**
 * Whether the thread's list is worth showing: it has one, and it is not a list the
 * agent finished in a turn that is over. A finished list says nothing an idle
 * thread does not; while a turn runs the agent may still add to it.
 */
export function showsTodos(thread: Thread): boolean {
  const progress = todoProgress(todosOf(thread));
  return progress.total > 0 && !(progress.finished && thread.status !== "active");
}

/** `3/7`: how many entries are done, out of how many. */
export function progressText(progress: TodoProgress): string {
  return `${progress.done}/${progress.total}`;
}

/** What an entry says it does while in progress: its active form (`Running the tests`), or its text. */
export function doing(todo: Todo): string {
  return todo.active_form?.trim() ? todo.active_form : todo.text;
}

/** One line for where the list stands: what the agent works on, or how far it got. */
export function progressLine(progress: TodoProgress): string {
  if (progress.current) return doing(progress.current);
  if (progress.finished) return "All done";
  if (progress.total === 0) return "No tasks";
  return progress.done === 0 ? "Not started" : `${progress.total - progress.done} to go`;
}
