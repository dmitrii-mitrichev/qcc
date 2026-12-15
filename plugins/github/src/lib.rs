//! GitHub beside a thread: for now, the pull requests of the branch it works on.
//!
//! The panel's machinery (the thread's branch and remote, the instances and their
//! tokens, when to ask again) is `qcc-forge`'s; this plugin says what to ask
//! GitHub and how to show the answers. Nothing here is part of the core: the plugin
//! uses the `threads`, `process`, `secrets` and `http` imports any plugin may be
//! granted. It works with github.com, GitHub Enterprise Cloud (`*.ghe.com`) and
//! GitHub Enterprise Server.
//!
//! - [`client`]: the GitHub API every feature uses: where it is, the token,
//!   errors, rate limits;
//! - [`pull_requests`]: the "Pull requests" panel.
//!
//! Another feature is a module of its own with a [`qcc_forge::Source`] and a
//! tracker here, which the hooks below pass events on to.

mod client;
mod pull_requests;

use qcc_forge::{Tracker, instances, tracker};
use qcc_plugin_sdk::prelude::*;

use client::FORGE;
use pull_requests::PullRequests;

struct Github {
    pull_requests: Tracker<PullRequests>,
}

impl Default for Github {
    fn default() -> Self {
        Self { pull_requests: Tracker::new(PullRequests) }
    }
}

impl Plugin for Github {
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
            "Each GitHub: https://github.com or the URL of a GitHub Enterprise server, and the \
             secret with its token (classic with the repo scope, or fine-grained with read \
             access to pull requests, commit statuses and contents). Tokens other than \
             GITHUB_TOKEN must be named GITHUB_…",
        )]
    }

    fn on_settings(&mut self, values: Vec<(String, String)>) {
        self.pull_requests.on_settings(&values);
    }

    fn on_turn_ended(&mut self, ended: TurnEnded) {
        self.pull_requests.on_turn_ended(&ended.thread.id);
    }

    fn on_process(&mut self, event: ProcessEvent) {
        let _ = self.pull_requests.on_process(event);
    }

    fn on_http_response(&mut self, response: HttpResponse) {
        let _ = self.pull_requests.on_http_response(response);
    }

    fn on_timer(&mut self, timer: u64) {
        self.pull_requests.on_timer(timer);
    }
}

impl Commands for Github {
    fn commands(&self) -> Vec<CommandInfo> {
        vec![
            CommandInfo {
                id: "watch".into(),
                title: "Watch the pull request".into(),
                description:
                    "Wake the thread's agent when the open pull request of its branch has \
                              news: failed checks, a review or comment, a conflict. Resumes a \
                              paused watch."
                        .into(),
                thread: true,
                params: Vec::new(),
            },
            CommandInfo {
                id: "unwatch".into(),
                title: "Stop watching the pull request".into(),
                description: "Stop waking the thread's agent on news of its pull request.".into(),
                thread: true,
                params: Vec::new(),
            },
        ]
    }

    fn run(&mut self, call: CommandCall) -> Result<Reply<CommandResult>, String> {
        let thread = call.thread.ok_or("name the thread")?;
        let message = match call.command.as_str() {
            "watch" => self.pull_requests.watch(&thread)?,
            "unwatch" => self.pull_requests.unwatch(&thread),
            other => return Err(format!("unknown command {other:?}")),
        };
        Ok(Reply::Now(CommandResult { message, thread: None, data: None }))
    }
}

impl Ui for Github {
    fn views(&self) -> Vec<UiViewInfo> {
        vec![UiViewInfo {
            id: pull_requests::VIEW.into(),
            title: "Pull requests".into(),
            placement: UiPlacement::ThreadPanel,
            scope: UiScope::AllThreads,
            web: None,
            icon: Some("git-pull-request".into()),
        }]
    }

    fn render(&mut self, request: UiRender) -> Result<String, String> {
        let thread = request.thread.ok_or("the pull requests view belongs to a thread")?;
        Ok(self.pull_requests.render(&thread))
    }

    fn action(&mut self, action: UiAction) -> Result<String, String> {
        let thread = action.thread.ok_or("the pull requests view belongs to a thread")?;
        Ok(self.pull_requests.action(&thread, &action.action))
    }
}

qcc_plugin_sdk::export_plugin!(Github);
