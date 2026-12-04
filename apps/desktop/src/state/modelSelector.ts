import type { ModelInfo, ProviderId, Thread } from "../api/protocol.gen";
import { effortFor, modelOptions } from "./models";
import type { ModelList } from "./store";

export type SelectorItem = {
  /** Unique across groups; what the command list filters and selects by. */
  key: string;
  provider: ProviderId;
  model: string | null;
  label: string;
  detail?: string;
  checked: boolean;
};

export type SelectorGroup = {
  provider: ProviderId;
  name: string;
  /** Choosing from it moves the thread to another agent. */
  switches: boolean;
  loading: boolean;
  error: string | null;
  items: SelectorItem[];
};

type Current = Pick<Thread, "provider" | "model">;

function matches(model: ModelInfo, text: string): boolean {
  return [model.id, model.name].some((field) => field.toLowerCase().includes(text));
}

/**
 * One group per agent, the thread's own first. `typed` (the search text) becomes a model id of
 * the thread's own agent, as the model picker allows, but only when no listed model matches it:
 * otherwise it would outrank the real one. Other agents list only what they offer.
 */
export function selectorGroups(
  providers: readonly { id: ProviderId; name: string }[],
  lists: Readonly<Record<ProviderId, ModelList | undefined>>,
  current: Current,
  typed = "",
): SelectorGroup[] {
  const text = typed.trim().toLowerCase();
  const listed = text !== "" && providers.some((provider) =>
    (lists[provider.id]?.items ?? []).some((model) => matches(model, text)),
  );
  const own = providers.filter((provider) => provider.id === current.provider);
  const others = providers.filter((provider) => provider.id !== current.provider);
  return [...own, ...others].map((provider) => {
    const list = lists[provider.id];
    const switches = provider.id !== current.provider;
    const chosen = switches ? null : (current.model ?? null);
    const options = modelOptions(list?.items ?? [], chosen, switches || listed ? "" : typed);
    return {
      provider: provider.id,
      name: provider.name,
      switches,
      loading: list?.loading ?? true,
      error: list?.error ?? null,
      items: options.map((option) => ({
        key: `${provider.id}/${option.value ?? ""}`,
        provider: provider.id,
        model: option.value,
        label: option.label,
        detail: option.detail,
        checked: !switches && option.value === chosen,
      })),
    };
  });
}

export type AgentChange = { provider: ProviderId; model: string | null; effort: string | null };

/**
 * What `setAgent` is called with, or null when nothing changes. The effort carries over to a
 * model of the same agent that takes it; another agent starts at its default, as its levels differ.
 */
export function agentChange(
  thread: Pick<Thread, "provider" | "model" | "effort">,
  provider: ProviderId,
  model: string | null,
  models: readonly ModelInfo[],
): AgentChange | null {
  if (provider !== thread.provider) return { provider, model, effort: null };
  if (model === (thread.model ?? null)) return null;
  return { provider, model, effort: effortFor(models, model, thread.effort ?? null) };
}
