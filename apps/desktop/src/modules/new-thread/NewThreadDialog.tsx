import { open } from "@tauri-apps/plugin-dialog";
import { ChevronDownIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { native } from "../../api/platform";
import type { PermissionMode, ProjectId, ProviderInfo } from "../../api/protocol.gen";
import { agentMark, environmentsOf, modeLabel, pickableProviders } from "../../state/selectors";
import { store, useApp } from "../../state/store";
import { effortFor, modelLabel } from "../../state/models";
import {
  type AgentChoice,
  advancedSummary,
  agentChoice,
  memoryFor,
  newThreadStart,
  readNewThreadMemory,
  rememberNewThread,
  startingProvider,
} from "../../state/newThread";
import { AgentMarkView, Choice, EffortPicker, ModePicker, ModelPicker, ProjectIconView } from "../../ui/kit";
import { tailPath } from "../../util/format";
import { readJson, saveJson } from "../../util/storage";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const REMEMBERED = "qcc.new-thread";
const OTHER = "\u0000other";

function remembered() {
  return readNewThreadMemory(readJson(REMEMBERED));
}

export function NewThreadDialog({ close: onClose, project: preset }: { close: () => void; project?: ProjectId }) {
  const plugins = useApp((state) => state.plugins);
  const projects = useApp((state) => state.projects);
  const settings = useApp((state) => state.settings?.settings);
  const providers = useMemo(() => pickableProviders(plugins, settings), [plugins, settings]);
  const environments = useMemo(() => environmentsOf(plugins), [plugins]);
  const saved = useMemo(remembered, []);
  // Only a dialog opened from a project starts in one; see `newThreadStart`.
  const [initial] = useState(() => newThreadStart(saved, preset, projects));

  const [projectId, setProjectId] = useState<string | null>(initial.project);
  const project = projects.find((candidate) => candidate.id === projectId);
  // The agent and its choices are those last used in the project, if any.
  const last = useMemo(() => memoryFor(saved, project?.id), [saved, project?.id]);
  // Until an agent is picked, the starting one is worked out on every render: the settings
  // and the list of agents may arrive after the dialog opens.
  const [picked, setPicked] = useState<string | null>(null);
  // In a project, the directory is one of its folders unless asked otherwise.
  const [otherDir, setOtherDir] = useState(false);
  const [cwd, setCwd] = useState(initial.cwd);
  // A separate copy is decided per thread: it starts off and is not remembered.
  const [environment, setEnvironment] = useState("");
  const [base, setBase] = useState("");
  // A model means something only to the agent it was chosen for, so choices are kept per agent.
  const [edited, setEdited] = useState<Record<string, AgentChoice>>({});
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState(false);

  const providerId = picked ?? startingProvider(last, settings, providers, project?.id);
  const provider = providers.find((candidate) => candidate.id === providerId) ?? providers[0];
  const modelList = useApp((state) => (provider ? state.models[provider.id] : undefined));
  const { model, effort, mode } = provider
    ? (edited[provider.id] ?? agentChoice(last, settings, provider.id, modelList))
    : { model: null, effort: null, mode: "" };
  const edit = (change: Partial<AgentChoice>) => {
    if (provider) setEdited((all) => ({ ...all, [provider.id]: { model, effort, mode, ...change } }));
  };
  const modes = provider?.capabilities.permission_modes ?? [];
  const chosenMode = modes.includes(mode as PermissionMode) ? (mode as PermissionMode) : null;
  const chosenEnvironment = environments.some((candidate) => candidate.id === environment) ? environment : "";
  const summary = advancedSummary({
    model: model ? modelLabel(modelList?.items ?? [], model) : null,
    effort,
    mode: chosenMode ? modeLabel[chosenMode] : null,
  });

  // Focus starts where the first thing is missing: the directory, then the message.
  const directory = useRef<HTMLInputElement>(null);
  const message = useRef<HTMLTextAreaElement>(null);

  const browse = async () => {
    const picked = await open({ directory: true, defaultPath: cwd || undefined, title: "Working directory" });
    if (typeof picked === "string") setCwd(picked);
  };

  const start = async () => {
    if (!provider || !cwd.trim()) return;
    setStarting(true);
    const thread = await store().spawn({
      provider: provider.id,
      cwd: cwd.trim(),
      project: project?.id ?? null,
      environment: chosenEnvironment || null,
      base: chosenEnvironment && base.trim() ? base.trim() : null,
      model,
      effort,
      permission_mode: chosenMode,
      prompt: prompt.trim() || null,
    });
    setStarting(false);
    if (!thread) return;
    saveJson(
      REMEMBERED,
      rememberNewThread(remembered(), { provider: provider.id, mode, model, effort, project, cwd: cwd.trim() }),
    );
    onClose();
  };

  const directoryInput = (
    <div className="flex gap-item">
      <Input
        id="new-thread-cwd"
        aria-label="Directory"
        ref={directory}
        value={cwd}
        onChange={(event) => setCwd(event.target.value)}
        placeholder="/path/to/project"
        spellCheck={false}
      />
      {native && (
        <Button type="button" variant="outline" onClick={() => void browse()}>
          Browse…
        </Button>
      )}
    </div>
  );

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="sm:max-w-xl" initialFocus={initial.cwd ? message : directory}>
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <SheetHeader>
            <SheetTitle>New thread</SheetTitle>
          </SheetHeader>

          <Field>
            <FieldLabel id="new-thread-agent">Agent</FieldLabel>
            <AgentCards providers={providers} value={provider?.id} onChange={setPicked} />
          </Field>

          <Field>
            <FieldLabel>Workspace</FieldLabel>
            <div className="flex flex-col gap-group rounded-card border bg-muted/30 p-3">
              {projects.length > 0 && (
                <Choice
                  aria-label="Project"
                  className="w-full"
                  value={project?.id ?? null}
                  options={[
                    { value: null, label: "No project" },
                    ...projects.map((candidate) => ({
                      value: candidate.id,
                      label: candidate.name,
                      icon: <ProjectIconView icon={candidate.icon} className="text-muted-foreground" />,
                    })),
                  ]}
                  onChange={(value) => {
                    setProjectId(value);
                    setOtherDir(false);
                    const next = projects.find((candidate) => candidate.id === value);
                    if (next && !next.folders.includes(cwd.trim())) setCwd(next.folders[0] ?? "");
                  }}
                />
              )}
              {project && (
                <Choice
                  aria-label="Folder"
                  className="w-full"
                  value={otherDir ? OTHER : cwd.trim()}
                  options={[
                    ...project.folders.map((folder) => ({ value: folder, label: tailPath(folder, 56) })),
                    { value: OTHER, label: "Another directory…" },
                  ]}
                  onChange={(value) => {
                    if (value === OTHER) return setOtherDir(true);
                    setOtherDir(false);
                    if (value) setCwd(value);
                  }}
                />
              )}
              {(!project || otherDir) && directoryInput}
              {environments.length > 0 && (
                <>
                  <div className="flex items-start justify-between gap-group border-t pt-3">
                    <label htmlFor="new-thread-isolated" className="flex flex-col gap-0.5">
                      <span className="font-medium">Isolated worktree</span>
                      <span className="text-meta text-muted-foreground">Work in a separate Git checkout</span>
                    </label>
                    <Switch
                      id="new-thread-isolated"
                      checked={Boolean(chosenEnvironment)}
                      onCheckedChange={(checked) => setEnvironment(checked ? (environments[0]?.id ?? "") : "")}
                    />
                  </div>
                  {chosenEnvironment && (
                    <div className="grid grid-cols-2 gap-group narrow:grid-cols-1">
                      {environments.length > 1 && (
                        <Field className="col-span-2 narrow:col-span-1">
                          <FieldLabel className="text-meta text-muted-foreground">Kind of copy</FieldLabel>
                          <Choice
                            aria-label="Kind of copy"
                            className="w-full"
                            value={chosenEnvironment}
                            options={environments.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
                            onChange={(value) => setEnvironment(value ?? "")}
                          />
                        </Field>
                      )}
                      <Field className="col-span-2 narrow:col-span-1">
                        <FieldLabel htmlFor="new-thread-base" className="text-meta text-muted-foreground">
                          Start from
                        </FieldLabel>
                        <Input
                          id="new-thread-base"
                          value={base}
                          onChange={(event) => setBase(event.target.value)}
                          placeholder="HEAD (a branch, tag or commit)"
                          spellCheck={false}
                        />
                      </Field>
                    </div>
                  )}
                </>
              )}
            </div>
          </Field>

          <Field>
            <FieldLabel htmlFor="new-thread-prompt">First message</FieldLabel>
            <Textarea
              id="new-thread-prompt"
              rows={4}
              ref={message}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="What should the agent do?"
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) void start();
              }}
            />
          </Field>

          <Collapsible className="rounded-card border">
            <CollapsibleTrigger
              className="group/advanced flex min-h-touch w-full items-center gap-item rounded-card px-3 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">Advanced settings</span>
                <span className="truncate text-meta text-muted-foreground" title={summary}>
                  {summary}
                </span>
              </span>
              <ChevronDownIcon className="size-4 shrink-0 text-faint transition-transform duration-(--motion-fast) ease-standard group-data-[panel-open]/advanced:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent className="grid grid-cols-2 gap-group border-t p-3 narrow:grid-cols-1">
              <Field className="col-span-2 narrow:col-span-1">
                <FieldLabel htmlFor="new-thread-model">Model</FieldLabel>
                <ModelPicker
                  id="new-thread-model"
                  provider={provider?.id}
                  value={model}
                  onChange={(next) => edit({ model: next, effort: effortFor(modelList?.items ?? [], next, effort) })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-thread-effort">Effort</FieldLabel>
                <EffortPicker
                  id="new-thread-effort"
                  provider={provider?.id}
                  model={model}
                  value={effort}
                  onChange={(next) => edit({ effort: next })}
                />
              </Field>
              <Field>
                <FieldLabel>Permissions</FieldLabel>
                <ModePicker
                  aria-label="Permissions"
                  className="w-full"
                  modes={modes}
                  defaultLabel="Default permissions"
                  value={chosenMode}
                  disabled={modes.length === 0}
                  onChange={(value) => edit({ mode: value ?? "" })}
                />
              </Field>
            </CollapsibleContent>
          </Collapsible>

          <SheetFooter>
            <Button
              type="submit"
              size="lg"
              className="w-full"
              disabled={starting || !provider || !cwd.trim()}
              title="Ctrl+Enter"
            >
              {starting ? "Starting…" : "Start thread"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** The agents side by side, each a card with its mark; picking one is a radio choice. */
function AgentCards(props: {
  providers: readonly ProviderInfo[];
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  const plugins = useApp((state) => state.plugins);
  return (
    <div
      role="radiogroup"
      aria-labelledby="new-thread-agent"
      className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-item"
    >
      {props.providers.map((candidate) => {
        const chosen = candidate.id === props.value;
        return (
          <Button
            key={candidate.id}
            type="button"
            variant="outline"
            role="radio"
            aria-checked={chosen}
            onClick={() => props.onChange(candidate.id)}
            className={cn(
              "h-auto min-h-touch min-w-0 flex-col gap-1.5 rounded-card px-2 py-3",
              chosen && "border-primary bg-(--brand-bg) hover:bg-(--brand-bg) dark:bg-(--brand-bg) dark:hover:bg-(--brand-bg)",
            )}
          >
            <AgentMarkView mark={agentMark(plugins, candidate.id)} className={chosen ? "text-primary" : "text-muted-foreground"} />
            <span className="w-full truncate text-center">{candidate.name}</span>
          </Button>
        );
      })}
    </div>
  );
}
