use qcc_plugin_sdk::types::{AgentSkill, Outcome, SkillOrigin};
use serde_json::{Value, json};

use crate::probe::{self, ListProbe};

/// With `cwd`, the project's skills there are listed too.
pub fn requests(cwd: Option<&str>) -> Vec<String> {
    match cwd {
        Some(cwd) => probe::requests_with("skills/list", json!({ "cwds": [cwd] })),
        None => probe::requests("skills/list"),
    }
}

pub fn probe() -> ListProbe {
    ListProbe { what: "skills", parse: |result| Outcome::Skills(parse(&result["data"])) }
}

fn parse(entries: &Value) -> Vec<AgentSkill> {
    let mut skills: Vec<AgentSkill> = Vec::new();
    let entries = entries.as_array().map(Vec::as_slice).unwrap_or_default();
    for skill in entries.iter().flat_map(|entry| entry["skills"].as_array().into_iter().flatten()) {
        let Some(name) = skill["name"].as_str() else { continue };
        if skill["enabled"] == false {
            continue;
        }
        let path = skill["path"].as_str().map(str::to_owned);
        if skills.iter().any(|known| known.name == name && known.path == path) {
            continue;
        }
        skills.push(AgentSkill {
            name: name.to_owned(),
            description: skill["description"].as_str().unwrap_or("").to_owned(),
            source: skill["scope"].as_str().map(str::to_owned),
            path,
            origin: origin(skill["scope"].as_str()),
        });
    }
    skills.sort_by(|a, b| {
        let rank = |skill: &AgentSkill| scope_rank(skill.source.as_deref());
        rank(a).cmp(&rank(b)).then_with(|| a.name.cmp(&b.name))
    });
    skills
}

/// The user's own first, then the repository's, an administrator's, any other, Codex's own last.
fn scope_rank(scope: Option<&str>) -> u8 {
    match scope {
        Some("user") => 0,
        Some("repo") => 1,
        Some("admin") => 2,
        Some("system") => 4,
        _ => 3,
    }
}

/// Codex's own skills have the scope `system`; `user`, `repo` and `admin` are the user's.
fn origin(scope: Option<&str>) -> SkillOrigin {
    if scope == Some("system") { SkillOrigin::BuiltIn } else { SkillOrigin::Installed }
}

#[cfg(test)]
mod tests {
    use qcc_plugin_sdk::stdio::ProbeParser;
    use serde_json::json;

    use super::*;
    use crate::probe::LIST_ID;

    #[test]
    fn reads_the_enabled_skills_once() {
        let skill = |name: &str, enabled: bool| {
            json!({"name": name, "description": "D", "path": format!("/s/{name}/SKILL.md"),
                   "scope": "user", "enabled": enabled})
        };
        let line = json!({"id": LIST_ID, "result": {"data": [
            {"cwd": "/a", "skills": [skill("tdd", true), skill("off", false)]},
            {"cwd": "/b", "skills": [skill("tdd", true)]},
        ]}});
        let Some(Ok(Outcome::Skills(skills))) = probe().on_line(&line.to_string()) else {
            panic!("no skills");
        };
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].name, "tdd");
        assert_eq!(skills[0].source.as_deref(), Some("user"));
        assert_eq!(skills[0].path.as_deref(), Some("/s/tdd/SKILL.md"));
        assert_eq!(skills[0].origin, SkillOrigin::Installed);
    }

    #[test]
    fn the_system_scope_is_built_in() {
        let line = json!({"id": LIST_ID, "result": {"data": [{"cwd": "/a", "skills": [
            {"name": "imagegen", "description": "D", "scope": "system", "enabled": true},
            {"name": "policy", "description": "D", "scope": "admin", "enabled": true},
        ]}]}});
        let Some(Ok(Outcome::Skills(skills))) = probe().on_line(&line.to_string()) else {
            panic!("no skills");
        };
        let origins: Vec<_> = skills.iter().map(|s| s.origin).collect();
        assert_eq!(origins, [SkillOrigin::Installed, SkillOrigin::BuiltIn]);
    }

    #[test]
    fn lists_the_users_then_the_repos_then_an_administrators() {
        let skill =
            |name: &str, scope: &str| json!({"name": name, "description": "D", "scope": scope});
        let line = json!({"id": LIST_ID, "result": {"data": [{"cwd": "/a", "skills": [
            skill("imagegen", "system"), skill("policy", "admin"), skill("lint", "repo"),
            skill("zeta", "user"), skill("alpha", "user"),
        ]}]}});
        let Some(Ok(Outcome::Skills(skills))) = probe().on_line(&line.to_string()) else {
            panic!("no skills");
        };
        let names: Vec<_> = skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["alpha", "zeta", "lint", "policy", "imagegen"]);
    }
}
