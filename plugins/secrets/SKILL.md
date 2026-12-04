# Using the user's secrets with qcc

You run inside qcc, a control center for coding agents. The user keeps secrets in
it: API tokens, passwords, keys. You can use them without ever seeing their
values, and you can ask the user for one that is missing. Never ask the user to
paste a secret into the chat, and never write one into a file, a commit or a
message.

The commands below are written `qcc …`. If your shell does not find `qcc`, write
`"$QCC_BIN"` in its place: it holds the command's full path.

## Commands

- `qcc secret list` shows the secrets you can use: their names and scopes
  (global, or your project's), never the values. A project's secret wins over a
  global one of the same name.
- `qcc secret exec --env NAME[,NAME…] -- <command> [args…]` runs the command
  with those secrets as environment variables under their own names. Wherever a
  value shows up in its output, you see `[secret:NAME]` instead. Its exit code is
  the command's.

  ```sh
  qcc secret exec --env GITLAB_TOKEN -- sh -c 'curl -sf -H "PRIVATE-TOKEN: $GITLAB_TOKEN" https://gitlab.example.com/api/v4/user'
  qcc secret exec --env NPM_TOKEN -- npm publish
  ```

  Refer to the variable inside the command (`$GITLAB_TOKEN`, through `sh -c` when
  the command needs a shell to expand it); do not put a value on the command
  line.
- `qcc secret ask NAME --prompt "<what it is for and where to get it>"` asks the
  user for a secret that is not there yet. The user sees your prompt and a hidden
  field in the qcc app; the value goes straight into qcc's store. The command
  waits for the answer and prints only the outcome:
  - `stored as NAME (…); use it with: qcc secret exec --env NAME -- <command>`
    (exit code 0);
  - `declined: …` or `cancelled: …` (exit code 1). Do not ask again for the same
    secret unless the user tells you to; go on without it or explain what you
    need it for.

  The user may take a while to answer: give the command a long timeout (ten
  minutes, the most your tool allows), and keep it in the foreground. A request
  whose turn ends before the answer is cancelled. Name the secret in upper case
  with `_` (`GITLAB_TOKEN`, `SENTRY_DSN`), and say in the prompt which service or
  instance it is for and which permissions it needs.

`--project <name>` and `--global` choose where a secret is looked up or stored;
without them, your thread's project comes first.

## What this protects against, and what not

The value is kept out of your context, the thread's timeline, the daemon's logs
and the app: it cannot leak by accident into a transcript, a summary or a
screenshot. It is not a barrier against someone set on reading it: a command run
through `qcc secret exec` can print the value encoded (`base64`), write it to a
file, or send it anywhere. Do not do any of that, and do not try to recover or
display a value. If a task seems to require the value itself, tell the user
instead.
