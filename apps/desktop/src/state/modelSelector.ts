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
  /** False until the agent is asked for its models; see `providersToList`. */
  asked: boolean;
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
 * the thread's own agent, as the model picker allows, but only once every agent has answered and
 * none lists a model that matches it: otherwise it would outrank the real one, or stand alone for
 * the moment before the matching one arrives. Other agents list only what they offer.
 */
export function selectorGroups(
  providers: readonly { id: ProviderId; name: string }[],
  lists: Readonly<Record<ProviderId, ModelList | undefined>>,
  current: Current,
  typed = "",
): SelectorGroup[] {
  const text = typed.trim().toLowerCase();
  const settled = providers.every((provider) => lists[provider.id] && !lists[provider.id]?.loading);
  const listed = text !== "" && providers.some((provider) =>
    (lists[provider.id]?.items ?? []).some((model) => matches(model, text)),
  );
  const offerTyped = settled && !listed;
  const own = providers.filter((provider) => provider.id === current.provider);
  const others = providers.filter((provider) => provider.id !== current.provider);
  return [...own, ...others].map((provider) => {
    const list = lists[provider.id];
    const switches = provider.id !== current.provider;
    const chosen = switches ? null : (current.model ?? null);
    const options = modelOptions(list?.items ?? [], chosen, !switches && offerTyped ? typed : "");
    return {
      provider: provider.id,
      name: provider.name,
      switches,
      asked: list !== undefined,
      loading: list?.loading ?? false,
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

/**
 * Listing models may start an agent, so the selector asks only the thread's own agent at first;
 * the others once the user searches or one's group comes into view (`seen`).
 */
export function providersToList(
  providers: readonly { id: ProviderId }[],
  own: ProviderId,
  search: string,
  seen: ReadonlySet<ProviderId>,
): ProviderId[] {
  const searching = search.trim() !== "";
  return providers
    .map((provider) => provider.id)
    .filter((id) => id === own || searching || seen.has(id));
}

/** `switches`: another agent takes over, so the user is asked first. */
export type AgentChange = { provider: ProviderId; model: string | null; effort: string | null; switches: boolean };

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
  if (provider !== thread.provider) return { provider, model, effort: null, switches: true };
  if (model === (thread.model ?? null)) return null;
  return { provider, model, effort: effortFor(models, model, thread.effort ?? null), switches: false };
}

/**
 * For the command list: every word of the search is in the item's text. cmdk's own fuzzy match
 * takes any letters in order, which in long lists of model ids matches nearly everything.
 */
export function modelFilter(value: string, search: string, keywords: readonly string[] = []): number {
  const text = [value, ...keywords].join(" ").toLowerCase();
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => text.includes(word)) ? 1 : 0;
}

/** The header's line for an archived thread, which has no composer to show it. */
export function archivedSummary(parts: {
  agent: string;
  model: string | null;
  effort?: string | null;
  mode?: string | null;
}): string {
  return [parts.agent, parts.model ?? "default model", parts.effort && `${parts.effort} effort`, parts.mode]
    .filter(Boolean)
    .join(" · ");
}
