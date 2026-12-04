//! The panel beside a thread, drawn from what the plugin knows about its branch.

use std::time::Duration;

use qcc_plugin_sdk::ui::{self, Node, Tone};

use crate::api::{Approvals, MergeRequest, State};

/// Where the merge requests were looked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Context {
    pub branch: String,
    pub project: String,
    /// The instance's URL.
    pub instance: String,
}

/// Something the panel explains instead of, or on top of, the merge requests.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notice {
    pub text: String,
    /// A command or setting to fix it, shown as code.
    pub hint: Option<String>,
    /// Fixed in the plugin's settings, which the panel offers to open.
    pub settings: bool,
    pub tone: Tone,
}

impl Notice {
    pub fn info(text: impl Into<String>) -> Self {
        Self { text: text.into(), hint: None, settings: false, tone: Tone::Muted }
    }

    pub fn problem(text: impl Into<String>) -> Self {
        Self { text: text.into(), hint: None, settings: false, tone: Tone::Warning }
    }

    pub fn hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn in_settings(mut self) -> Self {
        self.settings = true;
        self
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Panel {
    pub context: Option<Context>,
    /// The merge requests last fetched; `None` before the first answer.
    pub requests: Option<Vec<MergeRequest>>,
    pub notice: Option<Notice>,
    pub updating: bool,
    /// How long ago the last answer came.
    pub age: Option<Duration>,
}

pub const REFRESH: &str = "refresh";

pub fn render(panel: &Panel) -> Node {
    let mut nodes = Vec::new();
    if let Some(context) = &panel.context {
        let host = context.instance.split_once("://").map_or(context.instance.as_str(), |(_, h)| h);
        nodes.push(
            ui::text(format!("{} · {} on {host}", context.branch, context.project))
                .tone(Tone::Muted),
        );
    }
    if let Some(notice) = &panel.notice {
        nodes.push(ui::text(&notice.text).tone(notice.tone));
        if notice.settings {
            nodes.push(ui::settings("Open GitLab settings"));
        }
        if let Some(hint) = &notice.hint {
            nodes.push(ui::code(hint));
        }
    }
    match (&panel.requests, &panel.context) {
        (Some(requests), Some(context)) if requests.is_empty() => {
            nodes.push(ui::text(format!("No merge requests for branch {}.", context.branch)));
        }
        (Some(requests), _) => {
            for (index, request) in requests.iter().enumerate() {
                if index > 0 {
                    nodes.push(ui::divider());
                }
                nodes.push(merge_request(request));
            }
        }
        (None, _) if panel.notice.is_none() => {
            nodes.push(ui::text("Looking for merge requests…").tone(Tone::Muted));
        }
        (None, _) => {}
    }
    let status = if panel.updating {
        Some("updating…".to_owned())
    } else {
        panel.age.map(|age| format!("updated {}", ago(age)))
    };
    let mut footer = vec![ui::button("Refresh", REFRESH)];
    if let Some(status) = status {
        footer.push(ui::text(status).tone(Tone::Muted));
    }
    nodes.push(ui::row(footer));
    ui::stack(nodes)
}

fn merge_request(request: &MergeRequest) -> Node {
    let label = format!("!{} {}", request.iid, request.title);
    let title = if is_web_url(&request.web_url) {
        format!("[{}](<{}>)", escape(&label), request.web_url)
    } else {
        escape(&label)
    };
    let target = if request.target_branch.is_empty() {
        String::new()
    } else {
        format!(" → {}", escape(&request.target_branch))
    };
    let mut badges = vec![ui::badge(request.state.label()).tone(state_tone(request.state))];
    if let Some(pipeline) = &request.pipeline {
        badges.push(
            ui::badge(format!("pipeline {}", pipeline.replace('_', " ")))
                .tone(pipeline_tone(pipeline)),
        );
    }
    if request.state.is_open()
        && let Some((label, tone)) =
            request.merge_status.as_deref().and_then(|status| merge_status(status, request.state))
    {
        badges.push(ui::badge(label).tone(tone));
    }
    if let Some(approvals) = &request.approvals {
        badges.push(approval_badge(approvals));
    }
    if let Some(unresolved) = request.unresolved.filter(|u| u.count > 0) {
        let plus = if unresolved.more { "+" } else { "" };
        let noun = if unresolved.count == 1 && !unresolved.more { "thread" } else { "threads" };
        badges.push(
            ui::badge(format!("{}{plus} unresolved {noun}", unresolved.count)).tone(Tone::Warning),
        );
    }
    ui::stack([ui::markdown(format!("{title}{target}")), ui::row(badges)])
}

fn approval_badge(approvals: &Approvals) -> Node {
    let given = approvals.approved_by.len();
    match (approvals.required, approvals.left) {
        (Some(required), Some(left)) if required > 0 => {
            let have = required.saturating_sub(left);
            let tone = if left == 0 { Tone::Success } else { Tone::Muted };
            ui::badge(format!("approvals {have}/{required}")).tone(tone)
        }
        _ if given > 0 => ui::badge(format!("approved by {}", approvals.approved_by.join(", ")))
            .tone(Tone::Success),
        _ => ui::badge("no approvals").tone(Tone::Muted),
    }
}

fn state_tone(state: State) -> Tone {
    match state {
        State::Opened | State::Merged => Tone::Success,
        State::Draft | State::Locked => Tone::Muted,
        State::Closed => Tone::Danger,
    }
}

fn pipeline_tone(status: &str) -> Tone {
    match status {
        "success" => Tone::Success,
        "failed" => Tone::Danger,
        _ => Tone::Muted,
    }
}

/// `detailed_merge_status` in words, for an open merge request. What the state
/// badge already says (a draft) is left out.
fn merge_status(status: &str, state: State) -> Option<(String, Tone)> {
    let (label, tone) = match status {
        "mergeable" | "can_be_merged" => ("ready to merge", Tone::Success),
        "draft_status" if state == State::Draft => return None,
        "draft_status" => ("draft", Tone::Muted),
        "not_open" => return None,
        "checking"
        | "unchecked"
        | "preparing"
        | "approvals_syncing"
        | "cannot_be_merged_recheck" => ("checking", Tone::Muted),
        "ci_still_running" => ("pipeline running", Tone::Muted),
        "ci_must_pass" => ("pipeline must pass", Tone::Warning),
        "not_approved" => ("needs approval", Tone::Warning),
        "discussions_not_resolved" => ("threads to resolve", Tone::Warning),
        "conflict" | "cannot_be_merged" => ("conflicts", Tone::Danger),
        "need_rebase" => ("needs rebase", Tone::Warning),
        "requested_changes" => ("changes requested", Tone::Warning),
        "blocked_status" | "merge_request_blocked" => ("blocked", Tone::Warning),
        other => return Some((other.replace('_', " "), Tone::Warning)),
    };
    Some((label.to_owned(), tone))
}

/// A link only to a web page: the app opens it in the browser.
fn is_web_url(url: &str) -> bool {
    (url.starts_with("https://") || url.starts_with("http://"))
        && !url.contains(|c: char| c.is_whitespace() || c == '<' || c == '>')
}

/// Text that markdown shows as it is: a title is the author's, not markup.
fn escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for c in text.chars() {
        if "\\`*_{}[]()<>#+-.!|~".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

fn ago(age: Duration) -> String {
    match age.as_secs() {
        0..=9 => "just now".to_owned(),
        seconds @ 10..=59 => format!("{seconds} s ago"),
        seconds @ 60..=3599 => format!("{} min ago", seconds / 60),
        seconds => format!("{} h ago", seconds / 3600),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::api::{self, Unresolved};

    const LIST: &str = include_str!("../tests/fixtures/merge_requests.json");
    const DETAIL: &str = include_str!("../tests/fixtures/merge_request.json");
    const APPROVALS: &str = include_str!("../tests/fixtures/approvals.json");
    const DISCUSSIONS: &str = include_str!("../tests/fixtures/discussions.json");

    fn context() -> Context {
        Context {
            branch: "feature/mr-panel".into(),
            project: "group/sub/project".into(),
            instance: "https://gitlab.example.com".into(),
        }
    }

    /// Every text a tree shows, in order, with the tone of badges and texts.
    fn texts(node: &Value, out: &mut Vec<String>) {
        if let Some(text) = node.get("text").and_then(Value::as_str) {
            match node.get("tone").and_then(Value::as_str) {
                Some(tone) => out.push(format!("{text} ({tone})")),
                None => out.push(text.to_owned()),
            }
        }
        if let Some(label) = node.get("label").and_then(Value::as_str) {
            out.push(format!("[{label}]"));
        }
        for child in node.get("children").and_then(Value::as_array).into_iter().flatten() {
            texts(child, out);
        }
    }

    fn shown(panel: &Panel) -> Vec<String> {
        let mut out = Vec::new();
        texts(&render(panel).to_value(), &mut out);
        out
    }

    #[test]
    fn merge_requests_from_recorded_answers() {
        let mut requests = api::parse_list(LIST.as_bytes()).unwrap();
        api::apply_detail(&mut requests[0], DETAIL.as_bytes()).unwrap();
        api::apply_approvals(&mut requests[0], APPROVALS.as_bytes()).unwrap();
        api::apply_discussions(&mut requests[0], DISCUSSIONS.as_bytes(), None).unwrap();
        let panel = Panel {
            context: Some(context()),
            requests: Some(requests),
            notice: None,
            updating: false,
            age: Some(Duration::from_secs(42)),
        };
        assert_eq!(
            shown(&panel),
            [
                "feature/mr-panel · group/sub/project on gitlab.example.com (muted)",
                "[\\!42 Show merge requests in the \\[thread\\] panel](<https://gitlab.example.com/group/sub/project/-/merge_requests/42>) → main",
                "opened (success)",
                "pipeline failed (danger)",
                "pipeline must pass (warning)",
                "approvals 1/2 (muted)",
                "2 unresolved threads (warning)",
                "[\\!40 Draft: Refresh after a turn](<https://gitlab.example.com/group/sub/project/-/merge_requests/40>) → release/1\\.2",
                "draft (muted)",
                "[\\!41 Read the branch of the thread](<https://gitlab.example.com/group/sub/project/-/merge_requests/41>) → main",
                "merged (success)",
                "[\\!38 First try at the panel](<https://gitlab.example.com/group/sub/project/-/merge_requests/38>) → main",
                "closed (danger)",
                "[Refresh]",
                "updated 42 s ago (muted)",
            ]
        );
    }

    #[test]
    fn a_branch_without_merge_requests_says_so() {
        let panel =
            Panel { context: Some(context()), requests: Some(Vec::new()), ..Panel::default() };
        assert!(
            shown(&panel).contains(&"No merge requests for branch feature/mr-panel.".to_owned())
        );
    }

    #[test]
    fn a_missing_token_tells_how_to_set_it() {
        let panel = Panel {
            context: Some(context()),
            notice: Some(
                Notice::problem("No token for gitlab.example.com.")
                    .hint("qcc secret set GITLAB_TOKEN")
                    .in_settings(),
            ),
            ..Panel::default()
        };
        let tree = render(&panel).to_value();
        assert_eq!(
            tree["children"][1],
            json!({ "type": "text", "text": "No token for gitlab.example.com.", "tone": "warning" })
        );
        assert_eq!(
            tree["children"][2],
            json!({ "type": "settings", "label": "Open GitLab settings" })
        );
        assert_eq!(
            tree["children"][3],
            json!({ "type": "code", "text": "qcc secret set GITLAB_TOKEN" })
        );
        assert!(!shown(&panel).iter().any(|text| text.contains("Looking for")));
    }

    #[test]
    fn approvals_and_threads_in_words() {
        let by = |names: &[&str]| Approvals {
            approved_by: names.iter().map(|n| (*n).to_owned()).collect(),
            required: None,
            left: None,
        };
        let badge = |approvals: &Approvals| approval_badge(approvals).to_value()["text"].clone();
        assert_eq!(badge(&by(&["alice", "bob"])), "approved by alice, bob");
        assert_eq!(badge(&by(&[])), "no approvals");
        assert_eq!(
            badge(&Approvals { approved_by: vec![], required: Some(1), left: Some(0) }),
            "approvals 1/1"
        );

        let mut request = api::parse_list(LIST.as_bytes()).unwrap().remove(0);
        request.unresolved = Some(Unresolved { count: 1, more: false });
        let mut out = Vec::new();
        texts(&merge_request(&request).to_value(), &mut out);
        assert!(out.contains(&"1 unresolved thread (warning)".to_owned()), "{out:?}");
        request.unresolved = Some(Unresolved { count: 100, more: true });
        let mut out = Vec::new();
        texts(&merge_request(&request).to_value(), &mut out);
        assert!(out.contains(&"100+ unresolved threads (warning)".to_owned()), "{out:?}");
    }

    #[test]
    fn titles_are_text_and_links_only_lead_to_web_pages() {
        let mut request = api::parse_list(LIST.as_bytes()).unwrap().remove(0);
        request.title = "<img src=x> **bold** [x](javascript:alert(1))".into();
        request.web_url = "javascript:alert(1)".into();
        let tree = merge_request(&request).to_value();
        let markdown = tree["children"][0]["text"].as_str().unwrap();
        assert_eq!(
            markdown,
            "\\!42 \\<img src=x\\> \\*\\*bold\\*\\* \\[x\\]\\(javascript:alert\\(1\\)\\) → main"
        );
    }
}
