//! The GitLab REST API v4 as far as the panel needs it: the requests, and the
//! answers turned into [`MergeRequest`]s.

use serde::Deserialize;

/// Merge requests shown for a branch: the open ones, then the latest others.
pub const MAX_SHOWN: usize = 5;
/// Open merge requests whose pipeline, approvals and discussions are asked for.
pub const MAX_DETAILED: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Opened,
    Draft,
    Merged,
    Closed,
    Locked,
}

impl State {
    pub fn label(self) -> &'static str {
        match self {
            Self::Opened => "opened",
            Self::Draft => "draft",
            Self::Merged => "merged",
            Self::Closed => "closed",
            Self::Locked => "locked",
        }
    }

    pub fn is_open(self) -> bool {
        matches!(self, Self::Opened | Self::Draft)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Approvals {
    pub approved_by: Vec<String>,
    /// Only GitLab editions with approval rules say how many are needed.
    pub required: Option<u32>,
    pub left: Option<u32>,
}

/// One merge request as the panel shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeRequest {
    pub iid: u64,
    pub title: String,
    pub web_url: String,
    pub state: State,
    pub target_branch: String,
    /// `detailed_merge_status`: `mergeable`, `ci_still_running`, `conflict`, …
    pub merge_status: Option<String>,
    /// The status of the head pipeline: `success`, `failed`, `running`, …
    pub pipeline: Option<String>,
    pub approvals: Option<Approvals>,
    /// Discussions that need resolving and are not; `None` when not asked.
    pub unresolved: Option<Unresolved>,
    /// ISO 8601, as GitLab gives it; sorts by time.
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unresolved {
    pub count: u32,
    /// More discussions than one page holds: there may be more.
    pub more: bool,
}

#[derive(Deserialize)]
struct RawMergeRequest {
    iid: u64,
    title: String,
    web_url: String,
    state: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    work_in_progress: bool,
    #[serde(default)]
    target_branch: String,
    detailed_merge_status: Option<String>,
    merge_status: Option<String>,
    head_pipeline: Option<RawPipeline>,
    #[serde(default)]
    updated_at: String,
}

#[derive(Deserialize)]
struct RawPipeline {
    status: String,
}

impl RawMergeRequest {
    fn into_model(self) -> MergeRequest {
        let state = match self.state.as_str() {
            "opened" if self.draft || self.work_in_progress => State::Draft,
            "merged" => State::Merged,
            "closed" => State::Closed,
            "locked" => State::Locked,
            _ => State::Opened,
        };
        MergeRequest {
            iid: self.iid,
            title: self.title,
            web_url: self.web_url,
            state,
            target_branch: self.target_branch,
            // `merge_status` is what GitLab before 15.6 has.
            merge_status: self.detailed_merge_status.or(self.merge_status),
            pipeline: self.head_pipeline.map(|pipeline| pipeline.status),
            approvals: None,
            unresolved: None,
            updated_at: self.updated_at,
        }
    }
}

/// `unreserved` characters stay, everything else is %-encoded: a project path
/// becomes one segment (`group%2Fproject`), and a branch a safe query value.
pub fn encode(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

fn project_url(base: &str, project: &str) -> String {
    format!("{base}/api/v4/projects/{}", encode(project))
}

/// Every merge request whose source is `branch`, the latest first.
pub fn list_url(base: &str, project: &str, branch: &str) -> String {
    format!(
        "{}/merge_requests?source_branch={}&state=all&order_by=updated_at&sort=desc&per_page=20",
        project_url(base, project),
        encode(branch)
    )
}

/// One merge request: the list leaves out its head pipeline.
pub fn detail_url(base: &str, project: &str, iid: u64) -> String {
    format!("{}/merge_requests/{iid}", project_url(base, project))
}

pub fn approvals_url(base: &str, project: &str, iid: u64) -> String {
    format!("{}/merge_requests/{iid}/approvals", project_url(base, project))
}

pub fn discussions_url(base: &str, project: &str, iid: u64) -> String {
    format!("{}/merge_requests/{iid}/discussions?per_page=100", project_url(base, project))
}

/// The answer to [`list_url`]: open ones first, then the rest, each group the
/// latest first, at most [`MAX_SHOWN`].
pub fn parse_list(body: &[u8]) -> Result<Vec<MergeRequest>, String> {
    let raw: Vec<RawMergeRequest> = serde_json::from_slice(body).map_err(|error| {
        format!("GitLab answered with something else than merge requests: {error}")
    })?;
    let mut list: Vec<MergeRequest> = raw.into_iter().map(RawMergeRequest::into_model).collect();
    list.sort_by(|a, b| {
        b.state.is_open().cmp(&a.state.is_open()).then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    list.truncate(MAX_SHOWN);
    Ok(list)
}

/// The answer to [`detail_url`]: the head pipeline and the merge status now.
pub fn apply_detail(request: &mut MergeRequest, body: &[u8]) -> Result<(), String> {
    let raw: RawMergeRequest = serde_json::from_slice(body).map_err(|error| error.to_string())?;
    let fresh = raw.into_model();
    request.pipeline = fresh.pipeline;
    request.merge_status = fresh.merge_status.or(request.merge_status.take());
    request.state = fresh.state;
    request.title = fresh.title;
    Ok(())
}

#[derive(Deserialize)]
struct RawApprovals {
    #[serde(default)]
    approved_by: Vec<RawApprover>,
    approvals_required: Option<u32>,
    approvals_left: Option<u32>,
}

#[derive(Deserialize)]
struct RawApprover {
    user: RawUser,
}

#[derive(Deserialize)]
struct RawUser {
    username: String,
}

/// The answer to [`approvals_url`].
pub fn apply_approvals(request: &mut MergeRequest, body: &[u8]) -> Result<(), String> {
    let raw: RawApprovals = serde_json::from_slice(body).map_err(|error| error.to_string())?;
    request.approvals = Some(Approvals {
        approved_by: raw.approved_by.into_iter().map(|approver| approver.user.username).collect(),
        required: raw.approvals_required,
        left: raw.approvals_left,
    });
    Ok(())
}

#[derive(Deserialize)]
struct RawDiscussion {
    #[serde(default)]
    notes: Vec<RawNote>,
}

#[derive(Deserialize)]
struct RawNote {
    #[serde(default)]
    resolvable: bool,
    #[serde(default)]
    resolved: bool,
}

/// The answer to [`discussions_url`]. `next_page` is the `x-next-page` header:
/// set when one page did not hold them all.
pub fn apply_discussions(
    request: &mut MergeRequest,
    body: &[u8],
    next_page: Option<&str>,
) -> Result<(), String> {
    let raw: Vec<RawDiscussion> =
        serde_json::from_slice(body).map_err(|error| error.to_string())?;
    let count = raw
        .iter()
        .filter(|discussion| discussion.notes.iter().any(|note| note.resolvable && !note.resolved))
        .count();
    request.unresolved = Some(Unresolved {
        count: u32::try_from(count).unwrap_or(u32::MAX),
        more: next_page.is_some_and(|page| !page.trim().is_empty()),
    });
    Ok(())
}

/// What a failed answer says, for the panel: GitLab puts it in `message` or
/// `error`.
pub fn error_message(status: u16, body: &[u8]) -> String {
    #[derive(Deserialize)]
    struct Raw {
        message: Option<serde_json::Value>,
        error: Option<String>,
    }
    let said = serde_json::from_slice::<Raw>(body).ok().and_then(|raw| {
        raw.message
            .map(|message| match message {
                serde_json::Value::String(text) => text,
                other => other.to_string(),
            })
            .or(raw.error)
    });
    let hint = match status {
        401 => "the token was refused: it may be wrong, expired or revoked",
        403 => "the token may not read this project: it needs the read_api scope",
        404 => "no such project, or the token cannot see it",
        429 => "too many requests: GitLab asks to wait",
        500..=599 => "GitLab failed to answer",
        _ => "GitLab refused the request",
    };
    match said {
        Some(said) if !said.is_empty() => format!("{hint} ({status}: {said})"),
        _ => format!("{hint} ({status})"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = include_str!("../tests/fixtures/merge_requests.json");
    const DETAIL: &str = include_str!("../tests/fixtures/merge_request.json");
    const APPROVALS: &str = include_str!("../tests/fixtures/approvals.json");
    const APPROVALS_FREE: &str = include_str!("../tests/fixtures/approvals_free.json");
    const DISCUSSIONS: &str = include_str!("../tests/fixtures/discussions.json");

    #[test]
    fn urls_encode_the_project_and_the_branch() {
        assert_eq!(
            list_url("https://gitlab.example.com", "group/sub/project", "feature/mr-panel+x"),
            "https://gitlab.example.com/api/v4/projects/group%2Fsub%2Fproject/merge_requests\
             ?source_branch=feature%2Fmr-panel%2Bx&state=all&order_by=updated_at&sort=desc&per_page=20"
        );
        assert_eq!(
            approvals_url("https://example.org/gitlab", "a/b", 7),
            "https://example.org/gitlab/api/v4/projects/a%2Fb/merge_requests/7/approvals"
        );
        assert_eq!(encode("ünï"), "%C3%BCn%C3%AF");
    }

    #[test]
    fn the_list_puts_open_merge_requests_first() {
        let list = parse_list(LIST.as_bytes()).unwrap();
        let shown: Vec<(u64, State, Option<&str>)> =
            list.iter().map(|mr| (mr.iid, mr.state, mr.merge_status.as_deref())).collect();
        assert_eq!(
            shown,
            [
                (42, State::Opened, Some("ci_still_running")),
                (40, State::Draft, Some("draft_status")),
                (41, State::Merged, Some("not_open")),
                (38, State::Closed, Some("not_open")),
            ]
        );
        assert_eq!(list[0].title, "Show merge requests in the [thread] panel");
        assert_eq!(
            list[0].web_url,
            "https://gitlab.example.com/group/sub/project/-/merge_requests/42"
        );
        assert_eq!(list[0].target_branch, "main");
        assert_eq!(list[0].pipeline, None, "the list carries no head pipeline");
        assert_eq!(parse_list(b"[]").unwrap(), []);
        assert!(parse_list(br#"{"message":"404 Project Not Found"}"#).is_err());
    }

    #[test]
    fn details_approvals_and_discussions_fill_in_an_open_merge_request() {
        let mut mr = parse_list(LIST.as_bytes()).unwrap().remove(0);
        apply_detail(&mut mr, DETAIL.as_bytes()).unwrap();
        assert_eq!(mr.pipeline.as_deref(), Some("failed"));
        assert_eq!(mr.merge_status.as_deref(), Some("ci_must_pass"));

        apply_approvals(&mut mr, APPROVALS.as_bytes()).unwrap();
        assert_eq!(
            mr.approvals,
            Some(Approvals { approved_by: vec!["alice".into()], required: Some(2), left: Some(1) })
        );
        apply_approvals(&mut mr, APPROVALS_FREE.as_bytes()).unwrap();
        assert_eq!(
            mr.approvals,
            Some(Approvals { approved_by: vec![], required: None, left: None })
        );

        apply_discussions(&mut mr, DISCUSSIONS.as_bytes(), Some("")).unwrap();
        assert_eq!(mr.unresolved, Some(Unresolved { count: 2, more: false }));
        apply_discussions(&mut mr, DISCUSSIONS.as_bytes(), Some("2")).unwrap();
        assert_eq!(mr.unresolved, Some(Unresolved { count: 2, more: true }));
    }

    #[test]
    fn a_failure_says_what_gitlab_said_and_what_it_likely_means() {
        assert_eq!(
            error_message(401, br#"{"message":"401 Unauthorized"}"#),
            "the token was refused: it may be wrong, expired or revoked (401: 401 Unauthorized)"
        );
        assert_eq!(
            error_message(403, br#"{"error":"insufficient_scope"}"#),
            "the token may not read this project: it needs the read_api scope (403: insufficient_scope)"
        );
        assert_eq!(
            error_message(502, b"<html>bad gateway</html>"),
            "GitLab failed to answer (502)"
        );
    }
}
