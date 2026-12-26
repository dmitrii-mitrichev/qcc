// What the main process needs of the window while an agent uses a page (`electron/agent.cts`), and
// the focus, which a press of the agent's would take from where the user types.

import { type WindowRequest, browser } from "../../api/browser";
import { providerName, threadTitle } from "../../state/selectors";
import { store } from "../../state/store";
import { showNotification } from "../../api/notifications";
import { siteName } from "../../state/browser";
import { framesDrawn, takePicture } from "./capture";
import { PAGE } from "./keys";
import { isExpanded, makePage, pageFor, setAgent, setAgents, setSize, sleepPage, wakePage } from "./pages";

/** How long a press waits for the user to end a word written with an input method. */
const COMPOSED_MS = 3000;
/** The page takes the focus a moment after the press. */
const TAKEN_TURNS = 20;
const TURN_MS = 2;

let composing = false;
/** The thread whose page is being pressed, and what had the focus before. */
let pressed: { thread: string; kept: Element | null } | null = null;

/** The focus goes there and back within a few frames; nothing in the window is to act on it. */
export const isAgentPressing = (thread: string): boolean => pressed?.thread === thread;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const pageElement = (thread: string) => document.querySelector<HTMLElement>(`[${PAGE}="${CSS.escape(thread)}"]`);

async function holdFocus(thread: string): Promise<void> {
  for (let waited = 0; composing && waited < COMPOSED_MS; waited += 50) await wait(50);
  pressed = { thread, kept: document.activeElement };
}

async function giveFocusBack(thread: string): Promise<void> {
  const kept = pressed?.kept ?? null;
  const page = pageElement(thread);
  try {
    if (!page || kept === page) return;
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
    case "page":
      return pageFor(thread);
    case "make":
      return makePage(thread, request.url);
    case "wake": {
      const shown = wakePage(thread);
      await framesDrawn();
      return shown;
    }
    case "sleep":
      return sleepPage(thread);
    case "size":
      setSize(thread, request.size, isExpanded(thread));
      return framesDrawn();
    case "picture":
      return takePicture(thread, request.box ?? undefined);
    case "hold-focus":
      return holdFocus(thread);
    case "give-focus-back":
      return giveFocusBack(thread);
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
