//! The frame of a forge's panel beside a thread, and pieces its items are drawn
//! from. What an item looks like is the feature's own (see
//! [`Source::render_item`](crate::Source::render_item)).

use std::time::Duration;

use qcc_plugin_sdk::ui::{self, Node, Tone};

use crate::Forge;

/// The action of the panel's Refresh button.
pub const REFRESH: &str = "refresh";
/// The action that starts or resumes the watch on the thread's pull request.
pub const WATCH: &str = "watch";
pub const UNWATCH: &str = "unwatch";

/// Where the items were looked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Context {
    pub branch: String,
    pub project: String,
    /// The instance's URL.
    pub instance: String,
}

/// Something the panel explains instead of, or on top of, the items.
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

/// What a panel shows, as the tracker knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Panel<T> {
    pub context: Option<Context>,
    /// The items last fetched; `None` before the first answer.
    pub items: Option<Vec<T>>,
    pub notice: Option<Notice>,
    pub updating: bool,
    /// How long ago the last answer came.
    pub age: Option<Duration>,
    pub watch: Option<WatchLine>,
}

impl<T> Default for Panel<T> {
    fn default() -> Self {
        Self { context: None, items: None, notice: None, updating: false, age: None, watch: None }
    }
}

/// What the panel says about the watch on the thread's pull request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchLine {
    /// Not watched, and there is something open to watch.
    Offer,
    Active {
        label: Option<String>,
        wakes: u32,
    },
    Paused {
        label: Option<String>,
    },
    Stopped {
        reason: String,
        /// Something open could be watched again.
        offer: bool,
    },
}

impl WatchLine {
    fn render(&self, noun: &str) -> Node {
        let watch = || ui::button("Watch", WATCH);
        let stop = || ui::button("Stop watching", UNWATCH);
        let named = |label: &Option<String>| label.clone().unwrap_or_else(|| noun.to_owned());
        match self {
            Self::Offer => ui::row([
                watch(),
                ui::text("Wake the agent when checks fail, a review or comment comes, or a conflict appears.")
                    .tone(Tone::Muted),
            ]),
            Self::Active { label, wakes } => {
                let mut nodes = vec![ui::badge(format!("watching {}", named(label))).tone(Tone::Success)];
                if *wakes > 0 {
                    let times = if *wakes == 1 { "once".to_owned() } else { format!("{wakes} times") };
                    nodes.push(ui::text(format!("woke the agent {times}")).tone(Tone::Muted));
                }
                nodes.push(stop());
                ui::row(nodes)
            }
            Self::Paused { label } => ui::row([
                ui::badge(format!("watch on {} paused", named(label))).tone(Tone::Warning),
                ui::text(format!("after {} wakes in a row", crate::watch::MAX_STREAK)).tone(Tone::Muted),
                ui::button("Resume", WATCH),
                stop(),
            ]),
            Self::Stopped { reason, offer } => {
                let mut nodes = vec![ui::text(format!("Stopped watching: {reason}.")).tone(Tone::Muted)];
                if *offer {
                    nodes.push(watch());
                }
                ui::row(nodes)
            }
        }
    }
}

/// The panel: where it looked, a notice, the items (`plural` names them when there
/// are none) and a footer to refresh it.
pub fn render<T>(panel: &Panel<T>, forge: &Forge, plural: &str, item: impl Fn(&T) -> Node) -> Node {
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
            nodes.push(ui::settings(format!("Open {} settings", forge.name)));
        }
        if let Some(hint) = &notice.hint {
            nodes.push(ui::code(hint));
        }
    }
    if let Some(watch) = &panel.watch {
        nodes.push(watch.render(plural.strip_suffix('s').unwrap_or(plural)));
    }
    match (&panel.items, &panel.context) {
        (Some(items), Some(context)) if items.is_empty() => {
            nodes.push(ui::text(format!("No {plural} for branch {}.", context.branch)));
        }
        (Some(items), _) => {
            for (index, shown) in items.iter().enumerate() {
                if index > 0 {
                    nodes.push(ui::divider());
                }
                nodes.push(item(shown));
            }
        }
        (None, _) if panel.notice.is_none() => {
            nodes.push(ui::text(format!("Looking for {plural}…")).tone(Tone::Muted));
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

/// An item's first line: `label` as a link to `url`, then the branch it goes to.
/// Both are the author's text, so markdown shows them as they are.
pub fn title(label: &str, url: &str, target_branch: &str) -> Node {
    let title =
        if is_web_url(url) { format!("[{}](<{url}>)", escape(label)) } else { escape(label) };
    let target = if target_branch.is_empty() {
        String::new()
    } else {
        format!(" → {}", escape(target_branch))
    };
    ui::markdown(format!("{title}{target}"))
}

/// Review threads that need resolving and are not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unresolved {
    pub count: u32,
    /// More threads than one page holds: there may be more.
    pub more: bool,
}

impl Unresolved {
    /// A badge, when there is anything to resolve.
    pub fn badge(self) -> Option<Node> {
        if self.count == 0 {
            return None;
        }
        let plus = if self.more { "+" } else { "" };
        let noun = if self.count == 1 && !self.more { "thread" } else { "threads" };
        Some(ui::badge(format!("{}{plus} unresolved {noun}", self.count)).tone(Tone::Warning))
    }
}

/// A link only to a web page: the app opens it in the browser.
pub fn is_web_url(url: &str) -> bool {
    (url.starts_with("https://") || url.starts_with("http://"))
        && !url.contains(|c: char| c.is_whitespace() || c == '<' || c == '>')
}

/// Text that markdown shows as it is: a title is the author's, not markup.
pub fn escape(text: &str) -> String {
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
    use serde_json::json;

    use super::*;
    use crate::tests::GITLAB;

    fn context() -> Context {
        Context {
            branch: "feature/mr-panel".into(),
            project: "group/sub/project".into(),
            instance: "https://gitlab.example.com".into(),
        }
    }

    fn render(panel: &Panel<String>) -> Node {
        super::render(panel, &GITLAB, "merge requests", |item| ui::text(item))
    }

    #[test]
    fn the_frame_around_the_items() {
        let panel = Panel {
            context: Some(context()),
            items: Some(vec!["one".to_owned(), "two".to_owned()]),
            notice: None,
            updating: false,
            age: Some(Duration::from_secs(125)),
            watch: None,
        };
        assert_eq!(
            render(&panel).to_value(),
            json!({ "type": "stack", "children": [
                { "type": "text", "text": "feature/mr-panel · group/sub/project on gitlab.example.com", "tone": "muted" },
                { "type": "text", "text": "one" },
                { "type": "divider" },
                { "type": "text", "text": "two" },
                { "type": "row", "children": [
                    { "type": "button", "label": "Refresh", "action": "refresh" },
                    { "type": "text", "text": "updated 2 min ago", "tone": "muted" },
                ] },
            ] })
        );
        let updating = Panel { items: None, updating: true, ..panel };
        let tree = render(&updating).to_value();
        assert_eq!(tree["children"][1]["text"], "Looking for merge requests…");
        assert_eq!(tree["children"][2]["children"][1]["text"], "updating…");
    }

    #[test]
    fn the_watch_line() {
        let line = |watch| {
            let panel = Panel::<String> { watch: Some(watch), ..Panel::default() };
            render(&panel).to_value()["children"][0].clone()
        };
        assert_eq!(line(WatchLine::Offer)["children"][0]["action"], WATCH);
        let active = line(WatchLine::Active { label: Some("!42".into()), wakes: 2 });
        assert_eq!(active["children"][0]["text"], "watching !42");
        assert_eq!(active["children"][1]["text"], "woke the agent 2 times");
        assert_eq!(active["children"][2]["action"], UNWATCH);
        let paused = line(WatchLine::Paused { label: None });
        assert_eq!(paused["children"][0]["text"], "watch on merge request paused");
        assert_eq!(paused["children"][2]["action"], WATCH);
        let stopped = line(WatchLine::Stopped { reason: "!42 was merged".into(), offer: false });
        assert_eq!(stopped["children"][0]["text"], "Stopped watching: !42 was merged.");
        assert_eq!(stopped["children"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn unresolved_threads_in_words() {
        let text = |count, more| {
            Unresolved { count, more }.badge().map(|badge| badge.to_value()["text"].clone())
        };
        assert_eq!(text(0, false), None);
        assert_eq!(text(1, false), Some(json!("1 unresolved thread")));
        assert_eq!(text(2, false), Some(json!("2 unresolved threads")));
        assert_eq!(text(100, true), Some(json!("100+ unresolved threads")));
    }
}
