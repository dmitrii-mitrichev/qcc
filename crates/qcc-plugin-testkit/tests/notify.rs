//! The notify plugin on the real wasm host: thread changes reach it only with the
//! `thread-events` permission.

use qcc_domain::{ThreadId, ThreadState};
use qcc_plugin_host::{Grant, Permissions, PluginRequest};
use qcc_plugin_testkit::{Bench, ThreadSummary};
use qcc_runtime::NewThread;

/// A thread that stopped to ask the user something.
fn waiting_thread() -> PluginRequest {
    let thread = NewThread {
        id: ThreadId::new("thr_1"),
        provider: "echo".into(),
        cwd: "/work".into(),
        environment: None,
        model: None,
        effort: None,
        parent: None,
        project: None,
        permission_mode: None,
        skills_enabled: Vec::new(),
        skills_disabled: Vec::new(),
        started_by: None,
        hidden: false,
        automation: None,
        fork: None,
    }
    .into_thread(0);
    PluginRequest::ThreadChanged(Box::new(qcc_plugin_host::ThreadChange {
        summary: ThreadSummary { thread, state: ThreadState::Waiting },
        previous: Some(ThreadState::Working),
        turn_ended: false,
        last_message: None,
        request: Some("Run `cargo test`?".into()),
    }))
}

#[test]
fn a_thread_change_reaches_a_plugin_that_follows_threads() {
    let bench = Bench::bundled("notify").build();
    bench.post(waiting_thread());
    let shown = bench.notifications();
    assert_eq!(shown.len(), 1, "{shown:?}");
    assert_eq!(shown[0].thread, Some(ThreadId::new("thr_1")));
}

#[test]
fn without_thread_events_the_host_keeps_thread_changes_from_the_plugin() {
    let grant = Permissions { notifications: true, ..Default::default() };
    let bench = Bench::bundled("notify").grant(Grant::Only(grant)).build();
    bench.post(waiting_thread());
    assert!(bench.notifications().is_empty());
    assert!(bench.crash().is_none());
}
