import type { SecretScope } from "../../api/protocol.gen";
import { ui } from "../../ui/registry";
import { SecretDialog } from "./SecretDialog";

/** Asks for a new secret, its scope picker starting at `initial`. */
export function openSecret(initial?: SecretScope) {
  ui.showDialog(({ close }) => <SecretDialog close={close} initial={initial} />);
}

/** The id of the Secrets tab in a project's dialog. */
export const PROJECT_SECTION = "secrets";
