//! Skills Claude Code finds by itself: `reload_skills` answers with the same list
//! `/skills` shows.

use qcc_plugin_sdk::types::{AgentSkill, Outcome, SkillOrigin};
use serde_json::Value;

use crate::probe::{self, ControlProbe};

const REQUEST_ID: &str = "qcc-skills";

/// `initialize` must come first.
pub fn requests() -> Vec<String> {
    vec![
        probe::request("qcc-initialize", "initialize"),
        probe::request(REQUEST_ID, "reload_skills"),
    ]
}

pub fn probe() -> ControlProbe {
    ControlProbe {
        request_id: REQUEST_ID,
        what: "skills",
        parse: |response| Outcome::Skills(parse(&response["skills"])),
    }
}

/// Claude Code says where a skill is from at the end of its description:
/// `… (user)`, `… (claude.ai sync)`.
fn parse(skills: &Value) -> Vec<AgentSkill> {
    let entries = skills.as_array().map(Vec::as_slice).unwrap_or_default();
    let mut skills: Vec<AgentSkill> = entries
        .iter()
        .filter_map(|entry| {
            let name = entry["name"].as_str()?.to_owned();
            let text = entry["description"].as_str().unwrap_or("").trim();
            let (description, source) = match text
                .strip_suffix(')')
                .and_then(|t| t.rsplit_once(" ("))
            {
                Some((description, source)) => (description.to_owned(), Some(source.to_owned())),
                None => (text.to_owned(), None),
            };
            let path = conventional_path(&name, source.as_deref());
            // Skills Claude Code ships are marked `builtin`; the user's, the project's, its
            // plugins' and the ones synced from claude.ai are not.
            let origin = if entry["builtin"] == true {
                SkillOrigin::BuiltIn
            } else {
                SkillOrigin::Installed
            };
            Some(AgentSkill { name, description, source, path, origin })
        })
        .collect();
    skills.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.name.cmp(&b.name)));
    skills
}

/// The user's own first, then the project's, the plugins', the ones synced from claude.ai,
/// any without a source, Claude Code's own last.
fn rank(skill: &AgentSkill) -> u8 {
    if skill.origin == SkillOrigin::BuiltIn {
        return 5;
    }
    match skill.source.as_deref() {
        Some("user") => 0,
        Some("project") => 1,
        Some("claude.ai sync") => 3,
        Some(_) => 2,
        None => 4,
    }
}

/// Claude Code does not say where a skill's file is. Its own folders keep a skill as
/// `<name>/SKILL.md`, so the user's and the project's are found there; a plugin's
/// (`plugin:name`) and a synced one are not.
fn conventional_path(name: &str, source: Option<&str>) -> Option<String> {
    if name.contains([':', '/', '\\']) || name.starts_with('.') {
        return None;
    }
    match source? {
        "user" => Some(format!("~/.claude/skills/{name}/SKILL.md")),
        "project" => Some(format!(".claude/skills/{name}/SKILL.md")),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use qcc_plugin_sdk::stdio::ProbeParser;
    use serde_json::json;

    use super::*;

    #[test]
    fn reads_the_skills_and_where_each_is_from() {
        let line = json!({"type": "control_response", "response": {
        "subtype": "success", "request_id": REQUEST_ID,
        "response": {"skills": [
            {"name": "tdd", "description": "Test first. (user)", "argumentHint": ""},
            {"name": "docs", "description": "Write docs (claude.ai sync)"},
            {"name": "bare", "description": "No source"},
            {"name": "loop", "description": "Run it again", "builtin": true},
        ]}}});
        let Some(Ok(Outcome::Skills(skills))) = probe().on_line(&line.to_string()) else {
            panic!("no skills");
        };
        let summary: Vec<_> = skills
            .iter()
            .map(|s| (s.name.as_str(), s.description.as_str(), s.source.as_deref()))
            .collect();
        assert_eq!(
            summary,
            [
                ("tdd", "Test first.", Some("user")),
                ("docs", "Write docs", Some("claude.ai sync")),
                ("bare", "No source", None),
                ("loop", "Run it again", None),
            ]
        );
        let paths: Vec<_> = skills.iter().map(|s| s.path.as_deref()).collect();
        assert_eq!(paths, [Some("~/.claude/skills/tdd/SKILL.md"), None, None, None]);
        let origins: Vec<_> = skills.iter().map(|s| s.origin).collect();
        let installed = SkillOrigin::Installed;
        assert_eq!(origins, [installed, installed, installed, SkillOrigin::BuiltIn]);
    }

    #[test]
    fn waits_for_its_own_answer() {
        let other = json!({"type": "control_response", "response": {
            "subtype": "success", "request_id": "qcc-initialize", "response": {}}});
        assert!(probe().on_line(&other.to_string()).is_none());
    }

    #[test]
    fn lists_the_users_first_and_its_own_last() {
        let line = json!({"type": "control_response", "response": {
        "subtype": "success", "request_id": REQUEST_ID,
        "response": {"skills": [
            {"name": "loop", "description": "Again", "builtin": true},
            {"name": "pdf", "description": "PDF (claude.ai sync)"},
            {"name": "zeta", "description": "Z (user)"},
            {"name": "lint", "description": "L (project)"},
            {"name": "deploy", "description": "D (ops-plugin)"},
            {"name": "alpha", "description": "A (user)"},
        ]}}});
        let Some(Ok(Outcome::Skills(skills))) = probe().on_line(&line.to_string()) else {
            panic!("no skills");
        };
        let names: Vec<_> = skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["alpha", "zeta", "lint", "deploy", "pdf", "loop"]);
    }
}
