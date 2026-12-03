import type { PluginInfo, SettingField, Settings } from "../api/protocol.gen";

export function pluginSetting(settings: Settings, plugin: string, field: string): string | null {
  return settings.plugins?.[plugin]?.[field] ?? null;
}

export function effectiveSetting(settings: Settings, plugin: PluginInfo, field: string): string | null {
  const declared = plugin.settings?.find((candidate) => candidate.id === field);
  return pluginSetting(settings, plugin.id, field) ?? declared?.default ?? null;
}

/** `null` or empty text goes back to the default. */
export function withPluginSetting(settings: Settings, plugin: string, field: string, value: string | null): Settings {
  const values = { ...settings.plugins?.[plugin] };
  if (value === null || value === "") delete values[field];
  else values[field] = value;
  const plugins = { ...settings.plugins };
  if (Object.keys(values).length === 0) delete plugins[plugin];
  else plugins[plugin] = values;
  return { ...settings, plugins };
}

export function defaultLabel(field: SettingField): string {
  return field.default ? `Default (${field.default})` : "Not set";
}
