// Draws the UI nodes plugins describe their views with. The set is closed: a node
// of an unknown type, or with fields of the wrong shape, is not drawn at all, so
// nothing a plugin sends can put markup or code of its own on screen.

import { SettingsIcon } from "lucide-react";
import { type ReactNode, createContext, useContext, useState } from "react";

import { store } from "../../state/store";
import { ui } from "../registry";
import { Choice } from "./Choice";
import { Markdown } from "./Markdown";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";

export type NodeAction = (action: string, value?: string) => void;

type Fields = Record<string, unknown>;

const TONES = new Set(["muted", "success", "warning", "danger"]);
const MAX_DEPTH = 12;

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const tone = (value: unknown): string => (typeof value === "string" && TONES.has(value) ? ` tone-${value}` : "");

function openLink(thread: string, path: string | undefined, line: number | null) {
  const openChanges = ui.getSnapshot().changesOpener;
  if (path && openChanges) openChanges(thread, path, line);
  else store().select(thread);
}

function InputNode({ node, act, busy }: { node: Fields; act: NodeAction; busy: boolean }) {
  // A field that starts with a value (a setting) keeps what was submitted.
  const initial = str(node.value);
  const [text, setText] = useState(initial ?? "");
  const action = str(node.action);
  if (!action) return null;
  return (
    <form
      className="pn-input"
      onSubmit={(event) => {
        event.preventDefault();
        act(action, text);
        if (initial === undefined) setText("");
      }}
    >
      <Input value={text} placeholder={str(node.placeholder)} onChange={(event) => setText(event.target.value)} />
      <Button type="submit" disabled={busy}>
        {str(node.submit) ?? "Submit"}
      </Button>
    </form>
  );
}

type Option = { value: string; label: string };

function options(value: unknown): Option[] {
  return (Array.isArray(value) ? value : []).flatMap((option: Fields | null) => {
    const value = str(option?.value);
    return value === undefined ? [] : [{ value, label: str(option?.label) ?? value }];
  });
}

/** The values of the fields of the form being drawn, by name. */
type FormValues = { values: Record<string, string>; set: (name: string, value: string) => void };
const FormContext = createContext<FormValues | null>(null);

/** The `field` nodes anywhere under a node, as `name → value`: what a form starts with. */
export function fieldValues(node: unknown, into: Record<string, string> = {}, depth = 0): Record<string, string> {
  if (typeof node !== "object" || node === null || Array.isArray(node) || depth > MAX_DEPTH) return into;
  const fields = node as Fields;
  if (fields.type === "field") {
    const name = str(fields.name);
    if (name !== undefined) into[name] = str(fields.value) ?? "";
  } else if (fields.type !== "form" && Array.isArray(fields.children)) {
    for (const child of fields.children) fieldValues(child, into, depth + 1);
  }
  return into;
}

function FormNode({ node, drawing, depth }: { node: Fields; drawing: Drawing; depth: number }) {
  const [values, setValues] = useState(() => fieldValues({ children: node.children }));
  const action = str(node.action);
  if (!action) return null;
  const set = (name: string, value: string) => setValues((values) => ({ ...values, [name]: value }));
  const children = Array.isArray(node.children) ? node.children : [];
  return (
    <FormContext.Provider value={{ values, set }}>
      <form
        className="pn-stack"
        onSubmit={(event) => {
          event.preventDefault();
          drawing.act(action, JSON.stringify(values));
        }}
      >
        {children.map((child, index) => draw(child, drawing, depth + 1, index))}
        <Button type="submit" className="self-start" disabled={drawing.busy}>
          {str(node.submit) ?? "Submit"}
        </Button>
      </form>
    </FormContext.Provider>
  );
}

function FieldNode({ node }: { node: Fields }) {
  const form = useContext(FormContext);
  const name = str(node.name);
  if (!form || name === undefined) return null;
  const label = str(node.label);
  const value = form.values[name] ?? "";
  const choices = options(node.options);
  let control: ReactNode;
  if (choices.length > 0) {
    control = (
      <Choice
        size="sm"
        className="w-full max-w-full"
        aria-label={label}
        value={value || null}
        options={choices}
        onChange={(next) => form.set(name, next ?? "")}
      />
    );
  } else if (node.multiline === true) {
    control = (
      <Textarea
        aria-label={label}
        value={value}
        placeholder={str(node.placeholder)}
        rows={Math.min(12, Math.max(3, value.split("\n").length + 1))}
        onChange={(event) => form.set(name, event.target.value)}
      />
    );
  } else {
    control = (
      <Input aria-label={label} value={value} placeholder={str(node.placeholder)} onChange={(event) => form.set(name, event.target.value)} />
    );
  }
  return (
    <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
      {label && <span className="text-muted-foreground">{label}</span>}
      {control}
    </label>
  );
}

type Drawing = { act: NodeAction; busy: boolean; plugin?: string };

function draw(value: unknown, drawing: Drawing, depth: number, key?: number): ReactNode {
  if (typeof value !== "object" || value === null || Array.isArray(value) || depth > MAX_DEPTH) return null;
  const { act, busy } = drawing;
  const node = value as Fields;
  const children = () =>
    Array.isArray(node.children) ? node.children.map((child, index) => draw(child, drawing, depth + 1, index)) : null;

  switch (node.type) {
    case "stack":
      return (
        <div key={key} className="pn-stack">
          {children()}
        </div>
      );
    case "row":
      return (
        <div key={key} className="pn-row">
          {children()}
        </div>
      );
    case "heading":
      return (
        <h3 key={key} className="pn-heading">
          {str(node.text)}
        </h3>
      );
    case "text":
      return (
        <p key={key} className={`pn-text${tone(node.tone)}`}>
          {str(node.text)}
        </p>
      );
    case "markdown":
      return <Markdown key={key} text={str(node.text) ?? ""} />;
    case "code":
      return (
        <pre key={key} className="output pn-code">
          {str(node.text)}
        </pre>
      );
    case "badge":
      return (
        <span key={key} className={`tag${tone(node.tone)}`}>
          {str(node.text)}
        </span>
      );
    case "divider":
      return <hr key={key} className="pn-divider" />;
    case "keyValues":
      return (
        <dl key={key} className="pn-kv">
          {(Array.isArray(node.items) ? node.items : []).map((item: Fields | null, index) => (
            <div key={index}>
              <dt>{str(item?.key)}</dt>
              <dd>{str(item?.value)}</dd>
            </div>
          ))}
        </dl>
      );
    case "table": {
      const columns = Array.isArray(node.columns) ? node.columns : [];
      const rows = Array.isArray(node.rows) ? node.rows : [];
      // Rows that open something: a click sends the action with the row's value.
      const action = str(node.action);
      const values = Array.isArray(node.values) ? node.values : [];
      const selected = str(node.selected);
      return (
        <table key={key} className={cn("pn-table", action && "w-full")}>
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th key={index}>{str(column)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const value = action ? str(values[index]) : undefined;
              const open = value === undefined ? undefined : () => act(action as string, value);
              return (
                <tr
                  key={index}
                  className={cn(open && "cursor-pointer hover:bg-muted", value !== undefined && value === selected && "bg-muted")}
                  tabIndex={open ? 0 : undefined}
                  aria-selected={open ? value === selected : undefined}
                  onClick={open}
                  onKeyDown={
                    open &&
                    ((event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        open();
                      }
                    })
                  }
                >
                  {(Array.isArray(row) ? row : []).map((cell, cellIndex) => {
                    const text = str(cell);
                    // A single word (a date, an id) reads wrong broken at its hyphens.
                    return (
                      <td key={cellIndex} className={cn(text && !/\s/.test(text) && "whitespace-nowrap")}>
                        {text}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      );
    }
    case "tabs": {
      const action = str(node.action);
      const choices = options(node.options);
      const first = choices[0];
      if (!action || !first) return null;
      return (
        <Tabs key={key} value={str(node.value) ?? first.value} onValueChange={(value) => act(action, String(value))}>
          <TabsList>
            {choices.map((choice) => (
              <TabsTrigger key={choice.value} value={choice.value} disabled={busy}>
                {choice.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      );
    }
    case "form":
      // A new id is a new form, starting again from its fields' values.
      return <FormNode key={`${key ?? 0}:${str(node.id) ?? ""}`} node={node} drawing={drawing} depth={depth} />;
    case "field":
      return <FieldNode key={key} node={node} />;
    case "button": {
      const action = str(node.action);
      if (!action) return null;
      const variant =
        node.style === "primary" ? "default" : node.style === "danger" ? "destructive" : node.style === "ghost" ? "ghost" : "outline";
      return (
        <Button key={key} variant={variant} disabled={busy} onClick={() => act(action, str(node.value))}>
          {str(node.label) ?? action}
        </Button>
      );
    }
    case "input":
      return <InputNode key={key} node={node} act={act} busy={busy} />;
    case "select": {
      const action = str(node.action);
      const choices = options(node.options);
      if (!action || choices.length === 0) return null;
      const label = str(node.label);
      return (
        <label key={key} className="flex flex-col gap-1 text-sm">
          {label && <span className="text-muted-foreground">{label}</span>}
          <Choice
            size="sm"
            className="w-full max-w-full"
            aria-label={label}
            value={str(node.value) ?? null}
            options={choices}
            disabled={busy}
            onChange={(value) => act(action, value ?? "")}
          />
        </label>
      );
    }
    case "link": {
      // A place in the app, opened by the app: a thread, or a file (and line) of its
      // changes. A plugin names the place; it cannot point anywhere else.
      const thread = str(node.thread);
      if (!thread) return null;
      const path = str(node.path);
      const line = typeof node.line === "number" && Number.isInteger(node.line) && node.line > 0 ? node.line : null;
      const label = str(node.label) ?? (path ? (line ? `${path}:${line}` : path) : "Open");
      return (
        <Button
          key={key}
          variant="link"
          className="h-auto p-0 font-normal whitespace-normal underline-offset-2"
          onClick={() => openLink(thread, path, line)}
        >
          {label}
        </Button>
      );
    }
    case "settings": {
      // The settings of the plugin that drew the view, and no other's.
      const { plugin } = drawing;
      const open = ui.getSnapshot().pluginSettingsOpener;
      if (!plugin || !open) return null;
      return (
        <Button key={key} variant="outline" size="sm" className="self-start" onClick={() => open(plugin)}>
          <SettingsIcon /> {str(node.label) ?? "Settings"}
        </Button>
      );
    }
    case "switch": {
      const action = str(node.action);
      if (!action) return null;
      const label = str(node.label);
      return (
        <label key={key} className="flex items-center gap-2 text-sm">
          <Switch
            aria-label={label}
            checked={node.checked === true}
            disabled={busy}
            onCheckedChange={(checked) => act(action, checked ? "true" : "false")}
          />
          {label && <span className="min-w-0 flex-1">{label}</span>}
        </label>
      );
    }
    default:
      return null;
  }
}

const noAction: NodeAction = () => {};

/** A tree of UI nodes. `onAction` receives what buttons and inputs send. */
/** `plugin` is the plugin that drew the tree: a `settings` node opens its settings. */
export function NodeView(props: { tree: unknown; onAction?: NodeAction; busy?: boolean; plugin?: string }) {
  const drawing = { act: props.onAction ?? noAction, busy: props.busy ?? false, plugin: props.plugin };
  return <div className="pn">{draw(props.tree, drawing, 0)}</div>;
}
