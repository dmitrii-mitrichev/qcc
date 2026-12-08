//! What the memory keeps: entries, and the events that changed them.

use serde::{Deserialize, Serialize};

pub const DAY_MS: u64 = 24 * 60 * 60 * 1000;

/// Whose an entry is: the user's, wherever they work, or one project's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Scope {
    User,
    Project,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    /// How the user wants the work done: rules, corrections.
    Preference,
    /// Something checkable about the project or the world.
    Fact,
    /// What did not work, and what does.
    Lesson,
    /// A pointer elsewhere: a URL, a dashboard, a ticket.
    Reference,
    /// A topic summed up; written by the consolidator only.
    Summary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Confidence {
    Low,
    Medium,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Active,
    /// Flagged as possibly wrong; kept out of the index.
    Suspect,
    /// Replaced by a newer entry.
    Superseded,
    /// Taken back as wrong.
    Retracted,
    Archived,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Links {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub supersedes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub superseded_by: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contradicts: Vec<String>,
}

/// Who wrote an entry and from where.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// The agent's provider: the thread's, or the one whose memory it was imported
    /// from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    /// The agent's own session it came from, for an imported entry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import: Option<Imported>,
}

/// Where in an agent's own memory an imported entry came from, and what it said
/// there: a later import of the same item finds it by these.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Imported {
    pub origin: String,
    /// A hash of the item's text as imported ([`crate::import::text_hash`]).
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub scope: Scope,
    /// The project key, for an entry of a project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    pub kind: Kind,
    /// One line: what the index shows.
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub body: String,
    /// Why it is so, or how it is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// Files and symbols it relies on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<String>,
    pub confidence: Confidence,
    pub status: Status,
    /// Why it was retracted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default)]
    pub links: Links,
    #[serde(default)]
    pub source: Source,
    /// Milliseconds since the Unix epoch, like every time here.
    pub created_at: u64,
    pub updated_at: u64,
    /// When it stopped being true: replaced or taken back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invalid_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirmed_at: Option<u64>,
    #[serde(default)]
    pub confirmations: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used_at: Option<u64>,
    #[serde(default)]
    pub uses: u32,
    /// When the entry is worth checking again, if ever.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_after: Option<u64>,
    /// The event that made it what it is: the journal is replayed past it.
    #[serde(default)]
    pub seq: u64,
}

impl Entry {
    /// What its text says, for search and for spotting duplicates.
    pub fn text(&self) -> String {
        let mut text = format!("{}\n{}", self.title, self.body);
        if let Some(why) = &self.why {
            text.push('\n');
            text.push_str(why);
        }
        text
    }

    pub fn is_active(&self) -> bool {
        self.status == Status::Active
    }
}

/// When an entry of `kind` is worth checking again.
pub fn review_after(kind: Kind, now: u64) -> Option<u64> {
    match kind {
        Kind::Fact => Some(now + 90 * DAY_MS),
        Kind::Lesson => Some(now + 180 * DAY_MS),
        Kind::Preference | Kind::Reference | Kind::Summary => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", tag = "action", content = "event")]
pub enum Action {
    Saved,
    Updated,
    Confirmed,
    Retracted,
    Restored,
    /// Took back the event with this number.
    Undone(u64),
    /// Brought in from an agent's own memory.
    Imported,
}

/// One entry as an event found and left it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    /// Absent for an entry the event made.
    pub before: Option<Entry>,
    pub after: Entry,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Event {
    pub seq: u64,
    pub at: u64,
    #[serde(flatten)]
    pub action: Action,
    /// The thread whose agent did it; absent for the user at a terminal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub changes: Vec<Change>,
}

macro_rules! names {
    ($ty:ty { $($variant:ident = $name:literal),+ $(,)? }) => {
        impl $ty {
            pub const NAMES: &'static [&'static str] = &[$($name),+];

            pub fn name(self) -> &'static str {
                match self { $(Self::$variant => $name),+ }
            }

            pub fn parse(text: &str) -> Result<Self, String> {
                match text.trim().to_ascii_lowercase().as_str() {
                    $($name => Ok(Self::$variant),)+
                    other => Err(format!(
                        "{other:?} is not one of {}",
                        Self::NAMES.join(", ")
                    )),
                }
            }
        }
    };
}

names!(Scope { User = "user", Project = "project" });
names!(Kind {
    Preference = "preference",
    Fact = "fact",
    Lesson = "lesson",
    Reference = "reference",
    Summary = "summary",
});
names!(Confidence { Low = "low", Medium = "medium", High = "high" });
names!(Status {
    Active = "active",
    Suspect = "suspect",
    Superseded = "superseded",
    Retracted = "retracted",
    Archived = "archived",
});
