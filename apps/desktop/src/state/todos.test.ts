import { describe, expect, it } from "vitest";

import type { Thread, Todo } from "../api/protocol.gen";
import { progressLine, progressText, showsTodos, todoProgress, todosOf } from "./todos";

const todo = (text: string, status: Todo["status"]): Todo => ({ text, status });

describe("todos", () => {
  it("counts what is done and names what runs", () => {
    const progress = todoProgress([
      todo("Read the code", "completed"),
      todo("Write the test", "inProgress"),
      todo("Fix it", "pending"),
    ]);
    expect(progress).toEqual({
      done: 1,
      total: 3,
      current: todo("Write the test", "inProgress"),
      finished: false,
    });
    expect(progressText(progress)).toBe("1/3");
    expect(progressLine(progress)).toBe("Write the test");
  });

  it("says how far a list got when nothing runs", () => {
    expect(progressLine(todoProgress([todo("a", "pending"), todo("b", "pending")]))).toBe("Not started");
    expect(progressLine(todoProgress([todo("a", "completed"), todo("b", "pending")]))).toBe("1 to go");
    const finished = todoProgress([todo("a", "completed")]);
    expect(finished.finished).toBe(true);
    expect(progressLine(finished)).toBe("All done");
    expect(todoProgress([]).finished).toBe(false);
    expect(progressLine(todoProgress([]))).toBe("No tasks");
  });

  it("names the entry in progress by its active form", () => {
    const writing = { ...todo("Write the test", "inProgress"), active_form: "Writing the test" };
    expect(progressLine(todoProgress([writing]))).toBe("Writing the test");
    expect(progressLine(todoProgress([{ ...writing, active_form: " " }]))).toBe("Write the test");
  });

  it("hides a finished list once the turn is over", () => {
    const thread = (status: Thread["status"], todos: Todo[]) => ({ id: "t", status, todos }) as Thread;
    const done = [todo("a", "completed")];
    expect(showsTodos(thread("active", done))).toBe(true);
    expect(showsTodos(thread("idle", done))).toBe(false);
    expect(showsTodos(thread("idle", [todo("a", "completed"), todo("b", "pending")]))).toBe(true);
    expect(showsTodos(thread("active", []))).toBe(false);
  });

  it("reads a thread without a list as an empty one", () => {
    expect(todosOf({ id: "t" } as Thread)).toEqual([]);
  });
});
