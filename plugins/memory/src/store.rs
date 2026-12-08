//! The journal of the memory and the entries it made, kept in the plugin's
//! key-value store.
//!
//! - `log/<n>`: a segment of the journal, a JSON array of events, oldest first;
//! - `m/<id>`: an entry as it stands now;
//! - `meta`: the next event's number and the segment it goes to.
//!
//! An event is written before the entries it changed, and each entry knows the last
//! event it took in. Loading replays the journal past that, so a stop between the
//! two writes loses nothing.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::model::{Action, Change, Entry, Event};

/// Where the store lives: the plugin's `kv`, or memory in tests.
pub trait Backend {
    fn get(&mut self, key: &str) -> Result<Option<Vec<u8>>, String>;
    fn put(&mut self, key: &str, value: &[u8]) -> Result<(), String>;
    fn keys(&mut self, prefix: &str) -> Result<Vec<String>, String>;
}

const META: &str = "meta";
const LOG: &str = "log/";
const ENTRY: &str = "m/";
/// A segment is closed past either: one value of `kv` holds up to 1 MiB.
const SEGMENT_EVENTS: usize = 200;
const SEGMENT_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Meta {
    next_seq: u64,
    segment: u64,
}

pub struct Store<B> {
    backend: B,
    meta: Meta,
    entries: BTreeMap<String, Entry>,
    /// Every event, oldest first.
    events: Vec<Event>,
    /// How many of the last events are in the open segment.
    open_segment: usize,
}

fn segment_key(segment: u64) -> String {
    format!("{LOG}{segment:08}")
}

fn decode<T: for<'de> Deserialize<'de>>(key: &str, bytes: &[u8]) -> Result<T, String> {
    serde_json::from_slice(bytes).map_err(|error| format!("memory: cannot read {key}: {error}"))
}

impl<B: Backend> Store<B> {
    pub fn load(mut backend: B) -> Result<Self, String> {
        let meta: Meta = match backend.get(META)? {
            Some(bytes) => decode(META, &bytes)?,
            None => Meta::default(),
        };
        let mut segments = backend.keys(LOG)?;
        segments.sort();
        let mut events: Vec<Event> = Vec::new();
        let mut open_segment = 0;
        for key in &segments {
            let Some(bytes) = backend.get(key)? else { continue };
            let segment: Vec<Event> = decode(key, &bytes)?;
            if *key == segment_key(meta.segment) {
                open_segment = segment.len();
            }
            events.extend(segment);
        }
        events.sort_by_key(|event| event.seq);
        let mut entries = BTreeMap::new();
        for key in backend.keys(ENTRY)? {
            if let Some(bytes) = backend.get(&key)? {
                let entry: Entry = decode(&key, &bytes)?;
                entries.insert(entry.id.clone(), entry);
            }
        }
        let mut store = Self { backend, meta, entries, events, open_segment };
        store.replay()?;
        let next = store.events.last().map_or(1, |event| event.seq + 1);
        store.meta.next_seq = store.meta.next_seq.max(next);
        Ok(store)
    }

    /// Bring entries up to the journal where a write of them was cut short.
    fn replay(&mut self) -> Result<(), String> {
        let mut behind = Vec::new();
        for event in &self.events {
            for change in &event.changes {
                let current = self.entries.get(&change.after.id).map_or(0, |entry| entry.seq);
                if current < event.seq {
                    behind.push(change.after.clone());
                }
            }
        }
        for entry in behind {
            self.write_entry(&entry)?;
            self.entries.insert(entry.id.clone(), entry);
        }
        Ok(())
    }

    pub fn entries(&self) -> impl Iterator<Item = &Entry> + Clone {
        self.entries.values()
    }

    pub fn get(&self, id: &str) -> Option<&Entry> {
        self.entries.get(id)
    }

    pub fn events(&self) -> &[Event] {
        &self.events
    }

    pub fn event(&self, seq: u64) -> Option<&Event> {
        self.events.iter().find(|event| event.seq == seq)
    }

    /// The events that touched one entry, oldest first.
    pub fn history(&self, id: &str) -> Vec<&Event> {
        self.events
            .iter()
            .filter(|event| event.changes.iter().any(|change| change.after.id == id))
            .collect()
    }

    /// Record what one action did to entries, each given as it was and as it is
    /// now. The entries take the event's number.
    pub fn commit(
        &mut self,
        action: Action,
        at: u64,
        thread: Option<String>,
        reason: Option<String>,
        changes: Vec<(Option<Entry>, Entry)>,
    ) -> Result<Event, String> {
        let seq = self.meta.next_seq.max(1);
        let changes: Vec<Change> = changes
            .into_iter()
            .map(|(before, mut after)| {
                after.seq = seq;
                Change { before, after }
            })
            .collect();
        let event = Event { seq, at, action, thread, reason, changes };
        self.append(&event)?;
        for change in &event.changes {
            self.write_entry(&change.after)?;
            self.entries.insert(change.after.id.clone(), change.after.clone());
        }
        Ok(event)
    }

    fn append(&mut self, event: &Event) -> Result<(), String> {
        let open = &self.events[self.events.len() - self.open_segment..];
        let mut segment: Vec<&Event> = open.iter().collect();
        segment.push(event);
        let mut meta = Meta { next_seq: event.seq + 1, segment: self.meta.segment };
        let mut bytes = serde_json::to_vec(&segment).map_err(|e| e.to_string())?;
        if self.open_segment > 0
            && (self.open_segment >= SEGMENT_EVENTS || bytes.len() > SEGMENT_BYTES)
        {
            meta.segment += 1;
            segment = vec![event];
            bytes = serde_json::to_vec(&segment).map_err(|e| e.to_string())?;
        }
        self.backend.put(&segment_key(meta.segment), &bytes)?;
        let meta_bytes = serde_json::to_vec(&meta).map_err(|e| e.to_string())?;
        self.backend.put(META, &meta_bytes)?;
        self.open_segment =
            if meta.segment == self.meta.segment { self.open_segment + 1 } else { 1 };
        self.meta = meta;
        self.events.push(event.clone());
        Ok(())
    }

    /// Note that an entry was read, without an event: use is not history.
    pub fn touch(&mut self, id: &str, at: u64) -> Result<(), String> {
        let Some(mut entry) = self.entries.get(id).cloned() else { return Ok(()) };
        entry.used_at = Some(at);
        entry.uses += 1;
        self.write_entry(&entry)?;
        self.entries.insert(entry.id.clone(), entry);
        Ok(())
    }

    fn write_entry(&mut self, entry: &Entry) -> Result<(), String> {
        let bytes = serde_json::to_vec(entry).map_err(|e| e.to_string())?;
        self.backend.put(&format!("{ENTRY}{}", entry.id), &bytes)
    }

    #[cfg(test)]
    pub fn into_backend(self) -> B {
        self.backend
    }
}

/// A backend in memory, for tests.
#[cfg(test)]
#[derive(Debug, Clone, Default)]
pub struct MemoryBackend(pub BTreeMap<String, Vec<u8>>);

#[cfg(test)]
impl Backend for MemoryBackend {
    fn get(&mut self, key: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(self.0.get(key).cloned())
    }

    fn put(&mut self, key: &str, value: &[u8]) -> Result<(), String> {
        self.0.insert(key.to_owned(), value.to_vec());
        Ok(())
    }

    fn keys(&mut self, prefix: &str) -> Result<Vec<String>, String> {
        Ok(self.0.keys().filter(|key| key.starts_with(prefix)).cloned().collect())
    }
}

/// What tests across the crate build entries from.
#[cfg(test)]
pub mod tests_support {
    use crate::model::{Confidence, Entry, Kind, Links, Scope, Source, Status};

    /// An active fact of the project `github.com/o/r`.
    pub fn entry(id: &str, title: &str) -> Entry {
        Entry {
            id: id.into(),
            scope: Scope::Project,
            project: Some("github.com/o/r".into()),
            kind: Kind::Fact,
            title: title.into(),
            body: String::new(),
            why: None,
            tags: Vec::new(),
            refs: Vec::new(),
            confidence: Confidence::Medium,
            status: Status::Active,
            reason: None,
            links: Links::default(),
            source: Source::default(),
            created_at: 1,
            updated_at: 1,
            invalid_at: None,
            confirmed_at: None,
            confirmations: 0,
            used_at: None,
            uses: 0,
            review_after: None,
            seq: 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::tests_support::entry;
    use super::*;
    use crate::model::Status;

    #[test]
    fn the_journal_and_the_entries_survive_a_reload() {
        let mut store = Store::load(MemoryBackend::default()).unwrap();
        let saved = store.commit(Action::Saved, 10, None, None, vec![(None, entry("a", "A"))]);
        assert_eq!(saved.unwrap().seq, 1);
        let before = store.get("a").cloned().unwrap();
        let mut after = before.clone();
        after.status = Status::Retracted;
        let reason = Some("wrong".to_owned());
        let changes = vec![(Some(before), after)];
        store.commit(Action::Retracted, 20, Some("thr_1".into()), reason, changes).unwrap();
        let store = Store::load(store.into_backend()).unwrap();
        assert_eq!(store.get("a").unwrap().status, Status::Retracted);
        assert_eq!(store.get("a").unwrap().seq, 2);
        assert_eq!(store.events().len(), 2);
        assert_eq!(store.events()[1].action, Action::Retracted);
        assert_eq!(store.events()[1].thread.as_deref(), Some("thr_1"));
    }

    #[test]
    fn an_entry_written_behind_its_event_is_caught_up_on_load() {
        let mut store = Store::load(MemoryBackend::default()).unwrap();
        store.commit(Action::Saved, 10, None, None, vec![(None, entry("a", "A"))]).unwrap();
        let mut backend = store.into_backend();
        // As if the daemon stopped after the event and before the entry.
        backend.0.remove("m/a");
        let store = Store::load(backend).unwrap();
        assert_eq!(store.get("a").map(|entry| entry.title.as_str()), Some("A"));
    }

    #[test]
    fn the_journal_goes_on_in_new_segments() {
        let mut store = Store::load(MemoryBackend::default()).unwrap();
        for n in 0..(SEGMENT_EVENTS + 5) {
            let id = format!("e{n}");
            store.commit(Action::Saved, 1, None, None, vec![(None, entry(&id, "x"))]).unwrap();
        }
        let mut backend = store.into_backend();
        assert_eq!(backend.keys(LOG).unwrap().len(), 2);
        let mut store = Store::load(backend).unwrap();
        assert_eq!(store.events().len(), SEGMENT_EVENTS + 5);
        let event = store.commit(Action::Saved, 1, None, None, vec![(None, entry("z", "z"))]);
        assert_eq!(event.unwrap().seq, SEGMENT_EVENTS as u64 + 6);
        assert_eq!(Store::load(store.into_backend()).unwrap().events().len(), SEGMENT_EVENTS + 6);
    }

    #[test]
    fn an_undo_names_its_event() {
        let event = Event {
            seq: 3,
            at: 1,
            action: Action::Undone(2),
            thread: None,
            reason: None,
            changes: Vec::new(),
        };
        let json = serde_json::to_string(&event).unwrap();
        assert!(json.contains(r#""action":"undone","event":2"#), "{json}");
        assert_eq!(serde_json::from_str::<Event>(&json).unwrap(), event);
    }
}
