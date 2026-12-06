use std::path::Path;

use qcc_domain::SkillRef;
use qcc_protocol::jsonrpc::{RpcError, codes};
use qcc_protocol::methods::{
    SkillFile, SkillListResult, SkillReadParams, SkillReadResult, SkillStatus, ThreadResult,
    ThreadSetSkillParams,
};

use super::files::{DEFAULT_TEXT_BYTES, invalid, read_file};
use super::{Core, Responder, now_ms, thread_not_found};
use crate::paths::{slashed, walker};
use crate::plugins::OfferedSkill;

/// The most files of a skill's folder `skill.read` lists.
const MAX_SKILL_FILES: usize = 200;

/// How deep into a skill's folder `skill.read` looks.
const MAX_SKILL_DEPTH: usize = 4;

const SKILL_FILE: &str = "SKILL.md";

impl Core {
    fn skill_switched_off(&self, name: &str) -> bool {
        self.settings.skills.get(name).is_some_and(|settings| settings.disabled)
    }

    fn takes(&self, skill: &OfferedSkill, enabled: &[String], disabled: &[String]) -> bool {
        let name = &skill.reference.name;
        !self.skill_switched_off(name)
            && if skill.on_request { enabled.contains(name) } else { !disabled.contains(name) }
    }

    pub(super) fn session_skills(&self, enabled: &[String], disabled: &[String]) -> Vec<SkillRef> {
        self.skills
            .iter()
            .filter(|skill| self.takes(skill, enabled, disabled))
            .map(|skill| skill.reference.clone())
            .collect()
    }

    pub(super) fn check_skills<'a>(
        &self,
        names: impl IntoIterator<Item = &'a String>,
    ) -> Result<(), RpcError> {
        for name in names {
            if !self.skills.iter().any(|skill| &skill.reference.name == name) {
                return Err(RpcError::new(
                    codes::INVALID_PARAMS,
                    format!(
                        "no plugin offers a skill called {name:?}; `qcc skill list` lists them"
                    ),
                ));
            }
        }
        Ok(())
    }

    pub(super) fn skill_list(&self) -> SkillListResult {
        let mut skills: Vec<SkillStatus> = self
            .skills
            .iter()
            .map(|skill| SkillStatus {
                name: skill.reference.name.clone(),
                description: skill.reference.description.clone(),
                plugin: skill.plugin.clone(),
                on_request: skill.on_request,
                disabled: self.skill_switched_off(&skill.reference.name),
                path: skill.reference.path.clone(),
            })
            .collect();
        skills.sort_by(|a, b| a.name.cmp(&b.name));
        SkillListResult { skills }
    }

    /// Off the core task: it reads files.
    pub(super) fn skill_read(&self, p: SkillReadParams, responder: Responder) {
        let path = match self.known_skill(&p) {
            Ok(path) => path,
            Err(error) => return responder.reply::<SkillReadResult>(Err(error)),
        };
        tokio::task::spawn_blocking(move || responder.reply(read_skill(&path, p.file.as_deref())));
    }

    /// Only the files of skills a plugin offers or an agent reported are read, so
    /// `skill.read` cannot be pointed at any file on the disk.
    fn known_skill(&self, p: &SkillReadParams) -> Result<String, RpcError> {
        match (&p.name, &p.path) {
            (Some(name), None) => self
                .skills
                .iter()
                .find(|skill| &skill.reference.name == name)
                .map(|skill| skill.reference.path.clone())
                .ok_or_else(|| {
                    invalid(format!(
                        "no plugin offers a skill called {name:?}; `qcc skill list` lists them"
                    ))
                }),
            (None, Some(path)) => {
                let plugins = self.skills.iter().any(|skill| &skill.reference.path == path);
                let agents = self
                    .agent_skills
                    .values()
                    .flatten()
                    .any(|skill| skill.path.as_ref() == Some(path));
                if (plugins || agents) && path.ends_with(".md") {
                    Ok(path.clone())
                } else {
                    Err(invalid(format!("no agent reported a skill at {path}")))
                }
            }
            _ => Err(invalid("name a skill by its name or by its path, not both")),
        }
    }

    pub(super) fn thread_set_skill(
        &mut self,
        p: ThreadSetSkillParams,
    ) -> Result<ThreadResult, RpcError> {
        let ThreadSetSkillParams { thread_id, skill: name, enabled } = p;
        self.check_skills([&name])?;
        self.check_open(&thread_id)?;
        let thread =
            self.supervisor.thread(&thread_id).ok_or_else(|| thread_not_found(&thread_id))?;
        let skill = self
            .skills
            .iter()
            .find(|skill| skill.reference.name == name)
            .cloned()
            .expect("checked above");
        let had = self.takes(&skill, &thread.skills_enabled, &thread.skills_disabled);
        // A skill every session gets is switched by leaving it out; one offered on
        // request by asking for it. Either way the other list forgets it.
        let mut on: Vec<String> =
            thread.skills_enabled.iter().filter(|n| **n != name).cloned().collect();
        let mut off: Vec<String> =
            thread.skills_disabled.iter().filter(|n| **n != name).cloned().collect();
        match (skill.on_request, enabled) {
            (true, true) => on.push(name.clone()),
            (false, false) => off.push(name.clone()),
            (true, false) | (false, true) => {}
        }
        let has = self.takes(&skill, &on, &off);
        let engine =
            self.supervisor.engine(&thread_id).map_err(|_| thread_not_found(&thread_id))?;
        let events = engine.set_skills(on, off, now_ms());
        self.commit(events);
        // A running session hears of a skill it can use now with the next message;
        // one it should stop using is left to the next session, which is not told
        // of it at all: what the agent has already read cannot be taken back.
        if has && !had {
            let SkillRef { name, description, path } = skill.reference;
            self.add_note(
                &thread_id,
                format!(
                    "qcc now offers the skill {name}: {description} It is instructions kept in \
                     {path}; when a task matches, read the file first and follow it."
                ),
            );
        }
        self.thread_result(&thread_id)
    }
}

/// A skill is its `SKILL.md` and whatever else its folder holds; a skill kept as a
/// single markdown file (as opencode allows) is that file alone.
fn read_skill(path: &str, file: Option<&str>) -> Result<SkillReadResult, RpcError> {
    let not_found = || invalid(format!("{path} does not exist"));
    let skill = Path::new(path).canonicalize().map_err(|_| not_found())?;
    let own = skill.file_name().and_then(|name| name.to_str()).ok_or_else(not_found)?.to_owned();
    let dir = skill.parent().ok_or_else(not_found)?;
    let alone = own != SKILL_FILE;
    let asked = file.unwrap_or(&own);
    if alone && asked != own {
        return Err(invalid(format!("{path} is a skill of one file")));
    }
    let read = read_file(dir, asked, DEFAULT_TEXT_BYTES)?;
    let (files, incomplete) = if alone {
        (vec![SkillFile { path: own, size: read.size }], false)
    } else {
        skill_files(dir)
    };
    Ok(SkillReadResult { path: path.to_owned(), file: read, files, incomplete })
}

fn skill_files(dir: &Path) -> (Vec<SkillFile>, bool) {
    let mut files = Vec::new();
    let mut incomplete = false;
    for entry in walker(dir).max_depth(Some(MAX_SKILL_DEPTH)).build().flatten() {
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let Ok(relative) = entry.path().strip_prefix(dir) else { continue };
        let Some(relative) = relative.to_str() else { continue };
        if files.len() == MAX_SKILL_FILES {
            incomplete = true;
            break;
        }
        let size = entry.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        files.push(SkillFile { path: slashed(relative), size });
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    (files, incomplete)
}

#[cfg(test)]
mod tests {
    use qcc_protocol::methods::FileContent;

    use super::*;

    #[test]
    fn a_skill_is_read_with_the_files_of_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let skill = dir.path().join("tdd");
        std::fs::create_dir_all(skill.join("scripts")).unwrap();
        std::fs::write(skill.join("SKILL.md"), "---\nname: tdd\n---\nTest first.").unwrap();
        std::fs::write(skill.join("scripts/run.sh"), "echo").unwrap();
        std::fs::write(dir.path().join("secret"), "s").unwrap();
        let path = skill.join("SKILL.md").display().to_string();

        let read = read_skill(&path, None).unwrap();
        assert!(
            matches!(&read.file.content, FileContent::Text { text } if text.ends_with("Test first."))
        );
        let files: Vec<_> = read.files.iter().map(|file| file.path.as_str()).collect();
        assert_eq!(files, ["SKILL.md", "scripts/run.sh"]);

        let script = read_skill(&path, Some("scripts/run.sh")).unwrap();
        assert_eq!(script.file.path, "scripts/run.sh");
        assert!(
            read_skill(&path, Some("../secret")).is_err(),
            "a file outside the folder is refused"
        );
    }

    #[test]
    fn a_skill_of_one_file_has_no_other_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("tdd.md"), "Test first.").unwrap();
        std::fs::write(dir.path().join("other.md"), "Other.").unwrap();
        let path = dir.path().join("tdd.md").display().to_string();

        let read = read_skill(&path, None).unwrap();
        let files: Vec<_> = read.files.iter().map(|file| file.path.as_str()).collect();
        assert_eq!(files, ["tdd.md"]);
        assert!(read_skill(&path, Some("other.md")).is_err());
    }
}
