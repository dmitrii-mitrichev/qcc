// The agent's task list (Claude Code's todos, Codex's plan, an ACP agent's plan):
// pinned over the composer while the agent works through it, counted wherever the
// thread is listed, and kept in the timeline each time the agent changes it.

import { ListChecksIcon } from "lucide-react";

import { todosOf } from "../../state/todos";
import type { UiModule } from "../../ui/registry";
import { TodoBadge, TodoPanel, TodoSummary, TodosItem } from "./TodoList";

export const todosModule: UiModule = {
  id: "todos",
  activate(ui) {
    ui.block({
      id: "todos.list",
      title: "Tasks",
      hint: "The agent's task list and how far it got",
      scope: "thread",
      placement: { slot: "thread.dock", order: 0 },
      icon: ListChecksIcon,
      when: ({ thread }) => todosOf(thread).length > 0,
      render: TodoPanel,
      summary: TodoSummary,
    });
    ui.threadBadge({
      id: "todos.progress",
      order: 0,
      when: (thread) => todosOf(thread).length > 0,
      render: TodoBadge,
    });
    ui.itemRenderer("todos", TodosItem);
  },
};
