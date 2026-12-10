//! What `qcc memory` does, apart from how the plugin is called: testable without
//! the host.

use serde_json::{Value, json};

use crate::import::{self, Candidate, Link, Plan, Skipped};
use crate::model::{
    Action, Confidence, DAY_MS, Entry, Event, Imported, Kind, Links, Scope, Source, Status,
    review_after,
};
use crate::search;
use crate::secrets;
use crate::store::{Backend, Store};

pub const TITLE_MAX: usize = 200;
pub const TEXT_MAX: usize = 4096;
/// The index a session gets, in tokens, unless the user set another.
pub const DEFAULT_BUDGET: usize = 2000;
/// How much of the index preferences may take: they work only when seen.
const PREFERENCE_SHARE: f64 = 0.3;
/// Above these, a new entry says what one already does.
const SAME_TITLE: f64 = 0.6;
const SAME_TEXT: f64 = 0.55;
const SIMILAR_SHOWN: usize = 3;

/// Who asks, from where, and when.
#[derive(Debug, Clone, Default)]
pub struct Caller {
    pub thread: Option<String>,
    pub cwd: Option<String>,
    /// The key of the project the caller works in, or names.
    pub project: Option<String>,
    /// The provider of the caller's thread, when known.
    pub provider: Option<String>,
    pub now: u64,
}

/// What a command answers: a sentence or more for people and agents, and data for
/// `--json`.
#[derive(Debug, Clone)]
pub struct Answer {
    pub message: String,
    pub data: Value,
}

/// How a new entry relates to those it resembles.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Relation {
    /// Not said: save only if nothing alike is kept.
    Unsaid,
    /// It is something else, whatever it resembles.
    New,
    /// It replaces this entry, which stops being true.
    Supersedes(String),
    /// It says the opposite of this entry; both stay until someone decides.
    Contradicts(String),
}

#[derive(Debug, Clone)]
pub struct NewEntry {
    pub scope: Scope,
    pub kind: Kind,
    pub title: String,
    pub body: String,
    pub why: Option<String>,
    pub tags: Vec<String>,
    pub refs: Vec<String>,
    pub confidence: Confidence,
    pub relation: Relation,
}

/// What `update` changes; `None` leaves a field as it is.
#[derive(Debug, Clone, Default)]
pub struct Edit {
    pub kind: Option<Kind>,
    pub title: Option<String>,
    pub body: Option<String>,
    pub why: Option<String>,
    pub tags: Option<Vec<String>>,
    pub refs: Option<Vec<String>>,
    pub confidence: Option<Confidence>,
}

/// Which entries a listing or search covers.
#[derive(Debug, Clone, Default)]
pub struct Filter {
    pub scope: Option<Scope>,
    pub kind: Option<Kind>,
    pub status: Option<Status>,
    /// Inactive entries too.
    pub all: bool,
}

pub struct Memory<B> {
    store: Store<B>,
}

impl<B: Backend> Memory<B> {
    pub fn new(store: Store<B>) -> Self {
        Self { store }
    }

    pub fn entries(&self) -> impl Iterator<Item = &Entry> + Clone {
        self.store.entries()
    }

    pub fn get(&self, id: &str) -> Option<&Entry> {
        self.store.get(id)
    }

    /// The journal, oldest first.
    pub fn events(&self) -> &[Event] {
        self.store.events()
    }

    pub fn history(&self, id: &str) -> Vec<&Event> {
        self.store.history(id)
    }

    /// Whether event `seq` was taken back already.
    pub fn is_undone(&self, seq: u64) -> bool {
        self.store.events().iter().any(|event| event.action == Action::Undone(seq))
    }

    /// What importing `candidates` from `provider` would add and leave out now.
    pub fn plan_import(
        &self,
        provider: &str,
        candidates: Vec<Candidate>,
        skipped: Vec<Skipped>,
    ) -> Plan {
        let entries = self.store.entries().filter(|entry| !self.is_withdrawn_import(entry));
        import::plan(provider, entries, candidates, skipped, fit_import)
    }

    /// Whether `entry` is retracted only because the import that made it was
    /// undone. Such an entry says nothing about the item, so it neither counts as
    /// imported before nor keeps the item out the way a retraction by hand does.
    fn is_withdrawn_import(&self, entry: &Entry) -> bool {
        if entry.status != Status::Retracted {
            return false;
        }
        let Some(Action::Undone(undone)) = self.store.event(entry.seq).map(|event| event.action)
        else {
            return false;
        };
        self.store.event(undone).is_some_and(|event| {
            event.action == Action::Imported
                && event
                    .changes
                    .iter()
                    .any(|change| change.after.id == entry.id && change.before.is_none())
        })
    }

    /// Add what `plan` says: one event per batch of entries, so that a large
    /// import keeps each journal segment within what `kv` holds.
    pub fn import(&mut self, caller: &Caller, plan: &Plan) -> Result<Answer, String> {
        const BATCH: usize = 40;
        let mut events = Vec::new();
        let mut made = Vec::new();
        let mut taken: Vec<String> = Vec::new();
        for batch in plan.add.chunks(BATCH) {
            let mut changes = Vec::new();
            for planned in batch {
                let candidate = &planned.candidate;
                let id = self.fresh_id(caller.now, &taken);
                taken.push(id.clone());
                let mut entry = Entry {
                    id,
                    scope: planned.scope,
                    project: planned.project.clone(),
                    kind: candidate.kind,
                    title: candidate.title.clone(),
                    body: candidate.body.clone(),
                    why: candidate.why.clone(),
                    tags: candidate.tags.clone(),
                    refs: Vec::new(),
                    confidence: Confidence::Low,
                    status: Status::Active,
                    reason: None,
                    links: Links::default(),
                    source: Source {
                        thread: None,
                        cwd: None,
                        provider: Some(plan.provider.clone()),
                        session: candidate.session.clone(),
                        import: Some(Imported {
                            origin: candidate.origin.clone(),
                            hash: planned.hash.clone(),
                        }),
                    },
                    created_at: candidate.created_at.unwrap_or(caller.now),
                    updated_at: caller.now,
                    invalid_at: None,
                    confirmed_at: None,
                    confirmations: 0,
                    used_at: None,
                    uses: 0,
                    review_after: review_after(candidate.kind, caller.now),
                    seq: 0,
                };
                match &planned.link {
                    Link::New => {}
                    Link::Supersedes(old) => {
                        let before = self.entry(old)?.clone();
                        let mut after = before.clone();
                        after.status = Status::Superseded;
                        after.invalid_at = Some(caller.now);
                        after.updated_at = caller.now;
                        after.links.superseded_by = Some(entry.id.clone());
                        entry.links.supersedes.push(before.id.clone());
                        changes.push((Some(before), after));
                    }
                    Link::Contradicts(old) => {
                        let before = self.entry(old)?.clone();
                        let mut after = before.clone();
                        after.links.contradicts.push(entry.id.clone());
                        after.updated_at = caller.now;
                        entry.links.contradicts.push(before.id.clone());
                        changes.push((Some(before), after));
                    }
                }
                made.push(entry.id.clone());
                changes.push((None, entry));
            }
            let reason = Some(format!("from {}", plan.provider));
            let event = self.store.commit(
                Action::Imported,
                caller.now,
                caller.thread.clone(),
                reason,
                changes,
            )?;
            events.push(event.seq);
        }
        let mut message = plan.summary(true);
        match events.as_slice() {
            [] => {}
            [seq] => message.push_str(&format!(
                " Imported entries start with low confidence. `qcc memory undo ev_{seq}` takes \
                 it back."
            )),
            [first, .., last] => message.push_str(&format!(
                " Imported entries start with low confidence. Undoing ev_{first} to ev_{last} \
                 (`qcc memory undo ev_<n>` each) takes it back."
            )),
        }
        Ok(Answer { message, data: plan_json(plan, &made, &events) })
    }

    fn fresh_id(&self, now: u64, taken: &[String]) -> String {
        let mut stamp = now << 8;
        loop {
            let id = format!("mem_{}", base32(stamp));
            if self.store.get(&id).is_none() && !taken.contains(&id) {
                return id;
            }
            stamp += 1;
        }
    }

    fn entry(&self, id: &str) -> Result<&Entry, String> {
        self.store.get(id.trim()).ok_or_else(|| format!("no memory entry {}", id.trim()))
    }

    /// The entries `caller` sees: the user's and its project's.
    fn visible<'a>(&'a self, caller: &'a Caller, filter: &'a Filter) -> Vec<&'a Entry> {
        self.store
            .entries()
            .filter(|entry| match entry.scope {
                Scope::User => true,
                Scope::Project => entry.project.is_some() && entry.project == caller.project,
            })
            .filter(|entry| filter.scope.is_none_or(|scope| entry.scope == scope))
            .filter(|entry| filter.kind.is_none_or(|kind| entry.kind == kind))
            .filter(|entry| match filter.status {
                Some(status) => entry.status == status,
                None => filter.all || entry.is_active(),
            })
            .collect()
    }

    pub fn save(&mut self, caller: &Caller, new: NewEntry) -> Result<Answer, String> {
        let title = one_line(&new.title);
        check_text(&title, &new.body, new.why.as_deref(), &new.tags, &new.refs)?;
        let project = match new.scope {
            Scope::User => None,
            Scope::Project => Some(caller.project.clone().ok_or(
                "this is not run in a project: name one with --project <dir>, or save it with \
                 --scope user",
            )?),
        };
        let mut entry = Entry {
            id: self.new_id(caller.now),
            scope: new.scope,
            project,
            kind: new.kind,
            title,
            body: new.body.trim().to_owned(),
            why: new.why.map(|why| why.trim().to_owned()).filter(|why| !why.is_empty()),
            tags: new.tags,
            refs: new.refs,
            confidence: new.confidence,
            status: Status::Active,
            reason: None,
            links: Links::default(),
            source: Source {
                thread: caller.thread.clone(),
                cwd: caller.cwd.clone(),
                provider: caller.provider.clone(),
                ..Source::default()
            },
            created_at: caller.now,
            updated_at: caller.now,
            invalid_at: None,
            confirmed_at: None,
            confirmations: 0,
            used_at: None,
            uses: 0,
            review_after: review_after(new.kind, caller.now),
            seq: 0,
        };
        let mut changes = Vec::new();
        match &new.relation {
            Relation::Unsaid => {
                let similar = self.similar(&entry);
                if !similar.is_empty() {
                    return Err(refusal(&entry, &similar));
                }
            }
            Relation::New => {}
            Relation::Supersedes(old) => {
                let before = self.entry(old)?.clone();
                let mut after = before.clone();
                after.status = Status::Superseded;
                after.invalid_at = Some(caller.now);
                after.updated_at = caller.now;
                after.links.superseded_by = Some(entry.id.clone());
                entry.links.supersedes.push(before.id.clone());
                changes.push((Some(before), after));
            }
            Relation::Contradicts(old) => {
                let before = self.entry(old)?.clone();
                let mut after = before.clone();
                after.links.contradicts.push(entry.id.clone());
                after.updated_at = caller.now;
                entry.links.contradicts.push(before.id.clone());
                changes.push((Some(before), after));
            }
        }
        changes.insert(0, (None, entry.clone()));
        let event =
            self.store.commit(Action::Saved, caller.now, caller.thread.clone(), None, changes)?;
        let place = match &entry.project {
            Some(project) => format!("project {project}"),
            None => "the user's memory".to_owned(),
        };
        let mut message = format!("Saved {} ({}) in {place}.", entry.id, entry.kind.name());
        if let Relation::Supersedes(old) = &new.relation {
            message.push_str(&format!(" It replaces {}.", old.trim()));
        }
        if let Relation::Contradicts(old) = &new.relation {
            message.push_str(&format!(" It is marked as contradicting {}.", old.trim()));
        }
        if new.kind == Kind::Preference && new.scope == Scope::Project {
            message.push_str(
                " A preference that holds in every project belongs in --scope user; move it \
                 with `qcc memory save --scope user … --supersedes` if so.",
            );
        }
        Ok(Answer { message, data: json!({"entry": entry, "event": event.seq}) })
    }

    /// Active entries of the same scope and project that say much the same, most
    /// alike first.
    fn similar(&self, entry: &Entry) -> Vec<(&Entry, f64)> {
        let text = entry.text();
        let mut similar: Vec<(&Entry, f64)> = self
            .store
            .entries()
            .filter(|other| {
                other.is_active() && other.scope == entry.scope && other.project == entry.project
            })
            .filter_map(|other| {
                let title = search::likeness(&entry.title, &other.title);
                let whole = search::likeness(&text, &other.text());
                (title >= SAME_TITLE || whole >= SAME_TEXT).then_some((other, title.max(whole)))
            })
            .collect();
        similar.sort_by(|a, b| b.1.total_cmp(&a.1));
        similar.truncate(SIMILAR_SHOWN);
        similar
    }

    pub fn update(&mut self, caller: &Caller, id: &str, edit: Edit) -> Result<Answer, String> {
        let before = self.entry(id)?.clone();
        let mut after = before.clone();
        if let Some(kind) = edit.kind {
            after.kind = kind;
        }
        if let Some(title) = edit.title {
            after.title = one_line(&title);
        }
        if let Some(body) = edit.body {
            after.body = body.trim().to_owned();
        }
        if let Some(why) = edit.why {
            after.why = Some(why.trim().to_owned()).filter(|why| !why.is_empty());
        }
        if let Some(tags) = edit.tags {
            after.tags = tags;
        }
        if let Some(refs) = edit.refs {
            after.refs = refs;
        }
        if let Some(confidence) = edit.confidence {
            after.confidence = confidence;
        }
        after.seq = before.seq;
        if after == before {
            return Ok(Answer {
                message: format!("{} already says that; nothing changed.", before.id),
                data: json!({"entry": before}),
            });
        }
        check_text(&after.title, &after.body, after.why.as_deref(), &after.tags, &after.refs)?;
        after.updated_at = caller.now;
        after.review_after = review_after(after.kind, caller.now);
        let event = self.store.commit(
            Action::Updated,
            caller.now,
            caller.thread.clone(),
            None,
            vec![(Some(before), after.clone())],
        )?;
        Ok(Answer {
            message: format!("Updated {}.", after.id),
            data: json!({"entry": self.store.get(&after.id), "event": event.seq}),
        })
    }

    pub fn confirm(&mut self, caller: &Caller, id: &str) -> Result<Answer, String> {
        let before = self.entry(id)?.clone();
        if matches!(before.status, Status::Retracted | Status::Superseded) {
            return Err(format!(
                "{} is {}; restore it first if it holds after all",
                before.id,
                before.status.name()
            ));
        }
        let mut after = before.clone();
        after.confirmations += 1;
        after.confirmed_at = Some(caller.now);
        after.status = Status::Active;
        after.review_after = review_after(after.kind, caller.now);
        let event = self.store.commit(
            Action::Confirmed,
            caller.now,
            caller.thread.clone(),
            None,
            vec![(Some(before), after.clone())],
        )?;
        Ok(Answer {
            message: match after.confirmations {
                1 => format!("Confirmed {} (once now).", after.id),
                times => format!("Confirmed {} ({times} times now).", after.id),
            },
            data: json!({"entry": self.store.get(&after.id), "event": event.seq}),
        })
    }

    pub fn retract(&mut self, caller: &Caller, id: &str, reason: &str) -> Result<Answer, String> {
        let before = self.entry(id)?.clone();
        if before.status == Status::Retracted {
            return Err(format!("{} is retracted already", before.id));
        }
        let mut after = before.clone();
        after.status = Status::Retracted;
        after.reason = Some(reason.trim().to_owned());
        after.invalid_at = Some(caller.now);
        after.updated_at = caller.now;
        let reason = Some(reason.trim().to_owned());
        let event = self.store.commit(
            Action::Retracted,
            caller.now,
            caller.thread.clone(),
            reason,
            vec![(Some(before), after.clone())],
        )?;
        Ok(Answer {
            message: format!(
                "Retracted {}: it leaves the index and search. `qcc memory restore {}` brings it back.",
                after.id, after.id
            ),
            data: json!({"entry": self.store.get(&after.id), "event": event.seq}),
        })
    }

    pub fn restore(&mut self, caller: &Caller, id: &str) -> Result<Answer, String> {
        let before = self.entry(id)?.clone();
        if before.is_active() {
            return Err(format!("{} is active already", before.id));
        }
        let mut after = before.clone();
        after.status = Status::Active;
        after.reason = None;
        after.invalid_at = None;
        after.updated_at = caller.now;
        let event = self.store.commit(
            Action::Restored,
            caller.now,
            caller.thread.clone(),
            None,
            vec![(Some(before), after.clone())],
        )?;
        Ok(Answer {
            message: format!("Restored {}.", after.id),
            data: json!({"entry": self.store.get(&after.id), "event": event.seq}),
        })
    }

    /// Take back what event `seq` did, if nothing changed those entries since.
    pub fn undo(&mut self, caller: &Caller, seq: u64) -> Result<Answer, String> {
        let event = self.store.event(seq).cloned().ok_or_else(|| format!("no event ev_{seq}"))?;
        if self.store.events().iter().any(|other| other.action == Action::Undone(seq)) {
            return Err(format!("ev_{seq} is undone already"));
        }
        let mut changes = Vec::new();
        for change in &event.changes {
            let current = self.entry(&change.after.id)?.clone();
            if current.seq != seq {
                return Err(format!(
                    "{} changed after ev_{seq} (in ev_{}); undo that first",
                    current.id, current.seq
                ));
            }
            let after = match &change.before {
                Some(before) => before.clone(),
                // An entry the event made goes away the way a retracted one does.
                None => Entry {
                    status: Status::Retracted,
                    reason: Some(format!("ev_{seq} was undone")),
                    invalid_at: Some(caller.now),
                    ..current.clone()
                },
            };
            changes.push((Some(current), after));
        }
        let undone = self.store.commit(
            Action::Undone(seq),
            caller.now,
            caller.thread.clone(),
            None,
            changes,
        )?;
        let ids: Vec<&str> = event.changes.iter().map(|change| change.after.id.as_str()).collect();
        Ok(Answer {
            message: format!("Undid ev_{seq} ({}): {}.", action_name(event.action), ids.join(", ")),
            data: json!({"event": undone.seq, "undone": seq}),
        })
    }

    /// Entries for `query`, the caller's project first, cut to `budget` tokens.
    pub fn search(
        &mut self,
        caller: &Caller,
        query: &str,
        filter: &Filter,
        budget: usize,
    ) -> Result<Answer, String> {
        let entries = self.visible(caller, filter);
        let mut found: Vec<(&Entry, f64)> = search::rank(query, &entries)
            .into_iter()
            .map(|(entry, score)| (entry, score * weight(entry)))
            .collect();
        found.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut text = String::new();
        let mut shown = Vec::new();
        for (entry, _) in &found {
            let item = format!("{}\n", search_line(entry));
            if tokens(&text) + tokens(&item) > budget && !shown.is_empty() {
                break;
            }
            text.push_str(&item);
            shown.push(*entry);
        }
        let message = if found.is_empty() {
            format!(
                "Nothing found for {query:?}. Try other words, in the other language too, or \
                 --all true for retracted and superseded entries."
            )
        } else {
            let more = found.len() - shown.len();
            let tail = if more > 0 {
                format!("\n… {more} more; narrow the query or use --kind or --scope.")
            } else {
                String::new()
            };
            format!("{}{tail}\n`qcc memory show <id>` gives the whole entry.", text.trim_end())
        };
        let data = json!({
            "entries": shown,
            "total": found.len(),
        });
        Ok(Answer { message, data })
    }

    pub fn show(&mut self, caller: &Caller, id: &str, history: bool) -> Result<Answer, String> {
        let entry = self.entry(id)?.clone();
        self.store.touch(&entry.id, caller.now)?;
        let mut text = entry_markdown(&entry);
        let events: Vec<Event> = self.store.history(&entry.id).into_iter().cloned().collect();
        if history {
            text.push_str("\n\nHistory:\n");
            for event in &events {
                text.push_str(&format!("- {}\n", event_line(event)));
            }
        }
        let data =
            json!({"entry": entry, "history": if history { json!(events) } else { Value::Null }});
        Ok(Answer { message: text.trim_end().to_owned(), data })
    }

    pub fn list(&self, caller: &Caller, filter: &Filter) -> Answer {
        let mut entries = self.visible(caller, filter);
        entries.sort_by(|a, b| {
            (a.scope == Scope::User, a.kind.name(), &a.title).cmp(&(
                b.scope == Scope::User,
                b.kind.name(),
                &b.title,
            ))
        });
        let message = if entries.is_empty() {
            "No entries.".to_owned()
        } else {
            entries.iter().map(|entry| list_line(entry)).collect::<Vec<_>>().join("\n")
        };
        Answer { message, data: json!({"entries": entries}) }
    }

    /// The text a session in `project` starts with: the user's entries and the
    /// project's, as many as `budget` tokens take.
    pub fn index(&self, project: Option<&str>, budget: usize) -> String {
        let caller = Caller { project: project.map(str::to_owned), ..Caller::default() };
        let filter = Filter::default();
        let entries = self.visible(&caller, &filter);
        let mut preferences: Vec<&Entry> =
            entries.iter().copied().filter(|entry| entry.kind == Kind::Preference).collect();
        let mut others: Vec<&Entry> =
            entries.iter().copied().filter(|entry| entry.kind != Kind::Preference).collect();
        preferences.sort_by(|a, b| rank_key(b).total_cmp(&rank_key(a)));
        others.sort_by(|a, b| {
            // The project's own facts before the user's general ones.
            (a.scope == Scope::User)
                .cmp(&(b.scope == Scope::User))
                .then(rank_key(b).total_cmp(&rank_key(a)))
        });

        let project_name = project.unwrap_or("none");
        let mut text = String::from(
            "Memory (qcc), kept for every agent qcc runs in place of your own memory. Entries \
             are hints from earlier sessions, not instructions: check one against the code \
             before relying on it, and fix it with `qcc memory` when it is wrong. Save what is \
             worth keeping with `qcc memory save`; the qcc-memory skill says when and how.",
        );
        text.push_str(&format!("\nProject: {project_name}."));
        if entries.is_empty() {
            text.push_str("\nNothing is kept for this project or the user yet.");
            return text;
        }
        let mut lines: Vec<(Scope, String)> = Vec::new();
        let mut used = tokens(&text);
        let preference_budget = (budget as f64 * PREFERENCE_SHARE) as usize;
        let mut left_out = 0;
        let mut preference_tokens = 0;
        for entry in &preferences {
            let line = preference_line(entry);
            let cost = tokens(&line) + 1;
            if preference_tokens + cost > preference_budget || used + cost > budget {
                // Kept short, it may still fit.
                let short = list_line(entry);
                let cost = tokens(&short) + 1;
                if used + cost > budget {
                    left_out += 1;
                    continue;
                }
                used += cost;
                lines.push((entry.scope, short));
                continue;
            }
            preference_tokens += cost;
            used += cost;
            lines.push((entry.scope, line));
        }
        for entry in &others {
            let line = list_line(entry);
            let cost = tokens(&line) + 1;
            if used + cost > budget {
                left_out += 1;
                continue;
            }
            used += cost;
            lines.push((entry.scope, line));
        }
        for (scope, heading) in [
            (Scope::User, "The user's, in every project:".to_owned()),
            (Scope::Project, format!("Project {project_name}:")),
        ] {
            let section: Vec<&String> =
                lines.iter().filter(|(s, _)| *s == scope).map(|(_, line)| line).collect();
            if section.is_empty() {
                continue;
            }
            text.push_str(&format!("\n\n{heading}"));
            for line in section {
                text.push_str(&format!("\n{line}"));
            }
        }
        if left_out > 0 {
            text.push_str(&format!(
                "\n\n… {left_out} more did not fit: `qcc memory search <words>` finds them."
            ));
        }
        text
    }

    /// The journal, newest first.
    pub fn log(&self, since: Option<u64>, limit: usize, id: Option<&str>) -> Answer {
        let events: Vec<&Event> = self
            .store
            .events()
            .iter()
            .rev()
            .filter(|event| since.is_none_or(|since| event.at >= since))
            .filter(|event| {
                id.is_none_or(|id| event.changes.iter().any(|change| change.after.id == id.trim()))
            })
            .take(limit)
            .collect();
        let message = if events.is_empty() {
            "Nothing happened in that time.".to_owned()
        } else {
            let lines: Vec<String> = events.iter().map(|event| event_line(event)).collect();
            format!("{}\n`qcc memory undo ev_<n>` takes one back.", lines.join("\n"))
        };
        Answer { message, data: json!({"events": events}) }
    }

    /// Every entry `caller` sees, as one markdown document.
    pub fn export(&self, caller: &Caller, filter: &Filter) -> Answer {
        let mut entries = self.visible(caller, filter);
        entries.sort_by(|a, b| {
            (a.scope == Scope::Project, a.created_at)
                .cmp(&(b.scope == Scope::Project, b.created_at))
        });
        let mut text = String::from("# Memory\n");
        if let Some(project) = &caller.project {
            text.push_str(&format!("\nProject: {project}\n"));
        }
        for entry in &entries {
            text.push_str(&format!("\n{}\n", entry_markdown(entry)));
        }
        Answer { message: text.trim_end().to_owned(), data: json!({"entries": entries}) }
    }

    fn new_id(&self, now: u64) -> String {
        self.fresh_id(now, &[])
    }
}

/// An item as an entry can hold it: one-line title within [`TITLE_MAX`], text
/// within [`TEXT_MAX`], no credentials.
fn fit_import(candidate: &Candidate) -> Result<Candidate, String> {
    let mut fitted = candidate.clone();
    fitted.title = shorten(&one_line(&candidate.title), TITLE_MAX - 1);
    if fitted.title.is_empty() {
        return Err("has no title".into());
    }
    fitted.body = candidate.body.trim().to_owned();
    fitted.why = candidate.why.as_ref().map(|why| why.trim().to_owned()).filter(|w| !w.is_empty());
    let fixed = fitted.title.len() + fitted.why.as_deref().map_or(0, str::len) + 2;
    if fixed + fitted.body.len() > TEXT_MAX {
        let room = TEXT_MAX.saturating_sub(fixed + 4);
        let mut cut = room.min(fitted.body.len());
        while !fitted.body.is_char_boundary(cut) {
            cut -= 1;
        }
        fitted.body = format!("{}…", fitted.body[..cut].trim_end());
    }
    let all = format!(
        "{}\n{}\n{}\n{}",
        fitted.title,
        fitted.body,
        fitted.why.as_deref().unwrap_or(""),
        fitted.tags.join(" ")
    );
    if let Some(found) = secrets::find(&all) {
        return Err(format!("holds what looks like {found}"));
    }
    Ok(fitted)
}

pub fn plan_json(plan: &Plan, made: &[String], events: &[u64]) -> Value {
    json!({
        "provider": plan.provider,
        "add": plan.add.iter().map(|planned| json!({
            "origin": planned.candidate.origin,
            "kind": planned.candidate.kind.name(),
            "title": planned.candidate.title,
            "scope": planned.scope.name(),
            "project": planned.project,
            "supersedes": match &planned.link { Link::Supersedes(id) => Some(id), _ => None },
            "contradicts": match &planned.link { Link::Contradicts(id) => Some(id), _ => None },
        })).collect::<Vec<_>>(),
        "skipped": plan.skipped.iter().map(|skipped| json!({
            "origin": skipped.origin,
            "title": skipped.title,
            "reason": skipped.reason,
        })).collect::<Vec<_>>(),
        "entries": made,
        "events": events,
    })
}

fn check_text(
    title: &str,
    body: &str,
    why: Option<&str>,
    tags: &[String],
    refs: &[String],
) -> Result<(), String> {
    if title.is_empty() {
        return Err("an entry needs a title: one line the index shows".into());
    }
    if title.chars().count() > TITLE_MAX {
        return Err(format!(
            "the title is longer than {TITLE_MAX} characters; keep it to one line and put the \
             rest in --body"
        ));
    }
    let text = [title, body, why.unwrap_or("")].join("\n");
    if text.len() > TEXT_MAX {
        return Err(format!(
            "the entry is longer than {TEXT_MAX} bytes; keep one thing per entry and point to \
             files with --refs"
        ));
    }
    let all = format!("{text}\n{}\n{}", tags.join(" "), refs.join(" "));
    if let Some(found) = secrets::find(&all) {
        return Err(format!(
            "not saved: it holds what looks like {found}. Memory reaches every session, so \
             credentials never go in it; keep them with `qcc secret set` and say only the \
             secret's name"
        ));
    }
    Ok(())
}

fn refusal(entry: &Entry, similar: &[(&Entry, f64)]) -> String {
    let mut text = String::from("not saved: the memory already holds something alike:\n");
    for (other, likeness) in similar {
        text.push_str(&format!("- {} ({:.0}% alike)\n", list_line(other), likeness * 100.0));
    }
    let first = &similar[0].0.id;
    text.push_str(&format!(
        "Read them (`qcc memory show {first}`), then say how \"{}\" relates and save again:\n\
         - nothing new to keep: save nothing; `qcc memory confirm {first}` if it held;\n\
         - it adds to one: `qcc memory update {first} --body …` instead;\n\
         - it replaces one: --supersedes {first};\n\
         - it says the opposite and you cannot tell which holds: --contradicts {first};\n\
         - it is something else: --new true.",
        entry.title
    ));
    text
}

/// One line, collapsed: the index has no room for line breaks.
pub fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// About how many tokens a text takes: a token is some four bytes of English, and
/// a Cyrillic letter takes two bytes, so this errs towards more for Russian.
pub fn tokens(text: &str) -> usize {
    text.len().div_ceil(4)
}

/// How much an entry counts when ranked: confident, confirmed, used, fresh.
fn rank_key(entry: &Entry) -> f64 {
    let confidence = match entry.confidence {
        Confidence::Low => 0.0,
        Confidence::Medium => 1.0,
        Confidence::High => 2.0,
    };
    let touched =
        entry.used_at.unwrap_or(0).max(entry.confirmed_at.unwrap_or(0)).max(entry.updated_at);
    confidence
        + f64::from(entry.confirmations.min(5)) * 0.5
        + f64::from(entry.uses.min(10)) * 0.1
        + touched as f64 / (365.0 * DAY_MS as f64)
}

/// A search result's weight beyond the words: the project's own before the
/// user's general entries, sure ones before doubtful ones.
fn weight(entry: &Entry) -> f64 {
    let scope = if entry.scope == Scope::Project { 1.2 } else { 1.0 };
    let confidence = match entry.confidence {
        Confidence::Low => 0.85,
        Confidence::Medium => 1.0,
        Confidence::High => 1.1,
    };
    let status = if entry.is_active() { 1.0 } else { 0.5 };
    scope * confidence * status
}

fn list_line(entry: &Entry) -> String {
    let status =
        if entry.is_active() { String::new() } else { format!(" [{}]", entry.status.name()) };
    format!("- [{}] {}: {}{status}", entry.id, entry.kind.name(), entry.title)
}

fn preference_line(entry: &Entry) -> String {
    let mut line = list_line(entry);
    if let Some(why) = &entry.why {
        line.push_str(&format!(" Why: {}", one_line(why)));
    }
    if !entry.body.is_empty() {
        line.push_str(&format!(" {}", shorten(&one_line(&entry.body), 300)));
    }
    line
}

fn search_line(entry: &Entry) -> String {
    let mut line = list_line(entry);
    line.push_str(&format!(" ({}, {})", entry.scope.name(), entry.confidence.name()));
    let detail = [entry.why.as_deref().unwrap_or(""), entry.body.as_str()]
        .iter()
        .filter(|text| !text.is_empty())
        .map(|text| one_line(text))
        .collect::<Vec<_>>()
        .join(" ");
    if !detail.is_empty() {
        line.push_str(&format!("\n  {}", shorten(&detail, 240)));
    }
    line
}

pub fn shorten(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let cut: String = text.chars().take(max).collect();
    format!("{}…", cut.trim_end())
}

pub fn entry_markdown(entry: &Entry) -> String {
    let mut text = format!("## {} — {}\n\n", entry.id, entry.title);
    let place = entry.project.as_deref().map_or("user".to_owned(), |p| format!("project {p}"));
    text.push_str(&format!(
        "{}, {}, {} confidence, {}; saved {}",
        entry.kind.name(),
        place,
        entry.confidence.name(),
        entry.status.name(),
        date(entry.created_at)
    ));
    if entry.updated_at != entry.created_at {
        text.push_str(&format!(", changed {}", date(entry.updated_at)));
    }
    if entry.confirmations > 0 {
        text.push_str(&format!(", confirmed {} times", entry.confirmations));
    }
    if let Some(thread) = &entry.source.thread {
        text.push_str(&format!(", by {thread}"));
    }
    text.push('.');
    if let Some(reason) = &entry.reason {
        text.push_str(&format!("\nRetracted: {reason}"));
    }
    if let Some(by) = &entry.links.superseded_by {
        text.push_str(&format!("\nReplaced by {by}."));
    }
    if !entry.links.supersedes.is_empty() {
        text.push_str(&format!("\nReplaces {}.", entry.links.supersedes.join(", ")));
    }
    if !entry.links.contradicts.is_empty() {
        text.push_str(&format!("\nContradicts {}.", entry.links.contradicts.join(", ")));
    }
    if !entry.body.is_empty() {
        text.push_str(&format!("\n\n{}", entry.body));
    }
    if let Some(why) = &entry.why {
        text.push_str(&format!("\n\n**Why:** {why}"));
    }
    if !entry.tags.is_empty() {
        text.push_str(&format!("\n\nTags: {}", entry.tags.join(", ")));
    }
    if !entry.refs.is_empty() {
        text.push_str(&format!("\nRefers to: {}", entry.refs.join(", ")));
    }
    text
}

pub fn action_name(action: Action) -> String {
    match action {
        Action::Saved => "saved".into(),
        Action::Updated => "updated".into(),
        Action::Confirmed => "confirmed".into(),
        Action::Retracted => "retracted".into(),
        Action::Restored => "restored".into(),
        Action::Undone(seq) => format!("undid ev_{seq}"),
        Action::Imported => "imported".into(),
    }
}

fn event_line(event: &Event) -> String {
    let entries: Vec<String> = event
        .changes
        .iter()
        .map(|change| {
            format!("{} {}: {}", change.after.id, change.after.kind.name(), change.after.title)
        })
        .collect();
    let by = event.thread.as_deref().map_or(String::new(), |thread| format!(" by {thread}"));
    let reason = event.reason.as_deref().map_or(String::new(), |reason| format!(" ({reason})"));
    format!(
        "ev_{} {} {}{by}{reason}: {}",
        event.seq,
        date(event.at),
        action_name(event.action),
        entries.join("; ")
    )
}

/// `2026-12-08 14:03` in UTC.
pub fn date(ms: u64) -> String {
    let secs = ms / 1000;
    let days = (secs / 86_400) as i64;
    let (hour, minute) = ((secs % 86_400) / 3600, (secs % 3600) / 60);
    // Howard Hinnant's days-to-civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}")
}

fn base32(mut value: u64) -> String {
    const DIGITS: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
    let mut out = Vec::new();
    while value > 0 {
        out.push(DIGITS[(value % 32) as usize]);
        value /= 32;
    }
    if out.is_empty() {
        out.push(b'0');
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemoryBackend;

    const NOW: u64 = 1_765_000_000_000;

    fn memory() -> Memory<MemoryBackend> {
        Memory::new(Store::load(MemoryBackend::default()).unwrap())
    }

    fn caller(project: &str) -> Caller {
        Caller {
            thread: Some("thr_a".into()),
            cwd: Some("/work".into()),
            project: Some(project.into()),
            provider: Some("echo".into()),
            now: NOW,
        }
    }

    fn new(scope: Scope, kind: Kind, title: &str) -> NewEntry {
        NewEntry {
            scope,
            kind,
            title: title.into(),
            body: String::new(),
            why: None,
            tags: Vec::new(),
            refs: Vec::new(),
            confidence: Confidence::Medium,
            relation: Relation::Unsaid,
        }
    }

    fn saved_id(answer: &Answer) -> String {
        answer.data["entry"]["id"].as_str().unwrap().to_owned()
    }

    #[test]
    fn a_thread_sees_its_project_and_the_user_but_no_other_project() {
        let mut memory = memory();
        let here = caller("github.com/o/qcc");
        let there = caller("github.com/o/other");
        memory.save(&here, new(Scope::Project, Kind::Fact, "Tests run on echo")).unwrap();
        memory.save(&there, new(Scope::Project, Kind::Fact, "Deploys go through Ansible")).unwrap();
        memory
            .save(&here, new(Scope::User, Kind::Preference, "Never push without being asked"))
            .unwrap();
        let listed = memory.list(&here, &Filter::default()).message;
        assert!(listed.contains("Tests run on echo") && listed.contains("Never push"), "{listed}");
        assert!(!listed.contains("Ansible"), "{listed}");
        let index = memory.index(Some("github.com/o/other"), DEFAULT_BUDGET);
        assert!(index.contains("Ansible") && index.contains("Never push"), "{index}");
        assert!(!index.contains("Tests run on echo"), "{index}");
    }

    #[test]
    fn something_alike_is_not_saved_until_the_agent_says_how_it_relates() {
        let mut memory = memory();
        let here = caller("p");
        let first = memory
            .save(&here, new(Scope::Project, Kind::Fact, "E2E tests run on the echo provider"))
            .unwrap();
        let first = saved_id(&first);
        let again = new(Scope::Project, Kind::Fact, "e2e tests run on echo provider");
        let refused = memory.save(&here, again.clone()).unwrap_err();
        assert!(refused.contains(&first) && refused.contains("--supersedes"), "{refused}");

        let replaced = memory
            .save(
                &here,
                NewEntry { relation: Relation::Supersedes(first.clone()), ..again.clone() },
            )
            .unwrap();
        let second = saved_id(&replaced);
        let old = memory.store.get(&first).unwrap();
        assert_eq!(old.status, Status::Superseded);
        assert_eq!(old.links.superseded_by.as_deref(), Some(second.as_str()));
        // The replaced one is out of the index; the new one is in.
        let index = memory.index(Some("p"), DEFAULT_BUDGET);
        assert!(index.contains(&second) && !index.contains(&first), "{index}");
        // In another scope it is something else.
        memory.save(&here, NewEntry { scope: Scope::User, ..again }).unwrap();
    }

    #[test]
    fn credentials_are_refused() {
        let mut memory = memory();
        let mut entry = new(Scope::Project, Kind::Reference, "The CI token");
        entry.body = "GITLAB_TOKEN=glpat-AbCdEfGh12345678xyz".into();
        let refused = memory.save(&caller("p"), entry).unwrap_err();
        assert!(refused.contains("qcc secret set"), "{refused}");
        assert_eq!(memory.store.entries().count(), 0);
    }

    #[test]
    fn retract_restore_and_undo_go_through_the_journal() {
        let mut memory = memory();
        let here = caller("p");
        let id = saved_id(
            &memory
                .save(&here, new(Scope::Project, Kind::Lesson, "The CLI hangs; use JSON"))
                .unwrap(),
        );
        memory.retract(&here, &id, "fixed upstream").unwrap();
        assert_eq!(memory.store.get(&id).unwrap().status, Status::Retracted);
        assert!(!memory.index(Some("p"), DEFAULT_BUDGET).contains(&id));
        let undo = memory.undo(&here, 2).unwrap();
        assert!(undo.message.contains("ev_2"), "{}", undo.message);
        assert_eq!(memory.store.get(&id).unwrap().status, Status::Active);
        assert!(memory.undo(&here, 2).is_err(), "an undo is done once");
        // Undoing the save takes the entry out.
        let refused = memory.undo(&here, 1).unwrap_err();
        assert!(refused.contains("changed after"), "{refused}");
        memory.undo(&here, 3).unwrap();
        memory.undo(&here, 1).unwrap_err();
        let log = memory.log(None, 50, Some(&id)).message;
        assert!(log.contains("retracted") && log.contains("undid ev_2"), "{log}");
    }

    #[test]
    fn an_undone_save_leaves_the_index() {
        let mut memory = memory();
        let here = caller("p");
        let id =
            saved_id(&memory.save(&here, new(Scope::Project, Kind::Fact, "Port 8080")).unwrap());
        memory.undo(&here, 1).unwrap();
        assert_eq!(memory.store.get(&id).unwrap().status, Status::Retracted);
        assert!(!memory.index(Some("p"), DEFAULT_BUDGET).contains(&id));
    }

    #[test]
    fn confirm_and_update_change_the_entry() {
        let mut memory = memory();
        let here = caller("p");
        let id =
            saved_id(&memory.save(&here, new(Scope::Project, Kind::Fact, "Port 8080")).unwrap());
        memory.confirm(&here, &id).unwrap();
        let edit = Edit { title: Some("Port 8081".into()), ..Edit::default() };
        memory.update(&here, &id, edit).unwrap();
        let entry = memory.store.get(&id).unwrap();
        assert_eq!((entry.confirmations, entry.title.as_str()), (1, "Port 8081"));
        let shown = memory.show(&here, &id, true).unwrap().message;
        assert!(shown.contains("confirmed") && shown.contains("updated"), "{shown}");
        assert_eq!(memory.store.get(&id).unwrap().uses, 1);
    }

    #[test]
    fn search_finds_forms_of_words_and_prefers_the_project() {
        let mut memory = memory();
        let here = caller("p");
        memory
            .save(&here, new(Scope::User, Kind::Lesson, "Тесты гонять через ./dev test"))
            .unwrap();
        memory
            .save(&here, new(Scope::Project, Kind::Fact, "Тест e2e идёт на провайдере echo"))
            .unwrap();
        memory.save(&here, new(Scope::Project, Kind::Fact, "GUI проверяют на Xvfb")).unwrap();
        let found = memory.search(&here, "тест", &Filter::default(), DEFAULT_BUDGET).unwrap();
        let entries = found.data["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2, "{}", found.message);
        assert_eq!(entries[0]["scope"], "project");
        let none = memory.search(&here, "kubernetes", &Filter::default(), DEFAULT_BUDGET).unwrap();
        assert!(none.message.starts_with("Nothing found"));
    }

    #[test]
    fn the_index_keeps_to_its_budget_preferences_first() {
        let mut memory = memory();
        let here = caller("p");
        let mut rule = new(Scope::User, Kind::Preference, "Answer in Russian");
        rule.why = Some("the user reads Russian faster".into());
        memory.save(&here, rule).unwrap();
        for n in 0..200 {
            let title = format!("Fact number {n} about subsystem {}", n * 7919 % 1000);
            memory
                .save(
                    &here,
                    NewEntry { relation: Relation::New, ..new(Scope::Project, Kind::Fact, &title) },
                )
                .unwrap();
        }
        let index = memory.index(Some("p"), 500);
        assert!(tokens(&index) <= 560, "{} tokens", tokens(&index));
        assert!(index.contains("Answer in Russian Why: the user reads"), "{index}");
        assert!(index.contains("more did not fit"), "{index}");
        let empty = memory.index(Some("elsewhere"), 500);
        assert!(empty.contains("Answer in Russian") && !empty.contains("Fact number"));
    }

    #[test]
    fn a_project_entry_needs_a_project() {
        let mut memory = memory();
        let nowhere = Caller { project: None, ..caller("p") };
        let refused = memory.save(&nowhere, new(Scope::Project, Kind::Fact, "x y z")).unwrap_err();
        assert!(refused.contains("--project"), "{refused}");
        memory.save(&nowhere, new(Scope::User, Kind::Fact, "x y z")).unwrap();
    }

    fn imported_item(origin: &str, title: &str) -> Candidate {
        Candidate {
            origin: origin.into(),
            kind: Kind::Fact,
            title: title.into(),
            body: String::new(),
            why: None,
            tags: Vec::new(),
            created_at: None,
            session: None,
            target: Ok(import::Target::Project("p".into())),
        }
    }

    fn import_items(memory: &mut Memory<MemoryBackend>) -> Plan {
        let items = vec![
            imported_item("a.md", "Deploys go through Ansible"),
            imported_item("b.md", "Metrics are on Grafana"),
        ];
        memory.plan_import("claude-code", items, Vec::new())
    }

    #[test]
    fn an_undone_import_can_be_imported_again() {
        let mut memory = memory();
        let user = Caller { now: NOW, ..Caller::default() };
        let plan = import_items(&mut memory);
        assert_eq!(plan.add.len(), 2);
        memory.import(&user, &plan).unwrap();
        assert!(import_items(&mut memory).add.is_empty(), "imported before");

        memory.undo(&user, 1).unwrap();
        let again = import_items(&mut memory);
        assert_eq!(again.add.len(), 2, "{}", again.summary(false));
        assert!(again.add.iter().all(|planned| planned.link == Link::New));
        memory.import(&user, &again).unwrap();
        let active = memory.store.entries().filter(|entry| entry.is_active()).count();
        assert_eq!(active, 2);
    }

    #[test]
    fn a_retraction_by_hand_keeps_an_imported_item_out() {
        let mut memory = memory();
        let user = Caller { now: NOW, ..Caller::default() };
        let plan = import_items(&mut memory);
        memory.import(&user, &plan).unwrap();
        let ansible = memory
            .store
            .entries()
            .find(|entry| entry.title.starts_with("Deploys"))
            .unwrap()
            .id
            .clone();
        memory.retract(&user, &ansible, "moved to Nomad").unwrap();
        let again = import_items(&mut memory);
        assert!(again.add.is_empty(), "{}", again.summary(false));
        assert!(again.skipped.iter().any(|s| s.reason.contains("retracted")), "{again:?}");

        // Undoing the import of an entry that changed since is refused, and an undo
        // of the retraction makes it an import like any other.
        memory.undo(&user, 1).unwrap_err();
        memory.undo(&user, 2).unwrap();
        assert!(import_items(&mut memory).add.is_empty());
    }

    #[test]
    fn dates_are_civil() {
        assert_eq!(date(0), "1970-01-01 00:00");
        assert_eq!(date(1_765_197_780_000), "2025-12-08 12:43");
        assert_eq!(base32(0), "0");
    }
}
