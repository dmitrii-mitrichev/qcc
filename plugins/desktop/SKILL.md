# Changing the qcc desktop app

You run inside qcc, a control center for coding agents. The user may watch you in
the qcc desktop app. What they choose for it — which blocks stand where, widths,
zoom, the editor and a few defaults — is kept by the qcc daemon, and you can see
and change it with `qcc desktop`. Every open window follows a change at once; no
restart is needed. Change the app only when the user asks you to.

The commands below are written `qcc …`. If your shell does not find `qcc`, write
`"$QCC_BIN"` in its place: it holds the command's full path. Every command takes
`--json` for machine-readable output.

## Blocks and slots

The window is made of blocks (the Threads screen, a thread's Files tab, the
Metrics screen, plugins' views, …) standing in slots:

| Slot | Where | Holds |
| --- | --- | --- |
| `views` | buttons at the top of the sidebar, each a screen | app blocks |
| `views.foot` | buttons at the foot of the sidebar (setup screens) | app blocks |
| `sidebar` | sections at the bottom of the sidebar | app blocks |
| `thread.tabs` | tabs of the thread view | any block |
| `thread.panel` | tabs of the panel beside a thread | any block |
| `thread.dock` | panels pinned above the message box | any block |
| `thread.composer` | chips beside the message box | any block |

A thread block (marked `thread` in the listing) shows one thread's content, so it
fits only the `thread.*` slots; an app block fits anywhere. A hidden block is in
no slot.

- `qcc desktop layout list` — every slot with its blocks in order, then the
  hidden ones. Blocks moved from their default place are marked `moved`. Start
  here: it gives the ids. If it says the app has not published its blocks yet,
  the app has not run against this daemon; ids still work, but nothing checks them.
- `qcc desktop layout move <block> <slot> [--position N]` — put a block into a
  slot, at the end or at position N (1 is the first). The block is named by id or
  by title (`metrics` or `Metrics`).
- `qcc desktop layout hide <block>` / `qcc desktop layout show <block>` — take a
  block out of the window, or put a hidden one back where it stands by default.
- `qcc desktop layout reset [<block>]` — put one block, or every block, back
  where it stands by default.

Examples:

```sh
qcc desktop layout move Metrics sidebar          # the Metrics screen as a sidebar section
qcc desktop layout move changes thread.panel --position 1
qcc desktop layout hide files                    # no Files tab any more
qcc desktop layout reset                         # the default layout again
```

## Other settings

- `qcc desktop show` — every setting with its value or the default.
- `qcc desktop set <key> <value>` and `qcc desktop unset <key>` (back to the
  default). Keys:
  - `zoom` — the whole window's scale in percent (`125`, `125%`), 50–200;
  - `timeline-text` — the timeline's text on top of the zoom, 85–150 percent;
  - `sidebar-width` (200–520) and `side-panel-width` (260–1000), in pixels;
  - `editor` — the command that opens a file, with `{file}`, `{line}` and
    `{column}` filled in (`code -g {file}:{line}:{column}`);
  - `show-example-plugins`, `show-ignored-files`, `agents-archived` — true or false;
  - `delivery` — what Enter does with a message while the agent works: `queue`
    or `steer`;
  - `agents-depth` (`direct` or `all`) and `agents-sort` (`started`, `recent`
    or `status`) — how the Agents list is viewed.
- `qcc desktop reset` — every setting back to the default, the layout included.
  Ask the user before this one.

## Devices

The user may open the app on a phone or a tablet too (`qcc remote devices` lists
the paired ones). `zoom`, `timeline-text`, `sidebar-width` and `side-panel-width`
are each device's own; the rest, the layout included, is shared by every device.
The commands change the app on this computer; add `--device <id|name>` to see or
change a paired device's own settings instead (`qcc desktop set zoom 90
--device phone`). `qcc desktop show` marks them `[this device]`. When the user
says "on my phone", find the device in `qcc remote devices` and name it.

What is not a setting stays in the app: open tabs, what was read, folded groups,
whether the side panel is open.
