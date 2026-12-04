// Plugin commands (`qcc <plugin> <command>`) go into the palette; those acting on a
// thread also into its context menu. Parameters are asked for in a dialog.

import type { CommandContribution, CommandListResult, PluginInfo, ThreadId } from "../../api/protocol.gen";
import { store } from "../../state/store";
import type { UiModule, UiRegistry } from "../../ui/registry";
import { CommandDialog } from "./CommandDialog";

const COMMANDS = "plugins.commands";

const commandKey = (command: CommandContribution) => `plugin:${command.plugin}/${command.id}`;

/** More thread commands than this from one plugin go into a submenu named after it. */
const INLINE_THREAD_COMMANDS = 2;

export function openCommand(ui: UiRegistry, command: CommandContribution, threadId: ThreadId | null) {
  ui.showDialog(({ close }) => <CommandDialog command={command} threadId={threadId} close={close} />);
}

export function commandsModule({ commands }: CommandListResult, plugins: readonly PluginInfo[]): UiModule {
  return {
    id: COMMANDS,
    activate(ui) {
      for (const command of commands) {
        ui.command({
          id: commandKey(command),
          title: command.thread ? `${command.title} (this thread)` : command.title,
          enabled: () => !command.thread || store().getState().selected !== null,
          run: () => openCommand(ui, command, store().getState().selected),
        });
      }
      const threadCommands = commands.filter((command) => command.thread);
      const perPlugin = new Map<string, number>();
      for (const command of threadCommands) perPlugin.set(command.plugin, (perPlugin.get(command.plugin) ?? 0) + 1);
      for (const command of threadCommands) {
        const plugin = plugins.find((plugin) => plugin.id === command.plugin);
        const crowded = (perPlugin.get(command.plugin) ?? 0) > INLINE_THREAD_COMMANDS;
        ui.threadMenuItem({
          id: commandKey(command),
          title: command.title,
          order: 44,
          group: "plugin-commands",
          submenu: crowded ? (plugin?.name ?? command.plugin) : undefined,
          when: (thread) => !thread.archived,
          run: (thread) => openCommand(ui, command, thread.id),
        });
      }
    },
  };
}

export const pluginCommandsModule: UiModule = {
  id: "core.plugin-commands",
  activate(ui) {
    // Read again whenever the set of plugins is, like their UI.
    let seen: readonly PluginInfo[] | null = null;
    const sync = () => {
      const { plugins, daemon } = store().getState();
      if (plugins === seen || daemon.status !== "connected") return;
      seen = plugins;
      store()
        .api.call("command.list", {})
        .then((result) => {
          const shown = new Set(plugins.map((plugin) => plugin.id));
          const commands = result.commands.filter((command) => shown.has(command.plugin));
          if (seen === plugins) ui.activate(commandsModule({ commands }, plugins));
        })
        .catch(() => {
          seen = null;
        });
    };
    const stop = store().subscribe(sync);
    sync();
    return () => {
      stop();
      ui.deactivate(COMMANDS);
    };
  },
};
