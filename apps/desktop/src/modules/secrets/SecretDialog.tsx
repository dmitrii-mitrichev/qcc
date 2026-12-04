import { useState } from "react";

import type { SecretScope } from "../../api/protocol.gen";
import { scopeLabel, secretNameProblem } from "../../state/secrets";
import { store, useApp } from "../../state/store";
import { Choice } from "../../ui/kit";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/**
 * Adds a secret, or with `existing` gives one a new value; the value is never read back. A new
 * secret goes to `scope` if given, else to the one picked in the dialog, which starts at `initial`.
 * With `named`, the new secret's name is given too and only its value is asked for; `what` says
 * what it is for the title ("token").
 */
export function SecretDialog(props: {
  close: () => void;
  existing?: { name: string; scope: SecretScope };
  named?: string;
  what?: string;
  scope?: SecretScope;
  initial?: SecretScope;
}) {
  const { close, existing } = props;
  const projects = useApp((state) => state.projects);
  const fixed = existing?.scope ?? props.scope;
  const given = existing?.name ?? props.named;
  const [name, setName] = useState(given ?? "");
  const start = fixed ?? props.initial;
  const [project, setProject] = useState<string | null>(start?.kind === "project" ? start.project : null);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scope: SecretScope = project ? { kind: "project", project } : { kind: "global" };
  const nameProblem = name ? secretNameProblem(name) : null;

  const save = async () => {
    setSaving(true);
    const result = await store().setSecret(name, scope, value);
    setSaving(false);
    if ("error" in result) setError(result.error);
    else close();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {existing
                ? `New value of ${existing.name}`
                : props.named
                  ? `Set ${props.what ? `the ${props.what} ` : ""}${props.named}`
                  : "New secret"}
            </DialogTitle>
            <DialogDescription>
              The value goes to the daemon's secret store and is not shown again, here or to agents. Agents run commands
              with it through <code>qcc secret exec --env {name || "NAME"} -- &lt;command&gt;</code>.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup className="gap-4">
            {!given && (
              <>
                <Field data-invalid={nameProblem !== null}>
                  <FieldLabel htmlFor="secret-name">Name</FieldLabel>
                  <Input
                    id="secret-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="GITLAB_TOKEN"
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={nameProblem !== null}
                  />
                  {nameProblem && <FieldError>{nameProblem}</FieldError>}
                  {fixed && <FieldDescription>For {scopeLabel(fixed, projects)}.</FieldDescription>}
                </Field>
                {!fixed && (
                  <Field>
                    <FieldLabel htmlFor="secret-scope">For</FieldLabel>
                    <Choice
                      id="secret-scope"
                      value={project}
                      options={[
                        { value: null, label: "Every project (global)" },
                        ...projects.map((candidate) => ({ value: candidate.id, label: candidate.name })),
                      ]}
                      onChange={setProject}
                    />
                  </Field>
                )}
              </>
            )}
            <Field>
              <FieldLabel htmlFor="secret-value">Value</FieldLabel>
              <Input
                id="secret-value"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
              {existing && <FieldDescription>Replaces the value kept for {scopeLabel(existing.scope, projects)}.</FieldDescription>}
              {!existing && given && fixed && <FieldDescription>Kept for {scopeLabel(fixed, projects)}.</FieldDescription>}
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !value || !name || nameProblem !== null}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
