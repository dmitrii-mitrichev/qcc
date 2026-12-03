// The agent's task list (Claude Code's todos, Codex's plan, an ACP agent's plan).

import { ListChecksIcon } from "lucide-react";

import { showsTodos } from "../../state/todos";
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
      when: ({ thread }) => showsTodos(thread),
      render: TodoPanel,
      summary: TodoSummary,
    });
    ui.threadBadge({
      id: "todos.progress",
      order: 0,
      when: showsTodos,
      render: TodoBadge,
    });
    ui.itemRenderer("todos", TodosItem);
  },
};
