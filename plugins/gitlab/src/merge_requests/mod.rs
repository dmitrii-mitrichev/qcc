//! The "Merge requests" panel: the merge requests of the thread's branch, with
//! their pipeline, approvals and open discussions.
//!
//! One look is the list of the branch's merge requests, then, for each of the
//! first open ones, the merge request itself (the list leaves out its head
//! pipeline), its approvals and its discussions.

mod api;
mod panel;

use qcc_forge::tracker::header;
use qcc_forge::{Ask, Forge, Notice, Source, Target};
use qcc_plugin_sdk::types::HttpReply;
use qcc_plugin_sdk::ui::Node;

pub use api::MergeRequest;

use crate::client::{self, FORGE};

pub const VIEW: &str = "merge-requests";

#[derive(Clone, Copy)]
pub enum Step {
    List,
    Detail(u64),
    Approvals(u64),
    Discussions(u64),
}

pub struct MergeRequests;

impl Source for MergeRequests {
    type Item = MergeRequest;
    type Step = Step;

    fn forge(&self) -> &'static Forge {
        &FORGE
    }

    fn view(&self) -> &'static str {
        VIEW
    }

    fn plural(&self) -> &'static str {
        "merge requests"
    }

    fn auth(&self, token: &str) -> Vec<(String, String)> {
        client::auth(token)
    }

    fn first(&self, target: &Target) -> Result<Ask<Step>, Notice> {
        let url = api::list_url(&target.instance.url, &target.project, &target.branch);
        Ok(Ask::get(Step::List, url))
    }

    fn answer(
        &self,
        target: &Target,
        step: Step,
        reply: &HttpReply,
        items: &mut Vec<MergeRequest>,
    ) -> Result<Vec<Ask<Step>>, Notice> {
        let base = &target.instance.url;
        let project = &target.project;
        let iid = match step {
            Step::List => {
                *items = api::parse_list(&reply.body).map_err(Notice::problem)?;
                let open = items.iter().filter(|r| r.state.is_open()).take(api::MAX_DETAILED);
                return Ok(open
                    .flat_map(|r| {
                        [
                            Ask::get(Step::Detail(r.iid), api::detail_url(base, project, r.iid)),
                            Ask::get(
                                Step::Approvals(r.iid),
                                api::approvals_url(base, project, r.iid),
                            ),
                            Ask::get(
                                Step::Discussions(r.iid),
                                api::discussions_url(base, project, r.iid),
                            ),
                        ]
                    })
                    .collect());
            }
            Step::Detail(iid) | Step::Approvals(iid) | Step::Discussions(iid) => iid,
        };
        let Some(request) = items.iter_mut().find(|r| r.iid == iid) else {
            return Ok(Vec::new());
        };
        let applied = match step {
            Step::Detail(_) => api::apply_detail(request, &reply.body),
            Step::Approvals(_) => api::apply_approvals(request, &reply.body),
            _ => {
                api::apply_discussions(request, &reply.body, header(&reply.headers, "x-next-page"))
            }
        };
        applied.map(|()| Vec::new()).map_err(|error| Notice::problem(format!("!{iid}: {error}")))
    }

    fn error_message(&self, reply: &HttpReply) -> String {
        client::error_message(reply.status, &reply.body)
    }

    fn render_item(&self, item: &MergeRequest) -> Node {
        panel::merge_request(item)
    }
}
