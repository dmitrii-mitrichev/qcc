# qcc documentation

The same pages, with search, are on the website: <https://qcc.quantick.dev>.

Getting started:

- [introduction.md](introduction.md) — what qcc is, what it does and how the pieces fit together.
- [installation.md](installation.md) — the install script, the desktop bundles, building from
  source, the agents, starting the daemon.
- [quick-start.md](quick-start.md) — the first threads, from the app and from the CLI.
- [concepts.md](concepts.md) — threads, turns, sessions, the timeline, providers, environments,
  projects, parents and children, plugins.

Guides and reference:

- [agents.md](agents.md) — supported agents, models, effort, switching agents, settings, MCP
  servers, permission modes, queue and steer, reset and compaction, context breakdown, message
  notes, attachments, skills.
- [projects-and-worktrees.md](projects-and-worktrees.md) — projects, isolating threads in git
  worktrees, delivering their work back, comments on changes.
- [orchestration.md](orchestration.md) — agents starting agents through the CLI, mode
  inheritance, `thread wait`, and the `orchestration` plugin (`handoff`, `review`).
- [github.md](github.md) — the `github` plugin: pull requests of a thread's branch beside the
  thread (checks, mergeability, reviews, unresolved review threads), github.com and GitHub
  Enterprise, the token as a secret, how often it asks the API, the watch that wakes the agent
  on failed checks, reviews and conflicts.
- [gitlab.md](gitlab.md) — the `gitlab` plugin: merge requests of a thread's branch beside the
  thread (pipeline, mergeability, approvals, open discussions), gitlab.com and self-hosted
  instances, the token as a secret, how often it asks the API, the watch that wakes the agent on
  a failed pipeline, comments and conflicts.
- [secrets.md](secrets.md) — secrets agents use without seeing them: the keyring or a file,
  global and project scopes, `qcc secret exec` with redacted output, `qcc secret ask` and the
  hidden field in the app, redaction of values from every timeline, and what it does not protect.
- [memory.md](memory.md) — one memory for every agent: entries agents save with `qcc memory`,
  projects and the user, the index each session starts with, confirming, retracting and undoing,
  and the agents' own memory turned off while it is on.
- [automations.md](automations.md) — prompts the daemon sends an agent on a schedule (cron or
  intervals): new thread or one thread per automation, overlapping and missed runs, history.
- [remote-access.md](remote-access.md) — the app in a phone's browser in the local network:
  turning it on, pairing devices with a QR code, revoking them, what it protects against and what
  not (plain HTTP: for a network you trust), what the browser leaves out.
- [desktop.md](desktop.md) — running the desktop app (`./dev desktop`, `./dev app`) and what each
  screen, panel and shortcut does.
- [cli.md](cli.md) — every `qcc` command and option, generated from the CLI itself.
- [releasing.md](releasing.md) — making a release: the versions, the changelog, the tag, what the
  release workflow builds.
- [development.md](development.md) — dev commands, repository architecture, and recorded agent
  traffic for bridge tests.
- [plugins.md](plugins.md) — writing a plugin: host limits, plugin UI, commands, skills, threads,
  following every thread, desktop notifications (the `notify` plugin), secrets and HTTP for
  plugins, settings and permissions.
