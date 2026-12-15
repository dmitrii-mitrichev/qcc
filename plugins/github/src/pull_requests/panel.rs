//! A pull request in the panel beside a thread.

use qcc_forge::panel;
use qcc_plugin_sdk::ui::{self, Node, Tone};

use super::api::{PullRequest, Reviews, State};

pub fn pull_request(request: &PullRequest) -> Node {
    let label = format!("#{} {}", request.number, request.title);
    let mut badges = vec![ui::badge(request.state.label()).tone(state_tone(request.state))];
    // What a closed or merged one was is not worth the space.
    if request.state.is_open() {
        if let Some(checks) = request.checks.as_deref() {
            let (label, tone) = checks_badge(checks);
            badges.push(ui::badge(label).tone(tone));
        }
        if let Some((label, tone)) = mergeability(request) {
            badges.push(ui::badge(label).tone(tone));
        }
        badges.extend(review_badges(&request.reviews));
        badges.extend(request.unresolved.and_then(|unresolved| unresolved.badge()));
    }
    ui::stack([panel::title(&label, &request.url, &request.base_branch), ui::row(badges)])
}

fn state_tone(state: State) -> Tone {
    match state {
        State::Open | State::Merged => Tone::Success,
        State::Draft => Tone::Muted,
        State::Closed => Tone::Danger,
    }
}

/// `statusCheckRollup` in words.
fn checks_badge(state: &str) -> (String, Tone) {
    let (label, tone) = match state {
        "SUCCESS" => ("checks passed", Tone::Success),
        "FAILURE" => ("checks failed", Tone::Danger),
        "ERROR" => ("checks errored", Tone::Danger),
        "PENDING" => ("checks running", Tone::Muted),
        "EXPECTED" => ("checks expected", Tone::Muted),
        other => return (format!("checks {}", other.to_ascii_lowercase()), Tone::Muted),
    };
    (label.to_owned(), tone)
}

/// `mergeStateStatus` in words, or `mergeable` where GitHub has not worked it
/// out. What other badges already say (a draft, failing checks) is left out.
fn mergeability(request: &PullRequest) -> Option<(String, Tone)> {
    let (label, tone) = match request.merge_state.as_deref() {
        Some("CLEAN" | "HAS_HOOKS") => ("ready to merge", Tone::Success),
        Some("DIRTY") => ("conflicts", Tone::Danger),
        Some("BEHIND") => ("behind the base branch", Tone::Warning),
        Some("BLOCKED") => ("blocked", Tone::Warning),
        Some("UNSTABLE") if request.checks.is_some() => return None,
        Some("UNSTABLE") => ("checks not passing", Tone::Warning),
        Some("DRAFT") => return None,
        Some("UNKNOWN") | None => match request.mergeable.as_deref() {
            Some("CONFLICTING") => ("conflicts", Tone::Danger),
            Some("UNKNOWN") => ("checking", Tone::Muted),
            _ => return None,
        },
        Some(other) => return Some((other.to_ascii_lowercase().replace('_', " "), Tone::Warning)),
    };
    Some((label.to_owned(), tone))
}

/// The review decision, and who approved or asked for changes.
fn review_badges(reviews: &Reviews) -> Vec<Node> {
    let mut badges = Vec::new();
    let approved = !reviews.approved_by.is_empty();
    let changes = !reviews.changes_requested_by.is_empty();
    match reviews.decision.as_deref() {
        Some("REVIEW_REQUIRED") => badges.push(ui::badge("review required").tone(Tone::Warning)),
        Some("CHANGES_REQUESTED") if !changes => {
            badges.push(ui::badge("changes requested").tone(Tone::Warning));
        }
        Some("APPROVED") if !approved => badges.push(ui::badge("approved").tone(Tone::Success)),
        _ => {}
    }
    if changes {
        let by = reviews.changes_requested_by.join(", ");
        badges.push(ui::badge(format!("changes requested by {by}")).tone(Tone::Warning));
    }
    if approved {
        // Approvals that are not enough yet, or are outweighed, are not a success.
        let tone = match reviews.decision.as_deref() {
            Some("REVIEW_REQUIRED" | "CHANGES_REQUESTED") => Tone::Muted,
            _ if changes => Tone::Muted,
            _ => Tone::Success,
        };
        badges
            .push(ui::badge(format!("approved by {}", reviews.approved_by.join(", "))).tone(tone));
    }
    if badges.is_empty() {
        badges.push(ui::badge("no reviews").tone(Tone::Muted));
    }
    badges
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use qcc_forge::panel::{Context, Notice};
    use qcc_forge::{Unresolved, panel};
    use serde_json::{Value, json};

    use super::super::api;
    use super::*;
    use crate::client::FORGE;

    type Panel = panel::Panel<PullRequest>;

    const LIST: &str = include_str!("../../tests/fixtures/pull_requests.json");

    fn render(shown: &Panel) -> Node {
        panel::render(shown, &FORGE, "pull requests", pull_request)
    }

    fn context() -> Context {
        Context {
            branch: "feature/pr-panel".into(),
            project: "octo-org/hello-world".into(),
            instance: "https://github.com".into(),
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

    fn shown(node: &Node) -> Vec<String> {
        let mut out = Vec::new();
        texts(&node.to_value(), &mut out);
        out
    }

    fn badges(reviews: Reviews) -> Vec<String> {
        review_badges(&reviews).iter().flat_map(shown).collect()
    }

    #[test]
    fn pull_requests_from_a_recorded_answer() {
        let panel = Panel {
            context: Some(context()),
            items: Some(api::parse(LIST.as_bytes()).unwrap()),
            notice: None,
            updating: false,
            age: Some(Duration::from_secs(42)),
            watch: None,
        };
        assert_eq!(
            shown(&render(&panel)),
            [
                "feature/pr-panel · octo-org/hello-world on github.com (muted)",
                "[\\#42 Show pull requests in the \\[thread\\] panel](<https://github.com/octo-org/hello-world/pull/42>) → main",
                "open (success)",
                "checks failed (danger)",
                "blocked (warning)",
                "changes requested by bob (warning)",
                "approved by alice (muted)",
                "2 unresolved threads (warning)",
                "[\\#40 Refresh after a turn](<https://github.com/octo-org/hello-world/pull/40>) → release/1\\.2",
                "draft (muted)",
                "checks running (muted)",
                "no reviews (muted)",
                "[\\#41 Read the branch of the thread](<https://github.com/octo-org/hello-world/pull/41>) → main",
                "merged (success)",
                "[\\#38 First try at the panel](<https://github.com/octo-org/hello-world/pull/38>) → main",
                "closed (danger)",
                "[Refresh]",
                "updated 42 s ago (muted)",
            ]
        );
    }

    #[test]
    fn a_branch_without_pull_requests_says_so() {
        let panel = Panel { context: Some(context()), items: Some(Vec::new()), ..Panel::default() };
        assert!(
            shown(&render(&panel))
                .contains(&"No pull requests for branch feature/pr-panel.".into())
        );
    }

    #[test]
    fn a_missing_token_tells_how_to_set_it() {
        let panel = Panel {
            context: Some(context()),
            notice: Some(
                Notice::problem("No token for github.com.")
                    .hint("qcc secret set GITHUB_TOKEN --global")
                    .in_settings(),
            ),
            ..Panel::default()
        };
        let tree = render(&panel).to_value();
        assert_eq!(
            tree["children"][2],
            json!({ "type": "settings", "label": "Open GitHub settings" })
        );
        assert_eq!(
            tree["children"][3],
            json!({ "type": "code", "text": "qcc secret set GITHUB_TOKEN --global" })
        );
    }

    #[test]
    fn reviews_in_words() {
        let names = |names: &[&str]| names.iter().map(|n| (*n).to_owned()).collect::<Vec<_>>();
        assert_eq!(badges(Reviews::default()), ["no reviews (muted)"]);
        assert_eq!(
            badges(Reviews {
                decision: Some("APPROVED".into()),
                approved_by: names(&["alice", "bob"]),
                ..Reviews::default()
            }),
            ["approved by alice, bob (success)"]
        );
        assert_eq!(
            badges(Reviews { decision: Some("APPROVED".into()), ..Reviews::default() }),
            ["approved (success)"]
        );
        assert_eq!(
            badges(Reviews {
                decision: Some("REVIEW_REQUIRED".into()),
                approved_by: names(&["alice"]),
                ..Reviews::default()
            }),
            ["review required (warning)", "approved by alice (muted)"]
        );
        assert_eq!(
            badges(Reviews { approved_by: names(&["alice"]), ..Reviews::default() }),
            ["approved by alice (success)"]
        );
    }

    #[test]
    fn mergeability_in_words() {
        let mut request = api::parse(LIST.as_bytes()).unwrap().remove(0);
        let mut said =
            |merge_state: Option<&str>, mergeable: Option<&str>, checks: Option<&str>| {
                request.merge_state = merge_state.map(str::to_owned);
                request.mergeable = mergeable.map(str::to_owned);
                request.checks = checks.map(str::to_owned);
                mergeability(&request).map(|(label, _)| label)
            };
        assert_eq!(said(Some("CLEAN"), None, None).as_deref(), Some("ready to merge"));
        assert_eq!(said(Some("DIRTY"), None, None).as_deref(), Some("conflicts"));
        assert_eq!(said(Some("BEHIND"), None, None).as_deref(), Some("behind the base branch"));
        assert_eq!(said(Some("UNSTABLE"), None, Some("FAILURE")), None);
        assert_eq!(said(Some("UNSTABLE"), None, None).as_deref(), Some("checks not passing"));
        assert_eq!(said(Some("UNKNOWN"), Some("CONFLICTING"), None).as_deref(), Some("conflicts"));
        assert_eq!(said(None, Some("UNKNOWN"), None).as_deref(), Some("checking"));
        assert_eq!(said(Some("DRAFT"), None, None), None);
        assert_eq!(said(Some("NEW_STATE"), None, None).as_deref(), Some("new state"));

        request.unresolved = Some(Unresolved { count: 1, more: false });
        assert!(shown(&pull_request(&request)).contains(&"1 unresolved thread (warning)".into()));
    }

    #[test]
    fn titles_are_text_and_links_only_lead_to_web_pages() {
        let mut request = api::parse(LIST.as_bytes()).unwrap().remove(0);
        request.title = "<img src=x> **bold** [x](javascript:alert(1))".into();
        request.url = "javascript:alert(1)".into();
        let tree = pull_request(&request).to_value();
        assert_eq!(
            tree["children"][0]["text"].as_str().unwrap(),
            "\\#42 \\<img src=x\\> \\*\\*bold\\*\\* \\[x\\]\\(javascript:alert\\(1\\)\\) → main"
        );
    }
}
