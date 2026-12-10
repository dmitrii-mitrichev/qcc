//! `qcc memory import` on the real wasm host, fed what the Claude Code and Codex
//! bridges read from their fixtures (`plugins/provider-*/fixtures/memory/native.json`).
//! The messages of a sequence of imports are compared with
//! `plugins/memory/fixtures/import.txt`: a repeated import adds nothing, a retracted
//! entry is not brought back, and an item changed at its source replaces the entry
//! made of it.

use std::path::PathBuf;

use qcc_domain::{NativeMemoryReport, ProjectKey, ThreadId};
use qcc_plugin_host::KeyOf;
use qcc_plugin_testkit::{
    Bench, Outcome, PluginRequest, ThreadsAnswer, ThreadsCall, assert_golden_text,
};

fn repo(path: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").join(path)
}

fn report(provider: &str) -> NativeMemoryReport {
    let path = repo(&format!("plugins/provider-{provider}/fixtures/memory/native.json"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// `/work/app` is a repository; `/gone/service` is no more.
fn bench() -> Bench {
    Bench::bundled("memory")
        .daemon(|call| match call {
            ThreadsCall::ProjectKey(KeyOf::Dir(dir)) if dir.starts_with("/work/app") => {
                Ok(ThreadsAnswer::ProjectKey(ProjectKey {
                    key: "github.com/o/app".into(),
                    root: "/work/app".into(),
                }))
            }
            ThreadsCall::ProjectKey(KeyOf::Dir(dir)) => Err(format!("{dir} does not exist")),
            ThreadsCall::ReadNativeMemory { .. } => Ok(ThreadsAnswer::Done),
            other => Err(format!("unexpected {other:?}")),
        })
        .build()
}

/// Run `qcc memory import`, answering the read with `report`.
fn import(bench: &Bench, provider: &str, report: NativeMemoryReport, dry_run: bool) -> String {
    let mut args = vec![("provider".to_owned(), provider.to_owned())];
    if dry_run {
        args.push(("dry-run".into(), "true".into()));
    }
    let handle = bench.handle().clone();
    let command = PluginRequest::Command {
        command: "import".into(),
        thread: None,
        args,
        caller: None,
        cwd: None,
    };
    let running = std::thread::spawn(move || handle.call_blocking(command));
    let calls = bench.wait_for_call("asked for the agent's memory", |call| {
        matches!(call, ThreadsCall::ReadNativeMemory { .. })
    });
    let request = calls
        .iter()
        .rev()
        .find_map(|call| match call {
            ThreadsCall::ReadNativeMemory { request, .. } => Some(*request),
            _ => None,
        })
        .unwrap();
    bench.take_calls();
    bench.post(PluginRequest::NativeMemoryRead {
        request,
        provider: provider.into(),
        answer: Ok(report),
    });
    match running.join().unwrap().expect("the import answers") {
        Outcome::CommandResult { message, .. } => message,
        other => panic!("answered {other:?}"),
    }
}

fn run(bench: &Bench, command: &str, args: &[(&str, &str)]) -> String {
    let outcome = bench
        .call(PluginRequest::Command {
            command: command.into(),
            thread: None,
            args: args.iter().map(|(k, v)| ((*k).into(), (*v).into())).collect(),
            caller: None::<ThreadId>,
            cwd: Some("/work/app".into()),
        })
        .unwrap_or_else(|error| panic!("{command}: {error}"));
    match outcome {
        Outcome::CommandResult { message, .. } => message,
        other => panic!("{command} answered {other:?}"),
    }
}

/// Entry ids are made from the time: the same in every run once written as `mem_…`.
fn steady(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("mem_") {
        out.push_str(&rest[..at]);
        out.push_str("mem_…");
        rest = rest[at + 4..].trim_start_matches(|c: char| c.is_ascii_alphanumeric());
    }
    out.push_str(rest);
    out
}

#[test]
fn imports_add_once_and_follow_their_sources() {
    let bench = bench();
    let mut log = String::new();
    let mut step = |name: &str, message: String| {
        log.push_str(&format!("## {name}\n{}\n\n", steady(&message)));
    };

    step("claude-code, dry run", import(&bench, "claude-code", report("claude-code"), true));
    let listed = run(&bench, "list", &[("all", "true")]);
    assert_eq!(listed, "No entries.", "a dry run changes nothing");
    step("claude-code", import(&bench, "claude-code", report("claude-code"), false));
    step("claude-code again", import(&bench, "claude-code", report("claude-code"), false));
    step("codex", import(&bench, "codex", report("codex"), false));

    // The user takes one back; importing again does not bring it back.
    let found = run(&bench, "search", &[("query", "Postgres compose"), ("scope", "project")]);
    let id = found.split(['[', ']']).nth(1).expect("an entry id").to_owned();
    run(&bench, "retract", &[("id", &id), ("reason", "the compose file moved")]);
    step("codex after a retraction", import(&bench, "codex", report("codex"), false));

    // An item that changed at its source replaces the entry made of it.
    let mut changed = report("codex");
    let item = changed
        .items
        .iter_mut()
        .find(|item| item.title.starts_with("`./scripts/check.sh`"))
        .unwrap();
    item.title = "`./scripts/check.sh --all` is the same check CI runs.".into();
    step("codex, one item changed", import(&bench, "codex", changed, false));

    let listed = run(&bench, "list", &[]);
    step("what the app's project sees", listed);
    assert_golden_text(repo("plugins/memory/fixtures/import.txt"), &log);
}

#[test]
fn an_undone_import_can_be_made_again() {
    let bench = bench();
    let first = import(&bench, "claude-code", report("claude-code"), false);
    assert!(first.starts_with("Imported 5 entries"), "{first}");
    let undone = run(&bench, "undo", &[("event", "ev_1")]);
    assert!(undone.starts_with("Undid ev_1"), "{undone}");
    assert_eq!(run(&bench, "list", &[]), "No entries.");

    let again = import(&bench, "claude-code", report("claude-code"), false);
    assert!(again.starts_with("Imported 5 entries"), "{again}");
    assert!(!again.contains("imported before"), "{again}");
    assert_eq!(
        run(&bench, "list", &[]).lines().count(),
        5,
        "the user's one and the project's four"
    );
}
