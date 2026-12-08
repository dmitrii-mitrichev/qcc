//! What agents keep in their own memory, as their providers read it for a plugin
//! to take over.

use serde::{Deserialize, Serialize};

/// What an item is, sorted the way the qcc memory plugin sorts its entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MemoryKind {
    Preference,
    Fact,
    Lesson,
    Reference,
}

/// One item of an agent's own memory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeMemoryItem {
    /// Where it is in the agent's memory, the same on every read while it stays:
    /// a file under the home folder (`~/…`), and a place in it (`#<section>/<n>`).
    pub origin: String,
    pub kind: MemoryKind,
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// The folder it is about; absent for one that holds for the user everywhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dir: Option<String>,
    /// When `dir` is gone, it still holds for the user.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub user_without_dir: bool,
    /// Milliseconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
}

/// Something in the agent's memory the provider made no item of, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeMemorySkip {
    pub origin: String,
    pub reason: String,
}

/// What a provider read of its agent's memory.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeMemoryReport {
    pub items: Vec<NativeMemoryItem>,
    pub skipped: Vec<NativeMemorySkip>,
}
