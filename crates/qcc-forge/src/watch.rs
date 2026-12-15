//! The watch on a thread's pull request: what changed since the agent last heard,
//! and when to tell it.
//!
//! A [`Source`](crate::Source) that can be watched turns each item it fetched into
//! a [`Snapshot`]. The tracker hands every fresh snapshot of a watched thread's
//! pull request to its [`Watch`], which compares it with the baseline (what the
//! agent was last told of, or what was there when the watch began) and answers
//! with a [`Verdict`]: wake the agent with a message, hold the news for later, or
//! stop watching.
//!
//! Only news wakes the agent: checks that fail on a head commit they had not
//! failed on, a merge conflict that was not there, a review or comment that was
//! not seen. What was already there when the watch began is the baseline, not
//! news. A wake is at least [`PAUSE`] after the last, never while the agent works,
//! and after [`MAX_STREAK`] wakes in a row the watch pauses until the user resumes
//! it; the streak starts over when the checks pass after failing.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

/// The least time between two wakes, in seconds.
pub const PAUSE: u64 = 5 * 60;
/// Wakes in a row after which the watch pauses.
pub const MAX_STREAK: u32 = 5;
/// Remark ids remembered as seen; older ones fall out of every forge's answer.
const MAX_SEEN: usize = 1000;
/// How much of a remark's text the message quotes.
const MAX_QUOTE: usize = 1200;
/// Remarks listed in one message; the rest are counted.
const MAX_REMARKS: usize = 10;
/// Failed checks named in one message.
const MAX_CHECKS: usize = 10;

/// A pull request as the watch compares it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub number: u64,
    /// As the forge writes it: `#42`, `!42`.
    pub label: String,
    pub title: String,
    pub url: String,
    /// Open or draft.
    pub open: bool,
    /// In words, for one that is not open: `merged`, `closed`.
    pub state: String,
    pub base_branch: String,
    pub checks: Checks,
    /// `None` while the forge is still working it out.
    pub conflict: Option<bool>,
    /// Reviews and comments, any order; `None` when they did not come, which is
    /// not the same as none.
    pub remarks: Option<Vec<Remark>>,
}

/// The checks (or pipeline) of the head commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Checks {
    /// Not asked, or the answer did not come.
    Unknown,
    /// There are no checks, or they have not ended.
    Pending {
        head: String,
    },
    Passed {
        head: String,
    },
    Failed {
        head: String,
        failed: Vec<FailedCheck>,
        url: Option<String>,
    },
}

impl Checks {
    fn state(&self) -> Option<(String, bool)> {
        match self {
            Self::Unknown => None,
            Self::Pending { head } | Self::Passed { head } => Some((head.clone(), false)),
            Self::Failed { head, .. } => Some((head.clone(), true)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailedCheck {
    pub name: String,
    pub url: Option<String>,
}

/// A review or a comment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Remark {
    /// Unique among the pull request's remarks.
    pub id: String,
    pub author: String,
    /// The token's own user wrote it: the user, or the agent with the user's token.
    /// Neither is news to the agent, and answering its own replies would loop.
    pub mine: bool,
    /// `requested changes` for such a review; `None` for a plain comment.
    pub verdict: Option<String>,
    pub body: String,
    /// The file and line an inline comment is on: `src/lib.rs:12`.
    pub place: Option<String>,
    pub url: Option<String>,
}

/// One piece of news.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    ChecksFailed { head: String, failed: Vec<FailedCheck>, url: Option<String> },
    Conflict { base_branch: String },
    Remark(Remark),
}

/// What the agent was last told of. Each part is `None` until a snapshot had it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Baseline {
    /// The head commit and whether its checks failed.
    checks: Option<(String, bool)>,
    conflict: Option<bool>,
    /// Ids of the remarks seen, oldest first.
    seen: Option<Vec<String>>,
}

impl Baseline {
    /// The news in `snapshot`.
    fn news(&self, snapshot: &Snapshot) -> Vec<Event> {
        let mut events = Vec::new();
        if let Checks::Failed { head, failed, url } = &snapshot.checks
            && let Some((old_head, old_failed)) = &self.checks
            && !(*old_failed && old_head == head)
        {
            events.push(Event::ChecksFailed {
                head: head.clone(),
                failed: failed.clone(),
                url: url.clone(),
            });
        }
        if snapshot.conflict == Some(true) && self.conflict == Some(false) {
            events.push(Event::Conflict { base_branch: snapshot.base_branch.clone() });
        }
        if let (Some(seen), Some(remarks)) = (&self.seen, &snapshot.remarks) {
            let seen: HashSet<&str> = seen.iter().map(String::as_str).collect();
            events.extend(
                remarks
                    .iter()
                    .filter(|remark| !remark.mine && !seen.contains(remark.id.as_str()))
                    .cloned()
                    .map(Event::Remark),
            );
        }
        events
    }

    /// What is known after `snapshot`; what it did not have stays as it was.
    fn advance(&mut self, snapshot: &Snapshot) {
        if let Some(checks) = snapshot.checks.state() {
            self.checks = Some(checks);
        }
        if snapshot.conflict.is_some() {
            self.conflict = snapshot.conflict;
        }
        if let Some(remarks) = &snapshot.remarks {
            let seen = self.seen.get_or_insert_with(Vec::new);
            let known: HashSet<String> = seen.iter().cloned().collect();
            seen.extend(remarks.iter().map(|r| r.id.clone()).filter(|id| !known.contains(id)));
            if seen.len() > MAX_SEEN {
                seen.drain(..seen.len() - MAX_SEEN);
            }
        }
    }
}

/// Where a watch stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", tag = "kind")]
pub enum Status {
    Active,
    /// [`MAX_STREAK`] wakes in a row; the user resumes it.
    Paused,
    /// For good: the pull request was merged or closed, or there is none.
    Stopped {
        reason: String,
    },
}

/// The watch on one thread's pull request, as it is kept between restarts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Watch {
    /// The pull request watched; `None` until the first look after the watch
    /// began, which picks the branch's open one.
    pub number: Option<u64>,
    pub label: Option<String>,
    pub status: Status,
    /// Wakes since the watch began or was resumed, or the checks last passed
    /// after failing.
    pub streak: u32,
    pub wakes: u32,
    /// Unix seconds.
    last_wake: Option<u64>,
    baseline: Option<Baseline>,
}

/// What to do after a look at the pull request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// Nothing new, or the watch is not active.
    Quiet,
    /// News, kept for when the agent may be woken.
    Held,
    /// Send the agent this message.
    Wake(String),
    /// The watch stopped for this reason.
    Stopped(String),
}

impl Default for Watch {
    fn default() -> Self {
        Self::new()
    }
}

impl Watch {
    pub fn new() -> Self {
        Self {
            number: None,
            label: None,
            status: Status::Active,
            streak: 0,
            wakes: 0,
            last_wake: None,
            baseline: None,
        }
    }

    pub fn is_active(&self) -> bool {
        self.status == Status::Active
    }

    /// The user resumes a paused watch: what happened meanwhile is the new
    /// baseline, since they have seen the pull request.
    pub fn resume(&mut self) {
        if self.status == Status::Paused {
            self.status = Status::Active;
            self.streak = 0;
            self.baseline = None;
        }
    }

    /// A look at the branch found `snapshots`: its pull requests, open ones first.
    /// `busy`: the agent works or waits for the user, so it is not woken now.
    /// `now` is in Unix seconds.
    /// `noun` names what is watched: `pull request`.
    pub fn observe(&mut self, noun: &str, snapshots: &[Snapshot], busy: bool, now: u64) -> Verdict {
        if !self.is_active() {
            return Verdict::Quiet;
        }
        let found = match self.number {
            Some(number) => snapshots.iter().find(|s| s.number == number),
            None => snapshots.iter().find(|s| s.open),
        };
        let Some(snapshot) = found else {
            let reason = match &self.label {
                Some(label) => format!("{label} is no longer a {noun} of the branch"),
                None => format!("the branch has no open {noun}"),
            };
            return self.stop(reason);
        };
        self.number = Some(snapshot.number);
        self.label = Some(snapshot.label.clone());
        if !snapshot.open {
            return self.stop(format!("{} was {}", snapshot.label, snapshot.state));
        }
        let Some(baseline) = &mut self.baseline else {
            let mut baseline = Baseline::default();
            baseline.advance(snapshot);
            self.baseline = Some(baseline);
            return Verdict::Quiet;
        };
        if baseline.checks.as_ref().is_some_and(|(_, failed)| *failed)
            && matches!(snapshot.checks, Checks::Passed { .. })
        {
            self.streak = 0;
        }
        let events = baseline.news(snapshot);
        if events.is_empty() {
            baseline.advance(snapshot);
            return Verdict::Quiet;
        }
        if busy || self.last_wake.is_some_and(|last| now < last.saturating_add(PAUSE)) {
            return Verdict::Held;
        }
        baseline.advance(snapshot);
        self.streak += 1;
        self.wakes += 1;
        self.last_wake = Some(now);
        let pauses = self.streak >= MAX_STREAK;
        if pauses {
            self.status = Status::Paused;
        }
        Verdict::Wake(message(noun, snapshot, &events, pauses))
    }

    fn stop(&mut self, reason: String) -> Verdict {
        self.status = Status::Stopped { reason: reason.clone() };
        Verdict::Stopped(reason)
    }
}

/// The message that wakes the agent: the news itself, so that it need not go and
/// look, and who sent it.
pub fn message(noun: &str, snapshot: &Snapshot, events: &[Event], pauses: bool) -> String {
    let mut text =
        format!("News on {noun} {} \"{}\" ({}):\n", snapshot.label, snapshot.title, snapshot.url);
    let mut remarks = 0;
    for event in events {
        match event {
            Event::ChecksFailed { head, failed, url } => {
                text.push_str(&format!("\n- Checks failed on {}", short(head)));
                if failed.is_empty() {
                    text.push('.');
                } else {
                    let names: Vec<String> = failed
                        .iter()
                        .take(MAX_CHECKS)
                        .map(|check| match &check.url {
                            Some(url) => format!("{} ({url})", check.name),
                            None => check.name.clone(),
                        })
                        .collect();
                    text.push_str(&format!(": {}", names.join(", ")));
                    if failed.len() > MAX_CHECKS {
                        text.push_str(&format!(" and {} more", failed.len() - MAX_CHECKS));
                    }
                    text.push('.');
                }
                if let Some(url) = url {
                    text.push_str(&format!(" {url}"));
                }
            }
            Event::Conflict { base_branch } => {
                text.push_str(&format!("\n- It conflicts with {base_branch} now."));
            }
            Event::Remark(remark) => {
                remarks += 1;
                if remarks <= MAX_REMARKS {
                    text.push_str(&format!("\n- {}", describe(remark)));
                }
            }
        }
    }
    if remarks > MAX_REMARKS {
        text.push_str(&format!("\n- And {} more reviews and comments.", remarks - MAX_REMARKS));
    }
    text.push_str(&format!(
        "\n\nThis comes from qcc's watch on this thread's {noun}, not from the user. Deal \
             with it as you would if the user had passed it on; push only if pushing is part of \
             your task in this thread."
    ));
    if pauses {
        text.push_str(&format!(
            " The watch pauses after this message ({MAX_STREAK} in a row) until the user \
             resumes it."
        ));
    }
    text
}

fn describe(remark: &Remark) -> String {
    let mut line = match &remark.verdict {
        Some(verdict) => format!("{} {verdict}", remark.author),
        None => format!("{} commented", remark.author),
    };
    if let Some(place) = &remark.place {
        line.push_str(&format!(" on {place}"));
    }
    if let Some(url) = &remark.url {
        line.push_str(&format!(" ({url})"));
    }
    let body = remark.body.trim();
    if body.is_empty() {
        line.push('.');
    } else {
        line.push_str(":\n");
        for quoted in quote(body).lines() {
            line.push_str(&format!("  > {quoted}\n"));
        }
        line.truncate(line.trim_end().len());
    }
    line
}

fn quote(body: &str) -> String {
    match body.char_indices().nth(MAX_QUOTE) {
        Some((cut, _)) => format!("{}…", &body[..cut]),
        None => body.to_owned(),
    }
}

fn short(head: &str) -> &str {
    head.get(..7).unwrap_or(head)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot() -> Snapshot {
        Snapshot {
            number: 42,
            label: "#42".into(),
            title: "Watch pull requests".into(),
            url: "https://github.com/o/r/pull/42".into(),
            open: true,
            state: "open".into(),
            base_branch: "main".into(),
            checks: Checks::Pending { head: "aaaaaaaaaa".into() },
            conflict: Some(false),
            remarks: Some(vec![remark("c1", "alice")]),
        }
    }

    fn remark(id: &str, author: &str) -> Remark {
        Remark {
            id: id.into(),
            author: author.into(),
            mine: false,
            verdict: None,
            body: format!("remark {id}"),
            place: None,
            url: None,
        }
    }

    fn failed(head: &str) -> Checks {
        Checks::Failed {
            head: head.into(),
            failed: vec![FailedCheck { name: "test".into(), url: Some("https://ci/1".into()) }],
            url: None,
        }
    }

    fn wake(verdict: Verdict) -> String {
        match verdict {
            Verdict::Wake(message) => message,
            other => panic!("expected a wake, got {other:?}"),
        }
    }

    /// A watch that has had its first look.
    fn started(first: &Snapshot) -> Watch {
        let mut watch = Watch::new();
        assert_eq!(
            watch.observe("pull request", std::slice::from_ref(first), false, 0),
            Verdict::Quiet
        );
        watch
    }

    #[test]
    fn the_first_look_picks_the_open_pull_request_and_is_the_baseline() {
        let mut closed = snapshot();
        closed.number = 7;
        closed.open = false;
        let mut current = snapshot();
        current.checks = failed("aaaaaaaaaa");
        current.conflict = Some(true);
        let mut watch = Watch::new();
        assert_eq!(
            watch.observe("pull request", &[current.clone(), closed], false, 0),
            Verdict::Quiet
        );
        assert_eq!(watch.number, Some(42));
        assert_eq!(watch.label.as_deref(), Some("#42"));
        assert_eq!(
            watch.observe("pull request", &[current], false, 1000),
            Verdict::Quiet,
            "nothing new"
        );
    }

    #[test]
    fn failed_checks_wake_once_per_head_commit() {
        let mut watch = started(&snapshot());
        let mut next = snapshot();
        next.checks = failed("aaaaaaaaaa");
        let message = wake(watch.observe("pull request", std::slice::from_ref(&next), false, 1000));
        assert!(message.contains("Checks failed on aaaaaaa: test (https://ci/1)."), "{message}");
        assert_eq!(
            watch.observe("pull request", std::slice::from_ref(&next), false, 5000),
            Verdict::Quiet
        );
        next.checks = failed("bbbbbbbbbb");
        assert!(wake(watch.observe("pull request", &[next], false, 5000)).contains("on bbbbbbb"));
        assert_eq!(watch.streak, 2);
    }

    #[test]
    fn new_remarks_by_others_wake_and_the_token_owners_do_not() {
        let mut watch = started(&snapshot());
        let mut next = snapshot();
        let mut mine = remark("c2", "me");
        mine.mine = true;
        let mut review = remark("r1", "bob");
        review.verdict = Some("requested changes".into());
        review.place = Some("src/lib.rs:12".into());
        review.body = "Rename this.\nAnd test it.".into();
        next.remarks = Some(vec![remark("c1", "alice"), mine.clone()]);
        assert_eq!(
            watch.observe("pull request", std::slice::from_ref(&next), false, 1000),
            Verdict::Quiet
        );
        next.remarks = Some(vec![remark("c1", "alice"), mine, review]);
        let message = wake(watch.observe("pull request", &[next], false, 1000));
        assert!(
            message.contains(
                "- bob requested changes on src/lib.rs:12:\n  > Rename this.\n  > And test it."
            ),
            "{message}"
        );
        assert!(!message.contains("remark c1"), "{message}");
    }

    #[test]
    fn a_new_conflict_wakes() {
        let mut watch = started(&snapshot());
        let mut next = snapshot();
        next.conflict = None;
        assert_eq!(
            watch.observe("pull request", std::slice::from_ref(&next), false, 1000),
            Verdict::Quiet
        );
        next.conflict = Some(true);
        assert!(
            wake(watch.observe("pull request", &[next], false, 1000))
                .contains("It conflicts with main now.")
        );
    }

    #[test]
    fn what_did_not_come_is_neither_news_nor_forgotten() {
        let mut watch = started(&snapshot());
        let mut partial = snapshot();
        partial.remarks = None;
        partial.checks = Checks::Unknown;
        assert_eq!(
            watch.observe("pull request", std::slice::from_ref(&partial), false, 1000),
            Verdict::Quiet
        );
        // c1 is still seen, so it is not news when the remarks come again.
        assert_eq!(watch.observe("pull request", &[snapshot()], false, 2000), Verdict::Quiet);

        // A watch whose first look had no remarks takes the first that come as the
        // baseline rather than as news.
        let mut watch = started(&partial);
        assert_eq!(watch.observe("pull request", &[snapshot()], false, 1000), Verdict::Quiet);
    }

    #[test]
    fn news_waits_while_the_agent_works_and_for_the_pause() {
        let mut watch = started(&snapshot());
        let mut next = snapshot();
        next.checks = failed("aaaaaaaaaa");
        assert_eq!(
            watch.observe("pull request", std::slice::from_ref(&next), true, 1000),
            Verdict::Held
        );
        wake(watch.observe("pull request", std::slice::from_ref(&next), false, 1000));
        next.remarks = Some(vec![remark("c1", "alice"), remark("c2", "bob")]);
        assert_eq!(
            watch.observe("pull request", std::slice::from_ref(&next), false, 1000 + PAUSE - 1),
            Verdict::Held
        );
        assert!(
            wake(watch.observe("pull request", &[next], false, 1000 + PAUSE)).contains("remark c2")
        );
    }

    #[test]
    fn checks_that_pass_before_the_agent_is_woken_are_not_news() {
        let mut watch = started(&snapshot());
        let mut next = snapshot();
        next.checks = failed("aaaaaaaaaa");
        assert_eq!(
            watch.observe("pull request", std::slice::from_ref(&next), true, 1000),
            Verdict::Held
        );
        next.checks = Checks::Passed { head: "bbbbbbbbbb".into() };
        assert_eq!(watch.observe("pull request", &[next], false, 1000), Verdict::Quiet);
    }

    #[test]
    fn the_watch_pauses_after_a_streak_and_passing_checks_end_one() {
        let mut watch = started(&snapshot());
        let mut now = 0;
        let mut look = |watch: &mut Watch, checks: Checks| {
            now += PAUSE;
            let mut next = snapshot();
            next.checks = checks;
            watch.observe("pull request", &[next], false, now)
        };
        wake(look(&mut watch, failed("h1")));
        look(&mut watch, Checks::Passed { head: "h2".into() });
        assert_eq!(watch.streak, 0, "the agent fixed it");
        for head in 3..3 + MAX_STREAK - 1 {
            assert!(!wake(look(&mut watch, failed(&format!("h{head}")))).contains("pauses"));
        }
        let last = wake(look(&mut watch, failed("last")));
        assert!(last.contains("The watch pauses after this message (5 in a row)"), "{last}");
        assert_eq!(watch.status, Status::Paused);
        assert_eq!(look(&mut watch, failed("again")), Verdict::Quiet);

        watch.resume();
        assert_eq!(watch.status, Status::Active);
        assert_eq!(watch.streak, 0);
        assert_eq!(look(&mut watch, failed("again")), Verdict::Quiet, "a fresh baseline");
        assert!(wake(look(&mut watch, failed("more"))).contains("on more"));
        assert_eq!(watch.wakes, MAX_STREAK + 2);
    }

    #[test]
    fn a_merged_or_vanished_pull_request_stops_the_watch() {
        let mut watch = started(&snapshot());
        let mut merged = snapshot();
        merged.open = false;
        merged.state = "merged".into();
        assert_eq!(
            watch.observe("pull request", &[merged], false, 1),
            Verdict::Stopped("#42 was merged".into())
        );
        assert_eq!(watch.status, Status::Stopped { reason: "#42 was merged".into() });
        assert_eq!(watch.observe("pull request", &[snapshot()], false, 2), Verdict::Quiet);

        let mut watch = started(&snapshot());
        assert_eq!(
            watch.observe("pull request", &[], false, 1),
            Verdict::Stopped("#42 is no longer a pull request of the branch".into())
        );
        assert_eq!(
            Watch::new().observe("pull request", &[], false, 1),
            Verdict::Stopped("the branch has no open pull request".into())
        );
    }

    #[test]
    fn the_message_quotes_and_counts() {
        let mut long = remark("x", "carol");
        long.body = "y".repeat(MAX_QUOTE + 10);
        let mut events = vec![Event::Remark(long)];
        events.extend((0..MAX_REMARKS + 2).map(|i| Event::Remark(remark(&i.to_string(), "d"))));
        let message = message("pull request", &snapshot(), &events, false);
        assert!(message.starts_with(
            "News on pull request #42 \"Watch pull requests\" (https://github.com/o/r/pull/42):\n"
        ));
        assert!(message.contains(&format!("> {}…", "y".repeat(MAX_QUOTE))));
        assert!(message.contains("- And 3 more reviews and comments."), "{message}");
        assert!(message.contains("not from the user"));
    }

    #[test]
    fn a_watch_survives_a_restart() {
        let mut watch = started(&snapshot());
        let json = serde_json::to_string(&watch).unwrap();
        let mut back: Watch = serde_json::from_str(&json).unwrap();
        assert_eq!(back, watch);
        let mut next = snapshot();
        next.checks = failed("aaaaaaaaaa");
        assert_eq!(
            back.observe("pull request", std::slice::from_ref(&next), false, 1),
            watch.observe("pull request", &[next], false, 1)
        );
    }
}
