// What an agent does to a page, over the DevTools protocol. Input goes in where the user's own
// would, so the page cannot tell it apart (`isTrusted`). What fails is said for the agent to read,
// and never with words of the page.

import type { Command, Direction, Until } from "./commands.cjs";
import type { Box } from "./inspect.cjs";
import { type AxNode, type Tree, Refs, snapshotText, stale } from "./snapshot.cjs";

export type KeyEvent = { type: "keyDown" | "keyUp" | "char"; keyCode: string; modifiers: Modifier[] };
export type Modifier = "control" | "shift" | "alt" | "meta";

/** A page as this file needs it; `Guest` is one. */
export interface Drivable {
  /** The answers are Chromium's, and typed where they are read. */
  cdp(method: string, params?: Record<string, unknown>, limitMs?: number): Promise<any>;
  /** Evaluates in a world the page's scripts do not see. */
  ask(code: string): Promise<unknown>;
  /** Straight into the page, whatever has the focus in the window. */
  key(event: KeyEvent): void;
  insertText(text: string): Promise<void>;
  isLoading(): boolean;
}

export type Point = { x: number; y: number };

const MAX_ANSWER = 20_000;
const POLL_MS = 120;

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export function cutAnswer(text: string): { text: string; cut: boolean } {
  return text.length > MAX_ANSWER ? { text: text.slice(0, MAX_ANSWER), cut: true } : { text, cut: false };
}

const isGone = (error: unknown): boolean =>
  /No node|Could not find node|not find object|Node is detached|does not belong|No object/i.test(String((error as Error)?.message ?? error));

/** What `code`, a function's text, returns for an element; `this` is the element. */
async function call<T>(page: Drivable, ref: string, node: number, code: string, ...args: unknown[]): Promise<T> {
  try {
    const { object } = await page.cdp("DOM.resolveNode", { backendNodeId: node, objectGroup: "qcc" });
    const { result, exceptionDetails } = await page.cdp("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: code,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      userGesture: true,
    });
    if (exceptionDetails) throw "the page got in the way of this";
    return result.value as T;
  } catch (error) {
    if (isGone(error)) throw stale(ref);
    throw error;
  }
}

export async function viewport(page: Drivable): Promise<{ width: number; height: number }> {
  const [width, height] = (await page.ask("[innerWidth, innerHeight]")) as [number, number];
  return { width: Math.max(1, Number(width)), height: Math.max(1, Number(height)) };
}

/** Brings an element into view; its box and a point of it to click, in the page's pixels. */
export async function locate(page: Drivable, refs: Refs, named: string): Promise<{ box: Box; at: Point; ref: string; node: number }> {
  const { node } = refs.find(named);
  const ref = /e\d+/.exec(named)![0];
  const connected = await call<boolean>(page, ref, node, "function () { return this.isConnected; }");
  if (!connected) throw stale(ref);
  const notSeen = `${ref} is not visible: it has no size or is hidden`;
  try {
    await page.cdp("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
  } catch (error) {
    if (isGone(error)) throw stale(ref);
    throw notSeen;
  }
  const { quads } = (await page.cdp("DOM.getContentQuads", { backendNodeId: node }).catch(() => ({ quads: [] }))) as { quads: number[][] };
  const { width, height } = await viewport(page);
  const boxes = quads
    .map((quad) => {
      const xs = quad.filter((_, index) => index % 2 === 0);
      const ys = quad.filter((_, index) => index % 2 === 1);
      const [left, top] = [Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys))];
      return { x: left, y: top, width: Math.min(width, Math.max(...xs)) - left, height: Math.min(height, Math.max(...ys)) - top };
    })
    .filter((box) => box.width >= 1 && box.height >= 1);
  // A link over two lines has two quads, and the middle between them may be neither.
  const first = boxes[0];
  if (!first) throw notSeen;
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const box = {
    x: left,
    y: top,
    width: Math.max(...boxes.map((each) => each.x + each.width)) - left,
    height: Math.max(...boxes.map((each) => each.y + each.height)) - top,
  };
  return { box, at: { x: first.x + first.width / 2, y: first.y + first.height / 2 }, ref, node };
}

/** Whether a click at the point would reach the element rather than something over it. */
export async function assertUncovered(page: Drivable, { ref, node, at }: { ref: string; node: number; at: Point }): Promise<void> {
  const reached = await call<boolean>(
    page,
    ref,
    node,
    `function (x, y) {
      if (window.top !== window) return true;
      let hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot?.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
      if (!hit) return false;
      const up = (from, to) => { for (let at = from; at; at = at.parentNode ?? at.host) if (at === to) return true; return false; };
      const label = hit.closest?.("label");
      return up(hit, this) || up(this, hit) || (label != null && label.control === this);
    }`,
    at.x,
    at.y,
  );
  if (!reached) throw `${ref} is covered by something else, such as a dialog. Take a screenshot or a snapshot to see what`;
}

export async function movePointer(page: Drivable, at: Point): Promise<void> {
  await page.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
}

export async function click(page: Drivable, at: Point, button: "left" | "right", times: number): Promise<void> {
  const buttons = button === "left" ? 1 : 2;
  for (let clickCount = 1; clickCount <= times; clickCount++) {
    await page.cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button, buttons, clickCount });
    // A dialog the click opens holds this up until it is answered.
    await page.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button, buttons: 0, clickCount }, 10_000);
  }
}

const KEYS: Record<string, string> = {
  enter: "Return", return: "Return", escape: "Escape", esc: "Escape", tab: "Tab", backspace: "Backspace", delete: "Delete",
  insert: "Insert", space: "Space", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown", arrowup: "Up", up: "Up",
  arrowdown: "Down", down: "Down", arrowleft: "Left", left: "Left", arrowright: "Right", right: "Right",
};
const MODIFIERS: Record<string, Modifier> = {
  control: "control", ctrl: "control", shift: "shift", alt: "alt", option: "alt", meta: "meta", cmd: "meta", command: "meta",
};
/** What a key writes besides being pressed. */
const CHARS: Record<string, string> = { Return: "\r", Space: " " };

/** `Enter`, `a`, `Control+Shift+K`, `+`. */
export function keyEvents(named: string): KeyEvent[] {
  const parts = named === "+" ? ["+"] : named.endsWith("++") ? [...named.slice(0, -2).split("+"), "+"] : named.split("+");
  const last = parts.pop() ?? "";
  const modifiers = parts.map((part) => MODIFIERS[part.trim().toLowerCase()]);
  const name = last.length === 1 ? last : (KEYS[last.trim().toLowerCase()] ?? /^f([1-9]|1\d|2[0-4])$/i.exec(last)?.[0].toUpperCase());
  if (!name || modifiers.some((modifier) => !modifier)) {
    throw `no such key: ${JSON.stringify(named.slice(0, 40))}. Keys are Enter, Escape, Tab, ArrowDown, F5, a, Control+K and the like`;
  }
  const held = modifiers as Modifier[];
  if (/^[A-Z]$/.test(name) && held.length === 0) held.push("shift");
  const char = CHARS[name] ?? (name.length === 1 ? name : null);
  const writes = char !== null && !held.some((modifier) => modifier !== "shift");
  return [
    { type: "keyDown", keyCode: name, modifiers: held },
    ...(writes ? [{ type: "char" as const, keyCode: char, modifiers: held }] : []),
    { type: "keyUp", keyCode: name, modifiers: held },
  ];
}

export async function pressKey(page: Drivable, key: string): Promise<void> {
  for (const event of keyEvents(key)) page.key(event);
  // They are on their way to the page's process; an answer from it says they have come.
  await page.ask("1").catch(() => {});
}

export async function focus(page: Drivable, refs: Refs, named: string): Promise<{ ref: string; node: number }> {
  const { node } = refs.find(named);
  const ref = /e\d+/.exec(named)![0];
  try {
    await page.cdp("DOM.focus", { backendNodeId: node });
  } catch (error) {
    if (isGone(error)) throw stale(ref);
    throw `${ref} cannot have the focus`;
  }
  return { ref, node };
}

/** Whether the field holds what was typed is all that is told about its value. */
export async function type(page: Drivable, refs: Refs, { element, text, append }: Extract<Command, { do: "type" }>): Promise<boolean> {
  const { ref, node } = await focus(page, refs, element);
  const kind = await call<"text" | "set" | "none" | "locked">(
    page,
    ref,
    node,
    `function (append) {
      const field = this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement;
      if (!field && !this.isContentEditable) return "none";
      if (field && (this.disabled || this.readOnly)) return "locked";
      if (field && /^(checkbox|radio|file|submit|button|reset|image)$/.test(this.type)) return "none";
      if (field && /^(date|time|month|week|datetime-local|color|range)$/.test(this.type)) return "set";
      if (field) {
        if (!append) this.select();
        else if (this.type !== "number" && this.type !== "email") this.setSelectionRange(this.value.length, this.value.length);
        else { const held = this.value; this.value = ""; this.value = held; }
        return "text";
      }
      const range = document.createRange();
      range.selectNodeContents(this);
      if (append) range.collapse(false);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return "text";
    }`,
    append === true,
  );
  if (kind === "none") throw `${ref} is not a field to type in`;
  if (kind === "locked") throw `${ref} is disabled or read-only`;
  if (kind === "set") {
    return call<boolean>(
      page,
      ref,
      node,
      `function (text) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(this, text);
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
        return this.value === text;
      }`,
      text,
    );
  }
  if (text !== "") await page.insertText(text);
  else if (!append) await pressKey(page, "Backspace");
  await page.ask("1").catch(() => {});
  return call<boolean>(
    page,
    ref,
    node,
    `function (text, append) {
      const held = (this.value ?? this.innerText).replace(/\\s+/g, " ").trim();
      const typed = text.replace(/\\s+/g, " ").trim();
      return append ? held.endsWith(typed) : held === typed;
    }`,
    text,
    append === true,
  ).catch(() => false);
}

/** Set by script: the list of a drop-down is a window of the system's, out of reach of the page's input. */
export async function select(page: Drivable, refs: Refs, { element, option }: Extract<Command, { do: "select" }>): Promise<void> {
  const { node } = refs.find(element);
  const ref = /e\d+/.exec(element)![0];
  const outcome = await call<"done" | "other" | "none" | "locked">(
    page,
    ref,
    node,
    `function (wanted) {
      if (!(this instanceof HTMLSelectElement)) return "other";
      if (this.disabled) return "locked";
      const same = (text) => text.replace(/\\s+/g, " ").trim() === wanted.replace(/\\s+/g, " ").trim();
      const options = [...this.options].filter((each) => !each.disabled);
      const found = options.find((each) => same(each.label) || same(each.text)) ?? options.find((each) => each.value === wanted);
      if (!found) return "none";
      if (this.multiple) found.selected = !found.selected;
      else this.selectedIndex = found.index;
      this.dispatchEvent(new Event("input", { bubbles: true }));
      this.dispatchEvent(new Event("change", { bubbles: true }));
      return "done";
    }`,
    option,
  );
  if (outcome === "other") throw `${ref} is not a plain drop-down. Click it, take a snapshot and click the option`;
  if (outcome === "locked") throw `${ref} is disabled`;
  if (outcome === "none") throw `${ref} has no such option. \`qcc browser snapshot ${ref}\` lists them`;
}

/** Where the page stands afterwards, in qcc's words. */
export async function scroll(page: Drivable, at: Point | null, direction: Direction, amount: number | null): Promise<string> {
  const { width, height } = await viewport(page);
  const vertical = direction === "up" || direction === "down";
  const along = vertical ? height : width;
  const by = Math.min(amount ?? Math.round(along * 0.8), 100_000) * (direction === "up" || direction === "left" ? -1 : 1);
  await page.cdp("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...(at ?? { x: width / 2, y: height / 2 }),
    deltaX: vertical ? 0 : by,
    deltaY: vertical ? by : 0,
  });
  const where = async () => String(await page.ask("[scrollX, scrollY].map(Math.round).join()"));
  // Pages may scroll smoothly.
  let last = "";
  for (let turn = 0; turn < 12; turn++) {
    await sleep(70);
    const now = await where();
    if (turn > 1 && now === last) break;
    last = now;
  }
  const [top, whole] = (await page.ask("[scrollY, document.scrollingElement?.scrollHeight ?? innerHeight].map(Math.round)")) as number[];
  return `The page shows ${Number(top)} to ${Math.min(Number(top) + height, Number(whole))} of ${Number(whole)} px`;
}

const until = (wanted: Until): string => {
  if (wanted.for === "text") return `(document.body?.innerText ?? "").replace(/\\s+/g, " ").includes(${JSON.stringify(wanted.text.replace(/\s+/g, " "))})`;
  if (wanted.for === "gone") return `!(document.body?.innerText ?? "").replace(/\\s+/g, " ").includes(${JSON.stringify(wanted.text.replace(/\s+/g, " "))})`;
  if (wanted.for === "selector") {
    return `[...document.querySelectorAll(${JSON.stringify(wanted.selector)})].some((each) => each.checkVisibility({ visibilityProperty: true }) && each.getClientRects().length > 0)`;
  }
  return "true";
};

/** False when the time is out first. */
export async function waitFor(page: Drivable, wanted: Until, deadline: number, failed: () => boolean): Promise<boolean> {
  if (wanted.for === "selector") {
    const known = await page.ask(`(() => { try { document.createDocumentFragment().querySelector(${JSON.stringify(wanted.selector)}); return true; } catch { return false; } })()`);
    if (known === false) throw "that is not a CSS selector";
  }
  while (true) {
    // A page on its way elsewhere answers nothing, or for the one it leaves.
    const there = !failed() && (!page.isLoading() || wanted.for === "text" || wanted.for === "selector");
    if (there && (await page.ask(until(wanted)).catch(() => false)) === true) return true;
    if (performance.now() + POLL_MS > deadline) return false;
    await sleep(POLL_MS);
  }
}

export async function evaluate(page: Drivable, code: string, limitMs: number): Promise<{ text: string; failed: boolean }> {
  const expression = `(async () => (${code}\n))()`;
  // Compiled first: whether it is an expression must not be found out by running it.
  await page.cdp("Runtime.enable");
  const { exceptionDetails: wrong } = await page
    .cdp("Runtime.compileScript", { expression, sourceURL: "", persistScript: false })
    .finally(() => page.cdp("Runtime.disable").catch(() => {}));
  const { result, exceptionDetails } = await page.cdp(
    "Runtime.evaluate",
    { expression: wrong ? `(async () => {${code}\n})()` : expression, awaitPromise: true, userGesture: true, timeout: limitMs, objectGroup: "qcc" },
    limitMs,
  );
  if (exceptionDetails) {
    return { text: String(exceptionDetails.exception?.description ?? exceptionDetails.exception?.value ?? exceptionDetails.text), failed: true };
  }
  if (result.type === "string") return { text: result.value, failed: false };
  if (!result.objectId) return { text: String(result.unserializableValue ?? result.value), failed: false };
  const { result: said } = await page.cdp("Runtime.callFunctionOn", {
    objectId: result.objectId,
    functionDeclaration: `function () {
      if (this instanceof Element) return this.outerHTML;
      if (this instanceof Error) return String(this.stack ?? this);
      const seen = new Set();
      try {
        const json = JSON.stringify(this, (_, value) => {
          if (typeof value === "bigint") return String(value);
          if (value instanceof Node) return "<" + value.nodeName.toLowerCase() + ">";
          if (value && typeof value === "object") { if (seen.has(value)) return "[seen above]"; seen.add(value); }
          return value;
        }, 2);
        return json ?? String(this);
      } catch { return String(this); }
    }`,
    returnByValue: true,
  });
  return { text: String(said.value), failed: false };
}

type FrameTree = { frame: { id: string; url: string; securityOrigin?: string }; childFrames?: FrameTree[] };

/** `mayRead`: whether the agent may use the site of a frame. */
export async function snapshot(
  page: Drivable,
  refs: Refs,
  named: string | null,
  mayRead: (url: string) => boolean,
): Promise<{ text: string; cut: boolean }> {
  const only = named === null ? null : refs.find(named).node;
  const { frameTree } = (await page.cdp("Page.getFrameTree")) as { frameTree: FrameTree };
  const { documents, strings } = (await page.cdp("DOMSnapshot.captureSnapshot", { computedStyles: [] }, 10_000)) as {
    documents: {
      nodes: { backendNodeId?: number[]; nodeName?: number[]; isClickable?: { index: number[] } };
      layout: { nodeIndex: number[]; bounds: number[][] };
    }[];
    strings: string[];
  };
  const clickable = new Set<number>();
  for (const { nodes, layout } of documents) {
    const drawn = new Set(layout.nodeIndex.filter((_, at) => (layout.bounds[at]?.[2] ?? 0) > 0 && (layout.bounds[at]?.[3] ?? 0) > 0));
    for (const index of nodes.isClickable?.index ?? []) {
      const node = nodes.backendNodeId?.[index];
      // A label only passes the click on to its field, which has a line of its own.
      const label = strings[nodes.nodeName?.[index] ?? -1] === "LABEL";
      if (node !== undefined && drawn.has(index) && !label) clickable.add(node);
    }
  }
  const treeOf = async ({ frame, childFrames = [] }: FrameTree): Promise<Tree> => {
    const { nodes } = (await page.cdp("Accessibility.getFullAXTree", { frameId: frame.id }, 10_000)) as { nodes: AxNode[] };
    const frames = new Map<number, Tree>();
    for (const child of childFrames) {
      // A frame written in place has the origin of what wrote it.
      const site = /^https?:/.test(child.frame.url) ? child.frame.url : (child.frame.securityOrigin ?? "");
      if (!mayRead(site.startsWith("http") ? site : frame.url)) continue;
      const owner = (await page.cdp("DOM.getFrameOwner", { frameId: child.frame.id }).catch(() => null)) as { backendNodeId: number } | null;
      if (owner) frames.set(owner.backendNodeId, await treeOf(child).catch(() => ({ nodes: [], clickable, frames: new Map() })));
    }
    return { nodes, clickable, frames };
  };
  const taken = snapshotText(await treeOf(frameTree), refs, only);
  if (taken.text === "" && named !== null) throw `${/e\d+/.exec(named)![0]} has nothing a screen reader would find. Take a screenshot of it`;
  return taken;
}
