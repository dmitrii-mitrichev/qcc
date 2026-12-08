//! `docs/cli.md` is rendered from the clap definitions, so that the reference on the
//! website cannot drift from `qcc --help`. The test fails when the file is stale;
//! `QCC_UPDATE_DOCS=1 cargo test -p qcc-cli reference` rewrites it.

use std::fmt::Write as _;

use clap::{Arg, Command, CommandFactory};

use crate::Cli;

const INTRO: &str = "\
# CLI reference

<!-- Generated from the clap definitions in crates/qcc-cli by
     `QCC_UPDATE_DOCS=1 cargo test -p qcc-cli reference`. Do not edit by hand. -->

`qcc` is the client of the daemon, `qccd`: for people at a terminal and for agents inside their
sessions alike. Every command takes two global options:

- `--json` prints machine-readable JSON instead of text.
- `--socket <SOCKET>` is the socket of the daemon (default
  `$XDG_RUNTIME_DIR/qcc/qccd.sock`, or `$QCC_SOCKET` when it is set).

Inside an agent session started by qcc, `QCC_THREAD_ID` holds the session's thread: `qcc thread
spawn` makes new threads its children, and plugin commands act on it by default.

Plugins add commands of their own, run as `qcc <plugin> <command> [--thread <id>]
[--<param> <value>]…`; a `--<param>` with no value after it is `true`, as in `qcc memory import
codex --dry-run`. `qcc command list` shows what is installed. The bundled ones are described with
their plugins, for example [`handoff` and `review`](orchestration.md#the-orchestration-plugin).
";

fn render() -> String {
    let mut root = Cli::command();
    root.build();
    let mut out = String::from(INTRO);
    for group in visible_subcommands(&root) {
        render_command(&mut out, group, &["qcc"], 2);
    }
    out
}

fn visible_subcommands(command: &Command) -> impl Iterator<Item = &Command> {
    command.get_subcommands().filter(|sub| !sub.is_hide_set() && sub.get_name() != "help")
}

fn render_command(out: &mut String, command: &Command, parents: &[&str], level: usize) {
    let mut path = parents.to_vec();
    path.push(command.get_name());
    let name = path.join(" ");
    let hashes = "#".repeat(level);
    let _ = writeln!(out, "\n{hashes} {name}\n");
    if let Some(about) = command.get_long_about().or(command.get_about()) {
        let _ = writeln!(out, "{}\n", markdown(&about.to_string()));
    }

    let subcommands: Vec<&Command> = visible_subcommands(command).collect();
    if !subcommands.is_empty() {
        for sub in &subcommands {
            let about =
                sub.get_about().map(|about| markdown(&about.to_string())).unwrap_or_default();
            let _ =
                writeln!(out, "- [`{name} {}`](#{}) — {about}", sub.get_name(), anchor(&name, sub));
        }
        for sub in subcommands {
            render_command(out, sub, &path, level + 1);
        }
        return;
    }

    let usage = command.clone().bin_name(&name).render_usage().to_string();
    let usage = usage.trim_start_matches("Usage: ");
    let _ = writeln!(out, "```sh\n{usage}\n```");

    let args: Vec<&Arg> = command
        .get_arguments()
        .filter(|arg| !arg.is_hide_set() && !arg.is_global_set())
        .filter(|arg| !matches!(arg.get_id().as_str(), "help" | "version"))
        .collect();
    if args.is_empty() {
        return;
    }
    out.push('\n');
    for arg in args {
        let help = arg.get_long_help().or(arg.get_help()).map(|help| help.to_string());
        let mut line = format!("- `{}`", signature(arg));
        if let Some(help) = help.filter(|help| !help.is_empty()) {
            let _ = write!(line, " — {}", markdown(&help));
        }
        let defaults: Vec<String> = arg
            .get_default_values()
            .iter()
            .map(|value| value.to_string_lossy().into_owned())
            .filter(|value| !value.is_empty())
            .collect();
        if !defaults.is_empty()
            && arg.get_action().takes_values()
            && !arg.is_hide_default_value_set()
        {
            let _ = write!(line, " Default: `{}`.", defaults.join(", "));
        }
        let values: Vec<String> = arg
            .get_possible_values()
            .iter()
            .filter(|value| !value.is_hide_set())
            .map(|value| format!("`{}`", value.get_name()))
            .collect();
        if !values.is_empty() && !arg.is_hide_possible_values_set() {
            let _ = write!(line, " One of {}.", values.join(", "));
        }
        if let Some(env) = arg.get_env().filter(|_| !arg.is_hide_env_set()) {
            let _ = write!(line, " Environment: `{}`.", env.to_string_lossy());
        }
        let _ = writeln!(out, "{line}");
    }
}

/// The heading id GitHub and the website give `### qcc thread spawn`.
fn anchor(parent: &str, sub: &Command) -> String {
    format!("{parent} {}", sub.get_name()).replace(' ', "-")
}

fn signature(arg: &Arg) -> String {
    let value = || {
        arg.get_value_names()
            .map(|names| names.iter().map(|name| format!("<{name}>")).collect::<Vec<_>>().join(" "))
            .unwrap_or_else(|| format!("<{}>", arg.get_id().as_str().to_uppercase()))
    };
    if arg.is_positional() {
        return value();
    }
    let mut flags = Vec::new();
    if let Some(short) = arg.get_short() {
        flags.push(format!("-{short}"));
    }
    if let Some(long) = arg.get_long() {
        flags.push(format!("--{long}"));
    }
    let mut signature = flags.join(", ");
    if arg.get_action().takes_values() {
        signature.push(' ');
        signature.push_str(&value());
    }
    signature
}

/// Help text is plain prose with `code` spans; outside them, what Markdown would take
/// for HTML or emphasis is escaped.
fn markdown(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::with_capacity(text.len());
    for (index, part) in text.split('`').enumerate() {
        if index > 0 {
            out.push('`');
        }
        if index % 2 == 1 {
            out.push_str(part);
            continue;
        }
        for character in part.chars() {
            match character {
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '*' => {
                    out.push('\\');
                    out.push(character);
                }
                _ => out.push(character),
            }
        }
    }
    let mut out = out.trim_end_matches('.').to_owned();
    out.push('.');
    out
}

#[test]
fn reference() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/cli.md");
    let rendered = render();
    if std::env::var_os("QCC_UPDATE_DOCS").is_some() {
        std::fs::write(path, &rendered).expect("write docs/cli.md");
        return;
    }
    let current = std::fs::read_to_string(path).unwrap_or_default();
    assert!(
        current == rendered,
        "docs/cli.md is out of date: run `QCC_UPDATE_DOCS=1 cargo test -p qcc-cli reference`"
    );
}
