//! The "Pull requests" panel: the pull requests of the thread's branch, with their
//! checks, mergeability, reviews and unresolved review threads. One look is one
//! GraphQL query.

mod api;
mod panel;

use qcc_forge::{Ask, Forge, Notice, Source, Target};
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

    fn auth(&self, token: &str) -> Vec<(String, String)> {
        client::auth(token)
    }

    fn first(&self, target: &Target) -> Result<Ask<Query>, Notice> {
        let body = api::query(&target.project, &target.branch).ok_or_else(|| {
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
}
