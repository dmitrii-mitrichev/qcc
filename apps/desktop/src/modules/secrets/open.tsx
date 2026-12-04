import type { SecretScope } from "../../api/protocol.gen";
import { ui } from "../../ui/registry";
import { SecretDialog } from "./SecretDialog";

/** With `existing`, asks for a new value of that secret. */
export function openSecret(existing?: { name: string; scope: SecretScope }) {
  ui.showDialog(({ close }) => <SecretDialog close={close} existing={existing} />);
}
