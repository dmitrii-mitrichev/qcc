//! The memory plugin on the real wasm host: commands find their project through
//! the core, and a session that opens gets the index and has native memory
//! replaced, unless the user keeps it or the permission is not granted.

use qcc_domain::{NativeMemory, ProjectKey, ThreadId};
use qcc_plugin_host::{Grant, KeyOf, Permissions, PluginRequest, SessionOpening};
use qcc_plugin_testkit::{Bench, Outcome, ThreadsAnswer, ThreadsCall};

const PROJECT: &str = "github.com/o/qcc";

fn key(key: &str) -> ProjectKey {
    ProjectKey { key: key.into(), root: "/work".into() }
}

/// A daemon where thread `thr_a` and `/work` are in [`PROJECT`] and `/elsewhere`
/// is in another project.
fn bench(grant: Option<Permissions>) -> Bench {
    let builder = Bench::bundled("memory").daemon(|call| match call {
        ThreadsCall::ProjectKey(KeyOf::Thread(thread)) if thread.as_str() == "thr_a" => {
            Ok(ThreadsAnswer::ProjectKey(key(PROJECT)))
        }
        ThreadsCall::ProjectKey(KeyOf::Dir(dir)) if dir == "/work" => {
            Ok(ThreadsAnswer::ProjectKey(key(PROJECT)))
        }
        ThreadsCall::ProjectKey(KeyOf::Dir(dir)) if dir == "/elsewhere" => {
            Ok(ThreadsAnswer::ProjectKey(key("path:/elsewhere")))
        }
        other => Err(format!("unexpected {other:?}")),
    });
    match grant {
        Some(grant) => builder.grant(Grant::Only(grant)).build(),
        None => builder.build(),
    }
}

fn run(bench: &Bench, command: &str, args: &[(&str, &str)], caller: Option<&str>) -> String {
    let outcome = bench
        .call(PluginRequest::Command {
            command: command.into(),
            thread: None,
            args: args.iter().map(|(k, v)| ((*k).into(), (*v).into())).collect(),
            caller: caller.map(ThreadId::new),
            cwd: Some("/elsewhere".into()),
        })
        .unwrap_or_else(|error| panic!("{command}: {error}"));
    match outcome {
        Outcome::CommandResult { message, .. } => message,
        other => panic!("{command} answered {other:?}"),
    }
}

fn opening(project: Option<&str>) -> PluginRequest {
    PluginRequest::SessionOpening(Box::new(SessionOpening {
        thread: ThreadId::new("thr_b"),
        provider: "echo".into(),
        cwd: "/work".into(),
        project: project.map(key),
        native_memory: NativeMemory::Switchable,
    }))
}

fn context(bench: &Bench, project: Option<&str>) -> (Option<String>, bool) {
    match bench.call(opening(project)).expect("session opening") {
        Outcome::SessionContext { text, replaces_memory } => (text, replaces_memory),
        other => panic!("answered {other:?}"),
    }
}

#[test]
fn what_a_thread_saves_reaches_the_next_session_in_its_project() {
    let bench = bench(None);
    let saved = run(
        &bench,
        "save",
        &[("kind", "lesson"), ("title", "Run the e2e tests on the echo provider")],
        Some("thr_a"),
    );
    assert!(saved.contains(PROJECT), "{saved}");

    let (text, replaces) = context(&bench, Some(PROJECT));
    let text = text.expect("an index");
    assert!(text.contains("Run the e2e tests on the echo provider"), "{text}");
    assert!(replaces);

    // Run outside the thread, from another directory, it is another project…
    let found = run(&bench, "search", &[("query", "echo")], None);
    assert!(found.starts_with("Nothing found"), "{found}");
    // …unless it names the project.
    let found = run(&bench, "search", &[("query", "echo"), ("project", "/work")], None);
    assert!(found.contains("e2e tests"), "{found}");
    let (other, _) = context(&bench, Some("path:/elsewhere"));
    assert!(!other.unwrap().contains("e2e tests"));
}

#[test]
fn the_user_may_keep_native_memory() {
    let bench = bench(None);
    bench.call(PluginRequest::Settings(vec![("native-memory".into(), "keep".into())])).unwrap();
    let (text, replaces) = context(&bench, None);
    assert!(text.unwrap().contains("Nothing is kept"));
    assert!(!replaces);
}

#[test]
fn without_project_keys_a_command_sees_only_the_users_memory() {
    let grant = Permissions {
        kv: true,
        skills: true,
        session_context: true,
        native_memory: true,
        ..Permissions::default()
    };
    let bench = bench(Some(grant));
    let refused = bench
        .call(PluginRequest::Command {
            command: "save".into(),
            thread: None,
            args: vec![("kind".into(), "fact".into()), ("title".into(), "a fact".into())],
            caller: Some(ThreadId::new("thr_a")),
            cwd: None,
        })
        .unwrap_err();
    assert!(refused.to_string().contains("--project"), "{refused}");
    assert!(bench.calls().is_empty(), "the host refused before asking the daemon");
}

#[test]
fn without_session_context_the_host_does_not_ask() {
    let grant = Permissions { kv: true, project_keys: true, ..Permissions::default() };
    let bench = bench(Some(grant));
    assert!(bench.call(opening(Some(PROJECT))).is_err());
}
