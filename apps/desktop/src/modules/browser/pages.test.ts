import { beforeEach, expect, it, vi } from "vitest";

import type { PageAgent } from "../../api/browser";
import { agentOf, handBackNote, leaveHandBackNote, setAgent, setAgents, setHandBackNote, usePages } from "./pages";

const dismiss = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../api/browser", () => ({ browser: { dismiss }, pageOf: () => ({}), profiles: {} }));
// Reads the state as a component would.
vi.mock("react", async (actual) => ({ ...(await actual<object>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get() }));

const user = (dismissible: boolean): PageAgent => ({ thread: "t1", control: "user", cursor: null, presses: 0, question: null, dismissible });
const shown = () => usePages((state) => agentOf(state, "t1"));
const written = () => usePages((state) => handBackNote(state, "t1"));

beforeEach(() => {
  setAgent({ ...user(false), control: null });
  dismiss.mockClear();
});

it("takes the line away at once when nothing is written and nothing of the agent's holds it", () => {
  setAgent(user(false));
  setAgent(user(true));
  expect(shown()).toBeNull();
  expect(dismiss).toHaveBeenCalledWith("t1");
});

it("keeps what is written, and lets go when it is erased and the field left", () => {
  setAgent(user(false));
  setHandBackNote("t1", "signed in");
  setAgent(user(true));
  leaveHandBackNote("t1");
  expect(shown()).not.toBeNull();
  expect(written()).toBe("signed in");
  expect(dismiss).not.toHaveBeenCalled();

  setHandBackNote("t1", "");
  expect(shown()).not.toBeNull();
  leaveHandBackNote("t1");
  expect(shown()).toBeNull();
  expect(dismiss).toHaveBeenCalledOnce();
});

it("keeps the line of a page the agent waits for, empty as it is", () => {
  setAgent(user(false));
  leaveHandBackNote("t1");
  expect(shown()).not.toBeNull();
  expect(dismiss).not.toHaveBeenCalled();
});

it("forgets the note with the line, and judges the agents it starts with the same way", () => {
  setAgent(user(false));
  setHandBackNote("t1", "old");
  setAgent({ ...user(false), control: null });
  expect(written()).toBe("");

  setAgents([user(true)]);
  expect(shown()).toBeNull();
  expect(dismiss).toHaveBeenCalledOnce();
});
