import { useEffect, useMemo, useState } from "react";

import type { Thread } from "../../api/protocol.gen";
import { effortOptions } from "../../state/models";
import { type SelectorGroup, type SelectorItem, agentChange, selectorGroups } from "../../state/modelSelector";
import { agentMark, findProvider, pickableProviders, providerName } from "../../state/selectors";
import { store, useApp } from "../../state/store";
import { Choice } from "../../ui/kit";
import { AgentMarkView } from "../../ui/kit/AgentMark";
import type { ThreadContext } from "../../ui/registry";
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorEmpty,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorName,
  ModelSelectorTrigger,
} from "@/components/ai-elements/model-selector";
import { Button } from "@/components/ui/button";
import { Command } from "@/components/ui/command";

const SWITCH_NOTE =
  "Another agent starts its own session in the same directory and is given the conversation so far.";

function lockReason(thread: Thread): string | null {
  if (thread.archived) return "The agent of this archived thread";
  if (thread.status === "active") return "Changes once the running turn ends";
  return null;
}

/** The thread's own agent stays on the list even when its plugin is hidden. */
function useProviders(thread: Thread) {
  const plugins = useApp((state) => state.plugins);
  const allPlugins = useApp((state) => state.allPlugins);
  const settings = useApp((state) => state.settings?.settings);
  return useMemo(() => {
    const shown = pickableProviders(plugins, settings);
    const own = findProvider(allPlugins, thread.provider);
    return own && !shown.some((candidate) => candidate.id === own.id) ? [own, ...shown] : shown;
  }, [plugins, allPlugins, settings, thread.provider]);
}

/** The chip beside the composer: agent and model opening the selector, and the effort beside it. */
export function ModelChip({ thread }: ThreadContext) {
  const allPlugins = useApp((state) => state.allPlugins);
  const list = useApp((state) => state.models[thread.provider]);
  const [open, setOpen] = useState(false);
  const locked = lockReason(thread);

  useEffect(() => {
    void store().loadModels(thread.provider);
  }, [thread.provider]);

  const models = list?.items ?? [];
  const model = thread.model
    ? (models.find((candidate) => candidate.id === thread.model)?.name ?? thread.model)
    : (models.find((candidate) => candidate.is_default)?.name ?? "default model");
  const agent = providerName(allPlugins, thread.provider);

  return (
    <span className="inline-flex items-center gap-1">
      <ModelSelector open={open} onOpenChange={setOpen}>
        <ModelSelectorTrigger
          disabled={locked !== null}
          render={
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={`Agent and model: ${agent}, ${model}`}
              title={locked ?? `${agent} · ${model} — go on with another model or agent`}
              className="max-w-56 bg-card text-muted-foreground"
            />
          }
        >
          <AgentMarkView mark={agentMark(allPlugins, thread.provider)} className="w-4" />
          <span className="truncate">{model}</span>
        </ModelSelectorTrigger>
        <ModelSelectorContent title="Agent and model" showCloseButton={false} className="sm:max-w-md">
          <SelectorBody thread={thread} onChosen={() => setOpen(false)} />
        </ModelSelectorContent>
      </ModelSelector>
      <EffortChip thread={thread} locked={locked} />
    </span>
  );
}

/** The same list where the layout puts the block in a tab or panel instead of a chip. */
export function ModelPanel({ thread }: ThreadContext) {
  return (
    <Command className="h-auto rounded-none! bg-transparent p-0">
      <SelectorBody thread={thread} />
    </Command>
  );
}

function SelectorBody({ thread, onChosen }: { thread: Thread; onChosen?: () => void }) {
  const providers = useProviders(thread);
  const lists = useApp((state) => state.models);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const locked = lockReason(thread);

  useEffect(() => {
    for (const provider of providers) void store().loadModels(provider.id);
  }, [providers]);

  const groups = useMemo(() => selectorGroups(providers, lists, thread, search), [providers, lists, thread, search]);

  const choose = async (item: SelectorItem) => {
    const change = agentChange(thread, item.provider, item.model, lists[item.provider]?.items ?? []);
    if (!change) return onChosen?.();
    setSaving(true);
    const done = await store().setAgent(thread.id, change.provider, change.model, change.effort);
    setSaving(false);
    if (done) onChosen?.();
  };

  return (
    <>
      <ModelSelectorInput placeholder="Search models and agents…" value={search} onValueChange={setSearch} />
      <ModelSelectorList className="max-h-[min(420px,60vh)]">
        <ModelSelectorEmpty>No such model.</ModelSelectorEmpty>
        {groups.map((group) => (
          <ModelSelectorGroup key={group.provider} value={group.provider} heading={<GroupHeading group={group} />}>
            {group.items.map((item) => (
              <ModelSelectorItem
                key={item.key}
                value={item.key}
                keywords={[item.label, item.detail ?? "", group.name]}
                data-checked={item.checked}
                disabled={locked !== null || saving}
                onSelect={() => void choose(item)}
              >
                <ModelSelectorName className="flex min-w-0 flex-col">
                  <span className="truncate">{item.label}</span>
                  {item.detail && <span className="truncate text-xs text-muted-foreground">{item.detail}</span>}
                </ModelSelectorName>
              </ModelSelectorItem>
            ))}
          </ModelSelectorGroup>
        ))}
      </ModelSelectorList>
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">
        {locked ?? (saving ? "Switching…" : SWITCH_NOTE)}
      </p>
    </>
  );
}

function GroupHeading({ group }: { group: SelectorGroup }) {
  const allPlugins = useApp((state) => state.allPlugins);
  const state = group.error ? `could not list models: ${group.error}` : group.loading ? "asking the agent…" : null;
  return (
    <span className="flex items-center gap-1.5">
      <AgentMarkView mark={agentMark(allPlugins, group.provider)} className="w-4" />
      <span>{group.name}</span>
      {group.switches && <span className="font-normal">· switches agent</span>}
      {state && <span className="truncate font-normal">· {state}</span>}
    </span>
  );
}

/** Shown only where the model takes levels, or the thread already has one. */
function EffortChip({ thread, locked }: { thread: Thread; locked: string | null }) {
  const list = useApp((state) => state.models[thread.provider]);
  const current = thread.effort ?? null;
  const options = effortOptions(list?.items ?? [], thread.model ?? null, current);
  if (options.length === 0) return null;
  return (
    <Choice
      size="sm"
      aria-label="Effort"
      className="h-6! gap-1 bg-card px-2 text-xs text-muted-foreground [&_svg:not([class*='size-'])]:size-3"
      value={current}
      disabled={locked !== null}
      title={locked ?? "How hard the agent thinks, from the next message"}
      options={options.map((option) => ({
        value: option.value,
        label: option.value === null ? option.label.replace(/^Agent default/, "Default effort") : `${option.label} effort`,
      }))}
      onChange={(effort) => {
        if (effort !== current) void store().setAgent(thread.id, thread.provider, thread.model ?? null, effort);
      }}
    />
  );
}
