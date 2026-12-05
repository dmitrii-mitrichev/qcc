import type { PermissionMode } from "../../api/protocol.gen";
import { modeLevelChoices } from "../../state/levels";
import { store } from "../../state/store";
import { Choice } from "../../ui/kit";
import { ModeIcon, toneChip } from "../../ui/kit/Level";
import type { ThreadContext } from "../../ui/registry";
import { CHIP_SELECT } from "./ModelSelect";
import { cn } from "@/lib/utils";

export function hasModes({ thread, provider }: ThreadContext): boolean {
  return !thread.archived && (provider?.capabilities.permission_modes ?? []).length > 0;
}

function ModeSelect({ thread, provider, parent, chip }: ThreadContext & { chip: boolean }) {
  const active = thread.status === "active";
  const current = thread.permission_mode ?? null;
  // A child may not run looser than its parent.
  const choices = modeLevelChoices(provider?.capabilities.permission_modes ?? [], parent);
  const chosen = choices.find((choice) => choice.value === current);
  const what = parent
    ? "How much the agent may do unasked; no more than the thread that started it"
    : "How much the agent may do unasked";
  return (
    <Choice
      size="sm"
      aria-label={chosen ? `Permission mode: ${chosen.label}` : "Permission mode"}
      className={chip ? cn(CHIP_SELECT, toneChip(chosen?.strength?.tone)) : undefined}
      value={current}
      disabled={active}
      title={active ? "Changes once the running turn ends" : chosen ? `${chosen.detail}. ${what}` : what}
      options={choices.map((choice) => ({
        value: choice.value,
        label: !chip && choice.value === null ? "Agent default" : choice.label,
        detail: choice.detail,
        icon: <ModeIcon mode={choice.value} tone={choice.strength?.tone} />,
      }))}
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
