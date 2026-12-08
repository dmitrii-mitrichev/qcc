// A plugin setting of rows, edited as a small table. Secret columns hold the names
// of secrets, each shown with whether its value is set; provider, model and effort
// columns are picked like the settings of those kinds, from the same row's choices.

import { ArrowDownIcon, ArrowUpIcon, CircleAlertIcon, PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";

import type { PluginInfo, ProviderInfo, SettingColumn, SettingField } from "../../api/protocol.gen";
import { type SettingRecord, parseRecords, serializeRecords } from "../../state/settingRecords";
import { Choice, EffortPicker, ModelPicker } from "../../ui/kit";
import { SecretStatus } from "./SecretSettingField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

function Cell(props: {
  column: SettingColumn;
  row: SettingRecord;
  index: number;
  providers: readonly ProviderInfo[];
  patterns: readonly string[];
  set: (cell: string) => void;
}) {
  const { column, row, index, providers, patterns, set } = props;
  const cell = row[column.id] ?? "";
  const label = `${column.label}, row ${index + 1}`;
  const change = (value: string | null) => set(value ?? "");
  const kind = column.kind;
  switch (kind.type) {
    case "provider":
      return (
        <Choice
          aria-label={label}
          className="w-full"
          value={cell || null}
          options={[
            { value: null, label: column.default ?? "Choose" },
            ...providers.map((provider) => ({ value: provider.id, label: provider.name })),
            // A row may name an agent that is not installed now.
            ...(cell && !providers.some((provider) => provider.id === cell) ? [{ value: cell, label: cell }] : []),
          ]}
          onChange={change}
        />
      );
    case "model":
      return <ModelPicker provider={row[kind.provider] || undefined} value={cell || null} onChange={change} />;
    case "effort":
      return (
        <EffortPicker
          aria-label={label}
          provider={row[kind.provider] || undefined}
          model={row[kind.model] || null}
          value={cell || null}
          onChange={change}
        />
      );
    default:
      return (
        <>
          <Input
            aria-label={label}
            className={kind.type === "secret" ? "font-mono" : undefined}
            value={cell}
            placeholder={column.default ?? column.label}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => set(event.target.value)}
          />
          {kind.type === "secret" && (
            <SecretStatus name={cell.trim() || column.default || ""} patterns={patterns} what={column.label.toLowerCase()} />
          )}
        </>
      );
  }
}

export function RecordsSettingField(props: {
  id: string;
  plugin: PluginInfo;
  field: SettingField;
  columns: readonly SettingColumn[];
  providers: readonly ProviderInfo[];
  value: string | null;
  change: (value: string | null) => void;
}) {
  const { id, plugin, field, columns, providers, value, change } = props;
  const parsed = parseRecords(columns, value ?? field.default ?? "");
  if ("error" in parsed) {
    return (
      <div className="flex flex-col items-start gap-1.5">
        <p className="flex items-center gap-1.5 text-xs text-destructive">
          <CircleAlertIcon className="size-3.5 shrink-0" /> Cannot read the value: {parsed.error}
        </p>
        <code className="text-xs wrap-anywhere">{value}</code>
        <Button size="sm" variant="outline" onClick={() => change(null)}>
          <RotateCcwIcon /> Start over from the default
        </Button>
      </div>
    );
  }
  const rows = parsed;
  const patterns = plugin.permissions.secrets ?? [];
  const write = (next: readonly SettingRecord[]) => change(serializeRecords(next));
  const setCell = (index: number, column: string, cell: string) =>
    write(rows.map((row, at) => (at === index ? { ...row, [column]: cell } : row)));

  return (
    <div id={id} className="flex flex-col gap-2">
      {rows.length === 0 && <p className="text-xs text-muted-foreground">None.</p>}
      {rows.map((row, index) => (
        <div key={index} className="flex items-start gap-2 rounded-md border p-2">
          <div className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-2">
            {columns.map((column) => (
              <div key={column.id} className="flex min-w-0 flex-col gap-1">
                {index === 0 && <span className="text-xs text-muted-foreground">{column.label}</span>}
                <Cell
                  column={column}
                  row={row}
                  index={index}
                  providers={providers}
                  patterns={patterns}
                  set={(cell) => setCell(index, column.id, cell)}
                />
              </div>
            ))}
          </div>
          {rows.length > 1 && (
            <div className="flex flex-col">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Move row ${index + 1} up`}
                title="Move up"
                disabled={index === 0}
                onClick={() => write(moved(rows, index, -1))}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Move row ${index + 1} down`}
                title="Move down"
                disabled={index === rows.length - 1}
                onClick={() => write(moved(rows, index, 1))}
              >
                <ArrowDownIcon />
              </Button>
            </div>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove row ${index + 1}`}
            title="Remove"
            onClick={() => write(rows.filter((_, at) => at !== index))}
          >
            <XIcon />
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => write([...rows, {}])}>
          <PlusIcon /> Add
        </Button>
        {value !== null && (
          <Button size="sm" variant="ghost" onClick={() => change(null)}>
            <RotateCcwIcon /> Default
          </Button>
        )}
      </div>
    </div>
  );
}

/** The rows with the one at `index` moved by `by`: the order of rows can matter, as in a list of fallbacks. */
function moved(rows: readonly SettingRecord[], index: number, by: number): SettingRecord[] {
  const next = [...rows];
  const [row] = next.splice(index, 1);
  if (row) next.splice(index + by, 0, row);
  return next;
}
