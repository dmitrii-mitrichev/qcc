//! The "Memory" screen of the app: the entries of the user and of each project,
//! the journal with undo, imports from agents' own memory, and the settings. It
//! is drawn from the fixed set of UI nodes; what the host must do for an action
//! (read an agent's memory) is handed back to the plugin.

use std::collections::BTreeMap;

use qcc_plugin_sdk::ui::{self, Node, Tone};

use crate::import::{Candidate, Link, Plan, Skipped};
use crate::memory::{Caller, Edit, Memory, NewEntry, Relation, date, shorten};
use crate::model::{Action, Confidence, Entry, Event, Kind, Scope, Status};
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
    /// Writing a new entry, in place of an open one.
    Add,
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
        "add" => {
            screen.tab = Tab::Entries;
            screen.selected = None;
            screen.mode = Mode::Add;
            Ok(None)
        }
        "add-save" => new_from(value).and_then(|(project, new)| {
            let caller = Caller { project, ..caller.clone() };
            match memory.save(&caller, new) {
                Ok(answer) => {
                    screen.mode = Mode::Read;
                    screen.selected = answer.data["entry"]["id"].as_str().map(str::to_owned);
                    Ok(Some(answer.message))
                }
                Err(error) => Err(refused_as_alike(&error).unwrap_or(error)),
            }
        }),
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

/// A new entry from the add form's fields, as JSON, with the project it goes to.
fn new_from(value: &str) -> Result<(Option<String>, NewEntry), String> {
    let fields: BTreeMap<String, String> =
        serde_json::from_str(value).map_err(|error| format!("cannot read the form: {error}"))?;
    let get = |name: &str| fields.get(name).map(|value| value.trim()).unwrap_or("");
    if get("title").is_empty() {
        return Err("give it a title".into());
    }
    let whose = get("whose");
    let (scope, project) = match whose {
        "" | USER => (Scope::User, None),
        key => (Scope::Project, Some(key.to_owned())),
    };
    let relation = if get("alike") == "new" { Relation::New } else { Relation::Unsaid };
    let new = NewEntry {
        scope,
        kind: Kind::parse(get("kind"))?,
        title: get("title").to_owned(),
        body: get("body").to_owned(),
        why: Some(get("why").to_owned()).filter(|why| !why.is_empty()),
        tags: get("tags")
            .split(',')
            .map(str::trim)
            .filter(|tag| !tag.is_empty())
            .map(str::to_owned)
            .collect(),
        refs: Vec::new(),
        confidence: Confidence::Medium,
        relation,
    };
    Ok((project, new))
}

/// The refusal of a save that resembles kept entries, said for this screen rather
/// than for the CLI it names.
fn refused_as_alike(error: &str) -> Option<String> {
    let rest = error.strip_prefix("not saved: the memory already holds something alike:\n")?;
    let alike: Vec<&str> = rest.lines().filter_map(|line| line.strip_prefix("- ")).collect();
    Some(format!(
        "Not saved: memory already holds something alike ({}). Edit that entry instead, or \
         save this one as a new entry.",
        alike.join("; ")
    ))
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
    let mut nodes = vec![
        ui::row([
            ui::heading("Memory").description("Shared across all agents qcc runs"),
            ui::spacer(),
            ui::button("Add memory", "add").icon("plus").primary().compact(),
        ]),
        ui::tabs(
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
        ),
    ];
    // The notice opens the tab's column, so that it lines up with what it is about.
    let mut body: Vec<Node> = screen
        .notice
        .iter()
        .map(|(error, message)| {
            let tone = if *error { Tone::Danger } else { Tone::Success };
            ui::row([
                ui::text(message).tone(tone),
                ui::spacer(),
                ui::button("Dismiss", "dismiss").ghost(),
            ])
        })
        .collect();
    nodes.push(match screen.tab {
        Tab::Entries => entries_tab(screen, memory, context, body),
        tab => {
            body.extend(match tab {
                Tab::Journal => journal_tab(memory),
                Tab::Import => import_tab(screen, context),
                _ => settings_tab(context),
            });
            ui::column(body)
        }
    });
    // Wide on every tab, not only the one with a detail beside its list: the header
    // and the tabs stay where they are when the user switches.
    ui::stack(nodes).wide()
}

/// The user's entries, then each project's, as group titles: a project by the last
/// part of its key, unless another project's ends the same.
struct Places {
    names: BTreeMap<String, String>,
}

impl Places {
    fn of<'a>(keys: impl IntoIterator<Item = &'a str>) -> Self {
        let keys: Vec<&str> = keys.into_iter().collect();
        let short = |key: &str| {
            key.trim_start_matches("path:")
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .unwrap_or(key)
                .to_owned()
        };
        let names = keys
            .iter()
            .map(|key| {
                let name = short(key);
                let clash = keys.iter().filter(|other| short(other) == name).count() > 1;
                ((*key).to_owned(), if clash { (*key).to_owned() } else { name })
            })
            .collect();
        Self { names }
    }

    fn name<'a>(&'a self, key: &'a str) -> &'a str {
        if key == USER { "Global" } else { self.names.get(key).map_or(key, String::as_str) }
    }
}

/// Every project memory knows of, by key.
fn projects<B: Backend>(memory: &Memory<B>) -> Vec<String> {
    let mut keys: Vec<String> =
        memory.entries().filter_map(|entry| entry.project.clone()).collect();
    keys.sort();
    keys.dedup();
    keys
}

/// The whole memory, `user` and every project with entries, each with how many
/// active entries it holds.
fn scopes<B: Backend>(memory: &Memory<B>, current: &str) -> Vec<(String, String)> {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    counts.insert(USER.to_owned(), 0);
    if current != ALL {
        counts.entry(current.to_owned()).or_default();
    }
    for project in projects(memory) {
        counts.entry(project).or_default();
    }
    for entry in memory.entries().filter(|entry| entry.is_active()) {
        *counts.entry(whose(entry)).or_default() += 1;
    }
    let total: usize = counts.values().sum();
    let mut scopes = vec![(ALL.to_owned(), format!("All projects ({total})"))];
    let user = counts.remove(USER).unwrap_or(0);
    scopes.push((USER.to_owned(), format!("Global: the user's ({user})")));
    for (key, count) in counts {
        scopes.push((key.clone(), format!("{key} ({count})")));
    }
    scopes
}

/// The entries' list with what is open beside it; `top` comes first in the list's
/// column.
fn entries_tab<B: Backend>(
    screen: &Screen,
    memory: &Memory<B>,
    context: &Context,
    top: Vec<Node>,
) -> Node {
    let total = memory.entries().filter(|entry| entry.is_active()).count();
    let attention = memory.entries().filter(|entry| needs_attention(entry)).count();
    let mut summary =
        vec![ui::text(plural(total, "active entry", "active entries")).tone(Tone::Muted)];
    if attention > 0 {
        summary.push(ui::button(format!("{attention} need attention"), "attention").ghost());
    }
    summary.push(ui::spacer());
    if let Some(last) = memory.events().last() {
        summary.push(ui::time(last.at).label("Last updated"));
    }

    let in_view: Vec<&Entry> =
        memory.entries().filter(|entry| in_scope(entry, &screen.scope)).collect();
    let count = |show: Show| in_view.iter().filter(|entry| shown(entry, show)).count();
    let filters = ui::row([
        ui::select("Project", scopes(memory, &screen.scope), &screen.scope, "scope"),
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
    ]);
    let search = ui::input("Search memory…", "Search", "search").value(&screen.query).search();

    let mut master = top;
    master.extend([ui::row(summary), filters, search]);
    master.extend(entry_groups(screen, memory, &in_view));
    let master = ui::stack(master);
    let (label, detail) =
        match (screen.mode, screen.selected.as_deref().and_then(|id| memory.get(id))) {
            (Mode::Add, _) => ("New memory", Some(add_form(memory))),
            (_, Some(entry)) => {
                ("Memory entry", Some(entry_detail(screen, memory, context, entry)))
            }
            _ => ("Memory entry", None),
        };
    ui::split(master, detail, "close").label(label)
}

/// The entries shown, the user's group first, then each project's.
fn entry_groups<B: Backend>(screen: &Screen, memory: &Memory<B>, in_view: &[&Entry]) -> Vec<Node> {
    let mut listed: Vec<&Entry> =
        in_view.iter().copied().filter(|entry| shown(entry, screen.show)).collect();
    if !screen.query.trim().is_empty() {
        let ranked = crate::search::rank(&screen.query, &listed);
        listed = ranked.into_iter().map(|(entry, _)| entry).collect();
    } else {
        listed.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.id.cmp(&b.id)));
    }
    if listed.is_empty() {
        return nothing_listed(screen, memory, in_view.len());
    }
    let more = listed.len().saturating_sub(ROWS);
    listed.truncate(ROWS);

    let mut groups: BTreeMap<(bool, String), Vec<&Entry>> = BTreeMap::new();
    for entry in &listed {
        groups.entry((entry.project.is_some(), whose(entry))).or_default().push(entry);
    }
    let places = Places::of(groups.keys().map(|(_, key)| key.as_str()));
    let mut nodes: Vec<Node> = groups
        .iter()
        .map(|((project, key), entries)| {
            let mut list = ui::list(entries.iter().map(|entry| entry_item(entry)));
            if let Some(selected) = &screen.selected {
                list = list.selected(selected);
            }
            ui::group(places.name(key), [list])
                .icon(if *project { "folder" } else { "globe" })
                .count(entries.len().to_string())
        })
        .collect();
    if more > 0 {
        nodes.push(ui::text(format!("… {more} more; search to narrow them.")).tone(Tone::Muted));
    }
    nodes
}

fn entry_item(entry: &Entry) -> Node {
    let mut meta = vec![ui::badge(kind_label(entry.kind))];
    if needs_attention(entry) {
        meta.push(ui::badge(status_label(entry)).tone(Tone::Warning));
    } else if !entry.is_active() {
        meta.push(ui::badge(status_label(entry)));
    }
    let item = ui::item(shorten(&entry.title, 140))
        .meta(meta)
        .at(entry.updated_at)
        .on_click("open", &entry.id);
    if entry.is_active() || entry.status == Status::Suspect { item } else { item.dimmed() }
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

fn plural(count: usize, one: &str, many: &str) -> String {
    if count == 1 { format!("1 {one}") } else { format!("{count} {many}") }
}

fn capitalized(name: &str) -> String {
    let mut chars = name.chars();
    chars.next().map_or(String::new(), |first| first.to_uppercase().chain(chars).collect())
}

fn kind_label(kind: Kind) -> String {
    capitalized(kind.name())
}

fn status_label(entry: &Entry) -> String {
    if entry.is_active() && !entry.links.contradicts.is_empty() {
        return "Contradicts another".to_owned();
    }
    capitalized(entry.status.name())
}

fn status_tone(entry: &Entry) -> Tone {
    if needs_attention(entry) {
        Tone::Warning
    } else if entry.is_active() {
        Tone::Success
    } else {
        Tone::Muted
    }
}

/// The agent a provider id names, as the Import tab lists it.
fn agent_name<'a>(context: &'a Context, provider: &'a str) -> &'a str {
    context
        .importers
        .iter()
        .find(|(id, _)| id == provider)
        .map_or(provider, |(_, name)| name.as_str())
}

fn short_thread(thread: &str) -> String {
    let id = thread.trim_start_matches("thr_");
    format!("thr_{}…", &id[..id.len().min(8)])
}

fn entry_detail<B: Backend>(
    screen: &Screen,
    memory: &Memory<B>,
    context: &Context,
    entry: &Entry,
) -> Node {
    let key = whose(entry);
    let places = Places::of([key.as_str()]);
    let mut nodes = vec![
        ui::heading(&entry.title),
        ui::row([
            ui::text(places.name(&key))
                .icon(if entry.project.is_some() { "folder" } else { "globe" })
                .tone(Tone::Muted),
            ui::badge(kind_label(entry.kind)),
            ui::spacer(),
            ui::status(status_label(entry)).tone(status_tone(entry)),
        ]),
        ui::divider(),
    ];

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
            return ui::stack(nodes);
        }
        Mode::Retract => {
            nodes.push(ui::text("Why is it wrong? The reason stays in the journal."));
            nodes.push(ui::input("It no longer holds because…", "Retract", "retract"));
            nodes.push(ui::row([ui::button("Cancel", "cancel").ghost()]));
            return ui::stack(nodes);
        }
        Mode::Read | Mode::Add => {}
    }

    let mut content =
        vec![ui::markdown(if entry.body.is_empty() { &entry.title } else { &entry.body })];
    if let Some(why) = &entry.why {
        content.push(ui::markdown(format!("**Why:** {why}")));
    }
    nodes.push(ui::section("Content", [ui::card(content)]));
    nodes.push(ui::section("Source", source(context, entry)));

    let mut facts: Vec<(String, String)> =
        vec![("Last updated".into(), format!("{} UTC", date(entry.updated_at)))];
    if entry.updated_at != entry.created_at {
        facts.push(("Saved".into(), format!("{} UTC", date(entry.created_at))));
    }
    facts.push((
        "Scope".into(),
        entry.project.clone().unwrap_or_else(|| "the user, in every project".into()),
    ));
    facts.push(("Confidence".into(), entry.confidence.name().into()));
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
    facts.push(("Entry".into(), entry.id.clone()));
    nodes.push(ui::key_values(facts));

    let mut buttons = vec![ui::button("Edit", "edit").icon("pencil")];
    if entry.is_active() || entry.status == Status::Suspect {
        buttons.push(ui::button("Confirm", "confirm").value(&entry.id).icon("check"));
        buttons.push(ui::spacer());
        buttons.push(ui::button("Retract", "ask-retract").icon("trash-2").ghost());
    } else {
        buttons
            .push(ui::button("Restore", "restore").value(&entry.id).icon("rotate-ccw").primary());
    }
    nodes.push(ui::row(buttons));

    let history: Vec<&Event> = memory.history(&entry.id);
    if !history.is_empty() {
        let events = history.iter().rev().map(|event| event_node(memory, event, false));
        nodes.push(
            ui::group("History", [ui::timeline(events)])
                .icon("history")
                .count(history.len().to_string())
                .collapsed(),
        );
    }
    ui::stack(nodes)
}

/// Who wrote it: the thread that saved it, the agent's memory it came from, or
/// the user.
fn source(context: &Context, entry: &Entry) -> Vec<Node> {
    let source = &entry.source;
    let mut nodes = Vec::new();
    match (&source.import, &source.provider, &source.thread) {
        (Some(import), provider, _) => {
            let from = provider.as_deref().map_or("an agent", |id| agent_name(context, id));
            nodes.push(ui::text(format!("Imported from {from}'s own memory")).tone(Tone::Muted));
            nodes.push(ui::code(&import.origin));
        }
        (None, provider, Some(thread)) => {
            let by = provider
                .as_deref()
                .map_or("an agent".to_owned(), |id| agent_name(context, id).to_owned());
            nodes.push(ui::text(format!("Saved by {by}")).tone(Tone::Muted));
            nodes.push(ui::link(short_thread(thread), thread, None, None).chip());
        }
        (None, Some(provider), None) => {
            nodes.push(
                ui::text(format!("Saved by {}", agent_name(context, provider))).tone(Tone::Muted),
            );
        }
        // Saved outside any thread: through the CLI or this screen.
        (None, None, None) => nodes.push(ui::text("Saved by hand").tone(Tone::Muted)),
    }
    if let Some(session) = &source.session {
        nodes.push(ui::text(format!("Agent's session {session}")).tone(Tone::Muted));
    }
    nodes
}

fn add_form<B: Backend>(memory: &Memory<B>) -> Node {
    let mut whose = vec![(USER.to_owned(), "Global: every project".to_owned())];
    whose.extend(projects(memory).into_iter().map(|key| (key.clone(), key)));
    ui::stack([
        ui::text(
            "What agents should know from now on. Agents see the title in the index every \
             session starts with, and read the text when it matters.",
        )
        .tone(Tone::Muted),
        ui::form(
            "add",
            "Save",
            "add-save",
            [
                ui::field("title", "Title", "").placeholder("One line: what to remember"),
                ui::field("body", "Text", "").multiline(),
                ui::field("why", "Why", "")
                    .multiline()
                    .placeholder("How it is known, or why it matters"),
                ui::row([
                    ui::choice_field("whose", "Whose", whose, USER),
                    ui::choice_field(
                        "kind",
                        "Kind",
                        Kind::NAMES[..4].iter().map(|name| (*name, *name)),
                        Kind::Preference.name(),
                    ),
                ]),
                ui::field("tags", "Tags, comma-separated", ""),
                ui::choice_field(
                    "alike",
                    "If memory holds something alike",
                    [("check", "Do not save; show what"), ("new", "Save it as a new entry")],
                    "check",
                ),
            ],
        ),
        ui::row([ui::button("Cancel", "cancel").ghost()]),
    ])
}

/// What an event did, as the journal shows it: a label, an icon and a tone.
fn event_look(action: Action) -> (&'static str, &'static str, Option<Tone>) {
    match action {
        Action::Saved => ("Saved", "plus", Some(Tone::Success)),
        Action::Updated => ("Updated", "pencil", Some(Tone::Warning)),
        Action::Confirmed => ("Confirmed", "check", Some(Tone::Success)),
        Action::Retracted => ("Retracted", "trash-2", Some(Tone::Danger)),
        Action::Restored => ("Restored", "rotate-ccw", None),
        Action::Undone(_) => ("Undo", "undo-2", None),
        Action::Imported => ("Imported", "download", None),
    }
}

/// One event of the journal or of an entry's history; `places` badges the
/// scopes it touched.
fn event_node<B: Backend>(memory: &Memory<B>, event: &Event, places: bool) -> Node {
    let (label, icon, tone) = event_look(event.action);
    let mut content = Vec::new();
    match event.changes.as_slice() {
        [] => {}
        [one] => match (&one.before, event.action) {
            (Some(before), Action::Updated) if before.text() != one.after.text() => {
                content.push(ui::text(shorten(&one.after.title, 140)));
                content.push(ui::diff(before.text(), one.after.text()));
            }
            _ => content.push(ui::text(shorten(&one.after.title, 140))),
        },
        many => {
            content.push(
                ui::text(plural(many.len(), "memory entry", "memory entries")).tone(Tone::Muted),
            );
        }
    }
    if let Some(reason) = &event.reason {
        content.push(ui::text(format!("Because: {reason}")).tone(Tone::Muted));
    }
    let mut details = vec![ui::text(format!("ev_{} · {} UTC", event.seq, date(event.at)))];
    if let Action::Undone(seq) = event.action {
        details.push(ui::text(format!("Took back ev_{seq}")));
    }
    if let Some(thread) = &event.thread {
        details.push(ui::row([
            ui::text("By").tone(Tone::Muted),
            ui::link(short_thread(thread), thread, None, None).chip(),
        ]));
    }
    if event.changes.len() > 1 {
        details.extend(event.changes.iter().take(ROWS).map(|change| {
            ui::text(format!("{} · {}", change.after.id, shorten(&change.after.title, 100)))
        }));
    } else if let Some(change) = event.changes.first() {
        details.push(ui::text(format!("Entry {}", change.after.id)));
    }

    let undone = memory.is_undone(event.seq);
    let actions = if undone {
        vec![ui::text("Undone").tone(Tone::Muted)]
    } else if matches!(event.action, Action::Undone(_)) {
        Vec::new()
    } else {
        vec![ui::button("Undo", "undo").value(event.seq.to_string()).icon("undo-2").ghost()]
    };

    let mut node =
        ui::event(label, content).icon(icon).at(event.at).details(details).actions(actions);
    if let Some(tone) = tone {
        node = node.tone(tone);
    }
    if places {
        let mut keys: Vec<String> =
            event.changes.iter().map(|change| whose(&change.after)).collect();
        keys.sort();
        keys.dedup();
        let names = Places::of(keys.iter().map(String::as_str));
        node = node.meta(keys.iter().take(3).map(|key| ui::badge(names.name(key))));
    }
    if undone { node.dimmed() } else { node }
}

fn journal_tab<B: Backend>(memory: &Memory<B>) -> Vec<Node> {
    let events = memory.events();
    if events.is_empty() {
        return vec![ui::text("Nothing has changed yet.").tone(Tone::Muted)];
    }
    let mut nodes = vec![
        ui::text(
            "Every change to memory, newest first. An undo is a change too; it works while the \
             entries did not change since.",
        )
        .tone(Tone::Muted),
        ui::section(
            "Changes",
            [ui::timeline(
                events.iter().rev().take(JOURNAL_ROWS).map(|event| event_node(memory, event, true)),
            )],
        ),
    ];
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
    let mut nodes = vec![
        ui::text(
            "Bring what agents kept in their own memory into qcc's shared memory. You see what \
             goes where before anything is saved; what was imported or retracted before is left \
             out, unless its import was undone.",
        )
        .tone(Tone::Muted),
    ];
    let sources = if context.importers.is_empty() {
        ui::text("No agent that qcc runs can read its memory for an import.").tone(Tone::Muted)
    } else {
        ui::list(context.importers.iter().map(|(id, name)| {
            ui::item(name).agent(id).description(import_source(id)).on_click("import-preview", id)
        }))
    };
    nodes.push(ui::section("Sources", [sources]));
    match &screen.import {
        ImportState::Idle => {}
        ImportState::Reading { provider } => {
            let name = agent_name(context, provider);
            nodes.push(ui::text(format!("Reading {name}'s memory…")).tone(Tone::Muted));
        }
        ImportState::Failed { message } => nodes.push(ui::text(message).tone(Tone::Danger)),
        ImportState::Done { message } => {
            nodes.push(ui::text(message).tone(Tone::Success));
            nodes.push(ui::row([
                ui::button("Show the imported entries", "show-imported").primary()
            ]));
        }
        ImportState::Ready { plan, .. } => nodes.extend(preview(plan, context)),
    }
    nodes
}

/// Where an agent keeps the memory an import reads.
fn import_source(provider: &str) -> String {
    match provider {
        "claude-code" => "Import its memory: ~/.claude/projects/*/memory".to_owned(),
        "codex" => "Import its memory: ~/.codex/memories/MEMORY.md".to_owned(),
        _ => "Import existing agent memory".to_owned(),
    }
}

fn preview(plan: &Plan, context: &Context) -> Vec<Node> {
    let new = plan.add.iter().filter(|planned| planned.link == Link::New).count();
    let linked = plan.add.len() - new;
    let line = |label: &str, count: usize, tone: Option<Tone>| {
        let mut number = ui::text(count.to_string());
        if let Some(tone) = tone.filter(|_| count > 0) {
            number = number.tone(tone);
        }
        ui::row([ui::text(label), ui::spacer(), number])
    };
    let name = agent_name(context, &plan.provider);
    let mut nodes = vec![ui::section(
        format!("Import preview: {name}"),
        [
            ui::card([
                line("New entries", new, Some(Tone::Success)),
                line("Replace or contradict kept entries", linked, Some(Tone::Warning)),
                line("Left out: imported before, duplicates, gone", plan.skipped.len(), None),
                ui::divider(),
                line("To import", plan.add.len(), None),
            ]),
            ui::text(plan.summary(false)).tone(Tone::Muted),
        ],
    )];
    if plan.add.is_empty() {
        nodes.push(ui::row([ui::button("Close", "import-cancel")]));
    } else {
        nodes.push(ui::row([
            ui::button(
                format!("Import {}", plural(plan.add.len(), "entry", "entries")),
                "import-apply",
            )
            .icon("download")
            .primary(),
            ui::button("Cancel", "import-cancel").ghost(),
        ]));
        let places =
            Places::of(plan.add.iter().map(|planned| planned.project.as_deref().unwrap_or(USER)));
        let items = plan.add.iter().take(ROWS).map(|planned| {
            let place = planned.project.as_deref().unwrap_or(USER);
            let mut meta =
                vec![ui::badge(kind_label(planned.candidate.kind)), ui::badge(places.name(place))];
            match &planned.link {
                Link::New => {}
                Link::Supersedes(id) => {
                    meta.push(ui::badge(format!("replaces {id}")).tone(Tone::Warning))
                }
                Link::Contradicts(id) => {
                    meta.push(ui::badge(format!("contradicts {id}")).tone(Tone::Warning));
                }
            }
            ui::item(shorten(&planned.candidate.title, 120)).meta(meta)
        });
        nodes.push(
            ui::group("What goes where", [ui::list(items)]).count(plan.add.len().to_string()),
        );
    }
    if !plan.skipped.is_empty() {
        let items = plan.skipped.iter().take(ROWS).map(|skipped| {
            ui::item(
                skipped
                    .title
                    .as_deref()
                    .map(|t| shorten(t, 90))
                    .unwrap_or_else(|| skipped.origin.clone()),
            )
            .description(format!("{} · {}", skipped.reason, skipped.origin))
            .dimmed()
        });
        nodes.push(
            ui::group("Left out", [ui::list(items)])
                .count(plan.skipped.len().to_string())
                .collapsed(),
        );
    }
    nodes
}

fn settings_tab(context: &Context) -> Vec<Node> {
    let (native, native_value) = if context.keep_native {
        ("Agents keep their own memory too, beside this one.", "Keep")
    } else {
        ("Agents use only this memory; their own is switched off.", "Off")
    };
    let consolidators = if context.consolidators.is_empty() {
        "None chosen".to_owned()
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
        ui::text(
            "What memory is set to for every agent. They are changed in the plugin's settings.",
        )
        .tone(Tone::Muted),
        ui::section(
            "Control",
            [ui::list([
                ui::item("Agents' own memory").description(native).trailing(native_value),
                ui::item("Index size")
                    .description("How much of memory every session starts with.")
                    .trailing(format!("{} tokens", context.budget)),
                ui::item("Consolidators, in order")
                    .description(format!(
                        "{consolidators}. A light model that will tidy memory up once a day: \
                         merge duplicates, replace what went stale, check what is flagged. It \
                         does not run yet."
                    ))
                    .trailing(context.consolidators.len().to_string()),
            ])],
        ),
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
        assert!(page.contains("All projects (1)"), "{page}");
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

    /// Every node of `kind` in a tree, wherever it hangs.
    fn find(tree: &serde_json::Value, kind: &str) -> Vec<serde_json::Value> {
        let mut found = Vec::new();
        match tree {
            serde_json::Value::Object(map) => {
                if map.get("type").and_then(|t| t.as_str()) == Some(kind) {
                    found.push(tree.clone());
                }
                for value in map.values() {
                    found.extend(find(value, kind));
                }
            }
            serde_json::Value::Array(items) => {
                for item in items {
                    found.extend(find(item, kind));
                }
            }
            _ => {}
        }
        found
    }

    fn tree(screen: &Screen, memory: &Memory<MemoryBackend>) -> serde_json::Value {
        render(screen, memory, &context()).to_value()
    }

    fn save_user_preference(memory: &mut Memory<MemoryBackend>, title: &str) -> String {
        let new = NewEntry {
            scope: Scope::User,
            kind: Kind::Preference,
            title: title.into(),
            body: String::new(),
            why: None,
            tags: Vec::new(),
            refs: Vec::new(),
            confidence: Confidence::Medium,
            relation: Relation::New,
        };
        let caller = Caller {
            now: NOW,
            thread: Some("thr_01a24b7a37657292b2f2d8fc7e7ae1fe".into()),
            provider: Some("claude-code".into()),
            ..Caller::default()
        };
        let answer = memory.save(&caller, new).unwrap();
        answer.data["entry"]["id"].as_str().unwrap().to_owned()
    }

    #[test]
    fn entries_are_grouped_by_whose_the_user_first() {
        let mut memory = memory();
        import_into_project(&mut memory);
        save_user_preference(&mut memory, "Delegate routine work to cheaper models");
        let groups = find(&tree(&Screen::default(), &memory), "group");
        let titles: Vec<&str> = groups.iter().map(|g| g["title"].as_str().unwrap()).collect();
        assert_eq!(titles, ["Global", "p"]);
        assert_eq!(
            (groups[0]["icon"].as_str(), groups[0]["count"].as_str()),
            (Some("globe"), Some("1"))
        );
        assert_eq!(groups[1]["icon"], "folder");
        let items = find(&groups[0], "item");
        assert_eq!(items[0]["title"], "Delegate routine work to cheaper models");
        assert_eq!(items[0]["meta"][0]["text"], "Preference");
        assert_eq!(
            (items[0]["action"].as_str(), items[0]["at"].as_u64()),
            (Some("open"), Some(NOW))
        );
    }

    #[test]
    fn an_open_entry_is_the_detail_of_the_split_with_the_thread_that_saved_it() {
        let mut memory = memory();
        let id = save_user_preference(&mut memory, "Small tasks: do them yourself");
        let mut screen = Screen::default();
        act(&mut screen, &mut memory, NOW, "open", Some(&id));
        let page = tree(&screen, &memory);
        let split = &find(&page, "split")[0];
        assert_eq!(
            (split["close"].as_str(), split["label"].as_str()),
            (Some("close"), Some("Memory entry"))
        );
        assert_eq!(find(split, "list")[0]["selected"], id.as_str());
        let detail = &split["detail"];
        assert_eq!(find(detail, "heading")[0]["text"], "Small tasks: do them yourself");
        assert_eq!(find(detail, "status")[0]["text"], "Active");
        let chip = &find(detail, "link")[0];
        assert_eq!(
            (chip["thread"].as_str(), chip["chip"].as_bool()),
            (Some("thr_01a24b7a37657292b2f2d8fc7e7ae1fe"), Some(true))
        );
        assert!(detail.to_string().contains("Saved by Claude Code"), "{detail}");

        act(&mut screen, &mut memory, NOW, "close", None);
        assert!(find(&tree(&screen, &memory), "split")[0].get("detail").is_none());
    }

    #[test]
    fn the_journal_is_a_timeline_where_an_update_shows_its_diff_and_an_undone_event_recedes() {
        let mut memory = memory();
        let id = save_user_preference(&mut memory, "Delegate routine work to other agents");
        let mut screen = Screen { selected: Some(id.clone()), ..Screen::default() };
        let form = r#"{"title":"Delegate routine work to cheaper models"}"#;
        act(&mut screen, &mut memory, NOW + 1, "save", Some(form));
        act(&mut screen, &mut memory, NOW + 2, "undo", Some("2"));
        assert_eq!(
            screen.notice.as_ref().map(|(error, _)| *error),
            Some(false),
            "{:?}",
            screen.notice
        );
        act(&mut screen, &mut memory, NOW, "tab", Some("journal"));
        let events = find(&tree(&screen, &memory), "event");
        let labels: Vec<&str> = events.iter().map(|e| e["label"].as_str().unwrap()).collect();
        assert_eq!(labels, ["Undo", "Updated", "Saved"]);
        assert_eq!(events[1]["dimmed"], true);
        assert_eq!(events[1]["actions"][0]["text"], "Undone");
        let diff = &find(&events[1], "diff")[0];
        assert!(
            diff["before"].as_str().unwrap().starts_with("Delegate routine work to other agents")
        );
        assert!(
            diff["after"].as_str().unwrap().starts_with("Delegate routine work to cheaper models")
        );
        assert_eq!(events[1]["meta"][0]["text"], "Global");
        let undo = &find(&events[2], "button")[0];
        assert_eq!((undo["action"].as_str(), undo["value"].as_str()), (Some("undo"), Some("1")));
        assert!(events[0].get("actions").is_some_and(|a| a.as_array().unwrap().is_empty()));
        assert!(
            find(&events[2], "text")
                .iter()
                .any(|t| t["text"].as_str().unwrap().starts_with("ev_1 "))
        );
    }

    #[test]
    fn add_memory_saves_an_entry_and_opens_it() {
        let mut memory = memory();
        import_into_project(&mut memory);
        let mut screen = Screen::default();
        act(&mut screen, &mut memory, NOW, "add", None);
        let split = find(&tree(&screen, &memory), "split").remove(0);
        assert_eq!(split["label"], "New memory");
        let whose =
            &find(&split["detail"], "field").into_iter().find(|f| f["name"] == "whose").unwrap();
        assert!(whose.to_string().contains("github.com/o/p"), "{whose}");

        act(&mut screen, &mut memory, NOW, "add-save", Some(r#"{"title":" "}"#));
        assert_eq!(screen.notice, Some((true, "give it a title".to_owned())));
        let form = r#"{"title":"Run phases back to back","body":"","why":"","whose":"github.com/o/p","kind":"preference","tags":"flow","alike":"check"}"#;
        act(&mut screen, &mut memory, NOW, "add-save", Some(form));
        let id = screen.selected.clone().expect("the new entry is open");
        let entry = memory.get(&id).unwrap();
        assert_eq!(
            (entry.project.as_deref(), entry.kind, entry.tags.as_slice()),
            (Some("github.com/o/p"), Kind::Preference, ["flow".to_owned()].as_slice())
        );
        assert_eq!(screen.mode, Mode::Read);

        act(&mut screen, &mut memory, NOW, "add", None);
        act(&mut screen, &mut memory, NOW, "add-save", Some(form));
        let (error, message) = screen.notice.clone().unwrap();
        assert!(
            error && message.starts_with("Not saved: memory already holds something alike"),
            "{message}"
        );
        assert_eq!(screen.mode, Mode::Add);
    }

    #[test]
    fn the_import_tab_offers_agents_and_counts_what_a_plan_does() {
        let memory = memory();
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
        let skipped = vec![Skipped { origin: "x.md".into(), title: None, reason: "empty".into() }];
        let plan = memory.plan_import("claude-code", vec![candidate], skipped.clone());
        let screen = Screen {
            tab: Tab::Import,
            import: ImportState::Ready { candidates: Vec::new(), skipped, plan },
            ..Screen::default()
        };
        let page = tree(&screen, &memory);
        let agent = &find(&page, "item")[0];
        assert_eq!(
            (agent["agent"].as_str(), agent["action"].as_str(), agent["value"].as_str()),
            (Some("claude-code"), Some("import-preview"), Some("claude-code"))
        );
        let card = &find(&page, "card")[0];
        let numbers: Vec<String> = find(card, "row")
            .iter()
            .map(|row| row["children"][2]["text"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(numbers, ["1", "0", "1", "1"]);
        assert!(
            find(&page, "button")
                .iter()
                .any(|b| b["action"] == "import-apply" && b["label"] == "Import 1 entry")
        );
        let left_out = find(&page, "group").into_iter().find(|g| g["title"] == "Left out").unwrap();
        assert_eq!(left_out["collapsed"], true);
    }

    #[test]
    fn settings_show_the_values_the_plugin_has() {
        let screen = Screen { tab: Tab::Settings, ..Screen::default() };
        let page = tree(&screen, &memory());
        let items = find(&page, "item");
        let trailing: Vec<&str> = items.iter().map(|i| i["trailing"].as_str().unwrap()).collect();
        assert_eq!(trailing, ["Off", "1500 tokens", "0"]);
        assert_eq!(find(&page, "settings").len(), 1);
    }

    #[test]
    fn every_tab_is_as_wide_with_the_same_header_and_its_content_in_one_column() {
        let mut memory = memory();
        import_into_project(&mut memory);
        let mut headers = Vec::new();
        for tab in ["entries", "journal", "import", "settings"] {
            let mut screen = Screen::default();
            act(&mut screen, &mut memory, NOW, "tab", Some(tab));
            let page = tree(&screen, &memory);
            assert_eq!(page["wide"], true, "{tab}");
            let children = page["children"].as_array().unwrap();
            assert_eq!(children.len(), 3, "{tab}: header, tabs, content");
            let content = children[2]["type"].as_str().unwrap();
            assert_eq!(content, if tab == "entries" { "split" } else { "column" }, "{tab}");
            headers.push(children[0].clone());
        }
        assert!(headers.windows(2).all(|pair| pair[0] == pair[1]));
        assert_eq!(headers[0]["children"][2]["compact"], true);
    }
}
