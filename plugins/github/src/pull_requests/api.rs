//! The pull requests of a branch from GitHub's GraphQL API: one query brings each
//! pull request with its checks, mergeability, reviews and review threads, which
//! the REST API spreads over four requests per pull request and does not say
//! whether a review thread is resolved at all.
//!
//! For a watched thread the same query also brings what the watch tells the
//! agent: the token's user, the head commit's failed checks, and the latest
//! reviews, comments and review comments with their text. `$watch` leaves those
//! out otherwise, so the panel alone costs no more.

use qcc_forge::{FailedCheck, Notice, Remark, Unresolved};
use serde::Deserialize;
use serde_json::{Value, json};

/// Pull requests shown for a branch: the open ones, then the latest others.
pub const MAX_SHOWN: usize = 5;

/// Kept small: GitHub counts a query's cost by the nodes it may return.
const QUERY: &str = "query($owner: String!, $name: String!, $branch: String!, $watch: Boolean!) {
  viewer @include(if: $watch) { login }
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequests(headRefName: $branch, first: 10, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number title url state isDraft baseRefName updatedAt
        headRepository { nameWithOwner }
        mergeable mergeStateStatus reviewDecision
        latestOpinionatedReviews(first: 10) { nodes { state author { login } } }
        commits(last: 1) { nodes { commit { oid statusCheckRollup { state
          contexts(first: 50) @include(if: $watch) { nodes { __typename
            ... on CheckRun { name conclusion detailsUrl }
            ... on StatusContext { context state targetUrl } } } } } } }
        reviews(last: 20) @include(if: $watch) { nodes { id state body url author { login } } }
        comments(last: 20) @include(if: $watch) { nodes { id body url author { login } } }
        reviewThreads(first: 50) { nodes { isResolved
          comments(last: 5) @include(if: $watch) { nodes { id body url path line author { login } } } }
          pageInfo { hasNextPage } }
      }
    }
  }
}";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Open,
    Draft,
    Merged,
    Closed,
}

impl State {
    pub fn label(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Draft => "draft",
            Self::Merged => "merged",
            Self::Closed => "closed",
        }
    }

    pub fn is_open(self) -> bool {
        matches!(self, Self::Open | Self::Draft)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Reviews {
    /// `reviewDecision`: `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`; `None`
    /// where the branch protection asks for no review.
    pub decision: Option<String>,
    pub approved_by: Vec<String>,
    pub changes_requested_by: Vec<String>,
}

/// One pull request as the panel shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub state: State,
    pub base_branch: String,
    /// `statusCheckRollup` of the head commit, checks and commit statuses in one:
    /// `SUCCESS`, `FAILURE`, `ERROR`, `PENDING`, `EXPECTED`.
    pub checks: Option<String>,
    /// `mergeStateStatus`: `CLEAN`, `BLOCKED`, `BEHIND`, `DIRTY`, `UNSTABLE`, …
    pub merge_state: Option<String>,
    /// `mergeable`: `MERGEABLE`, `CONFLICTING`, `UNKNOWN`.
    pub mergeable: Option<String>,
    pub reviews: Reviews,
    pub unresolved: Option<Unresolved>,
    /// ISO 8601, as GitHub gives it; sorts by time.
    pub updated_at: String,
    /// The head commit.
    pub head: Option<String>,
    /// The check runs and commit statuses of the head commit that failed; asked
    /// only for the watch.
    pub failed_checks: Vec<FailedCheck>,
    /// Reviews with something to say, comments and review comments; asked only for
    /// the watch.
    pub remarks: Option<Vec<Remark>>,
}

/// The body of the query for the pull requests of `branch` in `owner/name`;
/// `None` when the path is not a repository's. `watch` asks for what the watch
/// needs too.
pub fn query(repository: &str, branch: &str, watch: bool) -> Option<Value> {
    let (owner, name) = repository.split_once('/')?;
    if owner.is_empty() || name.is_empty() || name.contains('/') {
        return None;
    }
    Some(json!({
        "query": QUERY,
        "variables": { "owner": owner, "name": name, "branch": branch, "watch": watch },
    }))
}

#[derive(Deserialize)]
struct Response {
    data: Option<Data>,
    #[serde(default)]
    errors: Vec<RawError>,
}

#[derive(Deserialize)]
struct RawError {
    #[serde(default)]
    message: String,
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Deserialize)]
struct Data {
    repository: Option<RawRepository>,
    viewer: Option<RawActor>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRepository {
    name_with_owner: String,
    pull_requests: Nodes<RawPullRequest>,
}

#[derive(Deserialize)]
struct Nodes<T> {
    #[serde(default = "Vec::new")]
    nodes: Vec<Option<T>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPullRequest {
    number: u64,
    title: String,
    url: String,
    state: String,
    #[serde(default)]
    is_draft: bool,
    #[serde(default)]
    base_ref_name: String,
    #[serde(default)]
    updated_at: String,
    head_repository: Option<RawRepositoryName>,
    mergeable: Option<String>,
    merge_state_status: Option<String>,
    review_decision: Option<String>,
    latest_opinionated_reviews: Option<Nodes<RawReview>>,
    commits: Option<Nodes<RawCommitNode>>,
    review_threads: Option<RawThreads>,
    reviews: Option<Nodes<RawFullReview>>,
    comments: Option<Nodes<RawComment>>,
}

#[derive(Deserialize)]
struct RawFullReview {
    id: String,
    state: String,
    #[serde(default)]
    body: String,
    url: Option<String>,
    author: Option<RawActor>,
}

#[derive(Deserialize, Clone)]
struct RawComment {
    id: String,
    #[serde(default)]
    body: String,
    url: Option<String>,
    author: Option<RawActor>,
    path: Option<String>,
    line: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRepositoryName {
    name_with_owner: String,
}

#[derive(Deserialize)]
struct RawReview {
    state: String,
    author: Option<RawActor>,
}

#[derive(Deserialize, Clone)]
struct RawActor {
    login: String,
}

#[derive(Deserialize)]
struct RawCommitNode {
    commit: RawCommit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCommit {
    oid: Option<String>,
    status_check_rollup: Option<RawRollup>,
}

#[derive(Deserialize)]
struct RawRollup {
    state: String,
    contexts: Option<Nodes<RawContext>>,
}

/// A check run or a commit status, told apart by which fields they have.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawContext {
    name: Option<String>,
    conclusion: Option<String>,
    details_url: Option<String>,
    context: Option<String>,
    state: Option<String>,
    target_url: Option<String>,
}

impl RawContext {
    fn failed(self) -> Option<FailedCheck> {
        const FAILED: [&str; 6] =
            ["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "CANCELLED"];
        let verdict = self.conclusion.or(self.state)?;
        FAILED.contains(&verdict.as_str()).then(|| FailedCheck {
            name: self.name.or(self.context).unwrap_or_else(|| "a check".to_owned()),
            url: self.details_url.or(self.target_url),
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawThreads {
    #[serde(default = "Vec::new")]
    nodes: Vec<Option<RawThread>>,
    page_info: Option<RawPageInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawThread {
    is_resolved: bool,
    comments: Option<Nodes<RawComment>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPageInfo {
    has_next_page: bool,
}

impl RawComment {
    fn into_remark(self, viewer: &str) -> Option<Remark> {
        let author = self.author?.login;
        let place = self.path.map(|path| match self.line {
            Some(line) => format!("{path}:{line}"),
            None => path,
        });
        Some(Remark {
            id: self.id,
            mine: author.eq_ignore_ascii_case(viewer),
            author,
            verdict: None,
            body: self.body,
            place,
            url: self.url,
        })
    }
}

impl RawFullReview {
    /// A review that says something: one that asks for changes, or has text of
    /// its own. An approval asks nothing of the agent, and a review without text
    /// is the frame of its comments, which come on their own.
    fn into_remark(self, viewer: &str) -> Option<Remark> {
        let author = self.author?.login;
        let verdict = match self.state.as_str() {
            "CHANGES_REQUESTED" => "requested changes",
            "COMMENTED" if !self.body.trim().is_empty() => "reviewed",
            _ => return None,
        };
        Some(Remark {
            id: self.id,
            mine: author.eq_ignore_ascii_case(viewer),
            author,
            verdict: Some(verdict.to_owned()),
            body: self.body,
            place: None,
            url: self.url,
        })
    }
}

impl RawPullRequest {
    fn into_model(self, viewer: Option<&str>) -> PullRequest {
        let state = match self.state.as_str() {
            "MERGED" => State::Merged,
            "CLOSED" => State::Closed,
            _ if self.is_draft => State::Draft,
            _ => State::Open,
        };
        let mut reviews = Reviews { decision: self.review_decision, ..Reviews::default() };
        let opinions = self.latest_opinionated_reviews.map(|r| r.nodes).unwrap_or_default();
        for review in opinions.into_iter().flatten() {
            let Some(author) = review.author else { continue };
            match review.state.as_str() {
                "APPROVED" => reviews.approved_by.push(author.login),
                "CHANGES_REQUESTED" => reviews.changes_requested_by.push(author.login),
                _ => {}
            }
        }
        let commit = self
            .commits
            .and_then(|commits| commits.nodes.into_iter().flatten().last())
            .map(|node| node.commit);
        let head = commit.as_ref().and_then(|commit| commit.oid.clone());
        let (checks, failed_checks) = match commit.and_then(|commit| commit.status_check_rollup) {
            Some(rollup) => {
                let contexts = rollup.contexts.map(|c| c.nodes).unwrap_or_default();
                let failed = contexts.into_iter().flatten().filter_map(RawContext::failed);
                (Some(rollup.state), failed.collect())
            }
            None => (None, Vec::new()),
        };
        // Without the viewer the agent's own replies would read as news.
        let remarks = match (viewer, self.reviews, self.comments) {
            (Some(viewer), Some(reviews), Some(comments)) => {
                let threads = self.review_threads.iter().flat_map(|t| t.nodes.iter().flatten());
                let review_comments = threads
                    .filter_map(|thread| thread.comments.as_ref())
                    .flat_map(|comments| comments.nodes.iter().flatten().cloned());
                let reviews =
                    reviews.nodes.into_iter().flatten().filter_map(|r| r.into_remark(viewer));
                let comments = comments
                    .nodes
                    .into_iter()
                    .flatten()
                    .chain(review_comments)
                    .filter_map(|c| c.into_remark(viewer));
                Some(reviews.chain(comments).collect())
            }
            _ => None,
        };
        let unresolved = self.review_threads.map(|threads| {
            let count = threads.nodes.iter().flatten().filter(|t| !t.is_resolved).count();
            Unresolved {
                count: u32::try_from(count).unwrap_or(u32::MAX),
                more: threads.page_info.is_some_and(|page| page.has_next_page),
            }
        });
        PullRequest {
            number: self.number,
            title: self.title,
            url: self.url,
            state,
            base_branch: self.base_ref_name,
            checks,
            merge_state: self.merge_state_status,
            mergeable: self.mergeable,
            reviews,
            unresolved,
            updated_at: self.updated_at,
            head,
            failed_checks,
            remarks,
        }
    }
}

/// The answer to [`query`]: the pull requests from the repository's own branch
/// (a fork's branch of the same name is another branch), open ones first, then
/// the rest, each group the latest first, at most [`MAX_SHOWN`].
///
/// GraphQL answers 200 to a query that failed and says why in `errors`; those
/// that leave out the repository are the answer's failure, the others only leave
/// out a detail.
pub fn parse(body: &[u8]) -> Result<Vec<PullRequest>, Notice> {
    let response: Response = serde_json::from_slice(body).map_err(|error| {
        Notice::problem(format!("GitHub answered with something else than pull requests: {error}"))
    })?;
    let (repository, viewer) = match response.data {
        Some(Data { repository: Some(repository), viewer }) => (repository, viewer),
        _ => return Err(failure(&response.errors)),
    };
    let viewer = viewer.map(|viewer| viewer.login);
    let own = repository.name_with_owner;
    let mut list: Vec<PullRequest> = repository
        .pull_requests
        .nodes
        .into_iter()
        .flatten()
        .filter(|raw| {
            raw.head_repository
                .as_ref()
                .is_some_and(|head| head.name_with_owner.eq_ignore_ascii_case(&own))
        })
        .map(|raw| raw.into_model(viewer.as_deref()))
        .collect();
    list.sort_by(|a, b| {
        b.state.is_open().cmp(&a.state.is_open()).then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    list.truncate(MAX_SHOWN);
    Ok(list)
}

fn failure(errors: &[RawError]) -> Notice {
    let said = errors.iter().map(|e| e.message.as_str()).collect::<Vec<_>>().join("; ");
    let kinds = || errors.iter().filter_map(|e| e.kind.as_deref());
    let (hint, settings) = if kinds().any(|kind| kind == "NOT_FOUND") {
        ("no such repository, or the token cannot see it", true)
    } else if kinds().any(|kind| kind == "FORBIDDEN") {
        ("the token may not read this repository", true)
    } else if kinds().any(|kind| kind == "RATE_LIMITED") {
        ("too many requests: GitHub asks to wait", false)
    } else {
        ("the answer has no repository", false)
    };
    let text = if said.is_empty() {
        format!("GitHub: {hint}.")
    } else {
        format!("GitHub: {hint} ({said})")
    };
    let notice = Notice::problem(text);
    if settings { notice.in_settings() } else { notice }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = include_str!("../../tests/fixtures/pull_requests.json");
    const NOT_FOUND: &str = include_str!("../../tests/fixtures/not_found.json");
    const RATE_LIMITED: &str = include_str!("../../tests/fixtures/rate_limited.json");

    #[test]
    fn the_query_names_the_repository_and_the_branch() {
        let body = query("octo-org/hello-world", "feature/pr-panel", false).unwrap();
        assert_eq!(
            body["variables"],
            json!({
                "owner": "octo-org", "name": "hello-world", "branch": "feature/pr-panel",
                "watch": false,
            })
        );
        assert!(body["query"].as_str().unwrap().contains("pullRequests(headRefName: $branch"));
        for path in ["octo-org", "a/b/c", "/b", "a/"] {
            assert_eq!(query(path, "main", true), None, "{path}");
        }
    }

    #[test]
    fn the_list_puts_open_pull_requests_first_and_leaves_forks_out() {
        let list = parse(LIST.as_bytes()).unwrap();
        let shown: Vec<(u64, State)> = list.iter().map(|pr| (pr.number, pr.state)).collect();
        assert_eq!(
            shown,
            [(42, State::Open), (40, State::Draft), (41, State::Merged), (38, State::Closed)]
        );
        let open = &list[0];
        assert_eq!(open.title, "Show pull requests in the [thread] panel");
        assert_eq!(open.url, "https://github.com/octo-org/hello-world/pull/42");
        assert_eq!(open.base_branch, "main");
        assert_eq!(open.checks.as_deref(), Some("FAILURE"));
        assert_eq!(open.merge_state.as_deref(), Some("BLOCKED"));
        assert_eq!(open.mergeable.as_deref(), Some("MERGEABLE"));
        assert_eq!(
            open.reviews,
            Reviews {
                decision: Some("CHANGES_REQUESTED".into()),
                approved_by: vec!["alice".into()],
                changes_requested_by: vec!["bob".into()],
            }
        );
        assert_eq!(open.unresolved, Some(Unresolved { count: 2, more: false }));
        let draft = &list[1];
        assert_eq!(draft.checks.as_deref(), Some("PENDING"));
        assert_eq!(draft.unresolved, Some(Unresolved { count: 0, more: true }));
        assert_eq!(draft.reviews, Reviews::default());
        assert_eq!(list[3].checks, None, "a pull request without checks");
    }

    #[test]
    fn a_repository_github_cannot_find_is_explained() {
        let notice = parse(NOT_FOUND.as_bytes()).unwrap_err();
        assert_eq!(
            notice.text,
            "GitHub: no such repository, or the token cannot see it \
             (Could not resolve to a Repository with the name 'octo-org/hello-world'.)"
        );
        assert!(notice.settings);
        let notice = parse(RATE_LIMITED.as_bytes()).unwrap_err();
        assert!(notice.text.starts_with("GitHub: too many requests"), "{}", notice.text);
        assert!(!notice.settings);
        let notice = parse(br#"{"data": null}"#).unwrap_err();
        assert_eq!(notice.text, "GitHub: the answer has no repository.");
        assert!(parse(b"<html>").is_err());
    }

    #[test]
    fn an_empty_branch_has_no_pull_requests() {
        let body =
            br#"{"data":{"repository":{"nameWithOwner":"a/b","pullRequests":{"nodes":[]}}}}"#;
        assert_eq!(parse(body).unwrap(), []);
    }
}
