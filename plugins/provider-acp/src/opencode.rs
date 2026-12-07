//! What qcc knows of opencode beyond ACP: its permission rules, which qcc sets for a mode through
//! `OPENCODE_CONFIG_CONTENT`, and its session export, which counts what a session spent.
//!
//! opencode merges `OPENCODE_CONFIG_CONTENT` into its configuration last, key by key (verified on
//! 1.19.4 and 2.0.32): the user's other settings stay, and of `permission` the keys qcc names take
//! qcc's values. Rules are matched in the order of their keys and the last match wins, so a rule
//! the user wrote for a tool qcc does not name, under a `"*"` of the user's, may still hold.

use qcc_plugin_sdk::types::{PermissionMode, TokenUsage};
use serde::Deserialize;
use serde_json::{Map, Value, json};

pub const CONFIG_ENV: &str = "OPENCODE_CONFIG_CONTENT";

/// Tools that only look; `read` asks for `.env` files, as opencode's own defaults do.
fn looking() -> Map<String, Value> {
    let rules = json!({
        "read": {"*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow"},
        "grep": "allow",
        "glob": "allow",
        "list": "allow",
        "lsp": "allow",
        "skill": "allow",
        "todowrite": "allow",
        "todoread": "allow",
        "websearch": "allow",
        "codesearch": "allow",
    });
    let Value::Object(rules) = rules else { unreachable!("an object literal") };
    rules
}

fn bash(otherwise: &str) -> Value {
    let mut rules = Map::new();
    rules.insert("*".into(), otherwise.into());
    for command in qcc_plugin_sdk::READ_ONLY_COMMANDS {
        rules.insert(format!("{command}*"), "allow".into());
    }
    Value::Object(rules)
}

/// The sub-agents opencode ships. Before 2.0 a sub-agent's permission request never reaches the
/// client and its turn hangs, so in Ask they may only look; others are not started at all.
const SUBAGENTS: [&str; 2] = ["general", "explore"];

/// The configuration that makes opencode enforce `mode`. `None` for a mode qcc gives it no rules
/// for.
///
/// Ask: whatever has side effects is asked about (`"*"` first, then what only looks). The
/// sub-agents may only look, whatever opencode's version: the rules are set before the agent says
/// it.
/// Full: everything is allowed, so nothing is asked; tools are named too, so that a rule of the
/// user's for one of them cannot ask or refuse.
pub fn rules(mode: PermissionMode) -> Option<Value> {
    match mode {
        PermissionMode::Ask => {
            let mut permission = Map::new();
            permission.insert("*".into(), "ask".into());
            permission.extend(looking());
            permission.insert("edit".into(), "ask".into());
            permission.insert("webfetch".into(), "ask".into());
            permission.insert("bash".into(), bash("ask"));
            let mut task = Map::new();
            task.insert("*".into(), "deny".into());
            let mut subagent = Map::new();
            subagent.insert("*".into(), "deny".into());
            subagent.extend(looking());
            subagent.insert(
                "read".into(),
                json!({"*": "allow", "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow"}),
            );
            subagent.insert("bash".into(), bash("deny"));
            let mut agents = Map::new();
            for name in SUBAGENTS {
                task.insert(name.into(), "allow".into());
                agents.insert(name.into(), json!({"permission": subagent}));
            }
            permission.insert("task".into(), Value::Object(task));
            Some(json!({"permission": permission, "agent": agents}))
        }
        PermissionMode::Full => {
            let mut permission = Map::new();
            for tool in
                ["*", "read", "edit", "bash", "webfetch", "external_directory", "task", "doom_loop"]
            {
                permission.insert(tool.into(), "allow".into());
            }
            Some(json!({"permission": permission}))
        }
        PermissionMode::ReadOnly | PermissionMode::AcceptEdits | PermissionMode::Auto => None,
    }
}

/// Put the rules for `mode` into `env`, keeping the user's own `OPENCODE_CONFIG_CONTENT` (set for
/// the agent in qcc's settings) but for what the rules name. Returns a warning for the user.
pub fn apply_rules(mode: PermissionMode, env: &mut Vec<(String, String)>) -> Option<String> {
    let rules = rules(mode)?;
    let mut warning = None;
    let mut config = match env.iter().rposition(|(name, _)| name == CONFIG_ENV) {
        Some(at) => match serde_json::from_str::<Value>(&env.remove(at).1) {
            Ok(Value::Object(config)) => config,
            _ => {
                warning = Some(format!(
                    "{CONFIG_ENV} set for opencode is not a JSON object; qcc's permission rules \
                     replace it"
                ));
                Map::new()
            }
        },
        None => Map::new(),
    };
    env.retain(|(name, _)| name != CONFIG_ENV);
    let Value::Object(rules) = rules else { unreachable!("rules are an object") };
    for (key, value) in rules {
        match (key.as_str(), value) {
            ("agent", Value::Object(agents)) => {
                let mine = config.entry("agent").or_insert_with(|| json!({}));
                if !mine.is_object() {
                    *mine = json!({});
                }
                let mine = mine.as_object_mut().expect("made an object above");
                for (name, agent) in agents {
                    let entry = mine.entry(name).or_insert_with(|| json!({}));
                    match (entry.as_object_mut(), agent.get("permission")) {
                        (Some(entry), Some(permission)) => {
                            entry.insert("permission".into(), permission.clone());
                        }
                        _ => *entry = agent,
                    }
                }
            }
            (_, value) => {
                config.insert(key, value);
            }
        }
    }
    env.push((CONFIG_ENV.into(), Value::Object(config).to_string()));
    warning
}

#[derive(Deserialize)]
struct Export {
    messages: Vec<Message>,
}

#[derive(Deserialize)]
struct Message {
    info: Info,
}

#[derive(Deserialize)]
struct Info {
    role: String,
    tokens: Option<Tokens>,
}

#[derive(Deserialize)]
struct Tokens {
    #[serde(default)]
    input: u64,
    #[serde(default)]
    output: u64,
    #[serde(default)]
    reasoning: u64,
    #[serde(default)]
    cache: Cache,
}

#[derive(Default, Deserialize)]
struct Cache {
    #[serde(default)]
    read: u64,
    #[serde(default)]
    write: u64,
}

/// What a session spent, from `opencode export <session>`: every request is an assistant message
/// with its tokens. Reasoning counts as output; reads and writes of the cache as cached input.
pub fn exported_usage(export: &[u8]) -> Result<TokenUsage, String> {
    let export: Export = serde_json::from_slice(export)
        .map_err(|error| format!("cannot read opencode's session export: {error}"))?;
    let mut total = TokenUsage { input_tokens: 0, output_tokens: 0, cached_input_tokens: None };
    for tokens in export
        .messages
        .iter()
        .filter(|message| message.info.role == "assistant")
        .filter_map(|message| message.info.tokens.as_ref())
    {
        total.input_tokens += tokens.input;
        total.output_tokens += tokens.output + tokens.reasoning;
        let cached = tokens.cache.read + tokens.cache.write;
        if cached > 0 || total.cached_input_tokens.is_some() {
            total.cached_input_tokens = Some(total.cached_input_tokens.unwrap_or(0) + cached);
        }
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(env: &[(String, String)]) -> Value {
        let found: Vec<_> = env.iter().filter(|(name, _)| name == CONFIG_ENV).collect();
        assert_eq!(found.len(), 1, "{env:?}");
        serde_json::from_str(&found[0].1).unwrap()
    }

    #[test]
    fn ask_asks_about_side_effects_and_lets_looking_go() {
        let rules = rules(PermissionMode::Ask).unwrap();
        let permission = &rules["permission"];
        // `"*"` comes first: opencode lets the last matching rule win.
        assert_eq!(permission.as_object().unwrap().keys().next().map(String::as_str), Some("*"));
        assert_eq!(permission["*"], "ask");
        for tool in ["edit", "webfetch"] {
            assert_eq!(permission[tool], "ask", "{tool}");
        }
        for tool in ["grep", "glob", "list", "todowrite"] {
            assert_eq!(permission[tool], "allow", "{tool}");
        }
        assert_eq!(permission["read"]["*"], "allow");
        assert_eq!(permission["read"]["*.env"], "ask");
        assert_eq!(permission["bash"]["*"], "ask");
        assert_eq!(permission["bash"]["git status*"], "allow");
        assert_eq!(
            permission["task"],
            json!({"*": "deny", "general": "allow", "explore": "allow"})
        );
        // Sub-agents only look: a request of theirs would hang opencode 1.x.
        for agent in SUBAGENTS {
            let rules = &rules["agent"][agent]["permission"];
            assert_eq!(rules["*"], "deny");
            assert_eq!(rules["bash"]["*"], "deny");
            assert_eq!(rules["bash"]["git diff*"], "allow");
            assert_eq!(rules["read"]["*.env"], "deny");
            assert_eq!(rules["grep"], "allow");
        }
    }

    #[test]
    fn full_allows_everything_and_the_agent_s_default_gets_no_rules() {
        let full = rules(PermissionMode::Full).unwrap();
        assert!(full["permission"].as_object().unwrap().values().all(|rule| rule == "allow"));
        assert_eq!(full["permission"]["*"], "allow");
        assert_eq!(full["permission"]["external_directory"], "allow");
        assert!(full.get("agent").is_none());
        let mut env = vec![("QCC_THREAD_ID".to_owned(), "t".to_owned())];
        for mode in [PermissionMode::ReadOnly, PermissionMode::AcceptEdits, PermissionMode::Auto] {
            assert_eq!(rules(mode), None);
            assert_eq!(apply_rules(mode, &mut env), None);
        }
        assert_eq!(env.len(), 1, "nothing is set for modes without rules");
    }

    #[test]
    fn the_user_s_config_content_keeps_all_but_what_the_rules_name() {
        let user = json!({
            "model": "zai/glm",
            "instructions": ["RULES.md"],
            "permission": {"edit": "allow"},
            "agent": {"general": {"model": "x", "permission": {"*": "allow"}}, "mine": {"prompt": "p"}},
        });
        let mut env = vec![
            (CONFIG_ENV.to_owned(), user.to_string()),
            ("QCC_THREAD_ID".to_owned(), "t".to_owned()),
        ];
        assert_eq!(apply_rules(PermissionMode::Ask, &mut env), None);
        let merged = config(&env);
        let rules = rules(PermissionMode::Ask).unwrap();
        assert_eq!(merged["model"], "zai/glm");
        assert_eq!(merged["instructions"], json!(["RULES.md"]));
        assert_eq!(merged["permission"], rules["permission"]);
        assert_eq!(merged["agent"]["general"]["model"], "x");
        assert_eq!(
            merged["agent"]["general"]["permission"],
            rules["agent"]["general"]["permission"]
        );
        assert_eq!(merged["agent"]["explore"], rules["agent"]["explore"]);
        assert_eq!(merged["agent"]["mine"], json!({"prompt": "p"}));

        let mut broken = vec![(CONFIG_ENV.to_owned(), "{ // jsonc\n}".to_owned())];
        assert!(apply_rules(PermissionMode::Full, &mut broken).is_some());
        assert_eq!(config(&broken), rules_of(PermissionMode::Full));
    }

    fn rules_of(mode: PermissionMode) -> Value {
        rules(mode).unwrap()
    }

    #[test]
    fn an_export_sums_every_request_of_the_session() {
        // Abridged from `opencode export` of a 1.19.4 session: a turn of three requests.
        let export = br#"{"info": {"id": "ses_1"}, "messages": [
            {"info": {"role": "user", "id": "msg_1"}, "parts": [{"type": "text", "text": "go"}]},
            {"info": {"role": "assistant", "tokens": {"total": 13156, "input": 13040, "output": 27,
                "reasoning": 89, "cache": {"write": 0, "read": 0}}, "cost": 0}, "parts": []},
            {"info": {"role": "assistant", "tokens": {"total": 13199, "input": 372, "output": 27,
                "reasoning": 0, "cache": {"write": 0, "read": 12800}}}, "parts": []},
            {"info": {"role": "assistant", "tokens": {"total": 13221, "input": 413, "output": 8,
                "reasoning": 0, "cache": {"write": 5, "read": 12800}}}, "parts": []}]}"#;
        assert_eq!(
            exported_usage(export),
            Ok(TokenUsage {
                input_tokens: 13825,
                output_tokens: 151,
                cached_input_tokens: Some(25605)
            })
        );
        let empty = br#"{"messages": [{"info": {"role": "user"}}]}"#;
        assert_eq!(
            exported_usage(empty),
            Ok(TokenUsage { input_tokens: 0, output_tokens: 0, cached_input_tokens: None })
        );
        assert!(exported_usage(b"Error: session not found").is_err());
    }
}
