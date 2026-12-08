//! Taking over what an agent keeps in its own memory: which items become entries,
//! where they go, and which are left out and why. Nothing here asks the host; the
//! plugin resolves each item's folder to a project before planning.

use std::collections::{BTreeMap, HashSet};

use crate::model::{Entry, Kind, Scope};
use crate::search;

/// Where an item goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    User,
    /// A project, by its key.
    Project(String),
}

/// An item of an agent's memory, its folder resolved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub origin: String,
    pub kind: Kind,
    pub title: String,
    pub body: String,
    pub why: Option<String>,
    pub tags: Vec<String>,
    pub created_at: Option<u64>,
    pub session: Option<String>,
    /// Where it goes, or why it goes nowhere.
    pub target: Result<Target, String>,
}

/// How a planned entry relates to one an earlier import made of the same item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Link {
    New,
    /// The item changed in the agent's memory and the earlier entry did not in
    /// qcc's: the new one replaces it.
    Supersedes(String),
    /// Both changed: the two are kept, marked as disagreeing.
    Contradicts(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Planned {
    pub candidate: Candidate,
    pub scope: Scope,
    pub project: Option<String>,
    pub link: Link,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skipped {
    pub origin: String,
    pub title: Option<String>,
    pub reason: String,
}

/// What an import does: the entries it adds and the items it leaves out.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Plan {
    pub provider: String,
    pub add: Vec<Planned>,
    pub skipped: Vec<Skipped>,
}

/// Folders of live checks and other throwaway work, never a project to remember:
/// `/tmp` (where `$TMPDIR` points on Linux) and the per-user temporary folders of
/// macOS.
pub fn is_temporary(dir: &str) -> bool {
    ["/tmp", "/var/tmp", "/private/tmp", "/var/folders", "/private/var/folders", "/dev/shm"]
        .iter()
        .any(|root| {
            dir == *root || dir.strip_prefix(root).is_some_and(|rest| rest.starts_with('/'))
        })
}

/// The words of a text, for telling whether two say the same: case, punctuation
/// and spacing do not count.
pub fn normalized(text: &str) -> String {
    search::words(text).join(" ")
}

/// A short, stable hash of what an item says (FNV-1a over its normalized text).
pub fn text_hash(title: &str, body: &str, why: Option<&str>) -> String {
    let text = normalized(&format!("{title}\n{body}\n{}", why.unwrap_or("")));
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn said(entry: &Entry) -> String {
    normalized(&format!("{}\n{}", entry.title, entry.body))
}

/// What importing `candidates` from `provider` would do to a memory holding
/// `entries`. `skipped` are the items the provider itself left out.
pub fn plan<'a>(
    provider: &str,
    entries: impl Iterator<Item = &'a Entry> + Clone,
    candidates: Vec<Candidate>,
    skipped: Vec<Skipped>,
    check: impl Fn(&Candidate) -> Result<Candidate, String>,
) -> Plan {
    let mut plan = Plan { provider: provider.to_owned(), add: Vec::new(), skipped };
    // The latest entry made of each item before, by its origin.
    let mut earlier: BTreeMap<&str, &Entry> = BTreeMap::new();
    for entry in entries.clone() {
        let Some(import) = &entry.source.import else { continue };
        if entry.source.provider.as_deref() != Some(provider) {
            continue;
        }
        let slot = earlier.entry(import.origin.as_str()).or_insert(entry);
        if entry.seq > slot.seq {
            *slot = entry;
        }
    }
    let mut taken: HashSet<(Scope, Option<String>, String)> = HashSet::new();
    let mut first_of: BTreeMap<(Scope, Option<String>, String), String> = BTreeMap::new();
    for candidate in candidates {
        let skip = |reason: String| Skipped {
            origin: candidate.origin.clone(),
            title: Some(candidate.title.clone()),
            reason,
        };
        let (scope, project) = match &candidate.target {
            Ok(Target::User) => (Scope::User, None),
            Ok(Target::Project(key)) => (Scope::Project, Some(key.clone())),
            Err(reason) => {
                plan.skipped.push(skip(reason.clone()));
                continue;
            }
        };
        let candidate = match check(&candidate) {
            Ok(candidate) => candidate,
            Err(reason) => {
                plan.skipped.push(skip(reason));
                continue;
            }
        };
        let hash = text_hash(&candidate.title, &candidate.body, candidate.why.as_deref());
        let mut link = Link::New;
        if let Some(before) = earlier.get(candidate.origin.as_str()) {
            let then = before.source.import.as_ref().map(|import| import.hash.as_str());
            if then == Some(hash.as_str()) {
                let reason = if before.is_active() {
                    format!("imported before as {}", before.id)
                } else {
                    format!("imported before as {}, since {}", before.id, before.status.name())
                };
                plan.skipped.push(skip(reason));
                continue;
            }
            let untouched = then
                == Some(text_hash(&before.title, &before.body, before.why.as_deref()).as_str());
            if before.is_active() {
                link = if untouched {
                    Link::Supersedes(before.id.clone())
                } else {
                    Link::Contradicts(before.id.clone())
                };
            }
        }
        let text = normalized(&format!("{}\n{}", candidate.title, candidate.body));
        let same = entries
            .clone()
            .find(|entry| entry.scope == scope && entry.project == project && said(entry) == text);
        if let Some(same) = same {
            let reason = if same.is_active() {
                format!("already in memory as {}", same.id)
            } else {
                format!("{} said it and is {}: not brought back", same.id, same.status.name())
            };
            plan.skipped.push(skip(reason));
            continue;
        }
        let key = (scope, project.clone(), text);
        if !taken.insert(key.clone()) {
            let first = first_of.get(&key).cloned().unwrap_or_default();
            plan.skipped.push(skip(format!("the same as {first}")));
            continue;
        }
        first_of.insert(key, candidate.origin.clone());
        plan.add.push(Planned { candidate, scope, project, link, hash });
    }
    plan
}

impl Plan {
    /// Where the entries go and how many to each: `user` first, then projects.
    pub fn destinations(&self) -> Vec<(String, usize)> {
        let mut counts: BTreeMap<(bool, String), usize> = BTreeMap::new();
        for planned in &self.add {
            let place = planned.project.clone().unwrap_or_else(|| "user".to_owned());
            *counts.entry((planned.project.is_some(), place)).or_default() += 1;
        }
        counts.into_iter().map(|((_, place), count)| (place, count)).collect()
    }

    /// Why items were left out and how many for each reason, reasons that name an
    /// entry or a folder put together.
    pub fn skip_reasons(&self) -> Vec<(String, usize)> {
        let mut counts: BTreeMap<String, usize> = BTreeMap::new();
        for skipped in &self.skipped {
            *counts.entry(reason_kind(&skipped.reason)).or_default() += 1;
        }
        let mut reasons: Vec<(String, usize)> = counts.into_iter().collect();
        reasons.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        reasons
    }

    /// The plan in a few lines, for the CLI.
    pub fn summary(&self, done: bool) -> String {
        let verb = if done { "Imported" } else { "Would import" };
        let mut text = if self.add.is_empty() {
            format!("Nothing new to import from {}", self.provider)
        } else {
            format!("{verb} {} from {}", entries(self.add.len()), self.provider)
        };
        let places = self.destinations();
        if places.is_empty() {
            text.push('.');
        } else {
            let places: Vec<String> =
                places.iter().map(|(place, count)| format!("{count} to {place}")).collect();
            text.push_str(&format!(": {}.", places.join(", ")));
        }
        let replacing = self.add.iter().filter(|p| matches!(p.link, Link::Supersedes(_))).count();
        let disagreeing =
            self.add.iter().filter(|p| matches!(p.link, Link::Contradicts(_))).count();
        if replacing > 0 {
            let verb = if replacing == 1 { "replaces" } else { "replace" };
            text.push_str(&format!(
                " {} {verb} what an earlier import brought: the item changed since.",
                entries(replacing)
            ));
        }
        if disagreeing > 0 {
            let verb = if disagreeing == 1 { "was" } else { "were" };
            text.push_str(&format!(
                " {} changed both there and here, and {verb} kept, marked as contradicting.",
                entries(disagreeing)
            ));
        }
        if !self.skipped.is_empty() {
            let reasons: Vec<String> = self
                .skip_reasons()
                .iter()
                .map(|(reason, count)| format!("{reason} ({count})"))
                .collect();
            text.push_str(&format!(" Left out {}: {}.", self.skipped.len(), reasons.join("; ")));
        }
        text
    }
}

fn entries(count: usize) -> String {
    if count == 1 { "1 entry".to_owned() } else { format!("{count} entries") }
}

/// A reason without what is particular to one item, to count alike ones together.
fn reason_kind(reason: &str) -> String {
    for (prefix, kind) in [
        ("imported before", "imported before"),
        ("already in memory", "already in memory"),
        ("the same as", "repeated in the agent's memory"),
        ("the folder", "about a folder that is gone"),
        ("holds what looks like", "looks like a credential"),
    ] {
        if reason.starts_with(prefix) {
            return kind.to_owned();
        }
    }
    if reason.contains("not brought back") {
        return "retracted or replaced here: not brought back".to_owned();
    }
    reason.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temporary_folders_are_told_apart() {
        for dir in ["/tmp", "/tmp/nix-shell.x/r", "/var/folders/ab/T/x", "/private/tmp/y"] {
            assert!(is_temporary(dir), "{dir}");
        }
        for dir in ["/tmpfiles", "/home/u/tmp", "/work/app"] {
            assert!(!is_temporary(dir), "{dir}");
        }
    }

    #[test]
    fn the_hash_ignores_case_and_punctuation() {
        assert_eq!(text_hash("Run CI.", "", None), text_hash("run ci", "", None));
        assert_ne!(text_hash("Run CI", "", None), text_hash("Run CD", "", None));
    }
}
