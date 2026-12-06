import type { ReactNode } from "react";

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** `detail` is a line under the label in the list, not on the closed select. */
export type ChoiceOption = { value: string | null; label: string; icon?: ReactNode; detail?: string };

/** `null` is a value like any other: the "agent default" every list of options starts with. */
export function Choice(props: {
  value: string | null;
  options: readonly ChoiceOption[];
  onChange: (value: string | null) => void;
  disabled?: boolean;
  title?: string;
  size?: "sm" | "default";
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  return (
    <Select
      items={props.options.map((option) => ({
        value: option.value,
        label: option.icon ? <WithIcon option={option} /> : option.label,
      }))}
      value={props.value}
      onValueChange={(value) => props.onChange((value as string | null) ?? null)}
      disabled={props.disabled}
    >
      <SelectTrigger
        id={props.id}
        size={props.size}
        className={props.className}
        title={props.title}
        aria-label={props["aria-label"]}
      >
        <SelectValue />
      </SelectTrigger>
      {/* Descriptions need more room than a narrow trigger gives its list. */}
      <SelectContent
        className={
          props.options.some((option) => option.detail)
            ? "w-max min-w-(--anchor-width) max-w-[min(22rem,var(--available-width))]"
            : undefined
        }
      >
        <SelectGroup>
          {props.options.map((option) => (
            <SelectItem key={option.value ?? ""} value={option.value}>
              {option.detail ? (
                <span className="flex flex-col items-start gap-0.5 py-0.5">
                  {option.icon ? <WithIcon option={option} /> : option.label}
                  <span className="text-xs whitespace-normal text-muted-foreground">{option.detail}</span>
                </span>
              ) : option.icon ? (
                <WithIcon option={option} />
              ) : (
                option.label
              )}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

function WithIcon({ option }: { option: ChoiceOption }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {option.icon}
      <span data-slot="choice-label" className="truncate">
        {option.label}
      </span>
    </span>
  );
}
