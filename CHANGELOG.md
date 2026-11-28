# Changelog

All notable changes to qcc are written down here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and qcc follows
[Semantic Versioning](https://semver.org/); see [Versioning](docs/releasing.md#versioning).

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
