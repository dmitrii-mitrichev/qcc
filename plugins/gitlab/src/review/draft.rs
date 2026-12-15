//! What the user wants to write to GitLab, kept until they confirm it: nothing the
//! review writes leaves the plugin before that.

use serde::{Deserialize, Serialize};

use super::api::Mr;
use super::diff::{self, Side};

/// A line of a file's diff, as GitLab positions a comment on it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineTarget {
    pub old_path: String,
    pub new_path: String,
    pub side: Side,
    /// Set for a removed or an unchanged line.
    pub old_line: Option<u32>,
    /// Set for an added or an unchanged line.
    pub new_line: Option<u32>,
    /// The line's text when the draft was made, to find it by when the code moves.
    pub quote: String,
}

impl LineTarget {
    pub fn path(&self) -> &str {
        if self.new_path.is_empty() { &self.old_path } else { &self.new_path }
    }

    /// The number the user sees: on the side the comment counts on.
    pub fn line(&self) -> Option<u32> {
        match self.side {
            Side::Old => self.old_line,
            Side::New => self.new_line,
        }
    }

    pub fn place(&self) -> String {
        match (self.side, self.line()) {
            (Side::Old, Some(line)) => format!("{}:{line} (removed line)", self.path()),
            (_, Some(line)) => format!("{}:{line}", self.path()),
            _ => self.path().to_owned(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
    Line(LineTarget),
    /// A comment on the merge request as a whole.
    General,
    Reply {
        discussion: String,
        /// Whose thread it is and how it begins, to show in the list.
        about: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Draft {
    pub id: u32,
    pub kind: Kind,
    pub text: String,
    /// The head of the merge request the draft was anchored to.
    pub head: Option<String>,
    /// The line it was on is no longer in the diff: it cannot be posted there.
    #[serde(default)]
    pub outdated: bool,
}

impl Draft {
    /// What the draft is, in a line.
    pub fn summary(&self) -> String {
        match &self.kind {
            Kind::Line(target) => format!("on {}", target.place()),
            Kind::General => "on the merge request".to_owned(),
            Kind::Reply { about, .. } => format!("reply to {about}"),
        }
    }
}

/// The drafts after the merge request moved to `mr` with `files`: a line comment
/// whose line changed number follows its text, one whose text is gone becomes
/// outdated (and is only ever posted as a general comment). Returns how many moved
/// or went adrift.
pub fn reanchor(drafts: &mut [Draft], mr: &Mr, files: &[super::api::File]) -> usize {
    let Some(head) = mr.head() else { return 0 };
    let mut changed = 0;
    for draft in drafts.iter_mut() {
        let Kind::Line(target) = &mut draft.kind else { continue };
        if draft.head.as_deref() == Some(head) && !draft.outdated {
            continue;
        }
        let file = files.iter().find(|file| {
            file.new_path == target.new_path || (file.old_path == target.old_path && file.renamed)
        });
        let was = target.line().unwrap_or(0);
        let found = file.and_then(|file| {
            let still = target.line().and_then(|n| diff::find(&file.rows, target.side, n));
            let line = match still {
                Some(line) if line.text == target.quote => Some(line),
                _ => diff::find_moved(&file.rows, target.side, was, &target.quote),
            };
            line.map(|line| (file, line.clone()))
        });
        match found {
            Some((file, line)) => {
                target.old_path = file.old_path.clone();
                target.new_path = file.new_path.clone();
                target.old_line = line.old;
                target.new_line = line.new;
                draft.outdated = false;
            }
            None => draft.outdated = true,
        }
        draft.head = Some(head.to_owned());
        changed += 1;
    }
    changed
}

/// What a draft says when it cannot be placed on its line any more: the place and
/// the code, then the text, for a general comment.
pub fn adrift_text(target: &LineTarget, text: &str) -> String {
    format!(
        "On `{}` (the line is no longer in the diff):\n\n    {}\n\n{text}",
        target.place(),
        target.quote
    )
}
