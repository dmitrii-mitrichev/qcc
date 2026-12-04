import type { PermissionMode } from "../../api/protocol.gen";
import { modeChoices } from "../../state/selectors";
import { store } from "../../state/store";
import { Choice } from "../../ui/kit";
import type { ThreadContext } from "../../ui/registry";
import { CHIP_SELECT } from "./ModelSelect";

export function hasModes({ thread, provider }: ThreadContext): boolean {
  return !thread.archived && (provider?.capabilities.permission_modes ?? []).length > 0;
}

function ModeSelect({ thread, provider, parent, chip }: ThreadContext & { chip: boolean }) {
  const active = thread.status === "active";
  // A child may not run looser than its parent.
  const choices = modeChoices(provider?.capabilities.permission_modes ?? [], parent);
  return (
    <Choice
      size="sm"
      aria-label="Permission mode"
      className={chip ? CHIP_SELECT : undefined}
      value={thread.permission_mode ?? null}
      disabled={active}
      title={
        active
          ? "Changes once the running turn ends"
          : parent
            ? "How much the agent may do unasked; no more than the thread that started it"
            : "How much the agent may do unasked"
      }
      options={
        chip
          ? choices.map((choice) => (choice.value === null ? { ...choice, label: "Default permissions" } : choice))
          : choices
      }
      onChange={(value) => void store().setMode(thread.id, value as PermissionMode | null)}
    />
  );
}

/** Beside the composer, next to the agent and model. */
export function ModeChip(context: ThreadContext) {
  return <ModeSelect {...context} chip />;
}

/** Where the layout puts the block in a tab or panel. */
export function ModePanel(context: ThreadContext) {
  return (
    <div className="flex flex-col gap-1.5 p-2 text-sm">
      <span className="text-muted-foreground">Permission mode</span>
      <ModeSelect {...context} chip={false} />
    </div>
  );
}
