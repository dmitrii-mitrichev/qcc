// What the main process needs of the window while an agent uses a page (`electron/agent.cts`), and
// the focus, which a press of the agent's would take from where the user types.

import { type PageRef, type WindowRequest, browser } from "../../api/browser";
import { providerName, threadTitle } from "../../state/selectors";
import { store } from "../../state/store";
import { showNotification } from "../../api/notifications";
import { type PageId, pageId, pageRef, siteName } from "../../state/browser";
import { framesDrawn, takePicture } from "./capture";
import { PAGE } from "./keys";
import { adoptPage, closeForAgent, isExpanded, makePage, pagesFor, setAgent, setAgents, setSize, sleepPage, wakePage } from "./pages";

/** How long a press waits for the user to end a word written with an input method. */
const COMPOSED_MS = 3000;
/** The page takes the focus a moment after the press. */
const TAKEN_TURNS = 20;
const TURN_MS = 2;

let composing = false;
/** The page that is being pressed, and what had the focus before. */
let pressed: { id: PageId; kept: Element | null } | null = null;

/** The focus goes there and back within a few frames; nothing in the window is to act on it. */
export const isAgentPressing = (id: PageId): boolean => pressed?.id === id;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const pageElement = (id: PageId) => document.querySelector<HTMLElement>(`[${PAGE}="${CSS.escape(id)}"]`);

/** Resolves to the page the user types in, if it is one. */
async function holdFocus(id: PageId): Promise<PageRef | null> {
  for (let waited = 0; composing && waited < COMPOSED_MS; waited += 50) await wait(50);
  const kept = document.activeElement;
  pressed = { id, kept };
  const typedIn = kept?.getAttribute(PAGE) ?? null;
  return typedIn === null || typedIn === id ? null : pageRef(typedIn);
}

/** How long a key may take that was pressed while the focus was on its way. */
const ON_ITS_WAY_MS = 150;

/** What the user types while the focus passes through the window comes to it, where nobody waits for it. */
function passKeysOn(page: HTMLElement): void {
  const ref = pageRef(page.getAttribute(PAGE)!);
  const pass = (event: KeyboardEvent) => {
    const { key, shiftKey, ctrlKey, metaKey, altKey, isTrusted, target } = event;
    // The window's own shortcuts work wherever they are pressed.
    if (!isTrusted || ctrlKey || metaKey || altKey || target !== document.body) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    browser.press(ref, key, shiftKey).catch((error) => console.error("a key for the page:", error));
  };
  window.addEventListener("keydown", pass, true);
  setTimeout(() => window.removeEventListener("keydown", pass, true), ON_ITS_WAY_MS);
}

/**
 * From one page to another the focus does not come by itself: Chromium gives it to a page only from
 * the document around it, which has to have it first (see researches/in-app-browser.md).
 */
function focusThroughWindow(page: HTMLElement): void {
  passKeysOn(page);
  const step = document.createElement("span");
  step.tabIndex = -1;
  step.style.cssText = "position:fixed;opacity:0";
  document.body.append(step);
  step.focus({ preventScroll: true });
  page.focus({ preventScroll: true });
  step.remove();
}

async function giveFocusBack(id: PageId): Promise<void> {
  const kept = pressed?.kept ?? null;
  const page = pageElement(id);
  try {
    if (!page || kept === page) return;
    if (kept instanceof HTMLElement && kept.hasAttribute(PAGE)) {
      focusThroughWindow(kept);
      return;
    }
    for (let turn = 0; turn < TAKEN_TURNS; turn++) {
      if (document.activeElement === page) {
        if (kept instanceof HTMLElement && kept !== document.body && kept.isConnected) kept.focus({ preventScroll: true });
        else page.blur();
      } else if (turn > 2 && document.hasFocus()) {
        break;
      }
      await wait(TURN_MS);
    }
  } finally {
    pressed = null;
  }
}

async function serve(request: WindowRequest): Promise<unknown> {
  const { thread } = request;
  switch (request.ask) {
    case "pages":
      return pagesFor(thread);
    case "make":
      return makePage(thread, request.page, request.url);
    case "adopt":
      return adoptPage(thread, request.contents, request.own);
    case "close":
      return closeForAgent(request);
  }
  const id = pageId(request);
  switch (request.ask) {
    case "wake": {
      const shown = wakePage(id);
      await framesDrawn();
      return shown;
    }
    case "sleep":
      return sleepPage(id);
    case "size":
      setSize(id, request.size, isExpanded(thread));
      return framesDrawn();
    case "picture":
      return takePicture(id, request.box ?? undefined);
    case "hold-focus":
      return holdFocus(id);
    case "give-focus-back":
      return giveFocusBack(id);
  }
}

/** A question waits for the user, who may be elsewhere. */
function tellOfQuestion(threadId: string, site: string): void {
  const { threads, plugins, selected } = store().getState();
  const looking = document.visibilityState === "visible" && document.hasFocus() && selected === threadId;
  // Who has turned off the plugins that notify wants no notifications.
  if (looking || !plugins.some((plugin) => plugin.permissions.notifications)) return;
  const thread = threads[threadId];
  if (!thread) return;
  showNotification(threadTitle(thread), `${providerName(plugins, thread.provider)} wants to use ${siteName(site)}`, threadId).catch(
    (error: unknown) => console.warn("cannot show a notification", error),
  );
}

/** Returns how to stop. */
export function startAgents(): () => void {
  const known = new Set<number>();
  const stops = [
    browser.serve(serve),
    browser.onAgent((agent) => {
      setAgent(agent);
      if (!agent.question || known.has(agent.question.id)) return;
      known.add(agent.question.id);
      tellOfQuestion(agent.thread, agent.question.site);
    }),
  ];
  browser.agents().then(setAgents, (error) => console.error("agents of the browser:", error));

  const listen = (type: string, handler: (event: Event) => void) => {
    window.addEventListener(type, handler, true);
    stops.push(() => window.removeEventListener(type, handler, true));
  };
  listen("compositionstart", () => (composing = true));
  listen("compositionend", () => (composing = false));
  for (const type of ["focus", "blur", "focusin", "focusout"]) {
    // A menu or a dialog would take it for the user leaving, and close.
    listen(type, (event) => pressed && event.stopImmediatePropagation());
  }
  return () => stops.forEach((stop) => stop());
}
