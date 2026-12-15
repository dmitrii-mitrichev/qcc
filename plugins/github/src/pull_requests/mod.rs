//! The "Pull requests" panel: the pull requests of the thread's branch, with their
//! checks, mergeability, reviews and unresolved review threads. One look is one
//! GraphQL query, which for a watched thread also brings what the watch needs.

mod api;
mod panel;

use qcc_forge::{Ask, Checks, Forge, Notice, Snapshot, Source, Target};
use qcc_plugin_sdk::types::HttpReply;
use qcc_plugin_sdk::ui::Node;
use std::time::Duration;

pub use api::PullRequest;

use crate::client::{self, FORGE};

pub const VIEW: &str = "pull-requests";

#[derive(Clone, Copy)]
pub struct Query;

pub struct PullRequests;

impl Source for PullRequests {
    type Item = PullRequest;
    type Step = Query;

    fn forge(&self) -> &'static Forge {
        &FORGE
    }

    fn view(&self) -> &'static str {
        VIEW
    }

    fn plural(&self) -> &'static str {
        "pull requests"
    }

    fn singular(&self) -> &'static str {
        "pull request"
    }

    fn auth(&self, token: &str) -> Vec<(String, String)> {
        client::auth(token)
    }

    fn first(&self, target: &Target) -> Result<Ask<Query>, Notice> {
        let body = api::query(&target.project, &target.branch, target.watch).ok_or_else(|| {
            Notice::info(format!(
                "The origin remote's path, {}, is not a GitHub repository's (owner/name).",
                target.project
            ))
        })?;
        Ok(Ask::post_json(Query, client::graphql_url(&target.instance), &body))
    }

    fn answer(
        &self,
        _target: &Target,
        Query: Query,
        reply: &HttpReply,
        items: &mut Vec<PullRequest>,
    ) -> Result<Vec<Ask<Query>>, Notice> {
        *items = api::parse(&reply.body)?;
        Ok(Vec::new())
    }

    fn error_message(&self, reply: &HttpReply) -> String {
        client::error_message(reply)
    }

    fn slow_down(&self, reply: &HttpReply) -> Option<Duration> {
        client::slow_down(reply)
    }

    fn render_item(&self, item: &PullRequest) -> Node {
        panel::pull_request(item)
    }

    fn snapshot(&self, item: &PullRequest) -> Option<Snapshot> {
        Some(snapshot(item))
    }
}

fn snapshot(pr: &PullRequest) -> Snapshot {
    let checks = match (&pr.head, pr.checks.as_deref()) {
        (None, _) => Checks::Unknown,
        (Some(head), Some("FAILURE" | "ERROR")) => Checks::Failed {
            head: head.clone(),
            failed: pr.failed_checks.clone(),
            url: Some(format!("{}/checks", pr.url)),
        },
        (Some(head), Some("SUCCESS")) => Checks::Passed { head: head.clone() },
        (Some(head), _) => Checks::Pending { head: head.clone() },
    };
    Snapshot {
        number: pr.number,
        label: format!("#{}", pr.number),
        title: pr.title.clone(),
        url: pr.url.clone(),
        open: pr.state.is_open(),
        state: pr.state.label().to_owned(),
        base_branch: pr.base_branch.clone(),
        checks,
        conflict: match pr.mergeable.as_deref() {
            Some("CONFLICTING") => Some(true),
            Some("MERGEABLE") => Some(false),
            _ => None,
        },
        remarks: pr.remarks.clone(),
    }
}

#[cfg(test)]
mod tests {
    use qcc_forge::{FailedCheck, Remark};

    use super::*;

    const WATCHED: &str = include_str!("../../tests/fixtures/pull_request_watched.json");

    #[test]
    fn a_watched_look_has_what_the_watch_tells() {
        let list = api::parse(WATCHED.as_bytes()).unwrap();
        let snapshot = snapshot(&list[0]);
        assert_eq!(snapshot.label, "#42");
        assert_eq!(snapshot.conflict, Some(true));
        assert_eq!(
            snapshot.checks,
            Checks::Failed {
                head: "0123456789abcdef".into(),
                failed: vec![
                    FailedCheck {
                        name: "test".into(),
                        url: Some("https://github.com/octo-org/hello-world/runs/1".into()),
                    },
                    FailedCheck { name: "ci/legacy".into(), url: None },
                ],
                url: Some("https://github.com/octo-org/hello-world/pull/42/checks".into()),
            }
        );
        let remarks = snapshot.remarks.unwrap();
        let brief = |r: &Remark| {
            format!(
                "{} {} {} {} {}",
                r.id,
                r.author,
                r.mine,
                r.verdict.as_deref().unwrap_or("-"),
                r.place.as_deref().unwrap_or("-")
            )
        };
        assert_eq!(
            remarks.iter().map(brief).collect::<Vec<_>>(),
            [
                "R1 bob false requested changes -",
                "R3 carol false reviewed -",
                "C1 alice false - -",
                "C2 octocat true - -",
                "T1 bob false - src/lib.rs:12",
            ]
        );
        assert_eq!(remarks[4].body, "Rename this.");
    }

    #[test]
    fn a_look_for_the_panel_alone_has_no_remarks() {
        let list = api::parse(include_bytes!("../../tests/fixtures/pull_requests.json")).unwrap();
        let snapshot = snapshot(&list[0]);
        assert_eq!(snapshot.remarks, None);
        assert_eq!(snapshot.checks, Checks::Unknown, "the fixture has no head commit");
    }
}
