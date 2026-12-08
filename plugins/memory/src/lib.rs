//! Memory shared by every agent qcc runs: entries agents save with `qcc memory`,
//! an index of them at the start of each session, and the agents' own memory
//! turned off while this plugin keeps it in its place.
//!
//! Everything lives in the plugin's `kv`, written only by this plugin, so the
//! journal in it is the one truth; see `store.rs` for the layout.

mod memory;
mod model;
mod search;
mod secrets;
mod store;

use std::time::{SystemTime, UNIX_EPOCH};

use qcc_plugin_sdk::prelude::*;

use crate::memory::{Answer, Caller, DEFAULT_BUDGET, Edit, Filter, Memory, NewEntry, Relation};
use crate::model::{Confidence, Kind, Scope, Status};
use crate::store::{Backend, Store};

const SKILL_NAME: &str = "qcc-memory";
const SKILL_BODY: &str = include_str!("../SKILL.md");

const NATIVE_MEMORY: &str = "native-memory";
const BUDGET: &str = "budget";
/// What a search shows at most, in tokens: enough to choose, not to flood.
const SEARCH_BUDGET: usize = 1500;
const LOG_LIMIT: usize = 30;

/// The plugin's `kv`.
struct Kv;

impl Backend for Kv {
    fn get(&mut self, key: &str) -> Result<Option<Vec<u8>>, String> {
        kv::get(key)
    }

    fn put(&mut self, key: &str, value: &[u8]) -> Result<(), String> {
        kv::put(key, value)
    }

    fn keys(&mut self, prefix: &str) -> Result<Vec<String>, String> {
        kv::keys(prefix)
    }
}

#[derive(Debug, Clone, PartialEq)]
struct Settings {
    /// The agents keep their own memory too.
    keep_native: bool,
    budget: usize,
}

impl Default for Settings {
    fn default() -> Self {
        Self { keep_native: false, budget: DEFAULT_BUDGET }
    }
}

impl Settings {
    fn parse(values: &[(String, String)]) -> Self {
        let mut settings = Self::default();
        for (id, value) in values {
            match id.as_str() {
                NATIVE_MEMORY => settings.keep_native = value.trim() == "keep",
                BUDGET => {
                    if let Ok(budget) = value.trim().parse::<usize>() {
                        settings.budget = budget.clamp(200, 20_000);
                    }
                }
                _ => {}
            }
        }
        settings
    }
}

#[derive(Default)]
struct MemoryPlugin {
    settings: Settings,
    /// Loaded on first use: the plugin starts with the daemon, and most sessions
    /// start long after.
    memory: Option<Memory<Kv>>,
}

impl MemoryPlugin {
    fn memory(&mut self) -> Result<&mut Memory<Kv>, String> {
        if self.memory.is_none() {
            self.memory = Some(Memory::new(Store::load(Kv)?));
        }
        Ok(self.memory.as_mut().expect("loaded above"))
    }

    fn run_command(&mut self, call: &CommandCall) -> Result<Answer, String> {
        let caller = caller(call)?;
        let filter = filter(call)?;
        let budget = self.settings.budget;
        let memory = self.memory()?;
        match call.command.as_str() {
            "save" => memory.save(&caller, new_entry(call)?),
            "search" => {
                let query = arg(call, "query").ok_or("say what to look for")?;
                memory.search(&caller, query, &filter, SEARCH_BUDGET)
            }
            "show" => memory.show(&caller, required(call, "id")?, flag(call, "history")?),
            "list" => Ok(memory.list(&caller, &filter)),
            "confirm" => memory.confirm(&caller, required(call, "id")?),
            "update" => memory.update(&caller, required(call, "id")?, edit(call)?),
            "retract" => {
                let reason = arg(call, "reason")
                    .ok_or("say why it is wrong with --reason: whoever reads the log asks")?;
                memory.retract(&caller, required(call, "id")?, reason)
            }
            "restore" => memory.restore(&caller, required(call, "id")?),
            "undo" => memory.undo(&caller, event_number(required(call, "event")?)?),
            "index" => {
                let text = memory.index(caller.project.as_deref(), budget);
                Ok(Answer { message: text.clone(), data: serde_json::json!({ "text": text }) })
            }
            "log" => {
                let since = arg(call, "since")
                    .map(since)
                    .transpose()?
                    .map(|days| caller.now.saturating_sub(days * model::DAY_MS));
                let limit = match arg(call, "limit") {
                    Some(limit) => limit.parse().map_err(|_| "--limit takes a number")?,
                    None => LOG_LIMIT,
                };
                Ok(memory.log(since, limit, arg(call, "id")))
            }
            "export" => Ok(memory.export(&caller, &filter)),
            other => Err(format!("unknown command {other:?}")),
        }
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

fn arg<'a>(call: &'a CommandCall, name: &str) -> Option<&'a str> {
    call.args
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.trim())
        .filter(|value| !value.is_empty())
}

fn required<'a>(call: &'a CommandCall, name: &str) -> Result<&'a str, String> {
    arg(call, name).ok_or_else(|| format!("name the {name}"))
}

fn flag(call: &CommandCall, name: &str) -> Result<bool, String> {
    match arg(call, name) {
        None => Ok(false),
        Some("true" | "yes" | "1") => Ok(true),
        Some("false" | "no" | "0") => Ok(false),
        Some(other) => Err(format!("--{name} takes true or false, not {other:?}")),
    }
}

fn list(call: &CommandCall, name: &str) -> Option<Vec<String>> {
    call.args.iter().find(|(key, _)| key == name).map(|(_, value)| {
        value.split(',').map(str::trim).filter(|item| !item.is_empty()).map(str::to_owned).collect()
    })
}

fn parsed<T>(
    call: &CommandCall,
    name: &str,
    parse: fn(&str) -> Result<T, String>,
) -> Result<Option<T>, String> {
    arg(call, name)
        .map(|value| parse(value).map_err(|error| format!("--{name}: {error}")))
        .transpose()
}

fn since(days: &str) -> Result<u64, String> {
    days.trim_end_matches('d')
        .parse()
        .map_err(|_| format!("--since takes days, like 7d, not {days:?}"))
}

fn event_number(text: &str) -> Result<u64, String> {
    text.trim_start_matches("ev_")
        .parse()
        .map_err(|_| format!("{text:?} is not an event: `qcc memory log` shows them as ev_<n>"))
}

/// Who runs the command and which project they look at: the one `--project`
/// names, else the calling agent's thread's, else the directory's they run in.
fn caller(call: &CommandCall) -> Result<Caller, String> {
    let project = match arg(call, "project") {
        Some(named) => Some(named_project(named, call.cwd.as_deref())?),
        None => {
            let key = match (&call.caller, &call.cwd) {
                (Some(thread), _) => project_keys::of_thread(thread),
                (None, Some(cwd)) => project_keys::of_dir(cwd),
                (None, None) => Err("no directory".into()),
            };
            key.inspect_err(|error| log::debug(format!("no project for a command: {error}")))
                .ok()
                .map(|key| key.key)
        }
    };
    Ok(Caller { thread: call.caller.clone(), cwd: call.cwd.clone(), project, now: now() })
}

/// A project named by a directory, relative to `cwd`, or by its key as the index
/// shows it (`github.com/owner/repo`, `path:/…`).
fn named_project(named: &str, cwd: Option<&str>) -> Result<String, String> {
    if let Some(path) = named.strip_prefix("path:") {
        return Ok(format!("path:{path}"));
    }
    let dir = match cwd {
        Some(cwd) if !named.starts_with('/') => format!("{}/{named}", cwd.trim_end_matches('/')),
        _ => named.to_owned(),
    };
    match project_keys::of_dir(&dir) {
        Ok(key) => Ok(key.key),
        Err(_) if !named.starts_with(['/', '.', '~']) && named.contains('/') => {
            Ok(named.to_lowercase())
        }
        Err(error) => Err(format!("--project {named}: {error}")),
    }
}

fn filter(call: &CommandCall) -> Result<Filter, String> {
    Ok(Filter {
        scope: parsed(call, "scope", Scope::parse)?,
        kind: parsed(call, "kind", Kind::parse)?,
        status: parsed(call, "status", Status::parse)?,
        all: flag(call, "all")?,
    })
}

fn new_entry(call: &CommandCall) -> Result<NewEntry, String> {
    let supersedes = arg(call, "supersedes");
    let contradicts = arg(call, "contradicts");
    let new = flag(call, "new")?;
    let relation = match (supersedes, contradicts, new) {
        (None, None, false) => Relation::Unsaid,
        (None, None, true) => Relation::New,
        (Some(id), None, false) => Relation::Supersedes(id.to_owned()),
        (None, Some(id), false) => Relation::Contradicts(id.to_owned()),
        _ => return Err("say one of --supersedes, --contradicts and --new, not several".into()),
    };
    Ok(NewEntry {
        scope: parsed(call, "scope", Scope::parse)?.unwrap_or(Scope::Project),
        kind: parsed(call, "kind", Kind::parse)?.ok_or_else(|| {
            format!("say what it is with --kind: {}", Kind::NAMES[..4].join(", "))
        })?,
        title: required(call, "title")?.to_owned(),
        body: arg(call, "body").unwrap_or_default().to_owned(),
        why: arg(call, "why").map(str::to_owned),
        tags: list(call, "tags").unwrap_or_default(),
        refs: list(call, "refs").unwrap_or_default(),
        confidence: parsed(call, "confidence", Confidence::parse)?.unwrap_or(Confidence::Medium),
        relation,
    })
}

fn edit(call: &CommandCall) -> Result<Edit, String> {
    Ok(Edit {
        kind: parsed(call, "kind", Kind::parse)?,
        title: arg(call, "title").map(str::to_owned),
        body: call.args.iter().find(|(key, _)| key == "body").map(|(_, body)| body.clone()),
        why: call.args.iter().find(|(key, _)| key == "why").map(|(_, why)| why.clone()),
        tags: list(call, "tags"),
        refs: list(call, "refs"),
        confidence: parsed(call, "confidence", Confidence::parse)?,
    })
}

fn param(name: &str, label: &str, placeholder: &str) -> CommandParam {
    CommandParam {
        name: name.into(),
        label: label.into(),
        required: false,
        placeholder: Some(placeholder.into()),
        positional: false,
    }
}

fn positional(name: &str, label: &str, placeholder: &str) -> CommandParam {
    CommandParam { required: true, positional: true, ..param(name, label, placeholder) }
}

fn command(id: &str, title: &str, description: &str, params: Vec<CommandParam>) -> CommandInfo {
    CommandInfo {
        id: id.into(),
        title: title.into(),
        description: description.into(),
        thread: false,
        params,
    }
}

fn project_param() -> CommandParam {
    param("project", "Project", "a directory or a key; default: where it runs")
}

fn filter_params() -> Vec<CommandParam> {
    vec![
        param("kind", "Kind", "preference, fact, lesson, reference"),
        param("scope", "Scope", "user or project"),
        param("status", "Status", "active, superseded, retracted, …"),
        param("all", "Inactive too", "true to include retracted and superseded"),
        project_param(),
    ]
}

fn entry_params() -> Vec<CommandParam> {
    vec![
        param("kind", "Kind", "preference, fact, lesson, reference"),
        param("title", "Title", "one line the index shows"),
        param("body", "Body", "the details, in a few sentences"),
        param("why", "Why", "why it is so, or how it is known"),
        param("tags", "Tags", "comma-separated"),
        param("refs", "Refers to", "files and symbols, comma-separated"),
        param("confidence", "Confidence", "low, medium (default), high"),
    ]
}

impl Commands for MemoryPlugin {
    fn commands(&self) -> Vec<CommandInfo> {
        let id = || positional("id", "Entry", "mem_…");
        let mut save = entry_params();
        save[0].required = true;
        save[1].required = true;
        save.extend([
            param("scope", "Scope", "project (default) or user, for every project"),
            param("supersedes", "Replaces", "the id of an entry this one makes untrue"),
            param("contradicts", "Contradicts", "the id of an entry this one disagrees with"),
            param("new", "Something else", "true to save despite similar entries"),
            project_param(),
        ]);
        let mut search = vec![positional("query", "Query", "words to look for")];
        search.extend(filter_params());
        let mut update = vec![id()];
        update.extend(entry_params());
        update.push(project_param());
        vec![
            command(
                "save",
                "Save to memory",
                "Keep something learned for later sessions of any agent. Refused if it holds \
                 a credential, or if a similar entry exists and the call does not say how it \
                 relates.",
                save,
            ),
            command(
                "search",
                "Search memory",
                "Find entries by words, the project's and the user's.",
                search,
            ),
            command(
                "show",
                "Show an entry",
                "The whole entry, and its history on request.",
                vec![id(), param("history", "History", "true to list its events"), project_param()],
            ),
            command("list", "List memory", "Every entry this project sees.", filter_params()),
            command(
                "confirm",
                "Confirm an entry",
                "It held when checked: confirmed entries rank higher.",
                vec![id(), project_param()],
            ),
            command("update", "Update an entry", "Change what an entry says.", update),
            command(
                "retract",
                "Retract an entry",
                "It turned out wrong: it leaves the index and search, with the reason kept.",
                vec![id(), param("reason", "Reason", "why it is wrong"), project_param()],
            ),
            command(
                "restore",
                "Restore an entry",
                "Bring back a retracted or replaced entry.",
                vec![id(), project_param()],
            ),
            command(
                "index",
                "Show the index",
                "What a session in this project starts with.",
                vec![project_param()],
            ),
            command(
                "log",
                "Memory log",
                "What changed in memory, newest first.",
                vec![
                    param("since", "Since", "days, like 7d"),
                    param("limit", "Limit", "how many events; default 30"),
                    param("id", "Entry", "only this entry's events"),
                ],
            ),
            command(
                "undo",
                "Undo a change",
                "Take back one event of the log, if its entries did not change since.",
                vec![positional("event", "Event", "ev_<n> from `qcc memory log`")],
            ),
            command(
                "export",
                "Export memory",
                "Every entry this project sees, as markdown.",
                filter_params(),
            ),
        ]
    }

    fn run(&mut self, call: CommandCall) -> Result<Reply<CommandResult>, String> {
        let answer = self.run_command(&call)?;
        Ok(Reply::Now(CommandResult {
            message: answer.message,
            thread: None,
            data: Some(answer.data.to_string()),
        }))
    }
}

impl Plugin for MemoryPlugin {
    fn commands(&mut self) -> Option<&mut dyn Commands> {
        Some(self)
    }

    fn skills(&self) -> Vec<SkillInfo> {
        vec![SkillInfo {
            name: SKILL_NAME.into(),
            description: "How to use the memory qcc keeps for every agent: when to save what \
                          you learned with `qcc memory save`, what never to save, what to do \
                          when a similar entry exists, and how to confirm or retract entries. \
                          Read it before saving to memory or when an entry turns out wrong."
                .into(),
            body: SKILL_BODY.into(),
            on_request: false,
        }]
    }

    fn settings(&self) -> Vec<SettingField> {
        vec![
            SettingField {
                id: NATIVE_MEMORY.into(),
                label: "Agents' own memory".into(),
                description: Some(
                    "Off: agents that can turn their own memory off (Claude Code, Codex) use \
                     only this one, so what they learn is shared. Keep: they keep theirs too."
                        .into(),
                ),
                kind: SettingKind::Choice(vec!["off".into(), "keep".into()]),
                default: Some("off".into()),
            },
            SettingField {
                id: BUDGET.into(),
                label: "Index size, in tokens".into(),
                description: Some(
                    "How much of memory a session starts with; the rest is found with \
                     `qcc memory search`."
                        .into(),
                ),
                kind: SettingKind::Text,
                default: Some(DEFAULT_BUDGET.to_string()),
            },
        ]
    }

    fn on_settings(&mut self, values: Vec<(String, String)>) {
        self.settings = Settings::parse(&values);
    }

    fn on_session_opening(&mut self, opening: SessionOpening) -> Result<SessionContext, String> {
        let budget = self.settings.budget;
        let replaces_memory = !self.settings.keep_native;
        let project = opening.project.map(|project| project.key);
        let text = self.memory()?.index(project.as_deref(), budget);
        Ok(SessionContext { text: Some(text), replaces_memory })
    }
}

qcc_plugin_sdk::export_plugin!(MemoryPlugin);

#[cfg(test)]
mod tests {
    use super::*;

    fn call(args: &[(&str, &str)]) -> CommandCall {
        CommandCall {
            command: "save".into(),
            thread: None,
            args: args.iter().map(|(k, v)| ((*k).into(), (*v).into())).collect(),
            caller: None,
            cwd: None,
        }
    }

    #[test]
    fn settings_default_to_replacing_native_memory() {
        assert_eq!(Settings::parse(&[]), Settings::default());
        let keep =
            Settings::parse(&[(NATIVE_MEMORY.into(), "keep".into()), (BUDGET.into(), "50".into())]);
        assert!(keep.keep_native);
        assert_eq!(keep.budget, 200);
    }

    #[test]
    fn a_save_says_how_it_relates_once() {
        let base = [("kind", "fact"), ("title", "x")];
        assert_eq!(new_entry(&call(&base)).unwrap().relation, Relation::Unsaid);
        let replaced = new_entry(&call(&[base[0], base[1], ("supersedes", "mem_1")])).unwrap();
        assert_eq!(replaced.relation, Relation::Supersedes("mem_1".into()));
        assert!(
            new_entry(&call(&[base[0], base[1], ("supersedes", "a"), ("new", "true")])).is_err()
        );
        let tags = new_entry(&call(&[base[0], base[1], ("tags", "a, b,,c")])).unwrap().tags;
        assert_eq!(tags, ["a", "b", "c"]);
        assert!(new_entry(&call(&[("title", "x")])).unwrap_err().contains("--kind"));
    }

    #[test]
    fn events_are_named_either_way() {
        assert_eq!(event_number("ev_12").unwrap(), 12);
        assert_eq!(event_number("12").unwrap(), 12);
        assert!(event_number("mem_1").is_err());
        assert_eq!(since("7d").unwrap(), 7);
    }
}
