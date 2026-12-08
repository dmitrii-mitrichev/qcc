//! What Codex keeps in its own memory, read for qcc to take over.
//!
//! Codex keeps one memory for the user, `~/.codex/memories/`, and sums it up in
//! `MEMORY.md`: blocks `# Task Group: <topic>` with an `applies_to: cwd=<folder>;
//! reuse_rule=<when to rely on it>` line, and in each the sections `## User
//! preferences`, `## Reusable knowledge` and others, of bullet points. Only those
//! two sections are taken: the rest is about single tasks. The raw material Codex
//! made `MEMORY.md` from (`raw_memories.md`, `rollout_summaries/`) is left alone.

use qcc_plugin_sdk::files::{self, Root};
use qcc_plugin_sdk::types::{MemoryKind, NativeMemoryItem, NativeMemoryReport, NativeMemorySkip};

pub const MEMORY: &str = ".codex/memories/MEMORY.md";
/// A title is the first sentence, cut to this many characters.
const TITLE_MAX: usize = 120;
/// Codex lists many keywords per task; a few say what a group is about.
const TAGS_MAX: usize = 5;

pub fn read_host() -> NativeMemoryReport {
    match files::read(&Root::Home, MEMORY) {
        Ok(Some(text)) => parse(&text),
        Ok(None) => NativeMemoryReport { items: Vec::new(), skipped: Vec::new() },
        Err(error) => NativeMemoryReport {
            items: Vec::new(),
            skipped: vec![NativeMemorySkip { origin: format!("~/{MEMORY}"), reason: error }],
        },
    }
}

#[derive(Default)]
struct Group {
    topic: String,
    cwd: Option<String>,
    reuse: Option<String>,
    tags: Vec<String>,
    /// `(section, kind, the bullets)`.
    sections: Vec<(String, MemoryKind, Vec<String>)>,
}

pub fn parse(text: &str) -> NativeMemoryReport {
    let mut report = NativeMemoryReport { items: Vec::new(), skipped: Vec::new() };
    for group in groups(text) {
        let base = format!("~/{MEMORY}#{}", group.topic);
        if group.cwd.is_none() {
            report.skipped.push(NativeMemorySkip {
                origin: base.clone(),
                reason: "the group names no folder (applies_to: cwd=)".into(),
            });
            continue;
        }
        for (section, kind, bullets) in &group.sections {
            for (index, bullet) in bullets.iter().enumerate() {
                let text = strip_task_marks(bullet);
                if text.is_empty() {
                    continue;
                }
                let title = first_sentence(&text);
                let body = if title == text { String::new() } else { text.clone() };
                report.items.push(NativeMemoryItem {
                    origin: format!("{base}/{section}/{}", index + 1),
                    kind: *kind,
                    title,
                    body,
                    why: group.reuse.clone(),
                    tags: group.tags.clone(),
                    dir: group.cwd.clone(),
                    // A preference learnt in a folder since gone still says how
                    // the user works.
                    user_without_dir: *kind == MemoryKind::Preference,
                    created_at: None,
                    session: None,
                });
            }
        }
    }
    report
}

fn groups(text: &str) -> Vec<Group> {
    let mut groups: Vec<Group> = Vec::new();
    // The `##`/`###` heading the lines below belong to.
    let mut heading = String::new();
    for line in text.lines() {
        if let Some(topic) = line.strip_prefix("# Task Group:") {
            groups.push(Group { topic: topic.trim().to_owned(), ..Group::default() });
            heading.clear();
            continue;
        }
        let Some(group) = groups.last_mut() else { continue };
        if let Some(rest) = line.strip_prefix("applies_to:") {
            for part in rest.split(';') {
                let part = part.trim();
                if let Some(cwd) = part.strip_prefix("cwd=") {
                    group.cwd = cwd
                        .split([',', ' '])
                        .map(str::trim)
                        .find(|path| path.starts_with('/'))
                        .map(|path| path.trim_end_matches('/').to_owned())
                        .filter(|path| !path.is_empty());
                } else if let Some(rule) = part.strip_prefix("reuse_rule=") {
                    group.reuse = Some(rule.trim().to_owned()).filter(|rule| !rule.is_empty());
                }
            }
            continue;
        }
        if line.starts_with("##") {
            heading = line.trim_start_matches('#').trim().to_owned();
            let section = match heading.as_str() {
                "User preferences" => Some(("preferences", MemoryKind::Preference)),
                "Reusable knowledge" => Some(("knowledge", MemoryKind::Fact)),
                _ => None,
            };
            if let Some((name, kind)) = section {
                group.sections.push((name.to_owned(), kind, Vec::new()));
            }
            continue;
        }
        let bullet = line.strip_prefix("- ");
        let continued = !line.trim().is_empty() && line.starts_with([' ', '\t']);
        match heading.as_str() {
            "keywords" => {
                if let Some(words) = bullet {
                    for word in words.split(',').map(str::trim).filter(|word| !word.is_empty()) {
                        if group.tags.len() < TAGS_MAX && !group.tags.iter().any(|t| t == word) {
                            group.tags.push(word.to_owned());
                        }
                    }
                }
            }
            "User preferences" | "Reusable knowledge" => {
                let Some((_, _, bullets)) = group.sections.last_mut() else { continue };
                if let Some(text) = bullet {
                    bullets.push(text.trim().to_owned());
                } else if continued && let Some(last) = bullets.last_mut() {
                    last.push(' ');
                    last.push_str(line.trim());
                }
            }
            _ => {}
        }
    }
    groups
}

/// The text without the `[Task 1]`, `[Task 1, Task 2]` marks Codex puts after
/// points, wherever a continued point left them.
fn strip_task_marks(text: &str) -> String {
    let mut text = text.to_owned();
    while let Some(open) = text.find("[Task") {
        let Some(close) = text[open..].find(']') else { break };
        text.replace_range(open..open + close + 1, "");
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Up to the end of the first sentence, at most [`TITLE_MAX`] characters.
fn first_sentence(text: &str) -> String {
    let end = text.find(". ").map_or(text.len(), |index| index + 1);
    let sentence = &text[..end];
    if sentence.chars().count() <= TITLE_MAX {
        return sentence.trim().to_owned();
    }
    let cut: String = sentence.chars().take(TITLE_MAX).collect();
    let cut = match cut.rfind(' ') {
        Some(space) if space > TITLE_MAX / 2 => &cut[..space],
        _ => &cut,
    };
    format!("{}…", cut.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn points_lose_their_task_marks_and_get_a_title() {
        assert_eq!(strip_task_marks("Run the check. [Task 1] [Task 2, Task 3]"), "Run the check.");
        assert_eq!(strip_task_marks("See [docs] here"), "See [docs] here");
        assert_eq!(first_sentence("One thing. Then more."), "One thing.");
        assert_eq!(first_sentence("No full stop"), "No full stop");
        let long = "word ".repeat(40);
        let title = first_sentence(long.trim());
        assert!(title.ends_with('…') && title.chars().count() <= TITLE_MAX + 1, "{title}");
    }
}
