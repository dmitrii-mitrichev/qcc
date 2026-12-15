//! GitLab beside a thread: for now, the merge requests of the branch it works on.
//!
//! The panel's machinery (the thread's branch and remote, the instances and their
//! tokens, when to ask again) is `qcc-forge`'s; this plugin says what to ask
//! GitLab and how to show the answers. Nothing here is part of the core: the plugin
//! uses the `threads`, `process`, `secrets` and `http` imports any plugin may be
//! granted.
//!
//! - [`client`]: the GitLab API every feature uses: the token, URLs, errors;
//! - [`merge_requests`]: the "Merge requests" panel.
//!
//! Another feature is a module of its own with a [`qcc_forge::Source`] and a
//! tracker here, which the hooks below pass events on to.

mod client;
mod merge_requests;

use qcc_forge::{Tracker, instances, tracker};
use qcc_plugin_sdk::prelude::*;

use client::FORGE;
use merge_requests::MergeRequests;

struct Gitlab {
    merge_requests: Tracker<MergeRequests>,
}

impl Default for Gitlab {
    fn default() -> Self {
        Self { merge_requests: Tracker::new(MergeRequests) }
    }
}

impl Plugin for Gitlab {
    fn ui(&mut self) -> Option<&mut dyn Ui> {
        Some(self)
    }

    fn commands(&mut self) -> Option<&mut dyn Commands> {
        Some(self)
    }

    fn settings(&self) -> Vec<SettingField> {
        vec![instances::setting_field(
            &FORGE,
            tracker::SETTING,
            "Each GitLab: its base URL, and the secret with its token (read_api scope). \
             Tokens other than GITLAB_TOKEN must be named GITLAB_…",
        )]
    }

    fn on_settings(&mut self, values: Vec<(String, String)>) {
        self.merge_requests.on_settings(&values);
    }

    fn on_turn_ended(&mut self, ended: TurnEnded) {
        self.merge_requests.on_turn_ended(&ended.thread.id);
    }

    fn on_process(&mut self, event: ProcessEvent) {
        let _ = self.merge_requests.on_process(event);
    }

    fn on_http_response(&mut self, response: HttpResponse) {
        let _ = self.merge_requests.on_http_response(response);
    }

    fn on_timer(&mut self, timer: u64) {
        self.merge_requests.on_timer(timer);
    }
}

impl Commands for Gitlab {
    fn commands(&self) -> Vec<CommandInfo> {
        vec![
            CommandInfo {
                id: "watch".into(),
                title: "Watch the merge request".into(),
                description:
                    "Wake the thread's agent when the open merge request of its branch has \
                              news: failed checks, a review or comment, a conflict. Resumes a \
                              paused watch."
                        .into(),
                thread: true,
                params: Vec::new(),
            },
            CommandInfo {
                id: "unwatch".into(),
                title: "Stop watching the merge request".into(),
                description: "Stop waking the thread's agent on news of its merge request.".into(),
                thread: true,
                params: Vec::new(),
            },
        ]
    }

    fn run(&mut self, call: CommandCall) -> Result<Reply<CommandResult>, String> {
        let thread = call.thread.ok_or("name the thread")?;
        let message = match call.command.as_str() {
            "watch" => self.merge_requests.watch(&thread)?,
            "unwatch" => self.merge_requests.unwatch(&thread),
            other => return Err(format!("unknown command {other:?}")),
        };
        Ok(Reply::Now(CommandResult { message, thread: None, data: None }))
    }
}

impl Ui for Gitlab {
    fn views(&self) -> Vec<UiViewInfo> {
        vec![UiViewInfo {
            id: merge_requests::VIEW.into(),
            title: "Merge requests".into(),
            placement: UiPlacement::ThreadPanel,
            scope: UiScope::AllThreads,
            web: None,
            icon: Some("git-pull-request".into()),
        }]
    }

    fn render(&mut self, request: UiRender) -> Result<String, String> {
        let thread = request.thread.ok_or("the merge requests view belongs to a thread")?;
        Ok(self.merge_requests.render(&thread))
    }

    fn action(&mut self, action: UiAction) -> Result<String, String> {
        let thread = action.thread.ok_or("the merge requests view belongs to a thread")?;
        Ok(self.merge_requests.action(&thread, &action.action))
    }
}

qcc_plugin_sdk::export_plugin!(Gitlab);
