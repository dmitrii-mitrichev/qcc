//! Merge requests of the branch a thread works on, in the panel beside it.
//!
//! For a thread whose folder is a git checkout, the plugin reads its branch and the
//! `origin` remote with `git`, matches the remote's host with a GitLab the user
//! named in the `instances` setting, takes the token from the user's secrets and
//! asks the GitLab API for the branch's merge requests. Nothing here is part of the
//! core: the plugin uses the `threads`, `process`, `secrets` and `http` imports any
//! plugin may be granted.
//!
//! The answer is kept per thread and asked again when the panel is drawn and a
//! minute has passed, every minute while the panel was looked at in the last few
//! minutes, and after an agent's turn. A GitLab that answers 429 is left alone for
//! as long as it asks.

mod api;
mod instances;
mod panel;
mod remote;

use std::collections::HashMap;
use std::time::{Duration, Instant};

use qcc_plugin_sdk::http::{self, Request};
use qcc_plugin_sdk::prelude::*;

use api::MergeRequest;
use instances::Instance;
use panel::{Context, Notice, Panel};

const VIEW: &str = "merge-requests";
const SETTING: &str = "instances";
/// How old an answer may be before the panel asks again.
const INTERVAL: Duration = Duration::from_secs(60);
/// A panel drawn this recently is taken to be on screen.
const WATCH_WINDOW: Duration = Duration::from_secs(180);
/// The least time between two fetches for one thread, whatever asks for it.
const MIN_GAP: Duration = Duration::from_secs(5);
/// A fetch that has not finished in this long is given up.
const STUCK: Duration = Duration::from_secs(300);
const TICK_MS: u64 = 15_000;
/// How long to leave a GitLab alone after a 429 that does not say.
const DEFAULT_RETRY_AFTER: Duration = Duration::from_secs(60);
const REQUEST_TIMEOUT_MS: u64 = 20_000;

#[derive(Default)]
struct Gitlab {
    /// From the settings; `None` until they arrive, which means the default.
    instances: Option<Result<Vec<Instance>, String>>,
    threads: HashMap<String, Watched>,
    processes: HashMap<u64, GitRun>,
    requests: HashMap<u64, HttpRun>,
    /// Instances that answered 429, by URL, and until when to leave them alone.
    cooldown: HashMap<String, Instant>,
    timer: Option<u64>,
}

/// What the plugin knows about one thread's branch.
#[derive(Default)]
struct Watched {
    /// When the panel was last drawn.
    seen: Option<Instant>,
    /// Answers to an older fetch are dropped.
    generation: u64,
    fetch: Option<Fetch>,
    /// When the last fetch began.
    started: Option<Instant>,
    /// When the last fetch ended.
    fetched: Option<Instant>,
    context: Option<Context>,
    requests: Option<Vec<MergeRequest>>,
    notice: Option<Notice>,
}

impl Watched {
    fn on_screen(&self, now: Instant) -> bool {
        self.seen.is_some_and(|seen| now.duration_since(seen) < WATCH_WINDOW)
    }

    fn due(&self, now: Instant) -> bool {
        self.fetch.is_none()
            && self.fetched.is_none_or(|fetched| now.duration_since(fetched) >= INTERVAL)
    }

    fn may_start(&self, now: Instant) -> bool {
        self.fetch.is_none()
            && self.started.is_none_or(|started| now.duration_since(started) >= MIN_GAP)
    }

    fn panel(&self, now: Instant) -> Panel {
        Panel {
            context: self.context.clone(),
            requests: self.requests.clone(),
            notice: self.notice.clone(),
            updating: self.fetch.is_some(),
            age: self.fetched.map(|fetched| now.duration_since(fetched)),
        }
    }
}

/// One look at a thread's merge requests, from `git` to the last API answer.
struct Fetch {
    started: Instant,
    branch: Option<Result<String, String>>,
    remote: Option<Result<String, String>>,
    target: Option<Target>,
    requests: Vec<MergeRequest>,
    /// API answers still to come.
    pending: usize,
}

struct Target {
    instance: Instance,
    project: String,
    branch: String,
    /// Kept only while the fetch runs, never shown or logged.
    token: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum GitQuery {
    Branch,
    Remote,
}

struct GitRun {
    thread: String,
    generation: u64,
    query: GitQuery,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

#[derive(Clone, Copy)]
enum Purpose {
    List,
    Detail(u64),
    Approvals(u64),
    Discussions(u64),
}

struct HttpRun {
    thread: String,
    generation: u64,
    purpose: Purpose,
}

/// How a fetch ended.
enum Ended {
    /// Nothing to ask GitLab about: the panel explains why.
    Explained {
        context: Option<Context>,
        notice: Notice,
    },
    /// GitLab did not answer as it should; what was shown before stays.
    Failed {
        context: Option<Context>,
        notice: Notice,
    },
    Found {
        context: Context,
        requests: Vec<MergeRequest>,
    },
}

impl Gitlab {
    fn instances(&self) -> Result<Vec<Instance>, String> {
        match &self.instances {
            Some(instances) => instances.clone(),
            None => instances::parse(instances::DEFAULT_INSTANCES),
        }
    }

    fn watched(&mut self, thread: &str) -> &mut Watched {
        self.threads.entry(thread.to_owned()).or_default()
    }

    /// Keep one timer running while some panel is on screen.
    fn keep_ticking(&mut self) {
        let now = Instant::now();
        if self.timer.is_none() && self.threads.values().any(|w| w.on_screen(now)) {
            self.timer = timers::start(TICK_MS).ok();
        }
    }

    fn start(&mut self, thread: &str) {
        let now = Instant::now();
        let watched = self.watched(thread);
        watched.generation += 1;
        watched.started = Some(now);
        watched.fetch = Some(Fetch {
            started: now,
            branch: None,
            remote: None,
            target: None,
            requests: Vec::new(),
            pending: 0,
        });
        let generation = watched.generation;
        let cwd = match threads::get(thread) {
            Ok(info) => info.cwd,
            Err(error) => {
                let notice = Notice::problem(format!("Cannot read the thread: {error}"));
                return self.finish(thread, Ended::Failed { context: None, notice });
            }
        };
        for (query, args) in [
            (GitQuery::Branch, &["symbolic-ref", "--quiet", "--short", "HEAD"][..]),
            (GitQuery::Remote, &["remote", "get-url", "origin"][..]),
        ] {
            let mut full = vec!["-C".to_owned(), cwd.clone()];
            full.extend(args.iter().map(|arg| (*arg).to_owned()));
            let options = process::SpawnOptions {
                program: "git".into(),
                args: full,
                // No prompt for credentials or a pager: nothing here talks to a remote.
                env: vec![("GIT_TERMINAL_PROMPT".into(), "0".into())],
                cwd: None,
            };
            match process::spawn(&options) {
                Ok(id) => {
                    let _ = process::close_stdin(id);
                    let run = GitRun {
                        thread: thread.to_owned(),
                        generation,
                        query,
                        stdout: Vec::new(),
                        stderr: Vec::new(),
                    };
                    self.processes.insert(id, run);
                }
                Err(error) => {
                    let notice = Notice::problem(format!("Cannot run git: {error}"));
                    return self.finish(thread, Ended::Failed { context: None, notice });
                }
            }
        }
    }

    fn git_done(&mut self, run: GitRun, code: Option<i32>) {
        let Some(fetch) = self.fetch_of(&run.thread, run.generation) else {
            return;
        };
        let output = String::from_utf8_lossy(&run.stdout).trim().to_owned();
        let result = if code == Some(0) && !output.is_empty() {
            Ok(output)
        } else {
            Err(String::from_utf8_lossy(&run.stderr).trim().to_owned())
        };
        match run.query {
            GitQuery::Branch => fetch.branch = Some(result),
            GitQuery::Remote => fetch.remote = Some(result),
        }
        if fetch.branch.is_some() && fetch.remote.is_some() {
            self.ask_gitlab(&run.thread);
        }
    }

    fn fetch_of(&mut self, thread: &str, generation: u64) -> Option<&mut Fetch> {
        let watched = self.threads.get_mut(thread)?;
        if watched.generation != generation {
            return None;
        }
        watched.fetch.as_mut()
    }

    /// The branch and remote are known: find the GitLab and ask it.
    fn ask_gitlab(&mut self, thread: &str) {
        let Some(fetch) = self.threads.get_mut(thread).and_then(|w| w.fetch.as_mut()) else {
            return;
        };
        let (Some(branch), Some(remote)) = (fetch.branch.clone(), fetch.remote.clone()) else {
            return;
        };
        let outcome = match self.target(thread, branch, remote) {
            Ok(target) => {
                let url = api::list_url(&target.instance.url, &target.project, &target.branch);
                let target_ok = self.send(thread, &target, url, Purpose::List);
                match target_ok {
                    Ok(()) => {
                        if let Some(fetch) =
                            self.threads.get_mut(thread).and_then(|w| w.fetch.as_mut())
                        {
                            fetch.target = Some(target);
                        }
                        return;
                    }
                    Err(error) => Ended::Failed {
                        context: Some(context_of(&target)),
                        notice: Notice::problem(format!("Cannot ask GitLab: {error}")),
                    },
                }
            }
            Err(outcome) => *outcome,
        };
        self.finish(thread, outcome);
    }

    fn target(
        &self,
        thread: &str,
        branch: Result<String, String>,
        remote: Result<String, String>,
    ) -> Result<Target, Box<Ended>> {
        let explained = |notice| Err(Box::new(Ended::Explained { context: None, notice }));
        let branch = match branch {
            Ok(branch) => branch,
            Err(error) if error.contains("not a git repository") => {
                return explained(Notice::info("The thread's folder is not a git repository."));
            }
            Err(_) => {
                return explained(Notice::info("The thread is not on a branch (detached HEAD)."));
            }
        };
        let Ok(remote_url) = remote else {
            return explained(Notice::info(format!(
                "Branch {branch} has no origin remote, so no GitLab to ask."
            )));
        };
        let Some(remote) = remote::parse(&remote_url) else {
            return explained(Notice::info(format!(
                "The origin remote ({remote_url}) is not on a server."
            )));
        };
        let instances = match self.instances() {
            Ok(instances) => instances,
            Err(error) => {
                return explained(
                    Notice::problem(format!("The instances setting is wrong: {error}"))
                        .in_settings()
                        .hint("qcc plugin set gitlab instances \"https://gitlab.com, https://gitlab.example.com GITLAB_WORK_TOKEN\""),
                );
            }
        };
        let Some(project) = instances::find(&instances, &remote) else {
            return explained(
                Notice::info(format!(
                    "The origin remote is on {}, which is not a GitLab named in the plugin's settings.",
                    remote.host
                ))
                .in_settings()
                .hint(format!(
                    "qcc plugin set gitlab instances \"{}\"",
                    instances::with_added(&instances, &format!("https://{}", remote.host))
                )),
            );
        };
        let instance = project.instance.clone();
        let context = Context {
            branch: branch.clone(),
            project: project.path.clone(),
            instance: instance.url.clone(),
        };
        if let Some(until) = self.cooldown.get(&instance.url)
            && Instant::now() < *until
        {
            let wait = until.duration_since(Instant::now()).as_secs().max(1);
            return Err(Box::new(Ended::Failed {
                context: Some(context),
                notice: Notice::problem(format!(
                    "GitLab asked to slow down; asking again in {wait} s."
                )),
            }));
        }
        let token = match secrets::get(&instance.secret, Some(thread)) {
            Ok(Some(token)) => token,
            Ok(None) => {
                let notice = Notice::problem(format!(
                    "No token for {}: store one with the read_api scope as the secret {}.",
                    instance.host, instance.secret
                ))
                .in_settings()
                .hint(format!("qcc secret set {} --global", instance.secret));
                return Err(Box::new(Ended::Explained { context: Some(context), notice }));
            }
            Err(error) => {
                let notice =
                    Notice::problem(format!("Cannot read the secret {}: {error}", instance.secret));
                return Err(Box::new(Ended::Failed { context: Some(context), notice }));
            }
        };
        Ok(Target { instance, project: project.path, branch, token })
    }

    fn send(
        &mut self,
        thread: &str,
        target: &Target,
        url: String,
        purpose: Purpose,
    ) -> Result<(), String> {
        let request = Request {
            method: "GET".into(),
            url,
            headers: vec![
                ("PRIVATE-TOKEN".into(), target.token.clone()),
                ("Accept".into(), "application/json".into()),
            ],
            body: None,
            timeout_ms: Some(REQUEST_TIMEOUT_MS),
        };
        let id = http::send(&request)?;
        let generation = self.threads.get(thread).map_or(0, |w| w.generation);
        self.requests.insert(id, HttpRun { thread: thread.to_owned(), generation, purpose });
        if let Some(fetch) = self.threads.get_mut(thread).and_then(|w| w.fetch.as_mut()) {
            fetch.pending += 1;
        }
        Ok(())
    }

    fn answered(&mut self, run: HttpRun, answer: Result<HttpReply, String>) {
        let thread = run.thread;
        let Some(fetch) = self.fetch_of(&thread, run.generation) else {
            return;
        };
        fetch.pending = fetch.pending.saturating_sub(1);
        let Some(target) = fetch.target.as_ref() else {
            return;
        };
        let (context, instance) = (context_of(target), target.instance.url.clone());
        let reply = match answer {
            Ok(reply) => reply,
            Err(error) => {
                if matches!(run.purpose, Purpose::List) {
                    let notice = Notice::problem(format!("GitLab did not answer: {error}"));
                    return self.finish(&thread, Ended::Failed { context: Some(context), notice });
                }
                log::debug(format!("a detail of a merge request did not come: {error}"));
                return self.maybe_done(&thread);
            }
        };
        if reply.status == 429 {
            let wait = retry_after(&reply.headers).unwrap_or(DEFAULT_RETRY_AFTER);
            self.cooldown.insert(instance, Instant::now() + wait);
        }
        let ok = (200..300).contains(&reply.status);
        match run.purpose {
            Purpose::List if !ok => {
                let mut notice = Notice::problem(format!(
                    "GitLab: {}",
                    api::error_message(reply.status, &reply.body)
                ));
                // A wrong or expired token, or one without read_api.
                if matches!(reply.status, 401 | 403) {
                    notice = notice.in_settings();
                }
                self.finish(&thread, Ended::Failed { context: Some(context), notice });
            }
            Purpose::List => match api::parse_list(&reply.body) {
                Ok(requests) => self.ask_details(&thread, requests),
                Err(error) => {
                    let notice = Notice::problem(error);
                    self.finish(&thread, Ended::Failed { context: Some(context), notice });
                }
            },
            Purpose::Detail(iid) | Purpose::Approvals(iid) | Purpose::Discussions(iid) => {
                let fetch = self.fetch_of(&thread, run.generation);
                let request =
                    fetch.and_then(|fetch| fetch.requests.iter_mut().find(|r| r.iid == iid));
                if ok && let Some(request) = request {
                    let applied = match run.purpose {
                        Purpose::Detail(_) => api::apply_detail(request, &reply.body),
                        Purpose::Approvals(_) => api::apply_approvals(request, &reply.body),
                        _ => api::apply_discussions(
                            request,
                            &reply.body,
                            header(&reply.headers, "x-next-page"),
                        ),
                    };
                    if let Err(error) = applied {
                        log::debug(format!("cannot read a detail of !{iid}: {error}"));
                    }
                }
                self.maybe_done(&thread);
            }
        }
    }

    /// The list came: ask what it leaves out about the open merge requests.
    fn ask_details(&mut self, thread: &str, requests: Vec<MergeRequest>) {
        let open: Vec<u64> = requests
            .iter()
            .filter(|r| r.state.is_open())
            .take(api::MAX_DETAILED)
            .map(|r| r.iid)
            .collect();
        let Some(fetch) = self.threads.get_mut(thread).and_then(|w| w.fetch.as_mut()) else {
            return;
        };
        fetch.requests = requests;
        let Some(target) = fetch.target.take() else {
            return;
        };
        for iid in open {
            for (purpose, url) in [
                (Purpose::Detail(iid), api::detail_url(&target.instance.url, &target.project, iid)),
                (
                    Purpose::Approvals(iid),
                    api::approvals_url(&target.instance.url, &target.project, iid),
                ),
                (
                    Purpose::Discussions(iid),
                    api::discussions_url(&target.instance.url, &target.project, iid),
                ),
            ] {
                // Without a detail the merge request is still worth showing.
                if let Err(error) = self.send(thread, &target, url, purpose) {
                    log::debug(format!("cannot ask for a detail of !{iid}: {error}"));
                }
            }
        }
        if let Some(fetch) = self.threads.get_mut(thread).and_then(|w| w.fetch.as_mut()) {
            fetch.target = Some(target);
        }
        self.maybe_done(thread);
    }

    fn maybe_done(&mut self, thread: &str) {
        let Some(fetch) = self.threads.get_mut(thread).and_then(|w| w.fetch.as_mut()) else {
            return;
        };
        if fetch.pending > 0 {
            return;
        }
        let Some(target) = fetch.target.as_ref() else {
            return;
        };
        let outcome = Ended::Found {
            context: context_of(target),
            requests: std::mem::take(&mut fetch.requests),
        };
        self.finish(thread, outcome);
    }

    fn finish(&mut self, thread: &str, outcome: Ended) {
        let watched = self.watched(thread);
        watched.fetch = None;
        watched.fetched = Some(Instant::now());
        match outcome {
            Ended::Explained { context, notice } => {
                watched.context = context;
                watched.requests = None;
                watched.notice = Some(notice);
            }
            Ended::Failed { context, notice } => {
                // Merge requests of another branch or project are not this one's.
                if watched.context != context {
                    watched.requests = None;
                }
                watched.context = context;
                watched.notice = Some(notice);
            }
            Ended::Found { context, requests } => {
                watched.context = Some(context);
                watched.requests = Some(requests);
                watched.notice = None;
            }
        }
        let _ = views::refresh(VIEW, Some(thread));
    }

    fn tick(&mut self) {
        let now = Instant::now();
        let mut due = Vec::new();
        for (thread, watched) in &mut self.threads {
            if watched
                .fetch
                .as_ref()
                .is_some_and(|fetch| now.duration_since(fetch.started) >= STUCK)
            {
                watched.fetch = None;
            }
            if watched.on_screen(now) && watched.due(now) {
                due.push(thread.clone());
            }
        }
        for thread in due {
            self.start(&thread);
        }
        // Threads nobody looked at for long are forgotten; their panel starts over.
        self.threads.retain(|_, watched| {
            watched.fetch.is_some()
                || watched.seen.is_some_and(|seen| now.duration_since(seen) < WATCH_WINDOW * 10)
        });
        self.keep_ticking();
    }
}

fn context_of(target: &Target) -> Context {
    Context {
        branch: target.branch.clone(),
        project: target.project.clone(),
        instance: target.instance.url.clone(),
    }
}

fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
}

/// `Retry-After` in seconds; GitLab does not send the date form. Capped, so a
/// wrong header does not silence the panel for good.
fn retry_after(headers: &[(String, String)]) -> Option<Duration> {
    let seconds: u64 = header(headers, "retry-after")?.trim().parse().ok()?;
    Some(Duration::from_secs(seconds.clamp(1, 3600)))
}

impl Plugin for Gitlab {
    fn ui(&mut self) -> Option<&mut dyn Ui> {
        Some(self)
    }

    fn settings(&self) -> Vec<SettingField> {
        vec![SettingField {
            id: SETTING.into(),
            label: "GitLab instances".into(),
            description: Some(
                "Each GitLab: its base URL, and the secret with its token (read_api scope). \
                 Tokens other than GITLAB_TOKEN must be named GITLAB_…"
                    .into(),
            ),
            kind: SettingKind::Records(vec![
                SettingColumn {
                    id: instances::URL.into(),
                    label: "URL".into(),
                    kind: SettingColumnKind::Text,
                    default: None,
                },
                SettingColumn {
                    id: instances::TOKEN.into(),
                    label: "Token".into(),
                    kind: SettingColumnKind::Secret,
                    default: Some(instances::DEFAULT_SECRET.into()),
                },
            ]),
            default: Some(instances::DEFAULT_INSTANCES.into()),
        }]
    }

    fn on_settings(&mut self, values: Vec<(String, String)>) {
        let setting =
            values.iter().find(|(id, _)| id == SETTING).map_or("", |(_, value)| value.as_str());
        let parsed = instances::parse(setting);
        if self.instances.as_ref() == Some(&parsed) {
            return;
        }
        self.instances = Some(parsed);
        // Every answer was looked for with the old instances.
        for watched in self.threads.values_mut() {
            watched.fetched = None;
            watched.started = None;
        }
        self.cooldown.clear();
        let _ = views::refresh(VIEW, None);
    }

    fn on_turn_ended(&mut self, ended: TurnEnded) {
        let now = Instant::now();
        let thread = ended.thread.id;
        if self.threads.get(&thread).is_some_and(|w| w.on_screen(now) && w.may_start(now)) {
            self.start(&thread);
        } else if let Some(watched) = self.threads.get_mut(&thread) {
            // Not now, but the next time the panel is drawn or the timer ticks.
            watched.fetched = None;
        }
    }

    fn on_process(&mut self, event: ProcessEvent) {
        match event {
            ProcessEvent::Stdout { process, data } => {
                if let Some(run) = self.processes.get_mut(&process) {
                    run.stdout.extend_from_slice(&data);
                }
            }
            ProcessEvent::Stderr { process, data } => {
                if let Some(run) = self.processes.get_mut(&process) {
                    run.stderr.extend_from_slice(&data);
                }
            }
            ProcessEvent::Exit { process, code } => {
                if let Some(run) = self.processes.remove(&process) {
                    self.git_done(run, code);
                }
            }
        }
    }

    fn on_http_response(&mut self, response: HttpResponse) {
        if let Some(run) = self.requests.remove(&response.request) {
            self.answered(run, response.answer);
        }
    }

    fn on_timer(&mut self, timer: u64) {
        if self.timer == Some(timer) {
            self.timer = None;
            self.tick();
        }
    }
}

impl Ui for Gitlab {
    fn views(&self) -> Vec<UiViewInfo> {
        vec![UiViewInfo {
            id: VIEW.into(),
            title: "Merge requests".into(),
            placement: UiPlacement::ThreadPanel,
            scope: UiScope::AllThreads,
            web: None,
            icon: Some("git-pull-request".into()),
        }]
    }

    fn render(&mut self, request: UiRender) -> Result<String, String> {
        let thread = request.thread.ok_or("the merge requests view belongs to a thread")?;
        let now = Instant::now();
        let watched = self.watched(&thread);
        watched.seen = Some(now);
        if watched.due(now) && watched.may_start(now) {
            self.start(&thread);
        }
        self.keep_ticking();
        Ok(panel::render(&self.watched(&thread).panel(now)).to_json())
    }

    fn action(&mut self, action: UiAction) -> Result<String, String> {
        let thread = action.thread.ok_or("the merge requests view belongs to a thread")?;
        let now = Instant::now();
        if action.action == panel::REFRESH {
            let watched = self.watched(&thread);
            watched.seen = Some(now);
            if watched.may_start(now) {
                self.start(&thread);
            }
            self.keep_ticking();
        }
        Ok(panel::render(&self.watched(&thread).panel(now)).to_json())
    }
}

qcc_plugin_sdk::export_plugin!(Gitlab);
