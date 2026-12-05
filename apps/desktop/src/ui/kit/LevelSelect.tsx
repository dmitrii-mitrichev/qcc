import { useEffect } from "react";

import type { PermissionMode, ProviderId, Thread } from "../../api/protocol.gen";
import { type LevelChoice, effortChoices, modeLevelChoices } from "../../state/levels";
import { store, useApp } from "../../state/store";
import { Choice } from "./Choice";
import { LevelBars, ModeIcon, toneChip } from "./Level";
import { cn } from "@/lib/utils";

type SelectProps = {
  disabled?: boolean;
  title?: string;
  size?: "sm" | "default";
  id?: string;
  className?: string;
  "aria-label"?: string;
};

/** A select of ranked levels: each option with its mark, the closed select in the chosen one's tone. */
export function LevelSelect<V extends string>(
  props: SelectProps & {
    choices: readonly LevelChoice<V>[];
    value: V | null;
    mark: (choice: LevelChoice<V>) => React.ReactNode;
    onChange: (value: V | null) => void;
  },
) {
  const { choices, value, mark, onChange, className, ...select } = props;
  const chosen = choices.find((choice) => choice.value === value);
  return (
    <Choice
      {...select}
      className={cn(className, toneChip(chosen?.strength?.tone))}
      value={value}
      options={choices.map((choice) => ({
        value: choice.value,
        label: choice.label,
        detail: choice.detail,
        icon: mark(choice),
      }))}
      onChange={(next) => onChange(next as V | null)}
    />
  );
}

export const effortMark = (choice: LevelChoice<string>) => <LevelBars strength={choice.strength} />;

export const modeMark = (choice: LevelChoice<PermissionMode>) => (
  <ModeIcon mode={choice.value} tone={choice.strength?.tone} />
);

/** `null` leaves the choice to the agent. Disabled when the model takes no levels. */
export function EffortPicker(
  props: SelectProps & {
    provider: ProviderId | undefined;
    model: string | null;
    value: string | null;
    onChange: (value: string | null) => void;
  },
) {
  const { provider, model, value, onChange, ...select } = props;
  const list = useApp((state) => (provider ? state.models[provider] : undefined));

  useEffect(() => {
    if (provider) void store().loadModels(provider);
  }, [provider]);

  const choices = effortChoices(list?.items ?? [], model, value);
  if (choices.length === 0) {
    return (
      <Choice
        {...select}
        aria-label="Effort"
        className={select.className ?? "w-full"}
        value={null}
        options={[{ value: null, label: list?.loading ? "Asking the agent…" : "Not offered" }]}
        disabled
        title="The agent does not let effort be chosen for this model"
        onChange={onChange}
      />
    );
  }
  return (
    <LevelSelect
      aria-label="Effort"
      {...select}
      className={select.className ?? "w-full"}
      choices={choices}
      value={value}
      mark={effortMark}
      onChange={onChange}
    />
  );
}

/** The modes the agent offers, no looser than `parent`'s; `null` leaves the choice to the agent. */
export function ModePicker(
  props: SelectProps & {
    modes: readonly PermissionMode[];
    parent?: Thread;
    value: PermissionMode | null;
    onChange: (value: PermissionMode | null) => void;
    /** The label of the default where the field's own label does not already say "permissions". */
    defaultLabel?: string;
  },
) {
  const { modes, parent, defaultLabel, ...rest } = props;
  const choices = modeLevelChoices(modes, parent).map((choice) =>
    choice.value === null && defaultLabel ? { ...choice, label: defaultLabel } : choice,
  );
  return <LevelSelect aria-label="Permission mode" {...rest} choices={choices} mark={modeMark} />;
}
