//! A panel beside a thread that shows what a forge says about the thread's branch.
//!
//! For a thread whose folder is a git checkout, the tracker reads its branch and
//! the `origin` remote with `git`, matches the remote's host with an instance the
//! user named in the `instances` setting, takes the token from the user's secrets
//! and lets its [`Source`] ask the forge's API. It uses only the `threads`,
//! `process`, `secrets`, `http`, `timers` and `views` imports any plugin may be
//! granted.
//!
//! The answer is kept per thread and asked again when the panel is drawn and a
//! minute has passed, every minute while the panel was looked at in the last few
//! minutes, and after an agent's turn. A server that asks to slow down is left
//! alone for as long as it asks.
//!
//! A plugin passes its hooks on to each of its trackers; the `on_*` methods give
//! back what was not theirs, so several trackers can share one plugin.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use qcc_plugin_sdk::http::{self, Request};
use qcc_plugin_sdk::prelude::*;
use qcc_plugin_sdk::ui::Node;

use crate::instances::{self, Instance};
use crate::panel::{self, Context, Notice, Panel};
use crate::{Forge, remote};

/// The setting with the forge's servers.
pub const SETTING: &str = "instances";
/// How old an answer may be before the panel asks again.
const INTERVAL: Duration = Duration::from_secs(60);
/// A panel drawn this recently is taken to be on screen.
const WATCH_WINDOW: Duration = Duration::from_secs(180);
/// The least time between two fetches for one thread, whatever asks for it.
const MIN_GAP: Duration = Duration::from_secs(5);
/// A fetch that has not finished in this long is given up.
const STUCK: Duration = Duration::from_secs(300);
const TICK_MS: u64 = 15_000;
/// How long to leave a server alone after a 429 that does not say.
pub const DEFAULT_RETRY_AFTER: Duration = Duration::from_secs(60);
const REQUEST_TIMEOUT_MS: u64 = 20_000;

/// One feature's side of a panel: what it asks the forge and how it reads the
/// answers. The tracker does the rest.
pub trait Source {
    /// One thing the panel lists: a merge request, a pull request.
    type Item: Clone;
    /// What a request asks for, handed back with its answer.
    type Step: Copy;

    fn forge(&self) -> &'static Forge;
    /// The id of the view the panel is.
    fn view(&self) -> &'static str;
    /// What the items are called: `merge requests`.
    fn plural(&self) -> &'static str;
    /// The headers that carry the token.
    fn auth(&self, token: &str) -> Vec<(String, String)>;
    /// The first request of a look at a branch. Its failure is the look's failure;
    /// the requests [`answer`](Self::answer) adds only fill in details.
    fn first(&self, target: &Target) -> Result<Ask<Self::Step>, Notice>;
    /// A successful (2xx) answer: what it says goes into `items`, and what else to
    /// ask. An error from the first request is shown in the panel; one from the
    /// others is only logged.
    fn answer(
        &self,
        target: &Target,
        step: Self::Step,
        reply: &HttpReply,
        items: &mut Vec<Self::Item>,
    ) -> Result<Vec<Ask<Self::Step>>, Notice>;
    /// What a failed answer to the first request says, for the panel.
    fn error_message(&self, reply: &HttpReply) -> String;
    /// How long to leave the server alone after `reply`, if it asks to.
    fn slow_down(&self, reply: &HttpReply) -> Option<Duration> {
        (reply.status == 429).then(|| retry_after(&reply.headers).unwrap_or(DEFAULT_RETRY_AFTER))
    }
    fn render_item(&self, item: &Self::Item) -> Node;
}

/// A request a [`Source`] wants sent.
pub struct Ask<S> {
    pub step: S,
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
}

impl<S> Ask<S> {
    pub fn get(step: S, url: String) -> Self {
        Self { step, method: "GET", url, headers: Vec::new(), body: None }
    }

    /// A POST of a JSON body.
    pub fn post_json(step: S, url: String, body: &serde_json::Value) -> Self {
        Self {
            step,
            method: "POST",
            url,
            headers: vec![("Content-Type".into(), "application/json".into())],
            body: Some(body.to_string().into_bytes()),
        }
    }
}

/// The branch, where it lives and the token to ask with.
pub struct Target {
    pub instance: Instance,
    /// The remote's path: `group/sub/project`, `owner/repository`.
    pub project: String,
    pub branch: String,
    /// Kept only while the fetch runs, never shown or logged.
    pub token: String,
}

impl Target {
    fn context(&self) -> Context {
        Context {
            branch: self.branch.clone(),
            project: self.project.clone(),
            instance: self.instance.url.clone(),
        }
    }
}

pub struct Tracker<S: Source> {
    source: S,
    /// From the settings; `None` until they arrive, which means the default.
    instances: Option<Result<Vec<Instance>, String>>,
    threads: HashMap<String, Watched<S::Item>>,
    processes: HashMap<u64, GitRun>,
    requests: HashMap<u64, HttpRun<S::Step>>,
    /// Instances that asked to slow down, by URL, and until when to leave them alone.
    cooldown: HashMap<String, Instant>,
    timer: Option<u64>,
}

/// What the tracker knows about one thread's branch.
struct Watched<T> {
    /// When the panel was last drawn.
    seen: Option<Instant>,
    /// Answers to an older fetch are dropped.
    generation: u64,
    fetch: Option<Fetch<T>>,
    /// When the last fetch began.
    started: Option<Instant>,
    /// When the last fetch ended.
    fetched: Option<Instant>,
    context: Option<Context>,
    items: Option<Vec<T>>,
    notice: Option<Notice>,
}

impl<T> Default for Watched<T> {
    fn default() -> Self {
        Self {
            seen: None,
            generation: 0,
            fetch: None,
            started: None,
            fetched: None,
            context: None,
            items: None,
            notice: None,
        }
    }
}

impl<T: Clone> Watched<T> {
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

    fn panel(&self, now: Instant) -> Panel<T> {
        Panel {
            context: self.context.clone(),
            items: self.items.clone(),
            notice: self.notice.clone(),
            updating: self.fetch.is_some(),
            age: self.fetched.map(|fetched| now.duration_since(fetched)),
        }
    }
}

/// One look at a thread's branch, from `git` to the last API answer.
struct Fetch<T> {
    started: Instant,
    branch: Option<Result<String, String>>,
    remote: Option<Result<String, String>>,
    target: Option<Target>,
    items: Vec<T>,
    /// API answers still to come.
    pending: usize,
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

struct HttpRun<S> {
    thread: String,
    generation: u64,
    step: S,
    /// The look's first request: without its answer there is nothing to show.
    first: bool,
}

/// How a fetch ended.
enum Ended<T> {
    /// Nothing to ask the forge about: the panel explains why.
    Explained {
        context: Option<Context>,
        notice: Notice,
    },
    /// The forge did not answer as it should; what was shown before stays.
    Failed {
        context: Option<Context>,
        notice: Notice,
    },
    Found {
        context: Context,
        items: Vec<T>,
    },
}

impl<S: Source> Tracker<S> {
    pub fn new(source: S) -> Self {
        Self {
            source,
            instances: None,
            threads: HashMap::new(),
            processes: HashMap::new(),
            requests: HashMap::new(),
            cooldown: HashMap::new(),
            timer: None,
        }
    }

    fn forge(&self) -> &'static Forge {
        self.source.forge()
    }

    fn instances(&self) -> Result<Vec<Instance>, String> {
        match &self.instances {
            Some(instances) => instances.clone(),
            None => instances::parse(self.forge(), self.forge().default_instances),
        }
    }

    fn watched(&mut self, thread: &str) -> &mut Watched<S::Item> {
        self.threads.entry(thread.to_owned()).or_default()
    }

    fn fetch_mut(&mut self, thread: &str) -> Option<&mut Fetch<S::Item>> {
        self.threads.get_mut(thread).and_then(|w| w.fetch.as_mut())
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
            items: Vec::new(),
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
            self.ask_forge(&run.thread);
        }
    }

    fn fetch_of(&mut self, thread: &str, generation: u64) -> Option<&mut Fetch<S::Item>> {
        let watched = self.threads.get_mut(thread)?;
        if watched.generation != generation {
            return None;
        }
        watched.fetch.as_mut()
    }

    /// The branch and remote are known: find the instance and ask it.
    fn ask_forge(&mut self, thread: &str) {
        let Some(fetch) = self.fetch_mut(thread) else {
            return;
        };
        let (Some(branch), Some(remote)) = (fetch.branch.clone(), fetch.remote.clone()) else {
            return;
        };
        let target = match self.target(thread, branch, remote) {
            Ok(target) => target,
            Err(outcome) => return self.finish(thread, *outcome),
        };
        let context = target.context();
        let ask = match self.source.first(&target) {
            Ok(ask) => ask,
            Err(notice) => {
                return self.finish(thread, Ended::Explained { context: Some(context), notice });
            }
        };
        if let Err(error) = self.send(thread, &target.token, ask, true) {
            let notice = Notice::problem(format!("Cannot ask {}: {error}", self.forge().name));
            return self.finish(thread, Ended::Failed { context: Some(context), notice });
        }
        if let Some(fetch) = self.fetch_mut(thread) {
            fetch.target = Some(target);
        }
    }

    fn target(
        &self,
        thread: &str,
        branch: Result<String, String>,
        remote: Result<String, String>,
    ) -> Result<Target, Box<Ended<S::Item>>> {
        let forge = self.forge();
        let name = forge.name;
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
                "Branch {branch} has no origin remote, so no {name} to ask."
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
                        .hint(format!(
                            "qcc plugin set {} {SETTING} \"{}\"",
                            forge.plugin, forge.setting_example
                        )),
                );
            }
        };
        let Some(project) = instances::find(&instances, &remote) else {
            return explained(
                Notice::info(format!(
                    "The origin remote is on {}, which is not a {name} named in the plugin's settings.",
                    remote.host
                ))
                .in_settings()
                .hint(format!(
                    "qcc plugin set {} {SETTING} \"{}\"",
                    forge.plugin,
                    instances::with_added(forge, &instances, &format!("https://{}", remote.host))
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
                    "{name} asked to slow down; asking again in {wait} s."
                )),
            }));
        }
        let token = match secrets::get(&instance.secret, Some(thread)) {
            Ok(Some(token)) => token,
            Ok(None) => {
                let notice = Notice::problem(format!(
                    "No token for {}: store one {} as the secret {}.",
                    instance.host, forge.token_kind, instance.secret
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
        token: &str,
        ask: Ask<S::Step>,
        first: bool,
    ) -> Result<(), String> {
        let mut headers = self.source.auth(token);
        headers.push(("Accept".into(), "application/json".into()));
        headers.extend(ask.headers);
        let request = Request {
            method: ask.method.into(),
            url: ask.url,
            headers,
            body: ask.body,
            timeout_ms: Some(REQUEST_TIMEOUT_MS),
        };
        let id = http::send(&request)?;
        let generation = self.threads.get(thread).map_or(0, |w| w.generation);
        let run = HttpRun { thread: thread.to_owned(), generation, step: ask.step, first };
        self.requests.insert(id, run);
        if let Some(fetch) = self.fetch_mut(thread) {
            fetch.pending += 1;
        }
        Ok(())
    }

    fn answered(&mut self, run: HttpRun<S::Step>, answer: Result<HttpReply, String>) {
        let name = self.forge().name;
        let thread = run.thread;
        let Some(fetch) = self.fetch_of(&thread, run.generation) else {
            return;
        };
        fetch.pending = fetch.pending.saturating_sub(1);
        let Some(target) = fetch.target.as_ref() else {
            return;
        };
        let (context, instance) = (target.context(), target.instance.url.clone());
        let reply = match answer {
            Ok(reply) => reply,
            Err(error) => {
                if run.first {
                    let notice = Notice::problem(format!("{name} did not answer: {error}"));
                    return self.finish(&thread, Ended::Failed { context: Some(context), notice });
                }
                log::debug(format!("a detail did not come: {error}"));
                return self.maybe_done(&thread);
            }
        };
        if let Some(wait) = self.source.slow_down(&reply) {
            self.cooldown.insert(instance, Instant::now() + wait);
        }
        let ok = (200..300).contains(&reply.status);
        if !ok {
            if !run.first {
                // Without a detail the item is still worth showing.
                return self.maybe_done(&thread);
            }
            let mut notice =
                Notice::problem(format!("{name}: {}", self.source.error_message(&reply)));
            // A wrong or expired token, or one that may not read the project.
            if matches!(reply.status, 401 | 403) {
                notice = notice.in_settings();
            }
            return self.finish(&thread, Ended::Failed { context: Some(context), notice });
        }
        let Self { source, threads, .. } = self;
        let Some(fetch) = threads.get_mut(&thread).and_then(|w| w.fetch.as_mut()) else {
            return;
        };
        let Some(target) = fetch.target.as_ref() else {
            return;
        };
        let token = target.token.clone();
        let more = match source.answer(target, run.step, &reply, &mut fetch.items) {
            Ok(more) => more,
            Err(notice) if run.first => {
                return self.finish(&thread, Ended::Failed { context: Some(context), notice });
            }
            Err(notice) => {
                log::debug(format!("cannot read a detail: {}", notice.text));
                Vec::new()
            }
        };
        for ask in more {
            if let Err(error) = self.send(&thread, &token, ask, false) {
                log::debug(format!("cannot ask for a detail: {error}"));
            }
        }
        self.maybe_done(&thread);
    }

    fn maybe_done(&mut self, thread: &str) {
        let Some(fetch) = self.fetch_mut(thread) else {
            return;
        };
        if fetch.pending > 0 {
            return;
        }
        let Some(target) = fetch.target.as_ref() else {
            return;
        };
        let outcome =
            Ended::Found { context: target.context(), items: std::mem::take(&mut fetch.items) };
        self.finish(thread, outcome);
    }

    fn finish(&mut self, thread: &str, outcome: Ended<S::Item>) {
        let view = self.source.view();
        let watched = self.watched(thread);
        watched.fetch = None;
        watched.fetched = Some(Instant::now());
        match outcome {
            Ended::Explained { context, notice } => {
                watched.context = context;
                watched.items = None;
                watched.notice = Some(notice);
            }
            Ended::Failed { context, notice } => {
                // Items of another branch or project are not this one's.
                if watched.context != context {
                    watched.items = None;
                }
                watched.context = context;
                watched.notice = Some(notice);
            }
            Ended::Found { context, items } => {
                watched.context = Some(context);
                watched.items = Some(items);
                watched.notice = None;
            }
        }
        let _ = views::refresh(view, Some(thread));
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

    fn draw(&mut self, thread: &str, now: Instant) -> String {
        let panel = self.watched(thread).panel(now);
        let source = &self.source;
        panel::render(&panel, source.forge(), source.plural(), |item| source.render_item(item))
            .to_json()
    }

    /// The plugin's settings changed.
    pub fn on_settings(&mut self, values: &[(String, String)]) {
        let setting =
            values.iter().find(|(id, _)| id == SETTING).map_or("", |(_, value)| value.as_str());
        let parsed = instances::parse(self.forge(), setting);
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
        let _ = views::refresh(self.source.view(), None);
    }

    /// An agent's turn ended in `thread`: it may have pushed or opened something.
    pub fn on_turn_ended(&mut self, thread: &str) {
        let now = Instant::now();
        if self.threads.get(thread).is_some_and(|w| w.on_screen(now) && w.may_start(now)) {
            self.start(thread);
        } else if let Some(watched) = self.threads.get_mut(thread) {
            // Not now, but the next time the panel is drawn or the timer ticks.
            watched.fetched = None;
        }
    }

    /// An event of a process; given back when it is not one of this tracker's.
    pub fn on_process(&mut self, event: ProcessEvent) -> Option<ProcessEvent> {
        match event {
            ProcessEvent::Stdout { process, data } => match self.processes.get_mut(&process) {
                Some(run) => run.stdout.extend_from_slice(&data),
                None => return Some(ProcessEvent::Stdout { process, data }),
            },
            ProcessEvent::Stderr { process, data } => match self.processes.get_mut(&process) {
                Some(run) => run.stderr.extend_from_slice(&data),
                None => return Some(ProcessEvent::Stderr { process, data }),
            },
            ProcessEvent::Exit { process, code } => match self.processes.remove(&process) {
                Some(run) => self.git_done(run, code),
                None => return Some(ProcessEvent::Exit { process, code }),
            },
        }
        None
    }

    /// An answer to a request; given back when it is not one of this tracker's.
    pub fn on_http_response(&mut self, response: HttpResponse) -> Option<HttpResponse> {
        match self.requests.remove(&response.request) {
            Some(run) => {
                self.answered(run, response.answer);
                None
            }
            None => Some(response),
        }
    }

    /// A timer fired; `false` when it is not this tracker's.
    pub fn on_timer(&mut self, timer: u64) -> bool {
        if self.timer != Some(timer) {
            return false;
        }
        self.timer = None;
        self.tick();
        true
    }

    /// The panel of `thread`, drawn now; a look starts when the last one is old.
    pub fn render(&mut self, thread: &str) -> String {
        let now = Instant::now();
        let watched = self.watched(thread);
        watched.seen = Some(now);
        if watched.due(now) && watched.may_start(now) {
            self.start(thread);
        }
        self.keep_ticking();
        self.draw(thread, now)
    }

    /// A button of the panel of `thread` was pressed.
    pub fn action(&mut self, thread: &str, action: &str) -> String {
        let now = Instant::now();
        if action == panel::REFRESH {
            let watched = self.watched(thread);
            watched.seen = Some(now);
            if watched.may_start(now) {
                self.start(thread);
            }
            self.keep_ticking();
        }
        self.draw(thread, now)
    }
}

pub fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
}

/// `Retry-After` in seconds; the forges do not send the date form. Capped, so a
/// wrong header does not silence the panel for good.
pub fn retry_after(headers: &[(String, String)]) -> Option<Duration> {
    let seconds: u64 = header(headers, "retry-after")?.trim().parse().ok()?;
    Some(Duration::from_secs(seconds.clamp(1, 3600)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_after_is_read_in_seconds_and_capped() {
        let headers = |value: &str| vec![("Retry-After".to_owned(), value.to_owned())];
        assert_eq!(retry_after(&headers("120")), Some(Duration::from_secs(120)));
        assert_eq!(retry_after(&headers("0")), Some(Duration::from_secs(1)));
        assert_eq!(retry_after(&headers("99999")), Some(Duration::from_secs(3600)));
        assert_eq!(retry_after(&headers("Wed, 21 Oct 2015 07:28:00 GMT")), None);
        assert_eq!(retry_after(&[]), None);
    }
}
