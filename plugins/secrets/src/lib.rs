//! Secrets live in the daemon and are used through the `qcc secret` CLI; this
//! plugin only tells agents how, with the `qcc-secrets` skill.

use qcc_plugin_sdk::prelude::*;

const SKILL_NAME: &str = "qcc-secrets";
const SKILL_BODY: &str = include_str!("../SKILL.md");

#[derive(Default)]
struct Secrets;

impl Plugin for Secrets {
    fn skills(&self) -> Vec<SkillInfo> {
        vec![SkillInfo {
            name: SKILL_NAME.into(),
            description: "How to use API tokens, passwords and other secrets the user keeps \
                          in qcc without seeing them: run a command with them in its \
                          environment, list them, or ask the user for a missing one. Read it \
                          before a task needs a credential, and never ask the user to paste \
                          one into the chat."
                .into(),
            body: SKILL_BODY.into(),
            on_request: false,
        }]
    }
}

qcc_plugin_sdk::export_plugin!(Secrets);
