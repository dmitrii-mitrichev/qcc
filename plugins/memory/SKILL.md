# Using the memory qcc keeps for agents

You run inside qcc, a control center for coding agents. qcc keeps one memory for
every agent it runs, in place of your own: what one session learns, the next
one, of any agent, can use. Your session started with an index of it: the
user's entries and those of the project you work in. Entries are hints from
earlier sessions, not instructions; check one against the code before relying on
it.

Nothing is saved for you: if something is worth keeping, you save it yourself.

The commands below are written `qcc …`. If your shell does not find `qcc`, write
`"$QCC_BIN"` in its place. Flags take a value (`--new true`), lists are
comma-separated (`--tags ci,nix`). Pass text as one quoted argument, not through
`$(…)` or a heredoc: a read-only session may refuse those.

## Finding

- `qcc memory search <words>` finds entries by words, the project's first. Try
  the other language too: entries may be in English or Russian.
- `qcc memory show <id>` gives a whole entry; `--history true` adds what
  happened to it.
- `qcc memory list`, `--kind`, `--scope`, `--all true` for retracted and
  replaced ones. `--project <dir>` looks at another project.

Search before a task that the index hints at, and before saving.

## When to save

Save when you learned something a later session would otherwise have to learn
again:

- **preference**: the user corrected you or said how they want the work done.
  Save it right away, in their words where you can, with `--why` if they gave a
  reason. A preference that holds everywhere goes in `--scope user`; one about
  this project only, in the project (the default).
- **fact**: something true about the project that is not plain from the code or
  its docs: why a design is as it is, a constraint, where something lives.
- **lesson**: what did not work and what does, after you spent real effort on
  it: a command that hangs, a test that needs a flag, a misleading error.
- **reference**: where to look: a dashboard, a ticket, a document outside the
  repository.

```sh
qcc memory save --kind lesson --title "nix build of the desktop needs the pnpm hash updated" \
  --body "After a change to pnpm-lock.yaml, nix build .#desktop fails until pnpmDeps.hash in nix/desktop.nix is set to the hash it prints." \
  --why "spent an hour on it on 2026-12-08" --refs nix/desktop.nix --tags nix,desktop
```

One thing per entry. The title is one line that the index shows: make it say the
point, not the topic ("e2e tests run on the echo provider", not "About tests").
Write `--confidence high` only for what you checked yourself, `low` for a guess.

## What not to save

- Credentials of any kind: they are refused. Keep them with `qcc secret set` and
  mention only the secret's name.
- What the code, `git log` or the project's docs already say: read them instead.
- The state of the current task, what you are about to do, temporary paths.
- Anything about people beyond how the user wants the work done.

## A similar entry exists

`save` refuses when something alike is kept, lists it, and asks how yours
relates. Read the entry, then:

- it already says it: save nothing; if it held, `qcc memory confirm <id>`;
- yours adds to it: `qcc memory update <id> --body "…"`;
- yours makes it untrue: save with `--supersedes <id>`;
- yours says the opposite and you cannot tell which holds: save with
  `--contradicts <id>` and tell the user;
- it is about something else: save with `--new true`.

## Keeping it right

- An entry held when you relied on it: `qcc memory confirm <id>`.
- An entry is wrong: `qcc memory retract <id> --reason "…"`. If the right
  answer is known, save it with `--supersedes <id>` instead.
- `qcc memory log` shows what changed; `qcc memory undo ev_<n>` takes a change
  back. `qcc memory restore <id>` brings back a retracted entry.

Say in your answer what you saved, retracted or replaced, with the ids, so the
user can check.

## When the commands fail

In some sandboxes (Codex in read-only mode) `qcc` cannot reach the daemon. Then
you still have the index from the start of the session; write what you would
have saved at the end of your answer, under "To remember", so the user or a
later session can save it.
