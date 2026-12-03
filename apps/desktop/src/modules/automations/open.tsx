import type { Automation, AutomationId } from "../../api/protocol.gen";
import { store } from "../../state/store";
import { ui } from "../../ui/registry";
import { AutomationDialog } from "./AutomationDialog";

export const AUTOMATIONS_VIEW = "automations";

export function openAutomation(automation?: Automation) {
  ui.showDialog(({ close }) => <AutomationDialog close={close} automation={automation} />);
}

/** Consumed once; see `showAutomation`. */
let focused: AutomationId | null = null;

export function showAutomation(id: AutomationId) {
  focused = id;
  store().openView(AUTOMATIONS_VIEW);
}

/** Asking forgets it. */
export function takeFocus(id: AutomationId): boolean {
  if (focused !== id) return false;
  focused = null;
  return true;
}
