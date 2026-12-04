// A plugin setting that names a secret. The name is a setting like any other; the
// value goes to the secret store at once, through the same dialogs as the Secrets
// section, and is never shown.

import { CircleAlertIcon, CircleCheckIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import type { PluginInfo, SecretScope, SettingField } from "../../api/protocol.gen";
import { overriddenIn, secretsIn } from "../../state/secrets";
import { pluginSecretProblem } from "../../state/settingRecords";
import { useApp } from "../../state/store";
import { SecretDialog } from "../secrets/SecretDialog";
import { DeleteSecret, NewValue } from "../secrets/SecretList";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const GLOBAL: SecretScope = { kind: "global" };

export function SecretSettingField(props: {
  id: string;
  plugin: PluginInfo;
  field: SettingField;
  value: string | null;
  change: (value: string | null) => void;
}) {
  const { id, plugin, field, value, change } = props;
  const name = value || field.default || "";
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        id={id}
        className="font-mono"
        value={value ?? ""}
        placeholder={field.default ?? "SECRET_NAME"}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => change(event.target.value)}
      />
      <SecretStatus name={name} patterns={plugin.permissions.secrets ?? []} what={field.label.toLowerCase()} />
    </div>
  );
}

/**
 * Whether the secret `name` has a global value, with Set, or New value and Delete. A
 * project's own value wins in its threads, so those projects are named. `what` names
 * the secret for the dialog ("token").
 */
export function SecretStatus(props: { name: string; patterns: readonly string[]; what?: string }) {
  const { name, patterns } = props;
  const secrets = useApp((state) => state.secrets?.secrets ?? null);
  const projects = useApp((state) => state.projects);
  const [setting, setSetting] = useState(false);
  if (!name) return null;
  const problem = pluginSecretProblem(patterns, name);
  if (problem) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-destructive">
        <CircleAlertIcon className="size-3.5 shrink-0" /> {problem}
      </p>
    );
  }
  if (!secrets) return <p className="text-xs text-muted-foreground">Not connected to the daemon.</p>;
  const global = secretsIn(secrets, GLOBAL).find((secret) => secret.name === name);
  const own = overriddenIn(secrets, name, projects);
  const ownNote = own.length > 0 && `${own.map((project) => project.name).join(", ")} ${own.length === 1 ? "has its" : "have their"} own`;
  return (
    <div className="flex min-h-7 items-center gap-1.5 text-xs">
      {global ? (
        <CircleCheckIcon className="size-3.5 shrink-0 text-(--green)" />
      ) : (
        <CircleAlertIcon className="size-3.5 shrink-0 text-(--yellow)" />
      )}
      <span className="min-w-0 flex-1 truncate text-muted-foreground" title={ownNote || undefined}>
        <span className="font-mono">{name}</span> {global ? "is set" : "is not set"}
        {ownNote && ` · ${ownNote}`}
      </span>
      {global ? (
        <>
          <NewValue secret={global} />
          <DeleteSecret secret={global} />
        </>
      ) : (
        <>
          <Button size="sm" variant="outline" onClick={() => setSetting(true)}>
            <PlusIcon /> Set
          </Button>
          {setting && <SecretDialog close={() => setSetting(false)} named={name} what={props.what} scope={GLOBAL} />}
        </>
      )}
    </div>
  );
}
