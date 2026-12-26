import { describe, expect, it } from "vitest";

import { RAIL_WIDTH, SIDEBAR, SIDE_PANEL_WIDTH, THREAD_MIN, clampWidth, draggedWidth, panelFitsBeside, panelWidth, threadRoom } from "./layout";

describe("side widths", () => {
  it("stay within bounds", () => {
    expect(clampWidth(100, SIDEBAR)).toBe(SIDEBAR.min);
    expect(clampWidth(5000, SIDEBAR)).toBe(SIDEBAR.max);
    expect(clampWidth(300.6, SIDEBAR)).toBe(301);
  });

  it("fall back to the initial width for anything that is not a number", () => {
    expect(clampWidth(undefined, SIDEBAR)).toBe(SIDEBAR.initial);
    expect(clampWidth("300", SIDEBAR)).toBe(SIDEBAR.initial);
    expect(clampWidth(Number.NaN, SIDEBAR)).toBe(SIDEBAR.initial);
  });

  it("follow the pointer from the edge being dragged", () => {
    expect(draggedWidth(280, 280, 330, "right", SIDEBAR)).toBe(330);
    expect(draggedWidth(300, 900, 850, "left", SIDEBAR)).toBe(350);
    expect(draggedWidth(300, 900, 0, "left", SIDEBAR)).toBe(SIDEBAR.max);
  });
});

describe("a side panel", () => {
  it("stands beside the thread by the room that is left, not by the window", () => {
    // Half of a full HD screen: with the list of threads collapsed there is room, with it open there is not.
    expect(panelFitsBeside(threadRoom(960, RAIL_WIDTH))).toBe(true);
    expect(panelFitsBeside(threadRoom(960, SIDEBAR.initial))).toBe(false);
    expect(panelFitsBeside(threadRoom(1280, SIDEBAR.initial))).toBe(true);
    expect(panelFitsBeside(739)).toBe(false);
    expect(panelFitsBeside(740)).toBe(true);
  });

  it("takes half of the room until the user gives it a width", () => {
    expect(panelWidth(null, 1200)).toBe(600);
    // The thread keeps its least width.
    expect(panelWidth(null, 800)).toBe(800 - THREAD_MIN);
    expect(panelWidth(null, 4000)).toBe(SIDE_PANEL_WIDTH.max);
    expect(panelWidth(512, 1200)).toBe(512);
    expect(panelWidth(512, 4000)).toBe(512);
  });

  it("does not squeeze a panel that covers the thread", () => {
    expect(panelWidth(null, 680)).toBe(SIDE_PANEL_WIDTH.initial);
  });
});
