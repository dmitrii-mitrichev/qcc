//! Offers agents the `qcc-plugins` skill: how to write, build, install and reload a
//! third-party qcc plugin, for users who have no qcc sources at hand.

use qcc_plugin_sdk::prelude::*;

const SKILL_NAME: &str = "qcc-plugins";
const SKILL_BODY: &str = include_str!("../SKILL.md");
const MANIFEST: &str = include_str!("../plugin.toml");

/// The skill pins the SDK to the release the user runs and names the plugin API it
/// implements. Both come from this build, so the text cannot fall behind a release:
/// the product version is the workspace's, and the API is the one this plugin's own
/// manifest must state to be loaded at all.
fn skill_body() -> String {
    SKILL_BODY.replace("{qcc_version}", env!("CARGO_PKG_VERSION")).replace("{api}", api_version())
}

fn api_version() -> &'static str {
    MANIFEST
        .lines()
        .find_map(|line| line.strip_prefix("api = "))
        .map(|value| value.trim().trim_matches('"'))
        .expect("plugin.toml states its api")
}

#[derive(Default)]
struct PluginDev;

impl Plugin for PluginDev {
    fn skills(&self) -> Vec<SkillInfo> {
        vec![SkillInfo {
            name: SKILL_NAME.into(),
            description: "How to write, build, install and reload a plugin for qcc itself: a \
                          Rust WebAssembly component that adds commands, tabs, panels, \
                          settings, agents or automations to qcc. Read it when the user asks \
                          for a qcc plugin or a new tab, panel, command or setting in qcc; it \
                          is not about plugins of Claude Code or other agents."
                .into(),
            body: skill_body(),
            on_request: false,
        }]
    }
}

qcc_plugin_sdk::export_plugin!(PluginDev);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_names_this_release_and_api() {
        let body = skill_body();
        assert!(!body.contains("{qcc_version}") && !body.contains("{api}"));
        assert!(body.contains(&format!("tag = \"v{}\"", env!("CARGO_PKG_VERSION"))));
        assert!(body.contains(&format!("api = \"{}\"", api_version())));
    }
}
