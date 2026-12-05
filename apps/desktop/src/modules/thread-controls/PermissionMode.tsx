import { modeLevelChoices } from "../../state/levels";
import { store } from "../../state/store";
import { ModePicker } from "../../ui/kit";
import type { ThreadContext } from "../../ui/registry";
import { CHIP_SELECT } from "./ModelSelect";

export function hasModes({ thread, provider }: ThreadContext): boolean {
  return !thread.archived && (provider?.capabilities.permission_modes ?? []).length > 0;
}

function ModeSelect({ thread, provider, parent, chip }: ThreadContext & { chip: boolean }) {
  const active = thread.status === "active";
  const current = thread.permission_mode ?? null;
  const modes = provider?.capabilities.permission_modes ?? [];
  // A child may not run looser than its parent.
  const chosen = modeLevelChoices(modes, parent).find((choice) => choice.value === current);
  const what = parent
    ? "How much the agent may do unasked; no more than the thread that started it"
    : "How much the agent may do unasked";
  return (
    <ModePicker
      size="sm"
      aria-label={chosen ? `Permission mode: ${chosen.label}` : "Permission mode"}
      className={chip ? CHIP_SELECT : undefined}
      modes={modes}
      parent={parent}
      defaultLabel={chip ? undefined : "Agent default"}
      value={current}
      disabled={active}
      title={active ? "Changes once the running turn ends" : chosen ? `${chosen.detail}. ${what}` : what}
      onChange={(value) => void store().setMode(thread.id, value)}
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
