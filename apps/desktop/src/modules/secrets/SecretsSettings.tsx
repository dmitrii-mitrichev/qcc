import { DatabaseIcon, KeyRoundIcon } from "lucide-react";

import { overriddenIn, projectsWithSecrets, secretsIn } from "../../state/secrets";
import { useApp } from "../../state/store";
import { openProject } from "../projects/open";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { PROJECT_SECTION } from "./open";
import { AddSecret, SecretList } from "./SecretList";

export function SecretsSettings() {
  const list = useApp((state) => state.secrets);
  const projects = useApp((state) => state.projects);
  if (!list) return <p className="text-[13px] text-muted-foreground">Not connected to the daemon.</p>;
  const { backend, secrets } = list;
  const owners = projectsWithSecrets(secrets, projects);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3 rounded-md border px-3 py-2 text-[13px]">
        {backend.kind === "keyring" ? <KeyRoundIcon className="mt-0.5 size-4 shrink-0" /> : <DatabaseIcon className="mt-0.5 size-4 shrink-0" />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">Values are kept in</span>
            <Badge variant={backend.kind === "keyring" ? "secondary" : "outline"}>
              {backend.kind === "keyring" ? "the system keyring" : "a file"}
            </Badge>
          </div>
          <p className="wrap-anywhere text-muted-foreground">{backend.detail}</p>
        </div>
        <div className="shrink-0">
          <AddSecret scope={{ kind: "global" }} />
        </div>
      </div>
      <section className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold">Global</h3>
        <SecretList
          secrets={secretsIn(secrets, { kind: "global" })}
          empty="No secrets."
          note={(secret) => {
            const hiddenIn = overriddenIn(secrets, secret.name, projects);
            if (hiddenIn.length === 0) return null;
            return `${hiddenIn.map((project) => project.name).join(", ")} ${hiddenIn.length === 1 ? "has its" : "have their"} own`;
          }}
        />
      </section>
      <section className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold">Projects</h3>
        {owners.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            No project has secrets of its own. They are added in the project's settings, on its Secrets tab.
          </p>
        ) : (
          <ItemGroup className="gap-1.5">
            {owners.map(({ project, names }) => (
              <Item key={project.id} variant="outline" size="sm">
                <ItemContent className="min-w-0">
                  <ItemTitle>{project.name}</ItemTitle>
                  <ItemDescription className="truncate font-mono" title={names.join(", ")}>
                    {names.join(", ")}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button size="sm" variant="outline" onClick={() => openProject(project, { section: PROJECT_SECTION })}>
                    Manage
                  </Button>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
      </section>
    </div>
  );
}
