// A plugin setting of rows, edited as a small table. Secret columns hold the names
// of secrets, each shown with whether its value is set.

import { CircleAlertIcon, PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";

import type { PluginInfo, SettingColumn, SettingField } from "../../api/protocol.gen";
import { type SettingRecord, parseRecords, serializeRecords } from "../../state/settingRecords";
import { SecretStatus } from "./SecretSettingField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function RecordsSettingField(props: {
  id: string;
  plugin: PluginInfo;
  field: SettingField;
  columns: readonly SettingColumn[];
  value: string | null;
  change: (value: string | null) => void;
}) {
  const { id, plugin, field, columns, value, change } = props;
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
            {columns.map((column) => {
              const cell = row[column.id] ?? "";
              return (
                <div key={column.id} className="flex min-w-0 flex-col gap-1">
                  {index === 0 && <span className="text-xs text-muted-foreground">{column.label}</span>}
                  <Input
                    aria-label={`${column.label}, row ${index + 1}`}
                    className={column.kind === "secret" ? "font-mono" : undefined}
                    value={cell}
                    placeholder={column.default ?? column.label}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setCell(index, column.id, event.target.value)}
                  />
                  {column.kind === "secret" && <SecretStatus name={cell.trim() || column.default || ""} patterns={patterns} what={column.label.toLowerCase()} />}
                </div>
              );
            })}
          </div>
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
