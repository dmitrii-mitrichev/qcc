# Changelog

All notable changes to qcc are written down here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and qcc follows
[Semantic Versioning](https://semver.org/); see [Versioning](docs/releasing.md#versioning).

## [0.7.0] - 2026-12-07

Protocol version 27, plugin API 0.12: a daemon, the CLI and the app of 0.6.0 do not talk to those of
this release, and plugins built for API 0.11 have to be rebuilt. Sessions can now name their thread,
report the model and effort they run and list their commands.

### Added

- An agent's session names its thread: Codex from its own thread name, ACP agents from
  `session/list`. A title from the agent replaces the automatic one, never a title given in qcc.
- Codex, Claude Code and ACP agents report the model and effort their session runs; a thread with no
  model of its own shows that model, and the effort as the default.
- ACP agents list their commands live, compact through the agent's own command, and report command
  exit codes, the model's context window, image support and the context after a prompt that brought
  no usage, such as `/compact`.
- opencode: effort levels from its model variants, todo lists from `todowrite`, and support for
  opencode 2.x: its model listing, sub-agents with their steps under the call that started them,
  diffs of file changes and compactions the agent made by itself.

### Changed

- The sidebar's thread tree takes one line per thread: status dot, title, repository chip, agent
  mark and time. Parents count the threads they started and fold; children stand right of their
  parent under a family line. Opening a thread unfolds its family.
- opencode runs in Ask and Full only, through permission rules merged into the user's own
  `OPENCODE_CONFIG_CONTENT`; every opencode process gets a random server password. Thought tokens
  count as output, and the spending of a session of opencode before 2.0 is read in whole.
- A thread, a default or an automation that keeps a permission mode its agent no longer offers
  starts in the nearest stricter mode; with none stricter, the start stops instead of loosening it.

### Fixed

- The composer keeps its context ring whenever any source knows the window, such as during a resumed
  Claude Code session's long first turn, and shows the same numbers as the panel.
- Status dots in the sidebar are round at every zoom.

### Removed

- The reviewers plugin. The daemon deletes the copy an older daemon installed, so it does not load
  as a third-party plugin.

## [0.6.0] - 2026-12-07

Protocol version 26, plugin API 0.11: a daemon, the CLI and the app of 0.5.0 do not talk to those of
this release, and plugins built for API 0.10 have to be rebuilt. An agent's skill now carries an
`origin`, `installed` or `built-in`.

### Added

- Files and pictures can be attached to a new thread's first message: the composer's paperclip,
  paste and drop.
- A thread's right panel has tabs: Context window with a breakdown and the history of requests,
  Activity with the current turn, Thread info with whole paths, and the thread's MCP servers.
- A thread id in the text of the timeline, inline code included, is drawn as a chip with the
  thread's status and title and leads to the thread.
- Runs of the agent's finished steps in the timeline fold into one line that counts them.
- The thread list has search, All/Running/Needs attention filters, pinned threads and groups,
  two-line titles, an activity line and folded usage limits.
- `skill.read` for plugins: a skill's text and the files of its folder.

### Changed

- The app's design is reworked: one scale of sizes and spacing, AA contrast for secondary text,
  status badges, and dialogs that open as sheets on narrow screens.
- The New thread dialog is denser: agent cards in a row, a large message field with project,
  folder and worktree chips, model, effort and permission chips under it; advanced settings fold
  away and are remembered per project. The New project dialog shows folder rows with Git marks and
  recent folders.
- Skills live on their own screen only, with no tab in the settings: one kind of folding group for
  qcc and each agent, search, and an inspector of a skill's text, source, files and details. An
  agent's own skills come first, in the agent's order, and the built-in ones under a heading of
  their own.
- The MCP servers screen is an integrations manager: state counters that filter, search, compact
  rows with a switch and a menu, and a details sheet.
- Metrics has a value axis on the chart and a ranking of projects, agents and models with share
  bars.
- The timeline uses one type scale: step lines at 13px, paths, commands and tool input in a smaller
  monospace.
- A thread is shown as Done in green only until it is opened.
- Agents are told to name threads by their whole id.

### Fixed

- On a phone: bottom tabs that stay under the list and every screen, the system's back gesture
  leaves a thread, select lists and popups stay on the screen, dialogs focus themselves rather than
  a field and scroll when taller than the screen, and Settings, agent cards and titles fit the
  width.

## [0.5.0] - 2026-12-06

Protocol version 24, plugin API 0.10: a daemon, the CLI and the app of 0.4.0 do not talk to those of
this release, and plugins built for API 0.9 have to be rebuilt. Interactions now carry a list of
questions answered together instead of a single question.

### Added

- Remote access: `qccd` serves the app to a browser over HTTP and its API over a WebSocket, to
  devices paired with a token. `qcc remote enable|disable|pair|devices|revoke`, pairing by a QR
  code, and a Remote access section in the app's settings. Works behind a reverse proxy: `--host`
  names, `--trusted-proxy`, and `--url` for the public address pairing links lead to. See
  [Remote access](docs/remote-access.md).
- The app in a browser and on a phone: one column on narrow screens, touch-friendly rows, a PWA
  manifest; features that need the native app are left out.
- Questions asked together are answered together in one card, with a tab per question, option
  descriptions and previews, multi-select and own words. Claude Code's `AskUserQuestion` and
  Codex's `request_user_input` come as one such interaction; the CLI answers with `--answer` once
  per question.
- The GitHub plugin shows the pull requests of a thread's branch beside the thread.
- The app shows its version in the settings and a button when a newer release is out.
- Nix packages in the flake (`qcc`, `desktop`, `default`); `install.sh` points NixOS to the flake.
- The bundled `qcc-plugins` skill tells agents how to write, build and install a qcc plugin.
- The MIT license text.

### Changed

- Zoom, timeline text size and panel widths are kept for each device apart: the desktop app and
  every paired remote device.
- qcc's skills are switched on and off in the settings, not in a thread's side panel.

### Fixed

- A plugin that claims the id of a bundled plugin from another directory is refused instead of
  getting the bundled plugin's permissions.

## [0.4.0] - 2026-12-05

Protocol version 19: a daemon, the CLI and the app of 0.3.0 do not talk to those of this release.
The plugin API stays at 0.9, but `input-tokens` of `token-usage` no longer includes cached input:
a bridge whose agent counts the cache within the input takes it out.

### Added

- `qcc desktop`: see and change the app's settings and block layout from the command line
  (`qcc desktop layout list|move|hide|show|reset`, `qcc desktop set|unset|show|reset`).
- The bundled `desktop` plugin gives agents the `qcc-desktop` skill, so they can rearrange the app
  when asked.

### Changed

- The app's settings (block layout, panel widths, interface scale and timeline text size, the
  editor, showing example plugins and ignored files, what Enter does while an agent works, the
  Agents view) are kept by the daemon in `<data>/desktop.json` instead of the window; every open
  window follows a change at once. Settings kept by the window before are moved over once.
- Token usage counts cached input apart from input for every agent; Codex's reports have the cache
  taken out of input, and the usage already recorded from Codex is migrated the same way.

## [0.3.0] - 2026-12-05

Protocol version 18, plugin API 0.9: a daemon, the CLI and the app of 0.2.0 do not talk to those of
this release, and plugins built for API 0.7 have to be rebuilt.

### Added

- A website with the documentation and search: [qcc.quantick.dev](https://qcc.quantick.dev), with
  new introduction, installation, quick start and concepts pages and a CLI reference generated from
  the CLI's definitions.
- A file read in the timeline opens in the viewer at the lines that were read: reads carry their
  line range. Codex's reads of one file show as reads.
- Open a file in the system's default app from Changes, the file tree and the viewer.
- A project's archived threads are shown on their own in the sidebar, remembered per group.
- Plugin views name their icon, which the side panel draws instead of the puzzle piece.

### Changed

- The side panel's tabs are icons with the name in a tooltip.
- Changes is only a thread tab, no longer in the side panel.
- The composer's bar stays on one line, shedding words and then whole chips as it narrows.
- The new thread dialog keeps the model, effort and permissions per agent and draws effort and
  permission mode like the composer's chips.
- The link to the parent thread is an icon button with the parent's name in its tooltip.
- A group's archived-threads toggle sits left of its other actions.

### Removed

- The Overview and Live screens: the sidebar already shows who waits, works or is done.

## [0.2.0] - 2026-12-04

Protocol version 17, plugin API 0.7: a daemon, the CLI and the app of 0.1.0 do not talk to those of
this release, and plugins built for API 0.3 have to be rebuilt.

### Added

- Secrets: tokens and passwords kept by the daemon in the system keyring or a file store, per
  project or global. `qcc secret set`, `list`, `rm`, `exec` (runs a command with secrets in its
  environment and redacts their values from the output) and `ask`, with which an agent asks the
  user for a missing secret; values are redacted from timelines. The app manages them in the
  settings and on a project's Secrets tab, and shows an agent's request as a hidden field. The
  `qcc-secrets` skill tells agents how to use them.
- A GitLab plugin: the merge requests of a thread's branch in a panel beside it, with instances set
  up as rows of a URL and a token.
- Sub-agents in the timeline: the steps of a sub-agent of Claude Code, Codex or opencode go under
  the call that runs it, which the app shows as a card that unfolds into its log, with the
  sub-agent's report and what it spent.
- What an agent waits on in the background (commands, monitors, sub-agents, wakeups, scheduled
  prompts, Codex sleeping within a turn), pinned over the composer with countdowns and marked
  wherever the thread is listed.
- The agent's task list (Claude Code's TodoWrite and task tools, Codex plans, ACP plans) over the
  composer, its count on cards and rows, and its items in the timeline. Claude Code's task tools
  are used only when the `todo-tools` setting is on; Claude 5 models go without them by default.
- Notes on the agent's replies, left where they belong in the text and sent with the next message.
- Changes: the unchanged lines hidden between hunks expand, and find searches a thread's changes,
  folded lines included.
- The files tree shows ignored files, dimmed, behind a toggle (`thread.list_dir` lists them on
  request).
- Plugin settings of the `secret` and `records` kinds, and a settings UI node; a plugin's settings
  open from its view.
- A timeline text size apart from the interface scale.
- `install.sh` installs the desktop app too: on Linux x86_64 the AppImage unpacked to
  `~/.local/lib/qcc-desktop` with a menu entry, on macOS `qcc.app` in `/Applications` (or
  `~/Applications`) with the quarantine flag cleared. `QCC_NO_DESKTOP=1` or `--no-desktop` skips
  it. Desktop bundles get a `.sha256` in the release, which the installer checks.

### Changed

- The composer bar carries the agent and model selector, the permission mode and a context ring
  instead of the header; effort and permission chips show how strong the setting is; queue or
  steer is picked from a split send button, also before a turn starts; work shows as a pulsing dot.
- Switching a thread's agent asks for confirmation; other agents' models are asked for only when
  needed; the search text is offered as a model id only when no listed model matches.
- Plugin thread commands are in the thread's context menu (several of one plugin share a submenu)
  instead of a More menu and an Archive button in the header.
- Settings are on tabs, with folded plugin cards and grouped general settings.

### Fixed

- The project dialog scrolls instead of growing past the window.
- Styled scrollbars, so the sidebar's no longer shows through menus.
- The plugin host keeps thread changes from plugins without the `thread-events` permission.
- The desktop app builds on macOS again: two of its files differed only in case.

## [0.1.0] - 2026-11-28

The first release. Protocol version 12, plugin API 0.3.

### Added

- `qccd`, a daemon that runs agent sessions as threads, keeps their timelines in a SQLite journal
  and keeps working when no client is connected; `qcc`, its CLI, with `--json` on every command.
- Providers for Claude Code (`claude -p`), Codex (`codex app-server`) and opencode (`opencode acp`),
  turned into one timeline: messages, reasoning, plans, commands with output, edits with diffs, tool
  and MCP calls, permission prompts and questions.
- Per-thread model, effort and permission mode (including read-only), switching them or the agent
  itself between turns; queueing a message or steering it into the running turn; compaction, a new
  conversation in the same thread, and forking a thread from any turn.
- Git worktree environments: a thread on its own branch, its changes by part (uncommitted work,
  commits), comments on lines of the diff for the agent, delivering the work back to the checkout,
  and archiving.
- Orchestration: agents start, wait for and read other agents through the CLI; children inherit the
  parent's project, model and permission mode and never run looser than the parent.
- Projects that group threads, with icons; automations that send an agent a prompt on a schedule.
- MCP servers, skills and per-agent settings kept in the daemon and added to every agent's own,
  switchable per thread.
- Context window usage and its breakdown, token and tool metrics, and the usage limits of the Claude
  and Codex subscriptions.
- A desktop app (Tauri) over the same daemon: an overview of who needs you, a Live wall of running
  agents, the timeline with answers to prompts, Changes with review comments, Metrics, settings,
  attachments and pasted images, and desktop notifications.
- WebAssembly plugins (`wasm32-wasip2`) with explicit permissions, a declarative UI and sandboxed web
  views; the built-in providers, worktrees, orchestration, reviewers and notifications are plugins
  themselves.
- Reviewers: a plugin whose agents review a thread's changes on their own and leave findings on it.
- Files in the desktop app: a thread's directory as a tree in the side panel, a read-only file
  viewer with highlighting, markdown and pictures, and paths in the timeline (links, inline code,
  the file a step works on) that open the file at its line. Files and the diff of one file open in
  tabs of the thread, which each thread remembers across restarts; `Open in editor` on a file.
- Code navigation in the file viewer and in diffs, read with tree-sitter (Rust, TypeScript and TSX,
  JavaScript and JSX, Go, Python, Java, Kotlin): a click on a word marks where else it stands in the
  file (`F3`/`Enter` go between them); `Shift+F12` lists its usages in all the thread's files in a
  tab; `Ctrl+click` or `F12` goes to a definition in the file or the thread's other files; an
  outline of the file's symbols. Back and forward remember a thread's tabs and the spot in a file.
- Completion in the composer: skills and the agent's slash commands after `/` (the project's own
  skills included), files and folders of the thread's directory after `@`, matched fuzzily.
- Agents' slash commands: Claude Code's and opencode's commands are listed
  (`qcc provider commands`) and a message starting with `/name` reaches the agent the way it runs
  one; a skill written `/name` goes to Codex as its own skill mention.
- CLI commands over a thread's files, the same the app uses: `qcc thread paths` (fuzzy search),
  `qcc thread ls`, `qcc thread cat` and `qcc thread search` (where a word is used, as ripgrep
  does it).
- The agent's logo in a thread's sidebar row (providers declare it as an SVG mark), next to the
  thread's project and its status.
- Release builds for Linux (x86_64, aarch64) and macOS: `install.sh`, which installs `qcc` and
  `qccd` with one command (`curl -LsSf https://raw.githubusercontent.com/quantk/qcc/main/install.sh | sh`),
  the shell installers of each, and desktop bundles (`.deb`, AppImage, `.dmg`) with both inside.

### Changed

- The right panel of a thread has five tabs: Context takes in Usage, Thread takes in Details and
  the thread's MCP servers and skills (which move there from the thread's own tabs), and Activity
  leaves out what Changes shows.
- Since the candidates, the protocol went from 8 to 12 and the plugin API from 0.1 to 0.3: providers
  can declare an `icon` and `list-commands`, `list-skills` takes a working directory, and file
  access has `working-dir` and `home` roots (`home-files` in `plugin.toml`). Plugins built for 0.1
  have to be rebuilt.

### Fixed

- Long diff lines stay inside the file's box in Changes, dialog content inside its popup, and the
  duration, copy and menu buttons of a reply line up on one row.
- The macOS builds run on `macos-26` runners: GitHub retired `macos-14`, which cancelled every macOS
  job of 0.1.0-rc.1.
