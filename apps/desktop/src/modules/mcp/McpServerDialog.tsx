import { useState } from "react";

import type { McpServerSettings, McpTokenAuthMethod } from "../../api/protocol.gen";
import { type McpDraft, draftOf, mcpNameProblem, renamedMcpServer, serverOf, withMcpServer } from "../../state/mcp";
import { store, useApp } from "../../state/store";
import { Choice, type ChoiceOption, EnvEditor } from "../../ui/kit";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const TOKEN_AUTH_METHODS: readonly ChoiceOption[] = [
  {
    value: null,
    label: "Automatic",
    detail: "As the client was registered; with a secret, a header first and the form if the server refuses it",
  },
  { value: "client_secret_basic", label: "client_secret_basic", detail: "The secret in an Authorization header" },
  { value: "client_secret_post", label: "client_secret_post", detail: "The secret in the request form" },
  { value: "none", label: "none", detail: "No secret: a public client" },
];

/** Adds one when `name` is absent. */
export function McpServerDialog(props: { close: () => void; name?: string; server?: McpServerSettings }) {
  const { close, name: original, server } = props;
  const [draft, setDraft] = useState<McpDraft>(() => draftOf(original ?? "", server));
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const configured = useApp((state) => state.settings?.settings.mcp_servers);
  const ownRedirectUri = useApp((state) => state.mcpRedirectUri);
  const taken = Object.keys(configured ?? {}).filter((other) => other !== original);
  const update = (patch: Partial<McpDraft>) => setDraft({ ...draft, ...patch });

  const name = draft.name.trim();
  const nameProblem = mcpNameProblem(name, taken);
  const built = serverOf(draft);
  const problem = nameProblem ?? ("problem" in built ? built.problem : null);

  const save = async () => {
    if (problem || "problem" in built) return;
    setSaving(true);
    let server = built;
    // A new HTTP server that answers 401 wants a token: qcc signs in to it.
    if (!original && built.transport.type === "http" && !built.oauth) {
      const { url, headers } = built.transport;
      if (await store().mcpProbe(url, headers ?? {})) server = { ...built, oauth: {} };
    }
    const saved = await store().changeSettings((settings) =>
      original ? renamedMcpServer(settings, original, name, server) : withMcpServer(settings, name, server),
    );
    setSaving(false);
    if (saved) close();
  };
  const remove = async () => {
    if (!original) return;
    if (await store().changeSettings((settings) => withMcpServer(settings, original, null))) close();
  };

  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent className="sm:max-w-lg">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <SheetHeader>
            <SheetTitle>{original ? `MCP server ${original}` : "New MCP server"}</SheetTitle>
            <SheetDescription>
              Every agent gets it, next to its own servers.
            </SheetDescription>
          </SheetHeader>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="mcp-name">Name</FieldLabel>
              <Input
                id="mcp-name"
                value={draft.name}
                onChange={(event) => update({ name: event.target.value })}
                placeholder="docs"
                spellCheck={false}
                aria-invalid={draft.name !== "" && nameProblem !== null}
                className="font-mono"
              />
              {draft.name !== "" && nameProblem && <FieldDescription className="text-destructive">{nameProblem}</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel>How the agent reaches it</FieldLabel>
              <ToggleGroup
                variant="outline"
                value={[draft.kind]}
                onValueChange={(value: string[]) => value[0] && update({ kind: value[0] as McpDraft["kind"] })}
              >
                <ToggleGroupItem value="stdio">Runs a program</ToggleGroupItem>
                <ToggleGroupItem value="http">HTTP</ToggleGroupItem>
              </ToggleGroup>
            </Field>
            {draft.kind === "stdio" ? (
              <>
                <Field>
                  <FieldLabel htmlFor="mcp-command">Command</FieldLabel>
                  <Input
                    id="mcp-command"
                    value={draft.commandLine}
                    onChange={(event) => update({ commandLine: event.target.value })}
                    placeholder="npx -y @modelcontextprotocol/server-filesystem /path"
                    spellCheck={false}
                    className="font-mono text-xs"
                  />
                  <FieldDescription>Quoted as in a shell; it runs in the thread's directory.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel>Environment of the program</FieldLabel>
                  <EnvEditor rows={draft.env} change={(env) => update({ env })} title="A variable the server program sees" />
                </Field>
              </>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="mcp-url">URL</FieldLabel>
                  <Input
                    id="mcp-url"
                    value={draft.url}
                    onChange={(event) => update({ url: event.target.value })}
                    placeholder="https://example.com/mcp"
                    spellCheck={false}
                    className="font-mono text-xs"
                  />
                  <FieldDescription>A streamable HTTP endpoint.</FieldDescription>
                </Field>
                <Field orientation="horizontal">
                  <Switch
                    id="mcp-oauth"
                    checked={draft.oauth !== null}
                    onCheckedChange={(on) => update({ oauth: on ? (server?.oauth ?? {}) : null })}
                  />
                  <FieldLabel htmlFor="mcp-oauth" className="flex-col items-start gap-0.5 font-normal">
                    Sign in with OAuth
                    <FieldDescription>
                      qcc signs in once and agents reach the server through qcc. A new server that asks for a token gets this
                      on its own.
                    </FieldDescription>
                  </FieldLabel>
                </Field>
                {draft.oauth && (
                  <>
                    <Field>
                      <FieldLabel htmlFor="mcp-client-id">Client ID</FieldLabel>
                      <Input
                        id="mcp-client-id"
                        value={draft.oauth.client_id ?? ""}
                        onChange={(event) => update({ oauth: { ...draft.oauth, client_id: event.target.value } })}
                        placeholder="Registered on its own"
                        spellCheck={false}
                        className="font-mono text-xs"
                      />
                      <FieldDescription>
                        For a client registered by hand with the provider. Leave empty when the server registers clients
                        itself.
                      </FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="mcp-redirect-uri">Redirect URI</FieldLabel>
                      <Input
                        id="mcp-redirect-uri"
                        value={draft.oauth.redirect_uri ?? ""}
                        onChange={(event) => update({ oauth: { ...draft.oauth, redirect_uri: event.target.value } })}
                        placeholder={ownRedirectUri ?? "qcc's own address"}
                        spellCheck={false}
                        className="font-mono text-xs"
                      />
                      <FieldDescription>
                        Register the client with qcc's own address, or enter the one the provider gave it. On this computer
                        (http://localhost:3000/callback) qcc listens there while signing in; anywhere else you paste the
                        address the browser ends on.
                      </FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="mcp-token-auth-method">Client authentication</FieldLabel>
                      <Choice
                        id="mcp-token-auth-method"
                        value={draft.oauth.token_auth_method ?? null}
                        options={TOKEN_AUTH_METHODS}
                        onChange={(value) =>
                          update({
                            oauth: { ...draft.oauth, token_auth_method: (value as McpTokenAuthMethod | null) ?? undefined },
                          })
                        }
                      />
                      <FieldDescription>
                        How the client proves itself when qcc gets tokens. Change it only when the provider refuses the
                        client (invalid_client).
                      </FieldDescription>
                    </Field>
                  </>
                )}
                <Field>
                  <FieldLabel>Headers</FieldLabel>
                  <EnvEditor
                    rows={draft.headers}
                    change={(headers) => update({ headers })}
                    addLabel="Add header"
                    namePlaceholder="Authorization"
                    title="A header the agent sends with every request: a token, an API key"
                  />
                </Field>
              </>
            )}
          </FieldGroup>
          <SheetFooter className="sm:justify-between">
            {original ? (
              <Button
                type="button"
                variant={confirmRemove ? "destructive" : "ghost"}
                onClick={() => (confirmRemove ? void remove() : setConfirmRemove(true))}
                title="Sessions lose it, running ones included"
              >
                {confirmRemove ? "Really remove it" : "Remove server"}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving || problem !== null} title={problem ?? undefined}>
                {saving ? "Saving…" : original ? "Save" : "Add server"}
              </Button>
            </div>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
