// Draws the UI nodes plugins describe their views with. The set is closed: a node
// of an unknown type, or with fields of the wrong shape, is not drawn at all, so
// nothing a plugin sends can put markup or code of its own on screen.

import { SettingsIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { store } from "../../state/store";
import { ui } from "../registry";
import { Choice } from "./Choice";
import { Markdown } from "./Markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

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
      return (
        <table key={key} className="pn-table">
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th key={index}>{str(column)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                {(Array.isArray(row) ? row : []).map((cell, cellIndex) => (
                  <td key={cellIndex}>{str(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    case "button": {
      const action = str(node.action);
      if (!action) return null;
      const variant = node.style === "primary" ? "default" : node.style === "danger" ? "destructive" : "outline";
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
      const options = (Array.isArray(node.options) ? node.options : []).flatMap((option: Fields | null) => {
        const value = str(option?.value);
        return value === undefined ? [] : [{ value, label: str(option?.label) ?? value }];
      });
      if (!action || options.length === 0) return null;
      const label = str(node.label);
      return (
        <label key={key} className="flex flex-col gap-1 text-sm">
          {label && <span className="text-muted-foreground">{label}</span>}
          <Choice
            size="sm"
            className="w-full max-w-full"
            aria-label={label}
            value={str(node.value) ?? null}
            options={options}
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
