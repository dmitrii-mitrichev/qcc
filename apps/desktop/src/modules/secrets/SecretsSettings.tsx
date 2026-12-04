import { DatabaseIcon, KeyRoundIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import type { Project, SecretInfo, SecretScope } from "../../api/protocol.gen";
import { overriddenIn, secretsIn } from "../../state/secrets";
import { store, useApp } from "../../state/store";
import { relativeTime } from "../../util/format";
import { useNow } from "../../util/useNow";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { openSecret } from "./open";

export function SecretsSettings() {
  const list = useApp((state) => state.secrets);
  const projects = useApp((state) => state.projects);
  if (!list) return <p className="text-[13px] text-muted-foreground">Not connected to the daemon.</p>;
  const { backend, secrets } = list;
  const global: SecretScope = { kind: "global" };
  const withSecrets = projects.filter((project) => secretsIn(secrets, { kind: "project", project: project.id }).length > 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3 rounded-md border px-3 py-2 text-[13px]">
        {backend.kind === "keyring" ? <KeyRoundIcon className="mt-0.5 size-4 shrink-0" /> : <DatabaseIcon className="mt-0.5 size-4 shrink-0" />}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-medium">Values are kept in</span>
            <Badge variant={backend.kind === "keyring" ? "secondary" : "outline"}>
              {backend.kind === "keyring" ? "the system keyring" : "a file"}
            </Badge>
          </div>
          <p className="wrap-anywhere text-muted-foreground">{backend.detail}</p>
        </div>
        <Button size="sm" onClick={() => openSecret()}>
          <PlusIcon /> Add
        </Button>
      </div>
      <SecretGroup title="Global" scope={global} secrets={secrets} projects={projects} />
      {withSecrets.map((project) => (
        <SecretGroup
          key={project.id}
          title={project.name}
          scope={{ kind: "project", project: project.id }}
          secrets={secrets}
          projects={projects}
        />
      ))}
    </div>
  );
}

function SecretGroup(props: { title: string; scope: SecretScope; secrets: readonly SecretInfo[]; projects: readonly Project[] }) {
  const own = secretsIn(props.secrets, props.scope);
  const now = useNow(60_000);
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-sm font-semibold">{props.title}</h3>
      {own.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No secrets.</p>
      ) : (
        <ItemGroup className="gap-1.5">
          {own.map((secret) => {
            const hiddenIn = props.scope.kind === "global" ? overriddenIn(props.secrets, secret.name, props.projects) : [];
            return (
              <Item key={secret.name} variant="outline" size="sm">
                <ItemContent className="min-w-0">
                  <ItemTitle className="font-mono">{secret.name}</ItemTitle>
                  <ItemDescription>
                    Set {ago(secret.updated_at, now)}
                    {hiddenIn.length > 0 &&
                      ` · ${hiddenIn.map((project) => project.name).join(", ")} ${hiddenIn.length === 1 ? "has its" : "have their"} own`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`New value of ${secret.name}`}
                    title="New value"
                    onClick={() => openSecret({ name: secret.name, scope: secret.scope })}
                  >
                    <PencilIcon />
                  </Button>
                  <DeleteSecret secret={secret} />
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      )}
    </section>
  );
}

function DeleteSecret(props: { secret: SecretInfo }) {
  const { secret } = props;
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="icon-sm" variant="ghost" aria-label={`Delete ${secret.name}`} title="Delete" onClick={() => setOpen(true)}>
        <Trash2Icon />
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {secret.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The value is deleted from the store. Commands that use it will fail until it is set again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void store().deleteSecret(secret.name, secret.scope)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ago(ts: number, now: number): string {
  const when = relativeTime(ts, now);
  return when === "now" ? "just now" : /^\d/.test(when) ? `${when} ago` : `on ${when}`;
}
