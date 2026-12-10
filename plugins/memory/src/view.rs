//! The "Memory" screen of the app: the entries of the user and of each project,
//! the journal with undo, imports from agents' own memory, and the settings. It
//! is drawn from the fixed set of UI nodes; what the host must do for an action
//! (read an agent's memory) is handed back to the plugin.

use std::collections::BTreeMap;

use qcc_plugin_sdk::ui::{self, Node, Tone};

use crate::import::{Candidate, Link, Plan, Skipped};
use crate::memory::{Caller, Edit, Memory, action_name, date, shorten};
use crate::model::{Confidence, Entry, Event, Kind, Scope, Status};
use crate::store::Backend;

pub const VIEW: &str = "memory";
/// Rows a list shows at most; the search narrows the rest.
const ROWS: usize = 200;
const JOURNAL_ROWS: usize = 60;
const USER: &str = "user";
/// The scope of the whole memory: the user's entries and every project's. Not a
/// project key, which is a host path or `path:/…`.
const ALL: &str = "*";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tab {
    Entries,
    Journal,
    Import,
    Settings,
}

/// Which entries of a scope the list shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Show {
    Active,
    Attention,
    Inactive,
    All,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Read,
    Edit,
    Retract,
}

/// What the screen shows of an import.
#[derive(Debug, Clone, Default)]
pub enum ImportState {
    #[default]
    Idle,
    Reading {
        provider: String,
    },
    /// Read, and planned against the memory as it was then; planned again before
    /// it is applied.
    Ready {
        candidates: Vec<Candidate>,
        skipped: Vec<Skipped>,
        plan: Plan,
    },
    Done {
        message: String,
    },
    Failed {
        message: String,
    },
}

#[derive(Debug, Clone)]
pub struct Screen {
    pub tab: Tab,
    /// [`ALL`], `user` or a project's key.
    pub scope: String,
    pub show: Show,
    pub query: String,
    pub selected: Option<String>,
    pub mode: Mode,
    /// The outcome of the last action: `(is an error, text)`.
    pub notice: Option<(bool, String)>,
    pub import: ImportState,
}

impl Default for Screen {
    fn default() -> Self {
        Self {
            tab: Tab::Entries,
            scope: ALL.to_owned(),
            show: Show::Active,
            query: String::new(),
            selected: None,
            mode: Mode::Read,
            notice: None,
            import: ImportState::Idle,
        }
    }
}

/// What the screen shows besides the memory: things the plugin knows from the host.
pub struct Context {
    /// Providers whose agent's memory can be imported, `(id, name)`.
    pub importers: Vec<(String, String)>,
    pub keep_native: bool,
    pub budget: usize,
    /// `provider / model / effort` per consolidator, in order.
    pub consolidators: Vec<String>,
}

/// What the plugin has to do for an action, beyond the screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Request {
    ReadNativeMemory(String),
    ApplyImport,
}

/// Needs a person's look: flagged by the machine, or disagreeing with another.
pub fn needs_attention(entry: &Entry) -> bool {
    entry.status == Status::Suspect || (entry.is_active() && !entry.links.contradicts.is_empty())
}

fn in_scope(entry: &Entry, scope: &str) -> bool {
    if scope == ALL {
        return true;
    }
    match entry.scope {
        Scope::User => scope == USER,
        Scope::Project => entry.project.as_deref() == Some(scope),
    }
}

fn shown(entry: &Entry, show: Show) -> bool {
    match show {
        Show::Active => entry.is_active() || entry.status == Status::Suspect,
        Show::Attention => needs_attention(entry),
        Show::Inactive => !entry.is_active() && entry.status != Status::Suspect,
        Show::All => true,
    }
}

/// Act on what the user did. Errors become the screen's notice.
pub fn act<B: Backend>(
    screen: &mut Screen,
    memory: &mut Memory<B>,
    now: u64,
    action: &str,
    value: Option<&str>,
) -> Option<Request> {
    let value = value.unwrap_or("").trim();
    let caller = Caller { now, ..Caller::default() };
    let outcome: Result<Option<String>, String> = match action {
        "tab" => {
            screen.tab = match value {
                "journal" => Tab::Journal,
                "import" => Tab::Import,
                "settings" => Tab::Settings,
                _ => Tab::Entries,
            };
            Ok(None)
        }
        "scope" => {
            screen.scope = if value.is_empty() { ALL.to_owned() } else { value.to_owned() };
            screen.selected = None;
            Ok(None)
        }
        "show-imported" => {
            screen.tab = Tab::Entries;
            screen.scope = ALL.to_owned();
            screen.show = Show::Active;
            screen.query.clear();
            screen.selected = None;
            screen.mode = Mode::Read;
            screen.import = ImportState::Idle;
            Ok(None)
        }
        "show" => {
            screen.show = match value {
                "attention" => Show::Attention,
                "inactive" => Show::Inactive,
                "all" => Show::All,
                _ => Show::Active,
            };
            Ok(None)
        }
        "attention" => {
            screen.tab = Tab::Entries;
            screen.show = Show::Attention;
            Ok(None)
        }
        "search" => {
            screen.query = value.to_owned();
            Ok(None)
        }
        "clear-search" => {
            screen.query.clear();
            Ok(None)
        }
        "open" => {
            screen.selected = Some(value.to_owned()).filter(|id| memory.get(id).is_some());
            screen.mode = Mode::Read;
            Ok(None)
        }
        "close" => {
            screen.selected = None;
            screen.mode = Mode::Read;
            Ok(None)
        }
        "edit" => {
            screen.mode = Mode::Edit;
            Ok(None)
        }
        "ask-retract" => {
            screen.mode = Mode::Retract;
            Ok(None)
        }
        "cancel" => {
            screen.mode = Mode::Read;
            Ok(None)
        }
        "save" => match (&screen.selected, edit_from(value)) {
            (Some(id), Ok(edit)) => {
                let id = id.clone();
                memory.update(&caller, &id, edit).map(|answer| {
                    screen.mode = Mode::Read;
                    Some(answer.message)
                })
            }
            (None, _) => Err("no entry is open".into()),
            (_, Err(error)) => Err(error),
        },
        "retract" => match &screen.selected {
            Some(_) if value.is_empty() => Err("say why it is wrong".into()),
            Some(id) => {
                let id = id.clone();
                memory.retract(&caller, &id, value).map(|answer| {
                    screen.mode = Mode::Read;
                    Some(answer.message)
                })
            }
            None => Err("no entry is open".into()),
        },
        "restore" => memory.restore(&caller, value).map(|answer| Some(answer.message)),
        "confirm" => memory.confirm(&caller, value).map(|answer| Some(answer.message)),
        "undo" => value
            .trim_start_matches("ev_")
            .parse::<u64>()
            .map_err(|_| format!("{value:?} is not an event"))
            .and_then(|seq| memory.undo(&caller, seq))
            .map(|answer| Some(answer.message)),
        "import-preview" => {
            screen.tab = Tab::Import;
            screen.import = ImportState::Reading { provider: value.to_owned() };
            screen.notice = None;
            return Some(Request::ReadNativeMemory(value.to_owned()));
        }
        "import-apply" => {
            screen.notice = None;
            return Some(Request::ApplyImport);
        }
        "import-cancel" => {
            screen.import = ImportState::Idle;
            Ok(None)
        }
        "dismiss" => Ok(None),
        other => Err(format!("unknown action {other:?}")),
    };
    screen.notice = match outcome {
        Ok(Some(message)) => Some((false, message)),
        Ok(None) => None,
        Err(error) => Some((true, error)),
    };
    None
}

/// An edit from the form's fields, as JSON.
fn edit_from(value: &str) -> Result<Edit, String> {
    let fields: BTreeMap<String, String> =
        serde_json::from_str(value).map_err(|error| format!("cannot read the form: {error}"))?;
    let get = |name: &str| fields.get(name).cloned();
    Ok(Edit {
        kind: get("kind").map(|kind| Kind::parse(&kind)).transpose()?,
        title: get("title"),
        body: get("body"),
        why: get("why"),
        tags: get("tags").map(|tags| {
            tags.split(',').map(str::trim).filter(|t| !t.is_empty()).map(str::to_owned).collect()
        }),
        refs: None,
        confidence: get("confidence").map(|c| Confidence::parse(&c)).transpose()?,
    })
}

pub fn render<B: Backend>(screen: &Screen, memory: &Memory<B>, context: &Context) -> Node {
    let total = memory.entries().filter(|entry| entry.is_active()).count();
    let attention = memory.entries().filter(|entry| needs_attention(entry)).count();
    let mut header = vec![ui::heading("Memory")];
    let mut summary = vec![
        ui::text(format!("One memory for every agent qcc runs: {total} active entries."))
            .tone(Tone::Muted),
    ];
    if attention > 0 {
        summary.push(ui::badge(format!("{attention} need attention")).tone(Tone::Warning));
        summary.push(ui::button("Show them", "attention").ghost());
    }
    header.push(ui::row(summary));
    header.push(ui::tabs(
        [
            ("entries", "Entries".to_owned()),
            ("journal", "Journal".to_owned()),
            ("import", "Import".to_owned()),
            ("settings", "Settings".to_owned()),
        ],
        match screen.tab {
            Tab::Entries => "entries",
            Tab::Journal => "journal",
            Tab::Import => "import",
            Tab::Settings => "settings",
        },
        "tab",
    ));
    if let Some((error, message)) = &screen.notice {
        let tone = if *error { Tone::Danger } else { Tone::Success };
        header.push(ui::row([
            ui::text(message).tone(tone),
            ui::button("Dismiss", "dismiss").ghost(),
        ]));
    }
    let body = match screen.tab {
        Tab::Entries => entries_tab(screen, memory),
        Tab::Journal => journal_tab(memory),
        Tab::Import => import_tab(screen, context),
        Tab::Settings => settings_tab(context),
    };
    header.extend(body);
    ui::stack(header)
}

/// The whole memory, `user` and every project with entries, each with how many
/// active entries it holds.
fn scopes<B: Backend>(memory: &Memory<B>, current: &str) -> Vec<(String, String)> {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    counts.insert(USER.to_owned(), 0);
    if current != ALL {
        counts.entry(current.to_owned()).or_default();
    }
    for entry in memory.entries().filter(|entry| entry.is_active()) {
        let key = match entry.scope {
            Scope::User => USER.to_owned(),
            Scope::Project => entry.project.clone().unwrap_or_default(),
        };
        *counts.entry(key).or_default() += 1;
    }
    for entry in memory.entries() {
        if let Some(project) = &entry.project {
            counts.entry(project.clone()).or_default();
        }
    }
    let total: usize = counts.values().sum();
    let mut scopes = vec![(ALL.to_owned(), format!("All: the user and every project ({total})"))];
    let user = counts.remove(USER).unwrap_or(0);
    scopes.push((USER.to_owned(), format!("The user, everywhere ({user})")));
    for (key, count) in counts {
        scopes.push((key.clone(), format!("{key} ({count})")));
    }
    scopes
}

fn entries_tab<B: Backend>(screen: &Screen, memory: &Memory<B>) -> Vec<Node> {
    let in_view: Vec<&Entry> =
        memory.entries().filter(|entry| in_scope(entry, &screen.scope)).collect();
    let count = |show: Show| in_view.iter().filter(|entry| shown(entry, show)).count();
    let mut nodes = vec![ui::row([
        ui::select("Whose", scopes(memory, &screen.scope), &screen.scope, "scope"),
        ui::select(
            "Show",
            [
                ("active", format!("Active ({})", count(Show::Active))),
                ("attention", format!("Need attention ({})", count(Show::Attention))),
                ("inactive", format!("Retracted or replaced ({})", count(Show::Inactive))),
                ("all", format!("All ({})", count(Show::All))),
            ],
            match screen.show {
                Show::Active => "active",
                Show::Attention => "attention",
                Show::Inactive => "inactive",
                Show::All => "all",
            },
            "show",
        ),
    ])];
    let mut search_row =
        vec![ui::input("Search titles and text", "Search", "search").value(&screen.query)];
    if !screen.query.is_empty() {
        search_row.push(ui::button("Clear", "clear-search").ghost());
    }
    nodes.push(ui::row(search_row));

    if let Some(entry) = screen.selected.as_deref().and_then(|id| memory.get(id)) {
        nodes.extend(entry_detail(screen, memory, entry));
        nodes.push(ui::divider());
    }

    let mut listed: Vec<&Entry> =
        in_view.iter().copied().filter(|entry| shown(entry, screen.show)).collect();
    if !screen.query.trim().is_empty() {
        let ranked = crate::search::rank(&screen.query, &listed);
        listed = ranked.into_iter().map(|(entry, _)| entry).collect();
    } else {
        listed.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.id.cmp(&b.id)));
    }
    if listed.is_empty() {
        nodes.extend(nothing_listed(screen, memory, in_view.len()));
        return nodes;
    }
    let more = listed.len().saturating_sub(ROWS);
    listed.truncate(ROWS);
    let ids: Vec<String> = listed.iter().map(|entry| entry.id.clone()).collect();
    let whole = screen.scope == ALL;
    let rows: Vec<Vec<String>> = listed
        .iter()
        .map(|entry| {
            let mut row = vec![entry.kind.name().to_owned(), shorten(&entry.title, 140)];
            if whole {
                row.push(whose(entry));
            }
            row.extend([
                source_line(entry),
                date(entry.updated_at)[..10].to_owned(),
                status_line(entry),
            ]);
            row
        })
        .collect();
    let mut columns = vec!["Kind", "Title"];
    if whole {
        columns.push("Whose");
    }
    columns.extend(["Source", "Changed", "Status"]);
    let mut table = ui::table(columns, rows).on_row("open", ids);
    if let Some(selected) = &screen.selected {
        table = table.selected(selected);
    }
    nodes.push(table);
    if more > 0 {
        nodes.push(ui::text(format!("… {more} more; search to narrow them.")).tone(Tone::Muted));
    }
    nodes
}

/// Why the list is empty, and where the entries are if they are elsewhere.
/// `in_scope` is how many entries the chosen scope holds, whatever their status.
fn nothing_listed<B: Backend>(screen: &Screen, memory: &Memory<B>, in_scope: usize) -> Vec<Node> {
    if !screen.query.is_empty() {
        return vec![ui::text("Nothing matches.").tone(Tone::Muted)];
    }
    let total = memory.entries().count();
    if total == 0 {
        return vec![
            ui::text(
                "Nothing here yet. Agents save entries as they work, or import what they kept \
                 in their own memory (the Import tab).",
            )
            .tone(Tone::Muted),
        ];
    }
    if in_scope > 0 {
        return vec![
            ui::text("None of the entries here is shown with this filter.").tone(Tone::Muted),
        ];
    }
    let elsewhere = memory.entries().filter(|entry| shown(entry, screen.show)).count();
    let whose = if screen.scope == USER { "the user" } else { screen.scope.as_str() };
    vec![ui::row([
        ui::text(format!(
            "Nothing is kept for {whose} yet; {elsewhere} of {total} entries are in other places."
        ))
        .tone(Tone::Muted),
        ui::button("Show all memory", "scope").value(ALL),
    ])]
}

/// The user, or the project an entry belongs to.
fn whose(entry: &Entry) -> String {
    match entry.scope {
        Scope::User => USER.to_owned(),
        Scope::Project => entry.project.clone().unwrap_or_default(),
    }
}

fn status_line(entry: &Entry) -> String {
    let mut status = entry.status.name().to_owned();
    if entry.is_active() && !entry.links.contradicts.is_empty() {
        status = "contradicts".to_owned();
    }
    format!("{status}, {}", entry.confidence.name())
}

/// Who wrote it: the thread and its agent, or the agent's memory it came from.
fn source_line(entry: &Entry) -> String {
    let source = &entry.source;
    match (&source.import, &source.provider, &source.thread) {
        (Some(_), Some(provider), _) => format!("imported from {provider}"),
        (_, Some(provider), Some(thread)) => format!("{provider}, {}", short_thread(thread)),
        (_, None, Some(thread)) => short_thread(thread),
        (_, Some(provider), None) => provider.clone(),
        // Saved outside any thread: through the CLI or this screen.
        _ => "by hand".to_owned(),
    }
}

fn short_thread(thread: &str) -> String {
    let id = thread.trim_start_matches("thr_");
    format!("thr_{}…", &id[..id.len().min(8)])
}

fn entry_detail<B: Backend>(screen: &Screen, memory: &Memory<B>, entry: &Entry) -> Vec<Node> {
    let mut nodes = vec![ui::row([
        ui::heading(&entry.title),
        ui::badge(entry.kind.name()),
        ui::badge(status_line(entry)).tone(if needs_attention(entry) {
            Tone::Warning
        } else if entry.is_active() {
            Tone::Success
        } else {
            Tone::Muted
        }),
    ])];
    let mut facts: Vec<(String, String)> = vec![("Entry".into(), entry.id.clone())];
    facts.push((
        "Whose".into(),
        entry.project.clone().unwrap_or_else(|| "the user, in every project".into()),
    ));
    facts.push(("Source".into(), source_line(entry)));
    if let Some(import) = &entry.source.import {
        facts.push(("Imported from".into(), import.origin.clone()));
    }
    if let Some(session) = &entry.source.session {
        facts.push(("Agent's session".into(), session.clone()));
    }
    facts.push(("Saved".into(), date(entry.created_at)));
    if entry.updated_at != entry.created_at {
        facts.push(("Changed".into(), date(entry.updated_at)));
    }
    if entry.confirmations > 0 {
        facts.push(("Confirmed".into(), format!("{} times", entry.confirmations)));
    }
    if entry.uses > 0 {
        facts.push(("Read".into(), format!("{} times", entry.uses)));
    }
    if !entry.tags.is_empty() {
        facts.push(("Tags".into(), entry.tags.join(", ")));
    }
    if !entry.refs.is_empty() {
        facts.push(("Refers to".into(), entry.refs.join(", ")));
    }
    if let Some(reason) = &entry.reason {
        facts.push(("Retracted because".into(), reason.clone()));
    }
    if let Some(by) = &entry.links.superseded_by {
        facts.push(("Replaced by".into(), by.clone()));
    }
    if !entry.links.supersedes.is_empty() {
        facts.push(("Replaces".into(), entry.links.supersedes.join(", ")));
    }
    if !entry.links.contradicts.is_empty() {
        facts.push(("Contradicts".into(), entry.links.contradicts.join(", ")));
    }
    nodes.push(ui::key_values(facts));
    if let Some(thread) = &entry.source.thread {
        nodes.push(ui::link("Open the thread that saved it", thread, None, None));
    }

    match screen.mode {
        Mode::Edit => {
            nodes.push(ui::form(
                format!("{}:{}", entry.id, entry.seq),
                "Save",
                "save",
                [
                    ui::field("title", "Title", &entry.title),
                    ui::field("body", "Text", &entry.body).multiline(),
                    ui::field("why", "Why", entry.why.as_deref().unwrap_or("")).multiline(),
                    ui::row([
                        ui::choice_field(
                            "kind",
                            "Kind",
                            Kind::NAMES[..4].iter().map(|name| (*name, *name)),
                            entry.kind.name(),
                        ),
                        ui::choice_field(
                            "confidence",
                            "Confidence",
                            Confidence::NAMES.iter().map(|name| (*name, *name)),
                            entry.confidence.name(),
                        ),
                    ]),
                    ui::field("tags", "Tags, comma-separated", entry.tags.join(", ")),
                ],
            ));
            nodes.push(ui::row([ui::button("Cancel", "cancel").ghost()]));
        }
        Mode::Retract => {
            nodes.push(ui::text("Why is it wrong? The reason stays in the journal."));
            nodes.push(ui::input("It no longer holds because…", "Retract", "retract"));
            nodes.push(ui::row([ui::button("Cancel", "cancel").ghost()]));
        }
        Mode::Read => {
            if !entry.body.is_empty() {
                nodes.push(ui::markdown(&entry.body));
            }
            if let Some(why) = &entry.why {
                nodes.push(ui::markdown(format!("**Why:** {why}")));
            }
            let mut buttons = vec![ui::button("Edit", "edit")];
            if entry.is_active() || entry.status == Status::Suspect {
                buttons.push(ui::button("Confirm", "confirm").value(&entry.id));
                buttons.push(ui::button("Retract", "ask-retract").danger());
            } else {
                buttons.push(ui::button("Restore", "restore").value(&entry.id).primary());
            }
            buttons.push(ui::button("Close", "close").ghost());
            nodes.push(ui::row(buttons));
        }
    }
    let history: Vec<&Event> = memory.history(&entry.id);
    if !history.is_empty() {
        nodes.push(ui::text("History").tone(Tone::Muted));
        nodes.extend(history.iter().rev().map(|event| event_row(memory, event)));
    }
    nodes
}

fn event_row<B: Backend>(memory: &Memory<B>, event: &Event) -> Node {
    let by = match &event.thread {
        Some(thread) => format!(" by {}", short_thread(thread)),
        None => String::new(),
    };
    let reason = event.reason.as_deref().map_or(String::new(), |reason| format!(" ({reason})"));
    let what = match event.changes.as_slice() {
        [one] => shorten(&one.after.title, 90),
        many => format!("{} entries", many.len()),
    };
    let mut row = vec![
        ui::badge(format!("ev_{}", event.seq)),
        ui::text(format!("{} · {}{by}{reason}: {what}", date(event.at), action_name(event.action))),
    ];
    if memory.is_undone(event.seq) {
        row.push(ui::badge("undone").tone(Tone::Muted));
    } else if !matches!(event.action, crate::model::Action::Undone(_)) {
        row.push(ui::button("Undo", "undo").value(event.seq.to_string()).ghost());
    }
    ui::row(row)
}

fn journal_tab<B: Backend>(memory: &Memory<B>) -> Vec<Node> {
    let events = memory.events();
    if events.is_empty() {
        return vec![ui::text("Nothing has changed yet.").tone(Tone::Muted)];
    }
    let mut nodes = vec![
        ui::text(
            "Every change, newest first. An undo is a change too; it works while the entries \
         did not change since.",
        )
        .tone(Tone::Muted),
    ];
    nodes.extend(events.iter().rev().take(JOURNAL_ROWS).map(|event| event_row(memory, event)));
    if events.len() > JOURNAL_ROWS {
        nodes.push(
            ui::text(format!(
                "… {} older; `qcc memory log --limit …` lists them.",
                events.len() - JOURNAL_ROWS
            ))
            .tone(Tone::Muted),
        );
    }
    nodes
}

fn import_tab(screen: &Screen, context: &Context) -> Vec<Node> {
    let mut nodes = vec![ui::markdown(
        "Bring in what agents kept in their own memory before qcc kept it for them: Claude \
         Code's `~/.claude/projects/*/memory` and Codex's `~/.codex/memories/MEMORY.md`. You see \
         what goes where before anything is saved. Import as often as you like: what was \
         imported or retracted before is left out, unless its import was undone.",
    )];
    if context.importers.is_empty() {
        nodes.push(
            ui::text("No agent that qcc runs can read its memory for an import.").tone(Tone::Muted),
        );
    } else {
        nodes.push(ui::row(context.importers.iter().map(|(id, name)| {
            ui::button(format!("Preview import from {name}"), "import-preview").value(id)
        })));
    }
    match &screen.import {
        ImportState::Idle => {}
        ImportState::Reading { provider } => {
            nodes.push(ui::text(format!("Reading {provider}'s memory…")).tone(Tone::Muted));
        }
        ImportState::Failed { message } => nodes.push(ui::text(message).tone(Tone::Danger)),
        ImportState::Done { message } => {
            nodes.push(ui::text(message).tone(Tone::Success));
            nodes.push(ui::row([
                ui::button("Show the imported entries", "show-imported").primary()
            ]));
        }
        ImportState::Ready { plan, .. } => nodes.extend(preview(plan)),
    }
    nodes
}

fn preview(plan: &Plan) -> Vec<Node> {
    let mut nodes = vec![ui::divider(), ui::text(plan.summary(false))];
    if !plan.add.is_empty() {
        nodes.push(ui::row([
            ui::button(format!("Import {} entries", plan.add.len()), "import-apply").primary(),
            ui::button("Cancel", "import-cancel").ghost(),
        ]));
        let rows = plan.add.iter().take(ROWS).map(|planned| {
            let note = match &planned.link {
                Link::New => String::new(),
                Link::Supersedes(id) => format!("replaces {id}"),
                Link::Contradicts(id) => format!("contradicts {id}"),
            };
            vec![
                planned.candidate.kind.name().to_owned(),
                shorten(&planned.candidate.title, 120),
                planned.project.clone().unwrap_or_else(|| "user".into()),
                note,
            ]
        });
        nodes.push(ui::text("What goes where").tone(Tone::Muted));
        nodes.push(ui::table(["Kind", "Title", "Goes to", "Note"], rows));
    } else {
        nodes.push(ui::row([ui::button("Close", "import-cancel")]));
    }
    if !plan.skipped.is_empty() {
        nodes.push(ui::text(format!("Left out ({})", plan.skipped.len())).tone(Tone::Muted));
        let rows = plan.skipped.iter().take(ROWS).map(|skipped| {
            vec![
                skipped.title.as_deref().map(|t| shorten(t, 90)).unwrap_or_default(),
                skipped.reason.clone(),
                skipped.origin.clone(),
            ]
        });
        nodes.push(ui::table(["Title", "Why", "Where"], rows));
    }
    nodes
}

fn settings_tab(context: &Context) -> Vec<Node> {
    let native = if context.keep_native {
        "keep: agents keep their own memory too"
    } else {
        "off: agents use only this memory"
    };
    let consolidators = if context.consolidators.is_empty() {
        "none".to_owned()
    } else {
        context
            .consolidators
            .iter()
            .enumerate()
            .map(|(index, line)| format!("{}. {line}", index + 1))
            .collect::<Vec<_>>()
            .join("; ")
    };
    vec![
        ui::key_values([
            ("Agents' own memory", native.to_owned()),
            ("Index size", format!("{} tokens", context.budget)),
            ("Consolidators, in order", consolidators),
        ]),
        ui::text(
            "The consolidator is a light model that will tidy memory up once a day: merge \
             duplicates, replace what went stale, check what is flagged. It does not run yet; \
             the list only says which model it will take first.",
        )
        .tone(Tone::Muted),
        ui::settings("Change them in Settings"),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::Target;
    use crate::store::{MemoryBackend, Store};

    const NOW: u64 = 1_765_000_000_000;

    fn memory() -> Memory<MemoryBackend> {
        Memory::new(Store::load(MemoryBackend::default()).unwrap())
    }

    fn context() -> Context {
        Context {
            importers: vec![("claude-code".into(), "Claude Code".into())],
            keep_native: false,
            budget: 1500,
            consolidators: Vec::new(),
        }
    }

    /// Imports one fact into project `p`, the way the Import tab does.
    fn import_into_project(memory: &mut Memory<MemoryBackend>) {
        let candidate = Candidate {
            origin: "p/memory/deploy.md".into(),
            kind: Kind::Fact,
            title: "Deploys go through Ansible".into(),
            body: String::new(),
            why: None,
            tags: Vec::new(),
            created_at: None,
            session: None,
            target: Ok(Target::Project("github.com/o/p".into())),
        };
        let plan = memory.plan_import("claude-code", vec![candidate], Vec::new());
        memory.import(&Caller { now: NOW, ..Caller::default() }, &plan).unwrap();
    }

    fn shown(screen: &Screen, memory: &Memory<MemoryBackend>) -> String {
        render(screen, memory, &context()).to_json()
    }

    #[test]
    fn the_entries_of_every_project_show_by_default() {
        let mut memory = memory();
        import_into_project(&mut memory);
        let page = shown(&Screen::default(), &memory);
        assert!(page.contains("All: the user and every project (1)"), "{page}");
        assert!(page.contains("Deploys go through Ansible"), "{page}");
        assert!(page.contains("github.com/o/p"), "{page}");
        assert!(!page.contains("Nothing here yet"), "{page}");
    }

    #[test]
    fn an_empty_scope_points_to_the_others_rather_than_to_an_import() {
        let mut memory = memory();
        import_into_project(&mut memory);
        let mut screen = Screen::default();
        act(&mut screen, &mut memory, NOW, "scope", Some(USER));
        let page = shown(&screen, &memory);
        assert!(page.contains("Nothing is kept for the user yet; 1 of 1 entries"), "{page}");
        assert!(page.contains("Show all memory"), "{page}");
        assert!(!page.contains("Import tab"), "{page}");
        act(&mut screen, &mut memory, NOW, "scope", Some(ALL));
        assert!(shown(&screen, &memory).contains("Deploys go through Ansible"));
    }

    #[test]
    fn an_empty_memory_suggests_an_import() {
        let memory = memory();
        let page = shown(&Screen::default(), &memory);
        assert!(page.contains("Nothing here yet") && page.contains("Import tab"), "{page}");
    }

    #[test]
    fn a_finished_import_leads_to_its_entries() {
        let mut memory = memory();
        import_into_project(&mut memory);
        let mut screen = Screen {
            tab: Tab::Import,
            scope: USER.into(),
            query: "nothing like it".into(),
            import: ImportState::Done { message: "Imported 1 entry from claude-code.".into() },
            ..Screen::default()
        };
        let page = shown(&screen, &memory);
        assert!(page.contains("show-imported"), "{page}");
        assert_eq!(act(&mut screen, &mut memory, NOW, "show-imported", None), None);
        assert_eq!(
            (screen.tab, screen.scope.as_str(), screen.show),
            (Tab::Entries, ALL, Show::Active)
        );
        assert!(screen.query.is_empty());
        assert!(shown(&screen, &memory).contains("Deploys go through Ansible"));
    }
}
