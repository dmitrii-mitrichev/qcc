//! Secrets: values the user keeps out of every timeline, log and RPC answer, which
//! agents use without reading them.
//!
//! Only names, scopes and times are domain data. Values live in the daemon's store
//! and pass through [`Redactor`], which puts `[secret:NAME]` where one shows up.

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::ids::ProjectId;

/// Where a secret belongs. A project's secret of a name hides the global one of the
/// same name from the project's threads.
#[derive(
    Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, specta::Type,
)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SecretScope {
    Global,
    Project { project: ProjectId },
}

impl SecretScope {
    /// The scope as a key, unique among all secrets with the name after it.
    pub fn key(&self, name: &str) -> String {
        match self {
            Self::Global => format!("global/{name}"),
            Self::Project { project } => format!("project/{project}/{name}"),
        }
    }
}

impl fmt::Display for SecretScope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Global => f.write_str("global"),
            Self::Project { project } => write!(f, "project {project}"),
        }
    }
}

/// What is known of a secret without its value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct SecretInfo {
    pub name: String,
    pub scope: SecretScope,
    /// Milliseconds since the Unix epoch.
    pub created_at: u64,
    /// When the value was last set.
    pub updated_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum SecretBackendKind {
    /// The system's keyring: Keychain, Secret Service or Credential Manager.
    Keyring,
    /// A file only the user can read, in the daemon's data directory.
    File,
}

/// Where the daemon keeps secret values.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct SecretBackend {
    pub kind: SecretBackendKind,
    /// For people: which keyring, or which file and why not the keyring.
    pub detail: String,
}

/// The longest name a secret may have.
pub const SECRET_NAME_MAX: usize = 128;

/// A secret's name is used as an environment variable: a letter or `_`, then
/// letters, digits and `_`.
pub fn check_secret_name(name: &str) -> Result<(), String> {
    let mut bytes = name.bytes();
    let well_formed = bytes.next().is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && name.len() <= SECRET_NAME_MAX;
    if well_formed {
        Ok(())
    } else {
        Err(format!(
            "{name:?} is not a secret name: use letters, digits and _ (not first), \
             at most {SECRET_NAME_MAX} characters, like GITLAB_TOKEN"
        ))
    }
}

/// The resolution option ids of a secret request: the user stored a value, or said no.
pub const SECRET_STORED: &str = "stored";
pub const SECRET_DECLINED: &str = "declined";

/// Shorter values are not looked for: they would turn up in ordinary text.
pub const REDACT_MIN_LEN: usize = 4;

/// Puts `[secret:NAME]` in place of every secret value in a text.
#[derive(Clone, Default)]
pub struct Redactor {
    /// Longest value first, so a value that contains another one wins.
    secrets: Vec<(String, Vec<u8>)>,
    /// Which bytes some value starts with: everything else is copied at once.
    starts: Box<[bool]>,
}

impl fmt::Debug for Redactor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let names: Vec<&str> = self.secrets.iter().map(|(name, _)| name.as_str()).collect();
        f.debug_struct("Redactor").field("names", &names).finish_non_exhaustive()
    }
}

impl Redactor {
    /// `(name, value)` pairs. A value too short to look for is left out; of names
    /// sharing a value the first one names it.
    pub fn new(secrets: impl IntoIterator<Item = (String, String)>) -> Self {
        let mut kept: Vec<(String, Vec<u8>)> = Vec::new();
        for (name, value) in secrets {
            if value.len() >= REDACT_MIN_LEN && !kept.iter().any(|(_, v)| v == value.as_bytes()) {
                kept.push((name, value.into_bytes()));
            }
        }
        kept.sort_by_key(|(_, value)| std::cmp::Reverse(value.len()));
        let mut starts = vec![false; 256].into_boxed_slice();
        for (_, value) in &kept {
            starts[usize::from(value[0])] = true;
        }
        Self { secrets: kept, starts }
    }

    pub fn is_empty(&self) -> bool {
        self.secrets.is_empty()
    }

    /// The text with values replaced, or `None` when it holds none.
    pub fn redact(&self, text: &str) -> Option<String> {
        if self.is_empty() {
            return None;
        }
        let mut out = Vec::new();
        let (consumed, replaced) = self.scan(text.as_bytes(), false, &mut out);
        debug_assert_eq!(consumed, text.len());
        replaced.then(|| into_text(out))
    }

    /// Replace values in every string of a JSON value, keys included. True if any was.
    pub fn redact_json(&self, value: &mut serde_json::Value) -> bool {
        use serde_json::Value;
        match value {
            Value::String(text) => match self.redact(text) {
                Some(redacted) => {
                    *text = redacted;
                    true
                }
                None => false,
            },
            Value::Array(items) => {
                items.iter_mut().fold(false, |changed, item| self.redact_json(item) | changed)
            }
            Value::Object(map) => {
                let mut changed = false;
                if map.keys().any(|key| self.redact(key).is_some()) {
                    let entries = std::mem::take(map);
                    for (key, value) in entries {
                        map.insert(self.redact(&key).unwrap_or(key), value);
                    }
                    changed = true;
                }
                map.values_mut().fold(changed, |changed, item| self.redact_json(item) | changed)
            }
            Value::Null | Value::Bool(_) | Value::Number(_) => false,
        }
    }

    /// Copy `input` to `out` with values replaced. With `hold`, stop before a tail
    /// that a later chunk could complete into a value. Returns how much was
    /// consumed and whether anything was replaced.
    fn scan(&self, input: &[u8], hold: bool, out: &mut Vec<u8>) -> (usize, bool) {
        if self.is_empty() {
            out.extend_from_slice(input);
            return (input.len(), false);
        }
        let mut replaced = false;
        let mut at = 0;
        while at < input.len() {
            if self.starts[usize::from(input[at])] {
                let rest = &input[at..];
                if let Some((name, value)) =
                    self.secrets.iter().find(|(_, value)| rest.starts_with(value))
                {
                    out.extend_from_slice(b"[secret:");
                    out.extend_from_slice(name.as_bytes());
                    out.push(b']');
                    at += value.len();
                    replaced = true;
                    continue;
                }
                if hold
                    && self
                        .secrets
                        .iter()
                        .any(|(_, value)| value.len() > rest.len() && value.starts_with(rest))
                {
                    return (at, replaced);
                }
            }
            out.push(input[at]);
            at += 1;
        }
        (at, replaced)
    }
}

/// Redacts a stream that arrives in chunks: a value cut in two by a chunk boundary
/// is still found. What might be the start of a value is held back until the next
/// chunk tells, so the output lags by less than the longest value.
#[derive(Default)]
pub struct StreamRedactor {
    held: Vec<u8>,
}

impl StreamRedactor {
    pub fn feed(&mut self, redactor: &Redactor, chunk: &[u8]) -> Vec<u8> {
        self.held.extend_from_slice(chunk);
        let mut out = Vec::with_capacity(self.held.len());
        let (consumed, _) = redactor.scan(&self.held, true, &mut out);
        self.held.drain(..consumed);
        out
    }

    /// The text of a chunk. A cut is only ever made where a value starts, so a chunk
    /// of whole characters comes out as whole characters.
    pub fn feed_text(&mut self, redactor: &Redactor, chunk: &str) -> String {
        into_text(self.feed(redactor, chunk.as_bytes()))
    }

    /// The stream ended: what was held back, redacted.
    pub fn finish(&mut self, redactor: &Redactor) -> Vec<u8> {
        let held = std::mem::take(&mut self.held);
        let mut out = Vec::with_capacity(held.len());
        redactor.scan(&held, false, &mut out);
        out
    }

    pub fn is_holding(&self) -> bool {
        !self.held.is_empty()
    }
}

fn into_text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn redactor() -> Redactor {
        Redactor::new([
            ("TOKEN".to_owned(), "glpat-abc123".to_owned()),
            ("SHORT".to_owned(), "abc".to_owned()),
            ("INNER".to_owned(), "abc123".to_owned()),
            ("SAME".to_owned(), "glpat-abc123".to_owned()),
        ])
    }

    fn stream(redactor: &Redactor, chunks: &[&str]) -> String {
        let mut stream = StreamRedactor::default();
        let mut out = String::new();
        for chunk in chunks {
            out.push_str(&stream.feed_text(redactor, chunk));
        }
        out.push_str(&into_text(stream.finish(redactor)));
        out
    }

    #[test]
    fn names_are_environment_variables() {
        assert!(check_secret_name("GITLAB_TOKEN").is_ok());
        assert!(check_secret_name("_x9").is_ok());
        for bad in ["", "9X", "A-B", "A B", "É", &"A".repeat(SECRET_NAME_MAX + 1)] {
            assert!(check_secret_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn values_are_replaced_by_their_names() {
        let redactor = redactor();
        assert_eq!(
            redactor.redact("push glpat-abc123 and abc123, not abc").as_deref(),
            Some("push [secret:TOKEN] and [secret:INNER], not abc")
        );
        assert_eq!(redactor.redact("nothing here"), None);
        assert!(format!("{redactor:?}").contains("TOKEN"));
        assert!(!format!("{redactor:?}").contains("glpat"));
    }

    #[test]
    fn json_strings_and_keys_are_redacted() {
        let mut value = serde_json::json!({
            "out": ["ok", {"glpat-abc123": "x abc123"}],
            "n": 1,
        });
        assert!(redactor().redact_json(&mut value));
        assert_eq!(
            value,
            serde_json::json!({"out": ["ok", {"[secret:TOKEN]": "x [secret:INNER]"}], "n": 1})
        );
    }

    #[test]
    fn a_value_cut_by_a_chunk_boundary_is_found() {
        let redactor = redactor();
        let text = "token=glpat-abc123; again glpat-abc123.";
        let expected = "token=[secret:TOKEN]; again [secret:TOKEN].";
        // Every way of cutting the text in two, and in single bytes.
        for cut in 0..=text.len() {
            assert_eq!(stream(&redactor, &[&text[..cut], &text[cut..]]), expected, "cut {cut}");
        }
        let bytes: Vec<String> = text.chars().map(String::from).collect();
        let chunks: Vec<&str> = bytes.iter().map(String::as_str).collect();
        assert_eq!(stream(&redactor, &chunks), expected);
    }

    #[test]
    fn a_held_tail_that_is_not_a_value_comes_out() {
        let redactor = redactor();
        let mut stream = StreamRedactor::default();
        assert_eq!(stream.feed_text(&redactor, "see glpat-"), "see ");
        assert!(stream.is_holding());
        assert_eq!(stream.feed_text(&redactor, "xyz"), "glpat-xyz");
        assert_eq!(stream.feed_text(&redactor, "the end glp"), "the end ");
        assert_eq!(into_text(stream.finish(&redactor)), "glp");
    }

    #[test]
    fn a_shorter_value_inside_a_held_tail_is_still_found() {
        let redactor = redactor();
        // `glpat-abc123` cannot be completed after `x`, but `abc123` stands whole.
        assert_eq!(stream(&redactor, &["glpat-abc", "123x"]), "[secret:TOKEN]x");
        assert_eq!(stream(&redactor, &["glpat-", "abc123"]), "[secret:TOKEN]");
        assert_eq!(stream(&redactor, &["glpaT-abc", "123"]), "glpaT-[secret:INNER]");
    }

    #[test]
    fn multibyte_text_stays_whole() {
        let redactor = Redactor::new([("PW".to_owned(), "пароль".to_owned())]);
        let text = "мой пароль — тут";
        for cut in (0..=text.len()).filter(|cut| text.is_char_boundary(*cut)) {
            assert_eq!(stream(&redactor, &[&text[..cut], &text[cut..]]), "мой [secret:PW] — тут");
        }
    }
}
